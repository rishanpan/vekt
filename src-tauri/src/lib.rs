mod agent;
mod ai;
mod exthost;
mod fim;
mod extensions;
mod lsp;
mod paths;
mod secrets;
mod terminal;
use paths::{display_path, process_path};
use rusqlite::{types::ValueRef, Connection, OpenFlags};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::{Component, Path, PathBuf},
    process::Command,
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State};
struct Workspace(Mutex<Option<PathBuf>>);
struct ExternalFiles(Mutex<HashMap<String, PathBuf>>);
const EXTERNAL_PREFIX: &str = ":external/";
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn opened_root(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if id != "workspace" {
        return Err("Unknown workspace".into());
    }
    app.state::<Workspace>()
        .0
        .lock()
        .map_err(err)?
        .clone()
        .ok_or("Open a workspace first".into())
}
fn scoped(app: &AppHandle, path: &str, create: bool) -> Result<PathBuf, String> {
    if path.starts_with(EXTERNAL_PREFIX) {
        if create {
            return Err("Cannot create an external file".into());
        }
        let state = app.state::<ExternalFiles>();
        let files = state.0.lock().map_err(err)?;
        let original = files.get(path).ok_or("Unknown external file")?;
        let real = original.canonicalize().map_err(err)?;
        if &real != original || !real.is_file() {
            return Err("External file moved or changed type".into());
        }
        return Ok(real);
    }
    let root = opened_root(app, "workspace")?;
    let p = Path::new(path);
    if p.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err("Only workspace-relative paths are allowed".into());
    }
    let joined = root.join(p);
    if create && !joined.exists() {
        let parent = joined
            .parent()
            .ok_or("No parent")?
            .canonicalize()
            .map_err(err)?;
        if !parent.starts_with(&root) {
            return Err("Outside workspace".into());
        }
        return Ok(parent.join(joined.file_name().ok_or("No file name")?));
    }
    let real = joined.canonicalize().map_err(err)?;
    if !real.starts_with(&root) {
        return Err("Outside workspace".into());
    }
    Ok(real)
}
#[tauri::command]
fn workspace_open(
    state: State<Workspace>,
    external: State<ExternalFiles>,
    path: String,
) -> Result<String, String> {
    let root = PathBuf::from(path).canonicalize().map_err(err)?;
    if !root.is_dir() {
        return Err("Not a folder".into());
    }
    let name = display_path(&root);
    *state.0.lock().map_err(err)? = Some(root);
    external.0.lock().map_err(err)?.clear();
    Ok(name)
}
// Called for drag-and-drop. Only inspects paths, it doesn't grant access to them.
#[tauri::command]
fn inspect_drop(state: State<Workspace>, paths: Vec<String>) -> Result<Vec<Value>, String> {
    let root = state.0.lock().map_err(err)?.clone();
    let mut result = Vec::new();
    for input in paths.into_iter().take(200) {
        let p = PathBuf::from(input);
        if !p.is_absolute() {
            continue;
        }
        let Ok(real) = p.canonicalize() else { continue };
        let Ok(meta) = real.metadata() else { continue };
        if !meta.is_dir() && !meta.is_file() {
            continue;
        }
        let relative = root
            .as_ref()
            .and_then(|r| real.strip_prefix(r).ok())
            .map(|r| r.to_string_lossy().replace('\\', "/"));
        result.push(json!({"absolute":display_path(&real),"parent":real.parent().map(display_path),"name":real.file_name().map(|n|n.to_string_lossy()),"dir":meta.is_dir(),"relative":relative}));
    }
    Ok(result)
}
// Files opened from outside the workspace get read/save access only.
#[tauri::command]
fn external_open(state: State<ExternalFiles>, paths: Vec<String>) -> Result<Vec<Value>, String> {
    let mut files = state.0.lock().map_err(err)?;
    let mut result = Vec::new();
    for input in paths.into_iter().take(200) {
        let p = PathBuf::from(input);
        if !p.is_absolute() {
            continue;
        }
        let Ok(real) = p.canonicalize() else { continue };
        if !real.is_file() {
            continue;
        }
        let key = if let Some((key, _)) = files.iter().find(|(_, v)| **v == real) {
            key.clone()
        } else {
            if files.len() >= 1000 {
                return Err("External file limit reached; reopen the workspace".into());
            }
            let name = real
                .file_name()
                .ok_or("File has no name")?
                .to_string_lossy();
            let key = format!("{EXTERNAL_PREFIX}{}/{}", files.len() + 1, name);
            files.insert(key.clone(), real.clone());
            key
        };
        result.push(json!({"key":key,"absolute":display_path(&real)}));
    }
    Ok(result)
}
#[derive(Serialize)]
struct Entry {
    path: String,
    name: String,
    dir: bool,
}
#[tauri::command]
async fn workspace_list(app: AppHandle, path: String) -> Result<Vec<Entry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = scoped(&app, &path, false)?;
        if path.is_empty() {
            // Migrate the trash folder from its old name, if present.
            let old = dir.join(concat!(".gw", "en-trash"));
            let new = dir.join(".vekt-trash");
            if old.is_dir() && !new.exists() {
                let _ = fs::rename(&old, &new);
            }
        }
        let mut result = Vec::new();
        for entry in fs::read_dir(dir).map_err(err)?.take(10000) {
            let e = entry.map_err(err)?;
            let t = e.file_type().map_err(err)?;
            if t.is_symlink() {
                continue;
            }
            let name = e.file_name().to_string_lossy().to_string();
            if path.is_empty() && (name == ".vekt-trash" || name == concat!(".gw", "en-trash")) {
                continue;
            }
            result.push(Entry {
                path: if path.is_empty() {
                    name.clone()
                } else {
                    format!("{path}/{name}")
                },
                name,
                dir: t.is_dir(),
            });
        }
        result.sort_by(|a, b| {
            b.dir
                .cmp(&a.dir)
                .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(result)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn file_read(app: AppHandle, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = scoped(&app, &path, false)?;
        if fs::metadata(&p).map_err(err)?.len() > 8 * 1024 * 1024 {
            return Err("Text file exceeds 8 MiB".into());
        }
        let text = fs::read_to_string(p).map_err(err)?;
        if text.contains('\0') {
            return Err("Binary file".into());
        }
        Ok(text)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn file_bytes(app: AppHandle, path: String) -> Result<Vec<u8>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = scoped(&app, &path, false)?;
        if fs::metadata(&p).map_err(err)?.len() > 32 * 1024 * 1024 {
            return Err("Viewer limit is 32 MiB".into());
        }
        fs::read(p).map_err(err)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn file_save(
    app: AppHandle,
    path: String,
    content: String,
    original: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = scoped(&app, &path, false)?;
        if fs::read_to_string(&p).map_err(err)? != original {
            return Err("File changed on disk; reopen before saving".into());
        }
        {
            let parent = p.parent().ok_or("Missing parent")?;
            let mut temp = None;
            for i in 0..100u32 {
                let candidate = parent.join(format!(".vekt-save-{}-{i}.tmp", std::process::id()));
                match fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&candidate)
                {
                    Ok(mut file) => {
                        use std::io::Write;
                        if let Err(e) = file
                            .write_all(content.as_bytes())
                            .and_then(|_| file.sync_all())
                        {
                            let _ = fs::remove_file(&candidate);
                            return Err(err(e));
                        }
                        temp = Some(candidate);
                        break;
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(e) => return Err(err(e)),
                }
            }
            let temp = temp.ok_or("Cannot create save temp file")?;
            let result = (|| {
                if fs::read_to_string(&p).map_err(err)? != original {
                    return Err("File changed on disk; reopen before saving".into());
                }
                fs::set_permissions(&temp, fs::metadata(&p).map_err(err)?.permissions())
                    .map_err(err)?;
                fs::rename(&temp, &p).map_err(err)
            })();
            if result.is_err() {
                let _ = fs::remove_file(&temp);
            }
            result
        }
    })
    .await
    .map_err(err)?
}
#[tauri::command]
fn file_create(app: AppHandle, path: String, dir: bool) -> Result<(), String> {
    let p = scoped(&app, &path, true)?;
    if p.exists() {
        return Err("Already exists".into());
    }
    if dir {
        fs::create_dir(p).map_err(err)
    } else {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(p)
            .map(|_| ())
            .map_err(err)
    }
}
#[tauri::command]
fn file_rename(app: AppHandle, path: String, destination: String) -> Result<(), String> {
    if path.is_empty()
        || destination.is_empty()
        || path.starts_with(EXTERNAL_PREFIX)
        || destination.starts_with(EXTERNAL_PREFIX)
    {
        return Err("Cannot rename workspace root or external file".into());
    }
    let old = scoped(&app, &path, false)?;
    let new = scoped(&app, &destination, true)?;
    if new.exists() {
        return Err("Destination already exists".into());
    }
    fs::rename(old, new).map_err(err)
}
#[tauri::command]
fn file_delete(app: AppHandle, path: String) -> Result<(), String> {
    if path.is_empty() || path.starts_with(EXTERNAL_PREFIX) {
        return Err("Cannot delete workspace root or external file".into());
    }
    let p = scoped(&app, &path, false)?;
    if p.is_dir() {
        fs::remove_dir(p).map_err(err)
    } else {
        fs::remove_file(p).map_err(err)
    }
}
fn walk(root: &Path, dir: &Path, out: &mut Vec<PathBuf>) {
    if out.len() >= 10000 {
        return;
    }
    if let Ok(entries) = fs::read_dir(dir) {
        for e in entries.flatten() {
            if out.len() >= 10000 {
                return;
            }
            let name = e.file_name();
            if [".git", "node_modules", "target", ".venv", "dist", "build"]
                .iter()
                .any(|n| name == std::ffi::OsStr::new(n))
            {
                continue;
            }
            if let Ok(t) = e.file_type() {
                if t.is_dir() {
                    walk(root, &e.path(), out)
                } else if t.is_file() {
                    if let Ok(p) = e.path().strip_prefix(root) {
                        out.push(p.to_path_buf())
                    }
                }
            }
        }
    }
}
#[tauri::command]
async fn workspace_files(app: AppHandle) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = opened_root(&app, "workspace")?;
        let mut files = Vec::new();
        walk(&root, &root, &mut files);
        Ok(files
            .iter()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .collect())
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn workspace_search(app: AppHandle, query: String) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move||{let root=opened_root(&app,"workspace")?;let mut paths=Vec::new();walk(&root,&root,&mut paths);let mut hits=Vec::new();let q=query.to_lowercase();if q.is_empty(){return Ok(hits)}for p in paths{let full=root.join(&p);if fs::metadata(&full).map(|m|m.len()>1024*1024).unwrap_or(true){continue}if let Ok(s)=fs::read_to_string(full){if s.contains('\0'){continue}for (i,line) in s.lines().enumerate(){if line.to_lowercase().contains(&q){hits.push(json!({"path":p.to_string_lossy().replace('\\',"/"),"line":i+1,"text":line.chars().take(250).collect::<String>()}));if hits.len()>=300{return Ok(hits)}}}}}Ok(hits)}).await.map_err(err)?
}
#[tauri::command]
async fn git_status(app: AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = opened_root(&app, "workspace")?;
        let o = Command::new("git")
            .args(["status", "--short", "--branch"])
            .current_dir(process_path(&root))
            .output()
            .map_err(err)?;
        if !o.status.success() {
            return Err(String::from_utf8_lossy(&o.stderr).to_string());
        }
        Ok(String::from_utf8_lossy(&o.stdout).to_string())
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn git_diff(app: AppHandle, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = opened_root(&app, "workspace")?;
        scoped(&app, &path, false)?;
        let o = Command::new("git")
            .args(["show", &format!("HEAD:{path}")])
            .current_dir(process_path(&root))
            .output()
            .map_err(err)?;
        if !o.status.success() {
            return Err(String::from_utf8_lossy(&o.stderr).to_string());
        }
        String::from_utf8(o.stdout).map_err(err)
    })
    .await
    .map_err(err)?
}
fn db(app: &AppHandle, path: &str) -> Result<Connection, String> {
    let c =
        Connection::open_with_flags(scoped(app, path, false)?, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(err)?;
    c.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")
        .map_err(err)?;
    Ok(c)
}
#[tauri::command]
async fn db_tables(app: AppHandle, path: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move||{let c=db(&app,&path)?;let mut stmt=c.prepare("SELECT name FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name").map_err(err)?;let rows=stmt.query_map([],|r|r.get(0)).map_err(err)?;rows.collect::<Result<Vec<String>,_>>().map_err(err)}).await.map_err(err)?
}
#[tauri::command]
async fn db_rows(
    app: AppHandle,
    path: String,
    table: String,
    offset: u32,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let c = db(&app, &path)?;
        let sql = format!(
            "SELECT * FROM \"{}\" LIMIT 100 OFFSET ?1",
            table.replace('"', "\"\"")
        );
        let mut stmt = c.prepare(&sql).map_err(err)?;
        let columns = stmt
            .column_names()
            .iter()
            .map(|s| s.to_string())
            .collect::<Vec<_>>();
        let n = columns.len();
        let mut result = vec![];
        let mut rows = stmt.query([offset]).map_err(err)?;
        while let Some(row) = rows.next().map_err(err)? {
            let mut cells = vec![];
            for i in 0..n {
                cells.push(match row.get_ref(i).map_err(err)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(v) => json!(v),
                    ValueRef::Real(v) => json!(v),
                    ValueRef::Text(v) => json!(String::from_utf8_lossy(v)
                        .chars()
                        .take(4096)
                        .collect::<String>()),
                    ValueRef::Blob(v) => json!(format!("[BLOB: {} bytes]", v.len())),
                })
            }
            result.push(cells)
        }
        Ok(json!({"columns":columns,"rows":result}))
    })
    .await
    .map_err(err)?
}
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(fim::FimState::default())
        .manage(lsp::LspState::default())
        .manage(exthost::ExtHostState::default())
        .manage(agent::AgentState::default())
        .manage(Workspace(Mutex::new(None)))
        .manage(ExternalFiles(Mutex::new(HashMap::new())))
        .manage(terminal::TerminalState(Mutex::new(HashMap::new())))
        .invoke_handler(tauri::generate_handler![
            ai::ai_check_key,
            extensions::extensions_install,
            extensions::extensions_install_bytes,
            extensions::extensions_uninstall,
            extensions::extensions_list,
            extensions::extensions_set_enabled,
            extensions::extensions_entry,
            exthost::ext_start,
            exthost::ext_send,
            exthost::ext_stop,
            agent::agent_start,
            agent::agent_send,
            agent::agent_stop,
            ai::ai_models,
            ai::ai_status,
            ai::ai_agent_models,
            ai::ai_inline_complete,
            secrets::secrets_set,
            secrets::secrets_get,
            secrets::secrets_delete,
            secrets::secrets_present,
            lsp::lsp_start,
            lsp::lsp_send,
            lsp::lsp_stop,
            lsp::lsp_stop_all,
            lsp::lsp_running,
            workspace_open,
            inspect_drop,
            external_open,
            workspace_list,
            file_read,
            file_bytes,
            file_save,
            file_create,
            file_rename,
            file_delete,
            workspace_files,
            workspace_search,
            git_status,
            git_diff,
            db_tables,
            db_rows,
            fim::fim_status,
            fim::fim_download_runtime,
            fim::fim_download_model,
            fim::fim_cancel_download,
            fim::fim_delete_model,
            fim::fim_start,
            fim::fim_stop,
            fim::fim_complete,
            fim::fim_cancel_completion,
            terminal::terminal_shells,
            terminal::terminal_start,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_stop,
            terminal::terminal_sessions
        ])
        .build(tauri::generate_context!())
        .expect("VEKT runtime failed")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                fim::shutdown(&app.state::<fim::FimState>());
                let state = app.state::<lsp::LspState>();
                lsp::stop_all_servers(&state);
            }
        });
}
