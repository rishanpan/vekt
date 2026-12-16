//! Embedded terminal backed by portable-pty.
//! Shells only start inside a workspace the user actually opened.
use super::opened_root;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde_json::json;
use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State};

pub struct TerminalState(pub Mutex<HashMap<String, TerminalSession>>);
pub struct TerminalSession {
    project_id: String,
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
}
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 100 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}
fn size(cols: u16, rows: u16) -> Result<PtySize, String> {
    if !(20..=400).contains(&cols) || !(8..=200).contains(&rows) {
        return Err("Terminal dimensions are out of bounds".into());
    }
    Ok(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })
}
fn emit(app: &AppHandle, session_id: &str, kind: &str, data: &str) {
    let _ = app.emit(
        "vekt-terminal",
        json!({"session_id":session_id,"kind":kind,"data":data}),
    );
}
#[cfg(windows)]
fn normalized_windows_shell_path(
    root: &std::path::Path,
    profile: &str,
) -> Result<std::path::PathBuf, String> {
    use std::path::{Component, PathBuf, Prefix};
    let mut parts = root.components();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return Ok(root.to_path_buf());
    };
    match prefix.kind(){
        Prefix::VerbatimDisk(drive)=>{
            let mut path=PathBuf::from(format!("{}:\\",drive as char));
            for part in parts{if !matches!(part,Component::RootDir){path.push(part.as_os_str());}}
            Ok(path)
        },
        Prefix::VerbatimUNC(server,share)=>{
            if profile=="cmd"{return Err("CMD does not support network UNC working directories. Use PowerShell or map the share to a drive.".into());}
            let mut unc=std::ffi::OsString::from(r"\\");unc.push(server);unc.push("\\");unc.push(share);unc.push("\\");let mut path=PathBuf::from(unc);
            for part in parts{if !matches!(part,Component::RootDir){path.push(part.as_os_str());}}Ok(path)
        },
        Prefix::UNC(..) if profile=="cmd"=>Err("CMD does not support network UNC working directories. Use PowerShell or map the share to a drive.".into()),
        _=>Ok(root.to_path_buf())
    }
}
#[tauri::command]
pub fn terminal_start(
    app: AppHandle,
    state: State<'_, TerminalState>,
    project_id: String,
    session_id: String,
    profile: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    if !valid_id(&session_id) {
        return Err("Invalid terminal session identifier".into());
    }
    let root = opened_root(&app, &project_id)?;
    let dimensions = size(cols, rows)?;
    let mut sessions = state.0.lock().map_err(|_| "Terminal state unavailable")?;
    if sessions.contains_key(&session_id) {
        return Err("Terminal session already exists".into());
    }
    if sessions.len() >= 8 {
        return Err("Close an existing terminal first (maximum eight sessions)".into());
    }
    let pair = native_pty_system()
        .openpty(dimensions)
        .map_err(|e| format!("Cannot create a PTY: {e}"))?;
    let profile = profile.as_deref().unwrap_or("powershell");
    if profile != "powershell" && profile != "cmd" {
        return Err("Supported shells are PowerShell and Command Prompt".into());
    }
    #[cfg(windows)]
    let shell = if profile == "cmd" {
        "cmd.exe"
    } else {
        "powershell.exe"
    };
    #[cfg(not(windows))]
    let shell = if profile == "cmd" {
        "/bin/sh"
    } else {
        "/bin/sh"
    };
    let mut command = CommandBuilder::new(shell);
    // Keep the canonical path for validation, but strip the \\?\ prefix:
    // cmd.exe rejects it and quietly falls back to C:\Windows.
    #[cfg(windows)]
    {
        let shell_root = normalized_windows_shell_path(&root, profile)?;
        command.cwd(&shell_root);
    }
    #[cfg(not(windows))]
    command.cwd(&root);
    #[cfg(windows)]
    if profile == "powershell" {
        command.arg("-NoLogo");
    }
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("PTY reader unavailable: {e}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("PTY writer unavailable: {e}"))?;
    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|e| format!("Shell launch failed: {e}"))?;
    drop(pair.slave);
    sessions.insert(
        session_id.clone(),
        TerminalSession {
            project_id,
            writer,
            master: pair.master,
            child,
        },
    );
    drop(sessions);
    let cloned = app.clone();
    std::thread::spawn(move || {
        let mut bytes = [0u8; 4096];
        loop {
            match reader.read(&mut bytes) {
                Ok(0) => break,
                // Forward raw bytes; a multibyte char can be split across reads.
                Ok(n) => emit(&cloned, &session_id, "data", &hex::encode(&bytes[..n])),
                Err(e) => {
                    emit(
                        &cloned,
                        &session_id,
                        "error",
                        &format!("Terminal read error: {e}"),
                    );
                    break;
                }
            }
        }
        if let Some(manager) = cloned.try_state::<TerminalState>() {
            if let Ok(mut sessions) = manager.0.lock() {
                sessions.remove(&session_id);
            }
        }
        emit(&cloned, &session_id, "exit", "Terminal session ended");
    });
    Ok(())
}
#[tauri::command]
pub fn terminal_write(
    state: State<'_, TerminalState>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    if !valid_id(&session_id) || data.len() > 8192 {
        return Err("Invalid terminal input".into());
    }
    let mut sessions = state.0.lock().map_err(|_| "Terminal state unavailable")?;
    let session = sessions
        .get_mut(&session_id)
        .ok_or("Terminal session is not running")?;
    session
        .writer
        .write_all(data.as_bytes())
        .and_then(|_| session.writer.flush())
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub fn terminal_resize(
    state: State<'_, TerminalState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    if !valid_id(&session_id) {
        return Err("Invalid terminal identifier".into());
    }
    let dimensions = size(cols, rows)?;
    let sessions = state.0.lock().map_err(|_| "Terminal state unavailable")?;
    let session = sessions
        .get(&session_id)
        .ok_or("Terminal session is not running")?;
    session.master.resize(dimensions).map_err(|e| e.to_string())
}
#[tauri::command]
pub fn terminal_stop(state: State<'_, TerminalState>, session_id: String) -> Result<(), String> {
    if !valid_id(&session_id) {
        return Err("Invalid terminal identifier".into());
    }
    let mut sessions = state.0.lock().map_err(|_| "Terminal state unavailable")?;
    let Some(mut session) = sessions.remove(&session_id) else {
        return Ok(());
    };
    session
        .child
        .kill()
        .map_err(|e| format!("Could not stop terminal: {e}"))?;
    Ok(())
}
#[tauri::command]
pub fn terminal_sessions(
    state: State<'_, TerminalState>,
    project_id: String,
) -> Result<Vec<String>, String> {
    let sessions = state.0.lock().map_err(|_| "Terminal state unavailable")?;
    Ok(sessions
        .iter()
        .filter(|(_, s)| s.project_id == project_id)
        .map(|(id, _)| id.clone())
        .collect())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn session_ids_are_scoped_to_safe_ascii() {
        assert!(valid_id("term-17"));
        assert!(!valid_id("../x"));
        assert!(!valid_id(""));
    }
    #[test]
    fn terminal_sizes_are_bounded() {
        assert!(size(80, 24).is_ok());
        assert!(size(0, 24).is_err());
        assert!(size(1000, 24).is_err());
    }
}

#[cfg(all(test, windows))]
mod shell_path_tests {
    use super::*;
    use std::path::Path;
    #[test]
    fn canonical_drive_stays_in_project() {
        assert_eq!(
            normalized_windows_shell_path(Path::new(r"\\?\C:\Users\Dev\Playground"), "cmd")
                .unwrap(),
            Path::new(r"C:\Users\Dev\Playground")
        );
    }
    #[test]
    fn cmd_rejects_real_unc() {
        assert!(
            normalized_windows_shell_path(Path::new(r"\\?\UNC\server\share\folder"), "cmd")
                .is_err()
        );
    }
}
