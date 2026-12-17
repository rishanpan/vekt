//! The extension host process: one Node child per workspace that loads
//! extensions and answers the page over framed messages. Each direction is a
//! plain text stream, so the page can frame and parse it the same way the host
//! does.
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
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
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => {
                    let _ = app.emit(
                        "vekt-ext-exit",
                        json!({"generation": generation, "reason": "Extension host exited"}),
                    );
                    return;
                }
                Ok(_) => {
                    let _ = app.emit(
                        "vekt-ext",
                        json!({"generation": generation, "text": line}),
                    );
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
