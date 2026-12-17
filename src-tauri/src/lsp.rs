//! Spawns the bundled Pyright language server for Python files.
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State};
struct Server {
    child: Child,
    stdin: ChildStdin,
    generation: u64,
}
#[derive(Default)]
pub struct LspState(Mutex<Option<Server>>);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
/// Locate Node.js: PATH first, then the usual Windows install folders, because a
/// desktop app started from the Start menu can inherit a PATH without Node.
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
#[tauri::command]
pub fn lsp_start(app: AppHandle, state: State<LspState>, generation: u64) -> Result<(), String> {
    let root = super::opened_root(&app, "workspace")?;
    let mut slot = state.0.lock().map_err(err)?;
    *slot = None;
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../node_modules/pyright/langserver.index.js");
    let script = if cfg!(debug_assertions) && dev.is_file() {
        dev
    } else {
        let packaged = app
            .path()
            .resource_dir()
            .map_err(err)?
            .join("resources/pyright/langserver.index.js");
        if !packaged.is_file() {
            return Err("bundled Pyright is missing; reinstall Vekt".into());
        }
        packaged
    };
    let mut command = Command::new(find_node());
    command
        .arg(script)
        .arg("--stdio")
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
        format!("Node.js not found ({e}). Install Node.js and make sure it is on PATH.")
    })?;
    let stdin = child.stdin.take().ok_or("Missing language server stdin")?;
    let stdout = child
        .stdout
        .take()
        .ok_or("Missing language server stdout")?;
    *slot = Some(Server {
        child,
        stdin,
        generation,
    });
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let mut len = None;
            loop {
                let mut line = String::new();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => {
                        let _ = app.emit("vekt-lsp-exit", generation);
                        return;
                    }
                    _ => {}
                }
                if line == "\r\n" || line == "\n" {
                    break;
                }
                if let Some((key, value)) = line.split_once(':') {
                    if key.eq_ignore_ascii_case("Content-Length") {
                        len = value.trim().parse::<usize>().ok();
                    }
                }
            }
            let Some(n) = len.filter(|n| *n <= 16 * 1024 * 1024) else {
                break;
            };
            let mut bytes = vec![0; n];
            if reader.read_exact(&mut bytes).is_err() {
                break;
            }
            if let Ok(message) = serde_json::from_slice::<Value>(&bytes) {
                let _ = app.emit(
                    "vekt-lsp",
                    json!({"generation":generation,"message":message}),
                );
            }
        }
        let _ = app.emit("vekt-lsp-exit", generation);
    });
    Ok(())
}
#[tauri::command]
pub fn lsp_send(state: State<LspState>, generation: u64, message: Value) -> Result<(), String> {
    let bytes = serde_json::to_vec(&message).map_err(err)?;
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("Language message too large".into());
    }
    let mut lock = state.0.lock().map_err(err)?;
    let s = lock
        .as_mut()
        .filter(|s| s.generation == generation)
        .ok_or("Language server is not running")?;
    write!(s.stdin, "Content-Length: {}\r\n\r\n", bytes.len()).map_err(err)?;
    s.stdin
        .write_all(&bytes)
        .and_then(|_| s.stdin.flush())
        .map_err(err)
}
#[tauri::command]
pub fn lsp_stop(state: State<LspState>, generation: u64) -> Result<(), String> {
    let mut lock = state.0.lock().map_err(err)?;
    if lock.as_ref().is_some_and(|s| s.generation == generation) {
        *lock = None
    }
    Ok(())
}
