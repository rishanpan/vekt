//! Language servers, one child process per language, all speaking LSP over
//! stdio. The frontend decides which program to run and this side only guards
//! the workspace, the frame size and process lifetime.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio},
    sync::{Arc, Mutex, MutexGuard, Weak},
    thread,
};
use tauri::{AppHandle, Emitter, Manager};

const MAX_FRAME_SIZE: usize = 16 * 1024 * 1024;
const MAX_HEADER_SIZE: usize = 8 * 1024;

/// Bundled servers are Node scripts started by the built-in runtime; anything
/// else has to be on PATH, which is what the status bar reports as missing.
const LANGUAGES: &[&str] = &[
  "python",
  "typescript",
  "javascript",
  "html",
  "css",
  "json",
  "rust",
  "c",
  "cpp",
  "go",
];

struct Server {
  generation: String,
  child: Mutex<Child>,
  stdin: Mutex<ChildStdin>,
}

impl Server {
  fn terminate(&self) {
    let mut child = lock(&self.child);
    let _ = child.kill();
    let _ = child.wait();
  }

  fn running(&self) -> bool {
    matches!(lock(&self.child).try_wait(), Ok(None))
  }

  fn send(&self, bytes: &[u8]) -> Result<(), String> {
    let mut stdin = lock(&self.stdin);
    write!(stdin, "Content-Length: {}\r\n\r\n", bytes.len()).map_err(err)?;
    stdin.write_all(bytes).and_then(|_| stdin.flush()).map_err(err)
  }
}

impl Drop for Server {
  fn drop(&mut self) {
    self.terminate();
  }
}

#[derive(Default)]
struct Registry {
  servers: HashMap<String, Arc<Server>>,
  shutting_down: bool,
}

#[derive(Default)]
pub struct LspState {
  registry: Arc<Mutex<Registry>>,
}

fn err(e: impl std::fmt::Display) -> String {
  e.to_string()
}

/// A poisoned lock only means another thread panicked while holding it; the
/// registry itself has no invariant that a panic can leave half applied.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|e| e.into_inner())
}

fn known_language(lang: &str) -> Result<(), String> {
  if LANGUAGES.contains(&lang) {
    Ok(())
  } else {
    Err("Unknown language for a language server".into())
  }
}

fn valid_generation(generation: &str) -> bool {
  !generation.is_empty()
    && generation.len() <= 64
    && generation.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// A server may only run inside the folder the user opened.
fn workspace_directory(app: &AppHandle, cwd: &str) -> Result<PathBuf, String> {
  let root = super::opened_root(app, "workspace")?;
  let directory = PathBuf::from(cwd).canonicalize().map_err(err)?;
  // The workspace root arrives as the page spelled it, so it can hold a
  // symlinked home, a trailing separator or `..`. The candidate is
  // canonicalized above, so compare like with like or every server started
  // against a project subfolder is refused as "outside the open workspace".
  let root = root.canonicalize().unwrap_or(root);
  if !directory.starts_with(&root) || !directory.is_dir() {
    return Err("Language server folder is outside the open workspace".into());
  }
  Ok(super::process_path(&directory).into_owned())
}

fn find_node() -> PathBuf {
  let exe = if cfg!(windows) { "node.exe" } else { "node" };
  if let Some(found) = search_path(Path::new(exe)) {
    return found;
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

/// Bundled programs are relative to resources/lsp and start under the bundled
/// Node runtime; anything else is an absolute path or a binary on PATH.
fn resolve_program(app: &AppHandle, program: &str) -> Result<PathBuf, String> {
  let program = program.trim();
  if program.is_empty() {
    return Err("No language server program was given".into());
  }
  let given = PathBuf::from(program);
  if given.is_absolute() {
    return Ok(given);
  }
  if program.contains('/') || program.contains('\\') {
    let bundled = app
      .path()
      .resource_dir()
      .map_err(err)?
      .join("resources/lsp")
      .join(&given);
    if bundled.is_file() {
      return Ok(bundled);
    }
    return Err(format!("Language server is missing from the app resources: {program}"));
  }
  // A bare name is a program the user installed and put on PATH. Command
  // spawning does not search PATH for a bare name, so it is resolved here.
  Ok(search_path(&given).unwrap_or(given))
}

/// The first PATH entry that holds an existing file with this name, falling
/// back to the per-user install folders a desktop launch leaves off PATH.
fn search_path(name: &Path) -> Option<PathBuf> {
  let on_path = std::env::var_os("PATH")
    .into_iter()
    .flat_map(|paths| std::env::split_paths(&paths).collect::<Vec<_>>());
  on_path
    .chain(extra_path_dirs())
    .map(|dir| dir.join(name))
    .find(|candidate| candidate.is_file())
}

/// Nearly every server Vekt ships is a Node script, so the bundled runtime is
/// chosen here and Node stays the only dependency a user has to satisfy.
fn build_command(
  app: &AppHandle,
  program: &str,
  args: &[String],
  cwd: PathBuf,
) -> Result<Command, String> {
  let resolved = resolve_program(app, program)?;
  let program = super::display_path(&resolved);
  let program = program.as_str();
  let is_script = program.ends_with(".js") || program.ends_with(".mjs") || program.ends_with(".cjs");
  let mut command = if is_script {
    let mut c = Command::new(find_node());
    c.arg(program);
    c
  } else {
    Command::new(program)
  };
  // stderr is piped, not discarded. A server that refuses to start says so
  // there and nowhere else, so a missing component or a bad argument used to
  // look exactly like a server that starts and then never answers.
  command
    .args(args)
    .current_dir(cwd)
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x08000000);
  }
  Ok(command)
}

fn invalid(message: &str) -> io::Error {
  io::Error::new(io::ErrorKind::InvalidData, message)
}

/// Folders a user's tools land in but that a desktop launch does not put on
/// PATH. The tray and menu launchers start the app with a login-less
/// environment, so a `rust-analyzer` that works in a terminal is invisible
/// here; these are the usual per-user install roots, plus rustup's own.
fn extra_path_dirs() -> Vec<PathBuf> {
  let mut dirs = Vec::new();
  if let Some(home) = std::env::var_os("HOME").map(PathBuf::from).or_else(|| {
    std::env::var_os("USERPROFILE").map(PathBuf::from)
  }) {
    for sub in [".cargo/bin", ".local/bin", ".bun/bin", ".deno/bin"] {
      dirs.push(home.join(sub));
    }
  }
  if let Some(cargo_home) = std::env::var_os("CARGO_HOME").map(PathBuf::from) {
    dirs.push(cargo_home.join("bin"));
  }
  dirs
}

/// Reads one `Content-Length` framed message, or `None` at end of stream.
fn read_frame<R: BufRead>(reader: &mut R) -> io::Result<Option<Value>> {
  let mut length = None;
  let mut header_size = 0;
  loop {
    let room = MAX_HEADER_SIZE - header_size;
    if room == 0 {
      return Err(invalid("Language server header too large"));
    }
    let mut line = Vec::new();
    let read = reader.take(room as u64).read_until(b'\n', &mut line)?;
    if read == 0 {
      return if header_size == 0 {
        Ok(None)
      } else {
        Err(invalid("Language server header ended early"))
      };
    }
    header_size += read;
    if !line.ends_with(b"\n") {
      return Err(invalid("Language server header ended early"));
    }
    if line == b"\r\n" || line == b"\n" {
      break;
    }
    let text = std::str::from_utf8(&line).map_err(|_| invalid("Bad language server header"))?;
    let (key, value) = text
      .split_once(':')
      .ok_or_else(|| invalid("Bad language server header"))?;
    if key.eq_ignore_ascii_case("Content-Length") {
      let size = value
        .trim()
        .parse::<usize>()
        .map_err(|_| invalid("Bad Content-Length"))?;
      if size == 0 || size > MAX_FRAME_SIZE {
        return Err(invalid("Language server frame is too large"));
      }
      length = Some(size);
    }
  }
  let size = length.ok_or_else(|| invalid("Missing Content-Length"))?;
  let mut bytes = vec![0; size];
  reader.read_exact(&mut bytes)?;
  let message = serde_json::from_slice::<Value>(&bytes).map_err(|_| invalid("Bad server JSON"))?;
  if !message.is_object() {
    return Err(invalid("Not a JSON-RPC message"));
  }
  Ok(Some(message))
}

fn spawn(
  mut command: Command,
  generation: &str,
) -> Result<(Arc<Server>, ChildStdout, Option<ChildStderr>), String> {
  let mut child = command.spawn().map_err(|e| {
    if e.kind() == io::ErrorKind::NotFound {
      "Language server not found".to_string()
    } else {
      format!("Cannot start language server: {e}")
    }
  })?;
  let (stdin, stdout, stderr) = match (child.stdin.take(), child.stdout.take(), child.stderr.take()) {
    (Some(s), Some(o), stderr) => (s, o, stderr),
    _ => {
      let _ = child.kill();
      let _ = child.wait();
      return Err("Cannot open language server pipes".into());
    }
  };
  Ok((
    Arc::new(Server {
      generation: generation.to_string(),
      child: Mutex::new(child),
      stdin: Mutex::new(stdin),
    }),
    stdout,
    stderr,
  ))
}

/// Removes the server only when the generation matches, so a dying old process
/// can never take its replacement out of the registry.
fn remove_if_current(registry: &Mutex<Registry>, lang: &str, generation: &str) -> Option<Arc<Server>> {
  let mut registry = lock(registry);
  // `is_none_or` fires when no server is registered, which made every call
  // "stale" for a language that had already been removed: the reader loop of a
  // dead generation could then drop a live replacement out of the registry.
  let stale = registry
    .servers
    .get(lang)
    .is_some_and(|server| server.generation == generation);
  if stale {
    registry.servers.remove(lang)
  } else {
    None
  }
}

fn reader_loop(
  app: AppHandle,
  registry: Weak<Mutex<Registry>>,
  lang: String,
  generation: String,
  stdout: ChildStdout,
) {
  let mut reader = BufReader::new(stdout);
  let reason = loop {
    match read_frame(&mut reader) {
      Ok(Some(message)) => {
        if app
          .emit(
            "vekt-lsp",
            json!({"lang": lang, "generation": generation, "message": message}),
          )
          .is_err()
        {
          break "Language server events stopped".to_string();
        }
      }
      Ok(None) => break "Language server exited".to_string(),
      Err(error) => break format!("Language server protocol error: {error}"),
    }
  };
  if let Some(registry) = registry.upgrade() {
    if let Some(server) = remove_if_current(&registry, &lang, &generation) {
      server.terminate();
    }
  }
  let _ = app.emit(
    "vekt-lsp-exit",
    json!({"lang": lang, "generation": generation, "reason": reason}),
  );
}

fn stop_all(registry: &Mutex<Registry>, shutdown: bool) {
  let servers = {
    let mut registry = lock(registry);
    if shutdown {
      registry.shutting_down = true;
    }
    std::mem::take(&mut registry.servers)
  };
  for server in servers.into_values() {
    server.terminate();
  }
}

#[tauri::command]
pub async fn lsp_start(
  app: AppHandle,
  generation: String,
  lang: String,
  program: String,
  args: Vec<String>,
  cwd: String,
) -> Result<(), String> {
  known_language(&lang)?;
  if !valid_generation(&generation) {
    return Err("Invalid language server generation".into());
  }
  let directory = workspace_directory(&app, &cwd)?;
  let command = build_command(&app, &program, &args, directory)?;
  let registry = app.state::<LspState>().registry.clone();
  let mut state = lock(&registry);
  if state.shutting_down {
    return Err("Language servers are shutting down".into());
  }
  if let Some(existing) = state.servers.get(&lang) {
    if existing.running() && existing.generation == generation {
      return Ok(());
    }
  }
  // A replaced server has to be killed, not just forgotten. Its reader thread
  // holds another reference, so dropping it from the map left the process
  // running: a stray rust-analyzer keeps the cargo lock and the next one waits
  // forever, which looks like a server that starts and then never answers.
  if let Some(previous) = state.servers.remove(&lang) {
    previous.terminate();
  }
  let (server, stdout, stderr) = spawn(command, &generation)?;
  state.servers.insert(lang.clone(), server);
  // The server's own complaints reach the page instead of a null sink, so a
  // missing rust-analyzer component or a rejected argument shows up as a
  // reason in the status bar rather than as a server that never answers.
  if let Some(mut stderr) = stderr {
    let complain = app.clone();
    let complain_lang = lang.clone();
    let complain_generation = generation.clone();
    let _ = thread::Builder::new()
      .name(format!("lsp-{lang}-stderr"))
      .spawn(move || {
        let mut line = String::new();
        let mut reader = BufReader::new(&mut stderr);
        while let Ok(read) = reader.read_line(&mut line) {
          if read == 0 {
            break;
          }
          let text = line.trim();
          if !text.is_empty() {
            let _ = complain.emit(
              "vekt-lsp-exit",
              json!({
                "lang": complain_lang,
                "generation": complain_generation,
                "reason": text.chars().take(200).collect::<String>()
              }),
            );
          }
          line.clear();
        }
      });
  }
  let weak = Arc::downgrade(&registry);
  let spawned = thread::Builder::new()
    .name(format!("lsp-{lang}"))
    .spawn(move || reader_loop(app, weak, lang, generation, stdout));
  if let Err(error) = spawned {
    stop_all(&registry, false);
    return Err(format!("Cannot start language server reader: {error}"));
  }
  Ok(())
}

#[tauri::command]
pub async fn lsp_send(
  app: AppHandle,
  lang: String,
  generation: String,
  message: Value,
) -> Result<(), String> {
  known_language(&lang)?;
  let bytes = serde_json::to_vec(&message).map_err(err)?;
  if bytes.len() > MAX_FRAME_SIZE {
    return Err("Language server message too large".into());
  }
  let registry = app.state::<LspState>().registry.clone();
  let server = {
    let registry = lock(&registry);
    registry
      .servers
      .get(&lang)
      .filter(|s| s.generation == generation)
      .cloned()
      .ok_or("Language server is not running")?
  };
  // The write happens outside the registry lock so a slow server cannot block
  // another language from starting.
  server.send(&bytes)
}

#[tauri::command]
pub async fn lsp_stop(app: AppHandle, lang: String, generation: String) -> Result<(), String> {
  known_language(&lang)?;
  if let Some(server) = remove_if_current(&app.state::<LspState>().registry, &lang, &generation) {
    server.terminate();
  }
  Ok(())
}

/// Called from the app exit hook as well as from the page, so no child outlives Vekt.
pub fn stop_all_servers(state: &LspState) {
  stop_all(&state.registry, true);
}

#[tauri::command]
pub async fn lsp_stop_all(app: AppHandle) -> Result<(), String> {
  stop_all(&app.state::<LspState>().registry, false);
  Ok(())
}

#[tauri::command]
pub async fn lsp_running(app: AppHandle) -> Vec<String> {
  let registry = app.state::<LspState>().registry.clone();
  let registry = lock(&registry);
  let mut languages: Vec<String> = registry
    .servers
    .iter()
    .filter(|(_, s)| s.running())
    .map(|(lang, _)| lang.clone())
    .collect();
  languages.sort();
  languages
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::Cursor;

  fn frame(message: &str) -> Vec<u8> {
    format!("Content-Length: {}\r\n\r\n{}", message.len(), message).into_bytes()
  }

  #[test]
  fn frames_are_split_on_content_length() {
    let mut stream = Cursor::new(frame(r#"{"id":1}"#));
    let first = read_frame(&mut stream).unwrap().unwrap();
    assert_eq!(first["id"], 1);
    assert!(read_frame(&mut stream).unwrap().is_none());
  }

  /// A reader loop that ends reports its own generation. If no server is
  /// registered for the language any more, that is not the same as "the
  /// registered server is mine": treating a missing entry as a match let a dead
  /// generation remove its live replacement and stop every later frame.
  #[test]
  fn a_finished_generation_cannot_remove_another_servers_entry() {
    let mut command = Command::new("sleep");
    command.arg("30").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let (live, _out, _err) = spawn(command, "live").expect("sleep should start");
    let registry = Mutex::new(Registry::default());
    // What the reader loop of a *different*, finished generation now asks for.
    // It must leave the live entry alone, not take it away.
    registry
      .lock()
      .unwrap()
      .servers
      .insert("rust".to_string(), live);
    let taken = remove_if_current(&registry, "rust", "finished");
    assert!(
      taken.is_none(),
      "a finished generation took the live server out of the registry"
    );
    assert_eq!(registry.lock().unwrap().servers.len(), 1, "the live server must still be registered");
  }

  #[test]
  fn a_truncated_frame_is_an_error_not_a_hang() {
    let mut stream = Cursor::new(b"Content-Length: 20\r\n\r\n{}".to_vec());
    assert!(read_frame(&mut stream).is_err());
  }

  // A replaced server must be killed, not merely forgotten. Its reader thread
  // holds a reference of its own, so a stale process outlives the restart and
  // keeps the cargo lock; the replacement then never answers.
  #[test]
  fn replacing_a_server_kills_the_one_it_replaces() {
    let mut command = Command::new("sleep");
    command.arg("30").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let (server, _stdout, _stderr) = spawn(command, "lsp-rust-1").expect("sleep should start");
    let child = server.child.lock().unwrap();
    let pid = child.id();
    drop(child);

    let registry = Mutex::new(Registry::default());
    registry
      .lock()
      .unwrap()
      .servers
      .insert("rust".to_string(), server);

    // The replacement path taken by lsp_start for a new generation.
    let replaced = registry.lock().unwrap().servers.remove("rust");
    let replaced = replaced.expect("the old server is in the map");
    replaced.terminate();
    assert!(!replaced.running(), "the old server must be dead after replacement");
    assert!(pid > 0);
  }

  #[test]
  fn a_bare_program_name_is_found_on_path() {
    // `sh` is on PATH in every environment these tests run in.
    let found = search_path(Path::new("sh")).expect("sh should resolve on PATH");
    assert!(found.is_absolute());
    assert!(search_path(Path::new("definitely-not-a-real-program-xyz")).is_none());
  }

  // A desktop launch starts the app with a login-less environment, so PATH does
  // not carry the per-user tool folders. rust-analyzer lives in ~/.cargo/bin,
  // and without this fallback it is reported missing even though a terminal
  // finds it.
  #[test]
  fn user_tool_folders_are_searched_when_path_is_bare() {
    let dirs = extra_path_dirs();
    let joined: Vec<String> = dirs.iter().map(|d| d.to_string_lossy().to_string()).collect();
    assert!(
      joined.iter().any(|d| d.ends_with(".cargo/bin")),
      "the rustup bin folder must be searchable: {joined:?}"
    );
    assert!(joined.iter().any(|d| d.ends_with(".local/bin")));
  }

  #[test]
  fn generations_and_languages_are_narrow() {
    assert!(valid_generation("lsp-rust-1699"));
    assert!(!valid_generation(""));
    assert!(!valid_generation("lsp rust"));
    assert!(known_language("typescript").is_ok());
    assert!(known_language("markdown").is_err());
  }
}
