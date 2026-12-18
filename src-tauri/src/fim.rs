//! Local completion owns one server, one generation and one optional installer.
//! Only the installer contacts remote hosts. The IPC boundary accepts catalog ids.
use reqwest::{redirect::Policy, Client};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{self, Read},
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{io::AsyncWriteExt, sync::oneshot, time::sleep};
use uuid::Uuid;

type Outcome<T> = Result<T, String>;
const IDLE: Duration = Duration::from_secs(600);
const CANCELLED: &str = "Download cancelled";
const BINARY: &str = if cfg!(windows) {
    "llama-server.exe"
} else {
    "llama-server"
};
const STOP: [&str; 7] = [
    "<|endoftext|>",
    "<|file_separator|>",
    "<|fim_pad|>",
    "<|fim_prefix|>",
    "<|fim_suffix|>",
    "<|fim_middle|>",
    "<|file_sep|>",
];

#[derive(Clone, Copy)]
struct Asset {
    id: &'static str,
    url: &'static str,
    bytes: u64,
    sha: &'static str,
}

// Hugging Face LFS object ids are SHA-256 hashes of the resolved files.
// Both repositories quantize the Base checkpoint, without a chat template.
const MODELS: [Asset; 2] = [
    Asset {
        id: "qwen2.5-coder-1.5b",
        url: "https://huggingface.co/QuantFactory/Qwen2.5-Coder-1.5B-GGUF/resolve/main/Qwen2.5-Coder-1.5B.Q4_K_M.gguf",
        bytes: 986048352,
        sha: "a9ccb6be802412e61e1acbee6287a23b11e56e94718560f910075c64b6194910",
    },
    Asset {
        id: "qwen2.5-coder-3b",
        url: "https://huggingface.co/bartowski/Qwen2.5-Coder-3B-GGUF/resolve/main/Qwen2.5-Coder-3B-Q4_K_M.gguf",
        bytes: 1929903200,
        sha: "bf2cee2051affae926e9a9ef4a62ebd197aec86639b075634faf973fcfd8a10c",
    },
];
const LINUX: Asset = Asset {
    id: "runtime",
    url: "https://github.com/ggml-org/llama.cpp/releases/download/b11429/llama-b11429-bin-ubuntu-x64.tar.gz",
    bytes: 17693462,
    sha: "f6d25dde8f51133143d1453da4fd5f73b145127177612a283bf7995957af3392",
};
const WINDOWS: Asset = Asset {
    id: "runtime",
    url: "https://github.com/ggml-org/llama.cpp/releases/download/b11429/llama-b11429-bin-win-cpu-x64.zip",
    bytes: 19398918,
    sha: "1283323272b04cd07905816a597a0da810918102de958f4ff6f7bbaa70ed2efe",
};

fn catalog(id: &str) -> Outcome<Asset> {
    MODELS
        .iter()
        .copied()
        .find(|m| m.id == id)
        .ok_or_else(|| "Unknown completion model".into())
}
fn runtime() -> Outcome<Asset> {
    match (env::consts::OS, env::consts::ARCH) {
        ("linux", "x86_64") => Ok(LINUX),
        ("windows", "x86_64") => Ok(WINDOWS),
        _ => Err("Install llama-server on PATH for this architecture.".into()),
    }
}
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn home(app: &AppHandle) -> Outcome<PathBuf> {
    Ok(app.path().app_data_dir().map_err(error)?.join("fim"))
}
fn weights(dir: &Path, m: Asset) -> PathBuf {
    dir.join(format!("{}-q4_k_m.gguf", m.id))
}
fn installed(dir: &Path, m: Asset) -> bool {
    weights(dir, m)
        .symlink_metadata()
        .is_ok_and(|f| f.is_file() && f.len() == m.bytes)
}
fn executable(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|f| f.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        true
    }
}
fn find_server(dir: &Path) -> Option<PathBuf> {
    let path = env::var_os("PATH").unwrap_or_default();
    std::iter::once(dir.join("bin"))
        .chain(env::split_paths(&path))
        .filter(|p| p.is_absolute())
        .map(|p| p.join(BINARY))
        .find(|p| executable(p))
}

struct Server {
    child: Child,
    model: &'static str,
    address: String,
    key: String,
    client: Client,
    ready: bool,
    touched: Instant,
}
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
#[derive(Default)]
struct Inner {
    server: Option<Server>,
    request: Option<(u64, oneshot::Sender<()>)>,
    download: Option<(&'static str, Option<oneshot::Sender<()>>)>,
    closed: bool,
}
impl Inner {
    fn stop(&mut self) {
        self.request.take();
        self.server.take();
    }
    fn reap(&mut self) {
        if self.server.as_mut().is_some_and(|s| {
            s.child.try_wait().ok().flatten().is_some() || s.touched.elapsed() >= IDLE
        }) {
            self.stop();
        }
    }
}
#[derive(Default, Clone)]
pub struct FimState(Arc<Mutex<Inner>>);
impl FimState {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}
pub fn shutdown(state: &FimState) {
    let mut inner = state.lock();
    inner.closed = true;
    if let Some((_, Some(tx))) = inner.download.take() {
        let _ = tx.send(());
    }
    inner.stop();
}
#[tauri::command]
pub fn fim_status(app: AppHandle, state: State<'_, FimState>) -> Outcome<Value> {
    let dir = home(&app)?;
    let binary = find_server(&dir);
    let managed = binary
        .as_ref()
        .is_some_and(|p| *p == dir.join("bin").join(BINARY));
    let mut inner = state.lock();
    inner.reap();
    let server = inner.server.as_ref();
    Ok(json!({
        "runtime":binary.as_deref().map(super::paths::display_path), "managed":managed,
        "runtimeBytes":runtime().map(|r| r.bytes).unwrap_or(0),
        "models":MODELS.map(|m| json!({"id":m.id, "bytes":m.bytes,"installed":installed(&dir,m)})),
        "download":inner.download.as_ref().map(|d| d.0),
        "ready":server.filter(|s| s.ready).map(|s| s.model),
        "starting":server.filter(|s| !s.ready).map(|s| s.model)
    }))
}

#[derive(Clone, Serialize)]
struct Progress {
    id: &'static str,
    received: u64,
    total: u64,
    phase: &'static str,
}
fn verify(asset: Asset, size: u64, digest: Sha256) -> Outcome<()> {
    if size != asset.bytes || hex::encode(digest.finalize()) != asset.sha {
        return Err("File size or SHA-256 mismatch. The download was discarded.".into());
    }
    Ok(())
}
fn download_error(err: reqwest::Error) -> String {
    if err.is_timeout() {
        "Download timed out. Check your connection and retry.".into()
    } else if err.is_connect() {
        "Could not connect securely. Check your network, proxy and trusted certificates.".into()
    } else {
        format!("Download failed: {}", err.without_url())
    }
}
async fn fetch(asset: Asset, path: &Path, progress: &impl Fn(u64, &'static str)) -> Outcome<()> {
    let client = Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .user_agent("Vekt/0.3.1")
        .build()
        .map_err(error)?;
    let mut response = client
        .get(asset.url)
        .send()
        .await
        .map_err(download_error)?
        .error_for_status()
        .map_err(download_error)?;
    if response
        .content_length()
        .is_some_and(|size| size != asset.bytes)
    {
        return Err("Unexpected download size. Check your connection and retry.".into());
    }
    let mut file = tokio::io::BufWriter::with_capacity(
        256 * 1024,
        tokio::fs::File::create(path).await.map_err(error)?,
    );
    let mut digest = Sha256::new();
    let mut count = 0;
    let mut last = Instant::now();
    while let Some(bytes) = response.chunk().await.map_err(download_error)? {
        count += bytes.len() as u64;
        if count > asset.bytes {
            return Err("Download exceeds expected size.".into());
        }
        digest.update(&bytes);
        file.write_all(&bytes).await.map_err(error)?;
        if last.elapsed() >= Duration::from_millis(100) {
            progress(count, "downloading");
            last = Instant::now();
        }
    }
    file.flush().await.map_err(error)?;
    file.get_ref().sync_all().await.map_err(error)?;
    progress(count, "verifying");
    verify(asset, count, digest)
}

// Extract only flat server dependencies from the pinned archives. Never create
// archive-provided symlinks. Linux SONAME aliases are local hard links.
fn unpack(file: &Path, out: &Path, windows: bool) -> io::Result<()> {
    let file = fs::File::open(file)?;
    fs::create_dir(out)?;
    let copy = |name: &str, data: &mut dyn Read| -> io::Result<()> {
        if !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        {
            return Err(io::Error::other("Invalid runtime file name"));
        }
        let mut dest = fs::File::create_new(out.join(name))?;
        io::copy(data, &mut dest)?;
        Ok(())
    };
    if windows {
        let mut zip = zip::ZipArchive::new(file)?;
        for i in 0..zip.len() {
            let mut item = zip.by_index(i)?;
            let Some(path) = item.enclosed_name() else {
                continue;
            };
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if item.is_file()
                && (name == "llama-server.exe"
                    || name.ends_with(".dll")
                    || name.starts_with("LICENSE"))
            {
                copy(name, &mut item)?;
            }
        }
    } else {
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(file));
        for entry in archive.entries()? {
            let mut entry = entry?;
            if !entry.header().entry_type().is_file() {
                continue;
            }
            let path = entry.path()?.into_owned();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name == "llama-server"
                || name.starts_with("LICENSE")
                || (name.starts_with("lib") && name.contains(".so"))
            {
                copy(name, &mut entry)?;
                if let Some((stem, _)) = name.split_once(".so.0.") {
                    for suffix in [".so.0", ".so"] {
                        fs::hard_link(out.join(name), out.join(format!("{stem}{suffix}")))?;
                    }
                }
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(out.join("llama-server"), fs::Permissions::from_mode(0o755))?;
        }
    }
    if !out
        .join(if windows {
            "llama-server.exe"
        } else {
            "llama-server"
        })
        .is_file()
    {
        return Err(io::Error::other(
            "The archive has no llama-server executable",
        ));
    }
    Ok(())
}
async fn install(app: AppHandle, state: &FimState, asset: Asset) -> Outcome<()> {
    let dir = home(&app)?;
    let (tx, mut cancel) = oneshot::channel();
    {
        let mut inner = state.lock();
        if inner.closed || inner.download.is_some() {
            return Err("Another install is in progress.".into());
        }
        if (asset.id == "runtime" && executable(&dir.join("bin").join(BINARY)))
            || installed(&dir, asset)
        {
            return Ok(());
        }
        inner.download = Some((asset.id, Some(tx)));
    }
    let progress = |received, phase| {
        let _ = app.emit(
            "fim-progress",
            Progress {
                id: asset.id,
                received,
                total: asset.bytes,
                phase,
            },
        );
    };
    let result = async {
        fs::create_dir_all(&dir).map_err(error)?;
        let stage = tempfile::Builder::new()
            .prefix(".install-")
            .tempdir_in(&dir)
            .map_err(error)?;
        let path = stage.path().join("download");
        progress(0, "downloading");
        tokio::select! {
            biased;
            _ = &mut cancel => return Err(CANCELLED.into()),
            result = fetch(asset,&path,&progress) => result?,
        }
        if asset.id == "runtime" {
            progress(asset.bytes, "installing");
            let bin = stage.path().join("bin");
            let output = bin.clone();
            tokio::task::spawn_blocking(move || unpack(&path, &output, cfg!(windows)))
                .await
                .map_err(error)?
                .map_err(error)?;
            if cancel.try_recv().is_ok() {
                return Err(CANCELLED.into());
            }
            let target = dir.join("bin");
            if target.is_dir() {
                fs::remove_dir(&target).map_err(|_| {
                    "The FIM bin directory is not empty. Check its contents before installing."
                        .to_string()
                })?;
            }
            fs::rename(bin, target).map_err(error)?;
        } else {
            if cancel.try_recv().is_ok() {
                return Err(CANCELLED.into());
            }
            let target = weights(&dir, asset);
            if target.exists() {
                fs::remove_file(&target).map_err(error)?;
            }
            fs::rename(path, target).map_err(error)?;
        }
        Ok(())
    }
    .await;
    state.lock().download.take();
    result
}
#[tauri::command]
pub async fn fim_download_runtime(app: AppHandle, state: State<'_, FimState>) -> Outcome<()> {
    install(app, &state, runtime()?).await
}
#[tauri::command]
pub async fn fim_download_model(
    app: AppHandle,
    state: State<'_, FimState>,
    model: String,
) -> Outcome<()> {
    install(app, &state, catalog(&model)?).await
}
#[tauri::command]
pub fn fim_cancel_download(state: State<'_, FimState>) {
    let mut inner = state.lock();
    if let Some((_, tx)) = inner.download.as_mut() {
        if let Some(tx) = tx.take() {
            let _ = tx.send(());
        }
    }
}
#[tauri::command]
pub fn fim_delete_model(app: AppHandle, state: State<'_, FimState>, model: String) -> Outcome<()> {
    let m = catalog(&model)?;
    let mut inner = state.lock();
    if inner.download.is_some() {
        return Err("Finish or cancel the download first.".into());
    }
    if inner.server.as_ref().is_some_and(|s| s.model == m.id) {
        inner.stop();
    }
    let path = weights(&home(&app)?, m);
    if path.exists() {
        fs::remove_file(path).map_err(error)?;
    }
    Ok(())
}

fn free_port() -> io::Result<u16> {
    Ok(TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?
        .local_addr()?
        .port())
}
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Backend {
    Auto,
    LegacyGpu,
    Cpu,
}

impl Backend {
    fn fallback(self, timed_out: bool) -> Option<Self> {
        match self {
            Self::Auto if !timed_out => Some(Self::LegacyGpu),
            Self::Auto | Self::LegacyGpu => Some(Self::Cpu),
            Self::Cpu => None,
        }
    }
}

fn server_command(
    binary: &Path,
    file: &Path,
    port: u16,
    key: &str,
    alias: &str,
    backend: Backend,
) -> Outcome<Command> {
    if port == 0 || !file.is_absolute() || !binary.is_absolute() || key.is_empty() {
        return Err("Invalid local completion server configuration".into());
    }
    let threads = std::thread::available_parallelism()
        .map_or(2, usize::from)
        .div_ceil(2)
        .clamp(1, 8);
    let mut cmd = Command::new(binary);
    // Inherited LLAMA_ARG_* options can enable extra services or override binding.
    for (name, _) in env::vars_os() {
        if name
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("LLAMA_")
        {
            cmd.env_remove(name);
        }
    }
    cmd.current_dir(binary.parent().ok_or("Invalid llama-server path")?)
        .env("LLAMA_API_KEY", key)
        .arg("--model")
        .arg(file)
        .args([
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "--alias",
            alias,
            "--ctx-size",
            "2048",
            "--cache-reuse",
            "64",
            "--threads",
            &threads.to_string(),
            "--parallel",
            "1",
            "--no-webui",
            "--offline",
            "--log-disable",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Older builds accept numeric counts only and a boolean flash flag.
    cmd.args(match backend {
        Backend::Auto => &["-ngl", "auto", "--flash-attn", "auto"][..],
        Backend::LegacyGpu => &["-ngl", "99"],
        Backend::Cpu => &["-ngl", "0"],
    });
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    Ok(cmd)
}

async fn start(dir: &Path, state: &FimState, m: Asset) -> Outcome<()> {
    let binary = find_server(dir).ok_or("Install llama-server first.")?;
    if !installed(dir, m) {
        return Err("Install the selected model first.".into());
    }
    let mut backend = Backend::Auto;
    let port = free_port().map_err(error)?;
    let address = format!("http://127.0.0.1:{port}");
    let key = Uuid::new_v4().simple().to_string();
    let alias = Uuid::new_v4().simple().to_string();
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(error)?;
    let launch = |backend| {
        server_command(&binary, &weights(dir, m), port, &key, &alias, backend)?
            .spawn()
            .map_err(|e| format!("Cannot launch llama-server: {e}"))
    };
    {
        let mut inner = state.lock();
        inner.reap();
        if inner.closed {
            return Err("Vekt is closing".into());
        }
        if inner
            .server
            .as_ref()
            .is_some_and(|s| s.model == m.id && s.ready)
        {
            return Ok(());
        }
        inner.stop();
        let child = launch(backend)?;
        inner.server = Some(Server {
            child,
            model: m.id,
            address: address.clone(),
            key: key.clone(),
            client: client.clone(),
            ready: false,
            touched: Instant::now(),
        });
    }
    // A port reservation ends before exec. Verify our random alias before sending source.
    let mut begin = Instant::now();
    loop {
        sleep(Duration::from_millis(120)).await;
        {
            let mut inner = state.lock();
            let Some(s) = inner.server.as_mut().filter(|s| s.key == key) else {
                return Err("Start cancelled".into());
            };
            let exited = s.child.try_wait().map_err(error)?;
            let timed_out = begin.elapsed() > Duration::from_secs(60);
            if exited.is_some() || timed_out {
                // Retry only while this startup still owns the slot. A stop
                // or model switch removes the key and cannot respawn a child.
                let Some(next) = backend.fallback(timed_out) else {
                    inner.stop();
                    return Err(match exited {
                        Some(code) => format!("llama-server exited ({code}). Check runtime compatibility, model and available memory."),
                        None => "llama-server did not become ready on CPU.".into(),
                    });
                };
                if exited.is_none() {
                    let _ = s.child.kill();
                    let _ = s.child.wait();
                }
                backend = next;
                s.child = match launch(backend) {
                    Ok(child) => child,
                    Err(message) => {
                        inner.stop();
                        return Err(message);
                    }
                };
                begin = Instant::now();
                continue;
            }
        }
        let Ok(res) = client
            .get(format!("{address}/v1/models"))
            .bearer_auth(&key)
            .timeout(Duration::from_secs(2))
            .send()
            .await
        else {
            continue;
        };
        if !res.status().is_success() {
            continue;
        }
        let Ok(models) = res.json::<Value>().await else {
            continue;
        };
        if models["data"][0]["id"].as_str() != Some(&alias) {
            continue;
        }
        {
            let mut inner = state.lock();
            let Some(s) = inner.server.as_mut().filter(|s| s.key == key) else {
                return Err("Start cancelled".into());
            };
            s.ready = true;
            s.touched = Instant::now();
        }
        let weak = Arc::downgrade(&state.0);
        tokio::spawn(async move {
            loop {
                sleep(Duration::from_secs(5)).await;
                let Some(state) = weak.upgrade().map(FimState) else {
                    break;
                };
                let mut inner = state.lock();
                if !inner.server.as_ref().is_some_and(|s| s.key == key) {
                    break;
                }
                inner.reap();
            }
        });
        return Ok(());
    }
}
#[tauri::command]
pub async fn fim_start(app: AppHandle, state: State<'_, FimState>, model: String) -> Outcome<()> {
    start(&home(&app)?, &state, catalog(&model)?).await
}
#[tauri::command]
pub fn fim_stop(state: State<'_, FimState>) {
    state.lock().stop();
}
#[tauri::command]
pub fn fim_cancel_completion(state: State<'_, FimState>, request_id: u64) {
    let mut inner = state.lock();
    if inner
        .request
        .as_ref()
        .is_some_and(|(id, _)| *id == request_id)
    {
        inner.request.take();
    }
}

fn payload(prompt: &str, terminal: bool) -> Outcome<Value> {
    if prompt.len() > 1950
        || !prompt.starts_with(STOP[3])
        || !prompt.ends_with(STOP[5])
        || !prompt.contains(STOP[4])
        || prompt.matches("<|").count() != 3
    {
        return Err("Invalid FIM context".into());
    }
    let mut stop = STOP.to_vec();
    stop.extend(["\n", "\r"]);
    Ok(
        json!({"prompt":prompt,"temperature":0.0,"n_predict":if terminal {32} else {48},
        "id_slot":0,"cache_prompt":true,"stream":true,"stop":stop}),
    )
}
fn sanitize(text: &str, terminal: bool) -> String {
    let clean = text
        .split("<|")
        .next()
        .unwrap_or("")
        .trim_end_matches(['\r', '\n']);
    if terminal {
        let line = clean.split(['\r', '\n']).next().unwrap_or("");
        if line
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{2028}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        {
            return String::new();
        }
        line.to_owned()
    } else {
        clean
            .chars()
            .filter(|c| !c.is_control() || matches!(c, '\n' | '\r' | '\t'))
            .collect()
    }
}

// Read SSE frames across arbitrary HTTP chunks. Slow CPUs can return a useful
// first fragment without waiting for a full generation.
async fn generate(builder: reqwest::RequestBuilder, terminal: bool) -> Outcome<String> {
    let mut response = builder
        .send()
        .await
        .map_err(error)?
        .error_for_status()
        .map_err(error)?;
    let mut pending = Vec::new();
    let mut output = String::new();
    let mut first = None;
    while let Some(bytes) = response.chunk().await.map_err(error)? {
        pending.extend_from_slice(&bytes);
        if pending.len() > 1024 * 1024 {
            return Err("Unexpected llama-server response".into());
        }
        while let Some(end) = pending.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = pending.drain(..=end).collect();
            let Some(data) = line.strip_prefix(b"data:") else {
                continue;
            };
            if data.starts_with(b" [DONE]") {
                return Ok(sanitize(&output, terminal));
            }
            let event: Value = serde_json::from_slice(data).map_err(error)?;
            if event.get("error").is_some() {
                return Err("llama-server rejected the completion.".into());
            }
            output.push_str(event["content"].as_str().unwrap_or(""));
            if event["stop"] == true {
                return Ok(sanitize(&output, terminal));
            }
            if !output.trim().is_empty() {
                let elapsed = first.get_or_insert_with(Instant::now).elapsed();
                if output.contains('\n') && !output.starts_with('\n')
                    || (elapsed > Duration::from_millis(170)
                        && output.trim().len() >= 3
                        && !output.ends_with('<'))
                {
                    return Ok(sanitize(&output, terminal));
                }
            }
        }
    }
    Err("llama-server closed the completion stream.".into())
}
async fn complete(
    state: &FimState,
    model: &str,
    request_id: u64,
    prompt: &str,
    terminal: bool,
) -> Outcome<String> {
    let body = payload(prompt, terminal)?;
    let (tx, rx) = oneshot::channel::<()>();
    let builder = {
        let mut inner = state.lock();
        let s = inner
            .server
            .as_mut()
            .filter(|s| s.ready && s.model == model)
            .ok_or("Completion server is idle.")?;
        s.touched = Instant::now();
        let builder = s
            .client
            .post(format!("{}/completion", s.address))
            .bearer_auth(&s.key)
            .json(&body);
        // Dropping the previous sender wakes its select and drops the HTTP body.
        inner.request = Some((request_id, tx));
        builder
    };
    let result = tokio::select! {
        biased;
        _=rx=>Ok(String::new()),
        result=generate(builder,terminal)=>result,
    };
    let mut inner = state.lock();
    if !inner
        .request
        .as_ref()
        .is_some_and(|(id, _)| *id == request_id)
    {
        return Ok(String::new());
    }
    inner.request.take();
    result
}
#[tauri::command]
pub async fn fim_complete(
    state: State<'_, FimState>,
    model: String,
    request_id: u64,
    prompt: String,
    terminal: bool,
) -> Outcome<String> {
    complete(&state, &model, request_id, &prompt, terminal).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_is_pinned_to_base_q4_k_m() {
        assert_eq!(MODELS[0].id, "qwen2.5-coder-1.5b");
        assert_eq!(MODELS[1].id, "qwen2.5-coder-3b");
        assert_eq!(MODELS.map(|m| m.bytes), [986048352, 1929903200]);
        for m in MODELS {
            assert!(m.url.starts_with("https://huggingface.co/"));
            assert!(m.url.ends_with("Q4_K_M.gguf"));
            assert!(!m.url.to_lowercase().contains("instruct"));
            assert_eq!(catalog(m.id).unwrap().sha, m.sha);
        }
        for item in [MODELS[0], MODELS[1], LINUX, WINDOWS] {
            assert_eq!(hex::decode(item.sha).unwrap().len(), 32);
        }
        assert!(catalog("../../weights").is_err());
    }
    #[test]
    fn size_and_digest_are_both_mandatory() {
        let asset = Asset {
            bytes: 3,
            sha: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            ..LINUX
        };
        let digest = Sha256::new_with_prefix(b"abc");
        assert!(verify(asset, 3, digest.clone()).is_ok());
        assert!(verify(asset, 2, digest).is_err());
        assert!(verify(asset, 3, Sha256::new_with_prefix(b"xyz")).is_err());
    }
    #[test]
    fn native_payload_has_fim_stop_tokens_and_slot_cache() {
        let text = "<|fim_prefix|>git sta<|fim_suffix|>\n<|fim_middle|>";
        for terminal in [true, false] {
            let p = payload(text, terminal).unwrap();
            assert_eq!(p["prompt"], text);
            assert_eq!(p["cache_prompt"], true);
            assert_eq!(p["stream"], true);
            assert_eq!(p["temperature"], 0.0);
            assert_eq!(p["id_slot"], 0);
            assert!(p["stop"].as_array().unwrap().contains(&json!("\n")));
            assert_eq!(p["n_predict"], if terminal { 32 } else { 48 });
            for stop in STOP {
                assert!(p["stop"].as_array().unwrap().contains(&json!(stop)));
            }
        }
        assert!(payload("text", false).is_err());
        assert!(payload(&text.repeat(200), true).is_err());
    }
    #[test]
    fn shell_suffix_never_submits_or_writes_control_sequences() {
        assert_eq!(sanitize("tus\r\nrm", true), "tus");
        assert_eq!(sanitize("foo\x1b[A", true), "");
        assert_eq!(sanitize("\tinsert", true), "");
        assert_eq!(sanitize("  a\n  b<|fim_pad|>junk", false), "  a\n  b");
        assert_eq!(sanitize(" x<|endoftext|>", true), " x");
    }
    #[test]
    fn ephemeral_port_and_process_configuration() {
        let dir = tempfile::tempdir().unwrap();
        let binary = dir.path().join(BINARY);
        let model = weights(dir.path(), MODELS[0]);
        let port = free_port().unwrap();
        assert_ne!(port, 0);
        let cmd = server_command(&binary, &model, port, "test", "alias", Backend::Auto).unwrap();
        let args: Vec<_> = cmd
            .get_args()
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        let flag = |name: &str| args[args.iter().position(|v| v == name).unwrap() + 1].clone();
        assert_eq!(flag("--host"), "127.0.0.1");
        assert_eq!(flag("--port"), port.to_string());
        assert_eq!(flag("--ctx-size"), "2048");
        assert_eq!(flag("--cache-reuse"), "64");
        assert_eq!(flag("--parallel"), "1");
        assert_eq!(flag("-ngl"), "auto");
        assert_eq!(flag("--flash-attn"), "auto");
        assert_eq!(Backend::Auto.fallback(true), Some(Backend::Cpu));
        assert_eq!(Backend::Auto.fallback(false), Some(Backend::LegacyGpu));
        assert_eq!(Backend::LegacyGpu.fallback(false), Some(Backend::Cpu));
        assert_eq!(Backend::Cpu.fallback(false), None);
        for (backend, count) in [(Backend::LegacyGpu, "99"), (Backend::Cpu, "0")] {
            let cmd = server_command(&binary, &model, port, "test", "alias", backend).unwrap();
            let args: Vec<_> = cmd.get_args().collect();
            assert!(args
                .windows(2)
                .any(|pair| pair[0] == "-ngl" && pair[1] == count));
            assert!(!args.iter().any(|arg| *arg == "--flash-attn"));
        }
        assert!((1..=8).contains(&flag("--threads").parse::<usize>().unwrap()));
        assert!(args.contains(&"--no-webui".to_string()));
        assert!(!args.contains(&"test".to_string()));
        assert!(server_command(&binary, &model, 0, "key", "test", Backend::Cpu).is_err());
        assert!(server_command(
            Path::new("relative"),
            &model,
            port,
            "key",
            "test",
            Backend::Cpu
        )
        .is_err());
    }
    #[tokio::test]
    async fn shutdown_cancels_both_channels() {
        let state = FimState::default();
        let (tx, rx) = oneshot::channel();
        state.lock().request = Some((1, tx));
        let (tx, download) = oneshot::channel();
        state.lock().download = Some(("runtime", Some(tx)));
        shutdown(&state);
        assert!(rx.await.is_err());
        assert_eq!(download.await, Ok(()));
        assert!(state.lock().closed);
    }
}
