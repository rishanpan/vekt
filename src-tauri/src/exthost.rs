//! The extension host process: one Node child per workspace that loads
//! extensions and answers the page over framed messages. Each direction is a
//! plain text stream, so the page can frame and parse it the same way the host
//! does.
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State};

struct Host {
    generation: u64,
    child: Child,
    stdin: ChildStdin,
}

impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct ExtHostState(Mutex<Option<Host>>);

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

const MAX_HEADER_SIZE: usize = 8 * 1024;
const MAX_FRAME_SIZE: usize = 32 * 1024 * 1024;

fn bad(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_string())
}

/// One framed message from the host, read the way the host writes it:
/// `Content-Length: n\r\n\r\n` then n bytes of JSON and nothing else.
fn read_frame<R: BufRead>(reader: &mut R) -> io::Result<Option<Value>> {
    let mut length = None;
    let mut header_size = 0;
    loop {
        if header_size >= MAX_HEADER_SIZE {
            return Err(bad("Extension host header too large"));
        }
        let mut line = Vec::new();
        let room = MAX_HEADER_SIZE - header_size;
        let read = reader.take(room as u64).read_until(b'\n', &mut line)?;
        if read == 0 {
            return if header_size == 0 {
                Ok(None)
            } else {
                Err(bad("Extension host header ended early"))
            };
        }
        header_size += read;
        if !line.ends_with(b"\n") {
            return Err(bad("Extension host header ended early"));
        }
        if line == b"\r\n" || line == b"\n" {
            break;
        }
        let text = std::str::from_utf8(&line).map_err(|_| bad("Bad extension host header"))?;
        if let Some((key, value)) = text.split_once(':') {
            if key.eq_ignore_ascii_case("Content-Length") {
                let size = value
                    .trim()
                    .parse::<usize>()
                    .map_err(|_| bad("Bad Content-Length"))?;
                if size == 0 || size > MAX_FRAME_SIZE {
                    return Err(bad("Extension host frame is out of range"));
                }
                length = Some(size);
            }
        }
    }
    let size = length.ok_or_else(|| bad("Missing Content-Length"))?;
    let mut bytes = vec![0; size];
    reader.read_exact(&mut bytes)?;
    let message = serde_json::from_slice::<Value>(&bytes).map_err(|_| bad("Bad host JSON"))?;
    if !message.is_object() {
        return Err(bad("Not a JSON-RPC message"));
    }
    Ok(Some(message))
}

fn find_node() -> PathBuf {
    let exe = if cfg!(windows) { "node.exe" } else { "node" };
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join(exe);
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    #[cfg(windows)]
    {
        for var in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
            if let Some(base) = std::env::var_os(var) {
                let base = PathBuf::from(base);
                for sub in ["nodejs", "Programs\\nodejs"] {
                    let candidate = base.join(sub).join("node.exe");
                    if candidate.is_file() {
                        return candidate;
                    }
                }
            }
        }
    }
    PathBuf::from(exe)
}

/// The host is copied into the resources at install time; a dev tree uses the
/// source folder so edits take effect without rebuilding.
fn entry_script(app: &AppHandle) -> Result<PathBuf, String> {
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/ext-host/entry.cjs");
    if cfg!(debug_assertions) && dev.is_file() {
        return Ok(dev);
    }
    let packaged = app
        .path()
        .resource_dir()
        .map_err(err)?
        .join("resources/ext-host/entry.cjs");
    if packaged.is_file() {
        return Ok(packaged);
    }
    Err("The extension host is missing from the app resources; reinstall Vekt".into())
}

#[tauri::command]
pub fn ext_start(app: AppHandle, state: State<ExtHostState>, generation: u64) -> Result<(), String> {
    let root = super::opened_root(&app, "workspace")?;
    let mut slot = state.0.lock().map_err(err)?;
    *slot = None;
    let mut command = Command::new(find_node());
    command
        .arg(entry_script(&app)?)
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|e| {
        format!("Node.js not found ({e}). Install Node.js and put it on PATH.")
    })?;
    let stdin = child.stdin.take().ok_or("Missing extension host stdin")?;
    let stdout = child.stdout.take().ok_or("Missing extension host stdout")?;
    *slot = Some(Host {
        generation,
        child,
        stdin,
    });
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            match read_frame(&mut reader) {
                // The host frames with Content-Length and no trailing newline,
                // so a line reader would sit on every reply forever.
                Ok(Some(message)) => {
                    let _ = app.emit(
                        "vekt-ext",
                        json!({"generation": generation, "message": message}),
                    );
                }
                Ok(None) | Err(_) => {
                    let _ = app.emit(
                        "vekt-ext-exit",
                        json!({"generation": generation, "reason": "Extension host exited"}),
                    );
                    return;
                }
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub fn ext_send(state: State<ExtHostState>, generation: u64, message: Value) -> Result<Value, String> {
    let debug = std::env::var_os("VEKT_EXT_DEBUG").is_some();
    if debug {
        eprintln!("ext_send {message}");
    }
    let body = serde_json::to_string(&message).map_err(err)?;
    let mut lock = state.0.lock().map_err(err)?;
    let host = lock
        .as_mut()
        .filter(|h| h.generation == generation)
        .ok_or("The extension host is not running")?;
    host
        .stdin
        .write_all(format!("Content-Length: {}\r\n\r\n{body}", body.len()).as_bytes())
        .and_then(|_| host.stdin.flush())
        .map_err(err)?;
    // Replies are delivered asynchronously to the page, so nothing comes back here.
    Ok(Value::Null)
}

#[tauri::command]
pub fn ext_stop(state: State<ExtHostState>) -> Result<(), String> {
    let mut lock = state.0.lock().map_err(err)?;
    *lock = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn frame(message: &str) -> Vec<u8> {
        format!("Content-Length: {}\r\n\r\n{}", message.len(), message).into_bytes()
    }

    #[test]
    fn a_frame_without_a_trailing_newline_is_read() {
        // The regression: a line reader waited for a newline the host never sends.
        let mut stream = Cursor::new(frame(r#"{"jsonrpc":"2.0","method":"extension/activated"}"#));
        let first = read_frame(&mut stream).unwrap().unwrap();
        assert_eq!(first["method"], "extension/activated");
        assert!(read_frame(&mut stream).unwrap().is_none());
    }

    #[test]
    fn back_to_back_frames_are_split() {
        let mut both = frame(r#"{"id":1,"result":null}"#);
        both.extend(frame(r#"{"id":2,"result":null}"#));
        let mut stream = Cursor::new(both);
        assert_eq!(read_frame(&mut stream).unwrap().unwrap()["id"], 1);
        assert_eq!(read_frame(&mut stream).unwrap().unwrap()["id"], 2);
        assert!(read_frame(&mut stream).unwrap().is_none());
    }

    #[test]
    fn a_truncated_frame_is_an_error_not_a_hang() {
        let mut stream = Cursor::new(b"Content-Length: 20\r\n\r\n{}".to_vec());
        assert!(read_frame(&mut stream).is_err());
    }
}
