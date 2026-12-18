//! One NDJSON sidecar per workspace. stdout carries events, stderr carries diagnostics.
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{sync_channel, SyncSender, TrySendError},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};

// Match the NDJSON limits in agent-wire.js, including base64 expansion.
const PROMPT_LIMIT: usize = 24 * 1024 * 1024;
const COMMAND_LIMIT: usize = 8 * 1024 * 1024;
const STDERR_LIMIT: usize = 8192;

struct Agent {
    generation: u64,
    child: Arc<Mutex<Child>>,
    sender: SyncSender<String>,
}

impl Drop for Agent {
    fn drop(&mut self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[derive(Default)]
struct Slot {
    latest: u64,
    requested: bool,
    agent: Option<Agent>,
}

#[derive(Default)]
pub struct AgentState(Mutex<Slot>);

struct ExitReport {
    app: AppHandle,
    generation: u64,
    tail: Mutex<Vec<u8>>,
    stderr_done: AtomicBool,
    emitted: AtomicBool,
    key: String,
}

impl ExitReport {
    fn record(&self, bytes: &[u8]) {
        if let Ok(mut tail) = self.tail.lock() {
            tail.extend_from_slice(bytes);
            let extra = tail.len().saturating_sub(STDERR_LIMIT);
            tail.drain(..extra);
        }
    }

    fn emit(&self, reason: String) {
        if self.emitted.swap(true, Ordering::AcqRel) {
            return;
        }
        // stdout can close before the stderr reader consumes the final bytes.
        let deadline = Instant::now() + Duration::from_millis(200);
        while !self.stderr_done.load(Ordering::Acquire) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
        }
        let text = self.tail.lock()
            .map(|tail| String::from_utf8_lossy(&tail).into_owned())
            .unwrap_or_default();
        let text = if self.key.is_empty() {
            text
        } else {
            text.replace(&self.key, "[redacted]")
        };
        let mut lines: Vec<&str> = text.lines().rev().take(12).collect();
        lines.reverse();
        let _ = self.app.emit(
            "vekt-agent-exit",
            json!({"generation": self.generation, "reason": reason, "stderr": lines}),
        );
    }
}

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

#[tauri::command]
pub async fn agent_start(
    app: AppHandle,
    state: State<'_, AgentState>,
    generation: u64,
    model: String,
) -> Result<(), String> {
    let canonical = super::opened_root(&app, "workspace")?;
    let root = super::process_path(&canonical);
    let old = {
        let mut slot = state.0.lock().map_err(err)?;
        if generation <= slot.latest {
            return Err("Codemonkey startup was superseded".into());
        }
        slot.latest = generation;
        slot.requested = true;
        slot.agent.take()
    };
    drop(old);

    let key = super::secrets::secrets_get("openrouter".into())
        .await
        .unwrap_or_default()
        .trim()
        .to_string();
    let mut slot = state.0.lock().map_err(err)?;
    if slot.latest != generation || !slot.requested {
        return Err("Codemonkey startup was cancelled".into());
    }
    let mut command = Command::new(find_node());
    command
        .arg(super::process_path(&entry_script(&app)?).as_os_str())
        .env("CODEMONKEY_APP", super::process_path(&app_root(&app)).as_os_str())
        .env("CODEMONKEY_CWD", root.as_os_str())
        .env("CODEMONKEY_MODEL", model)
        .env("OPENROUTER_API_KEY", &key)
        .current_dir(&root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }

    let mut child = command
        .spawn()
        .map_err(|e| format!("Could not start Node.js ({e}). Check the Node.js installation."))?;
    let (Some(mut stdin), Some(stdout), Some(mut stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Missing Codemonkey process pipes".into());
    };

    let child = Arc::new(Mutex::new(child));
    let (sender, receiver) = sync_channel::<String>(64);
    let report = Arc::new(ExitReport {
        app: app.clone(),
        generation,
        tail: Mutex::new(Vec::new()),
        stderr_done: AtomicBool::new(false),
        emitted: AtomicBool::new(false),
        key,
    });

    let stderr_report = report.clone();
    thread::spawn(move || {
        let mut buffer = [0_u8; 4096];
        loop {
            match stderr.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => stderr_report.record(&buffer[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        stderr_report.stderr_done.store(true, Ordering::Release);
    });

    let writer_report = report.clone();
    thread::spawn(move || {
        for text in receiver {
            if let Err(e) = stdin.write_all(text.as_bytes()).and_then(|_| stdin.flush()) {
                writer_report.emit(format!("Codemonkey stdin failed: {e}"));
                break;
            }
        }
    });

    let reader_child = child.clone();
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) => {
                    let status = reader_child.lock().ok()
                        .and_then(|mut child| child.try_wait().ok().flatten());
                    let reason = match status {
                        Some(status) => format!("Codemonkey exited ({status})"),
                        None => "Codemonkey stdout closed".to_string(),
                    };
                    report.emit(reason);
                    break;
                }
                Ok(_) => {
                    if let Err(e) = app.emit(
                        "vekt-agent",
                        json!({"generation": generation, "text": line}),
                    ) {
                        report.emit(format!("Could not relay Codemonkey output: {e}"));
                        break;
                    }
                }
                Err(e) => {
                    report.emit(format!("Codemonkey stdout failed: {e}"));
                    break;
                }
            }
        }
    });

    slot.agent = Some(Agent { generation, child, sender });
    Ok(())
}

#[tauri::command]
pub fn agent_send(
    state: State<'_, AgentState>,
    generation: u64,
    message: Value,
) -> Result<(), String> {
    let mut text = serde_json::to_string(&message).map_err(err)?;
    let limit = if message.get("type").and_then(Value::as_str) == Some("prompt") {
        PROMPT_LIMIT
    } else {
        COMMAND_LIMIT
    };
    if text.len() > limit {
        return Err("Codemonkey command is too large".into());
    }
    text.push('\n');
    let slot = state.0.lock().map_err(err)?;
    let agent = slot.agent.as_ref()
        .filter(|agent| agent.generation == generation)
        .ok_or("Codemonkey is not running")?;
    // The writer owns stdin. A full pipe must never hold the lifecycle lock.
    agent.sender.try_send(text).map_err(|error| match error {
        TrySendError::Full(_) => "Codemonkey command queue is full".to_string(),
        TrySendError::Disconnected(_) => "Codemonkey stdin is closed".to_string(),
    })
}

#[tauri::command]
pub fn agent_stop(
    state: State<'_, AgentState>,
    generation: Option<u64>,
) -> Result<(), String> {
    let old = {
        let mut slot = state.0.lock().map_err(err)?;
        if let Some(generation) = generation {
            if generation < slot.latest {
                return Ok(());
            }
            slot.latest = generation;
        }
        slot.requested = false;
        slot.agent.take()
    };
    drop(old);
    Ok(())
}
