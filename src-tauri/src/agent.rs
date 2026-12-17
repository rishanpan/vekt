//! Codemonkey runs as one Node sidecar per workspace. It speaks NDJSON both
//! ways: the page sends commands, the sidecar reports events, and neither side
//! needs a frame parser for that.
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State};

struct Agent {
    generation: u64,
    child: Child,
    stdin: ChildStdin,
}

impl Drop for Agent {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct AgentState(Mutex<Option<Agent>>);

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

/// The sidecar runs from the app resources, where the agent core it imports
/// also lives; a dev tree falls back to the checked out copy and node_modules.
fn entry_script(app: &AppHandle) -> Result<PathBuf, String> {
    let packaged = app
        .path()
        .resource_dir()
        .map_err(err)?
        .join("resources/agent/main.js");
    if packaged.is_file() {
        return Ok(packaged);
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/agent/main.js");
    if cfg!(debug_assertions) && dev.is_file() {
        return Ok(dev);
    }
    Err("Codemonkey is missing from the app resources; reinstall Vekt".into())
}

/// Where the sidecar resolves the agent core from.
fn app_root(app: &AppHandle) -> PathBuf {
    let packaged = app.path().resource_dir();
    // The dependency tree moved to resources/agent when the sidecar started
    // shipping its own node_modules, so both layouts are checked before giving up.
    let mut resources = None;
    if let Ok(dir) = packaged {
        for candidate in [dir.join("resources/agent"), dir.join("resources")] {
            if candidate.join("node_modules").is_dir() {
                resources = Some(candidate);
                break;
            }
        }
    }
    match resources {
        Some(found) => found,
        None => PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."),
    }
}

/// Only a name the keyring holds reaches the sidecar, and only through the
/// environment of its own process.
fn api_key() -> Result<String, String> {
    tauri::async_runtime::block_on(super::secrets::secrets_get("openrouter".into()))
}

#[tauri::command]
pub fn agent_start(
    app: AppHandle,
    state: State<AgentState>,
    generation: u64,
    model: String,
) -> Result<(), String> {
    let root = super::opened_root(&app, "workspace")?;
    let key = api_key().unwrap_or_default();
    let mut slot = state.0.lock().map_err(err)?;
    *slot = None;
    let mut command = Command::new(find_node());
    command
        .arg(entry_script(&app)?)
        .env("CODEMONKEY_APP", app_root(&app).to_string_lossy().to_string())
        .env("CODEMONKEY_CWD", root.to_string_lossy().to_string())
        .env("CODEMONKEY_MODEL", model)
        .env("OPENROUTER_API_KEY", key)
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("Node.js not found ({e}). Install Node.js and put it on PATH."))?;
    let stdin = child.stdin.take().ok_or("Missing Codemonkey stdin")?;
    let stdout = child.stdout.take().ok_or("Missing Codemonkey stdout")?;
    *slot = Some(Agent {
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
                        "vekt-agent-exit",
                        json!({"generation": generation, "reason": "Codemonkey exited"}),
                    );
                    return;
                }
                Ok(_) => {
                    // A sidecar line is one message; the panel parses it itself.
                    let _ = app.emit(
                        "vekt-agent",
                        json!({"generation": generation, "text": line}),
                    );
                }
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub fn agent_send(
    state: State<AgentState>,
    generation: u64,
    message: Value,
) -> Result<(), String> {
    let mut text = serde_json::to_string(&message).map_err(err)?;
    text.push('\n');
    let mut lock = state.0.lock().map_err(err)?;
    let agent = lock
        .as_mut()
        .filter(|a| a.generation == generation)
        .ok_or("Codemonkey is not running")?;
    agent
        .stdin
        .write_all(text.as_bytes())
        .and_then(|_| agent.stdin.flush())
        .map_err(err)
}

#[tauri::command]
pub fn agent_stop(state: State<AgentState>) -> Result<(), String> {
    let mut lock = state.0.lock().map_err(err)?;
    *lock = None;
    Ok(())
}
