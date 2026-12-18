// The extension registry: one folder per installed extension under the app
// data directory, in the layout a VSIX already uses.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};
use tauri::{AppHandle, Manager};
use zip::ZipArchive;

const MAX_PACKAGE_SIZE: u64 = 512 * 1024 * 1024;
const MAX_MANIFEST_SIZE: u64 = 2 * 1024 * 1024;
const MAX_ENTRIES: usize = 20_000;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

type Outcome<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
struct Manifest {
    publisher: String,
    name: String,
    version: String,
    #[serde(rename = "displayName")]
    display_name: Option<String>,
    description: Option<String>,
    #[serde(rename = "activationEvents", default)]
    activation_events: Vec<String>,
    #[serde(default)]
    engines: std::collections::HashMap<String, String>,
    #[serde(default)]
    contributes: Value,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Extension {
    id: String,
    name: String,
    version: String,
    publisher: String,
    display_name: String,
    description: String,
    activation_events: Vec<String>,
    contributes: Value,
    enabled: bool,
    folder: String,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn registry_root(app: &AppHandle) -> Outcome<PathBuf> {
  let root = app.path().app_data_dir().map_err(err)?.join("extensions");
  fs::create_dir_all(&root).map_err(err)?;
  Ok(root)
}

/// Names come from a downloaded package, so only plain ASCII identifiers pass
/// and Windows' reserved device names are refused outright.
fn valid_name(value: &str) -> bool {
  let stem = value
    .split('.')
    .next()
    .unwrap_or("")
    .to_ascii_uppercase();
  let reserved = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
  ];
  !value.is_empty()
    && value.len() <= 100
    && value.as_bytes()[0].is_ascii_alphanumeric()
    && value
      .bytes()
      .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_' || c == b'.')
    && !value.ends_with(['.', ' '])
    && !reserved.contains(&stem.as_str())
}

fn valid_version(value: &str) -> bool {
  let core = value.split(['-', '+']).next().unwrap_or("");
  let parts: Vec<_> = core.split('.').collect();
  !value.is_empty()
    && value.len() <= 100
    && parts.len() == 3
    && parts
      .iter()
      .all(|p| !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit()))
    && value
      .bytes()
      .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'+'))
}

fn valid_id(id: &str) -> bool {
  match id.split_once('.') {
    Some((publisher, name)) => valid_name(publisher) && valid_name(name),
    None => false,
  }
}

fn extension_id(manifest: &Manifest) -> String {
  format!("{}.{}", manifest.publisher, manifest.name).to_ascii_lowercase()
}

fn folder_name(manifest: &Manifest) -> String {
  format!("{}-{}", extension_id(manifest), manifest.version)
}

fn read_manifest(path: &Path) -> Outcome<Manifest> {
  let mut bytes = Vec::new();
  File::open(path)
    .map_err(err)?
    .take(MAX_MANIFEST_SIZE + 1)
    .read_to_end(&mut bytes)
    .map_err(err)?;
  if bytes.len() as u64 > MAX_MANIFEST_SIZE {
    return Err("Extension manifest is too large.".into());
  }
  let manifest: Manifest = serde_json::from_slice(&bytes).map_err(err)?;
  if !valid_name(&manifest.publisher) || !valid_name(&manifest.name) || !valid_version(&manifest.version)
  {
    return Err("The extension's publisher, name or version is not valid.".into());
  }
  if manifest
    .engines
    .get("vscode")
    .is_some_and(|engine| engine.trim().is_empty())
  {
    return Err("The extension declares an empty engines.vscode value.".into());
  }
  Ok(manifest)
}

fn info(manifest: Manifest, enabled: bool) -> Extension {
  let folder = folder_name(&manifest);
  Extension {
    id: extension_id(&manifest),
    display_name: manifest
      .display_name
      .unwrap_or_else(|| manifest.name.clone()),
    name: manifest.name,
    version: manifest.version,
    publisher: manifest.publisher,
    description: manifest.description.unwrap_or_default(),
    activation_events: manifest.activation_events,
    contributes: manifest.contributes,
    enabled,
    folder,
  }
}

fn scan(root: &Path) -> Outcome<Vec<Extension>> {
  let mut found = Vec::new();
  for entry in fs::read_dir(root).map_err(err)? {
    let entry = entry.map_err(err)?;
    if !entry.file_type().map_err(err)?.is_dir() {
      continue;
    }
    let path = entry.path();
    if !path.join("extension").is_dir() {
      continue;
    }
    let Ok(manifest) = read_manifest(&path.join("package.json")) else {
      continue;
    };
    let disabled = path.join(".disabled").exists();
    let mut info = info(manifest, !disabled);
    info.folder = entry.file_name().to_string_lossy().to_string();
    found.push(info);
  }
  found.sort_by(|a, b| a.id.cmp(&b.id));
  Ok(found)
}

fn find(root: &Path, id: &str) -> Outcome<Extension> {
  if !valid_id(id) {
    return Err("That extension ID is not valid.".into());
  }
  scan(root)?
    .into_iter()
    .find(|e| e.id.eq_ignore_ascii_case(id))
    .ok_or_else(|| "The extension is not installed.".to_string())
}

/// Only relative paths made of ordinary names are written, so a crafted
/// archive cannot escape the install folder.
fn safe_relative(path: &Path) -> bool {
  !path.as_os_str().is_empty()
    && path.components().all(|component| match component {
      Component::Normal(value) => value.to_str().is_some_and(valid_archive_part),
      _ => false,
    })
}

fn valid_archive_part(value: &str) -> bool {
  !value.is_empty()
    && value != "."
    && value != ".."
    && !value.ends_with(['.', ' '])
    && !value
      .chars()
      .any(|c| c.is_control() || matches!(c, ':' | '\\' | '<' | '>' | '"' | '|' | '?' | '*'))
}

fn unpack(vsix: &Path, destination: &Path) -> Outcome<Manifest> {
  let mut archive = ZipArchive::new(File::open(vsix).map_err(err)?).map_err(err)?;
  if archive.len() > MAX_ENTRIES {
    return Err("The package contains too many files.".into());
  }
  let mut total = 0u64;
  for index in 0..archive.len() {
    let mut entry = archive.by_index(index).map_err(err)?;
    let relative = entry
      .enclosed_name()
      .ok_or("The package contains an unsafe path")?
      .to_path_buf();
    if !safe_relative(&relative) {
      return Err("The package contains an unsafe path.".into());
    }
    if !relative.starts_with("extension") {
      continue;
    }
    let target = destination.join(&relative);
    if entry.is_dir() {
      fs::create_dir_all(&target).map_err(err)?;
      continue;
    }
    total = total
      .checked_add(entry.size())
      .ok_or("The package size does not add up")?;
    if total > MAX_PACKAGE_SIZE {
      return Err("The package is too large.".into());
    }
    if let Some(parent) = target.parent() {
      fs::create_dir_all(parent).map_err(err)?;
    }
    let mut output = OpenOptions::new()
      .write(true)
      .create_new(true)
      .open(&target)
      .map_err(err)?;
    let expected = entry.size();
    let copied = io::copy(&mut entry.by_ref().take(expected + 1), &mut output).map_err(err)?;
    if copied != expected {
      return Err("A file in the package arrived incomplete.".into());
    }
  }
  let package = destination.join("extension/package.json");
  let manifest = read_manifest(&package)?;
  // The registry reads the manifest from the folder root, as VS Code does.
  fs::copy(&package, destination.join("package.json")).map_err(err)?;
  Ok(manifest)
}

#[tauri::command]
pub fn extensions_install(app: AppHandle, vsix_path: String) -> Outcome<Extension> {
  let root = registry_root(&app)?;
  let staging = root.join(format!(
    ".install-{}-{}",
    std::process::id(),
    NEXT_ID.fetch_add(1, Ordering::Relaxed)
  ));
  fs::create_dir(&staging).map_err(err)?;
  let result = (|| {
    let manifest = unpack(Path::new(&vsix_path), &staging)?;
    let id = extension_id(&manifest);
    if scan(&root)?.iter().any(|entry| entry.id == id) {
      return Err("Remove the installed copy of this extension first.".into());
    }
    let destination = root.join(folder_name(&manifest));
    if destination.exists() {
      return Err("That extension version is already installed.".into());
    }
    fs::rename(&staging, &destination).map_err(err)?;
    Ok(info(manifest, true))
  })();
  if result.is_err() {
    let _ = fs::remove_dir_all(&staging);
  }
  result
}

#[tauri::command]
pub fn extensions_uninstall(app: AppHandle, id: String) -> Outcome<()> {
  let root = registry_root(&app)?;
  let found = find(&root, &id)?;
  fs::remove_dir_all(root.join(found.folder)).map_err(err)
}

#[tauri::command]
pub fn extensions_list(app: AppHandle) -> Outcome<Vec<Extension>> {
  scan(&registry_root(&app)?)
}

#[tauri::command]
pub fn extensions_set_enabled(app: AppHandle, id: String, enabled: bool) -> Outcome<()> {
  let root = registry_root(&app)?;
  let found = find(&root, &id)?;
  let marker = root.join(found.folder).join(".disabled");
  if enabled {
    if marker.exists() {
      fs::remove_file(&marker).map_err(err)?;
    }
  } else {
    fs::write(&marker, b"").map_err(err)?;
  }
  Ok(())
}

/// The manifest and main script of an enabled extension, so the page can plan
/// activation without reading the registry itself.
#[tauri::command]
pub fn extensions_entry(app: AppHandle, id: String) -> Outcome<Value> {
  let root = registry_root(&app)?;
  let found = find(&root, &id)?;
  let folder = root.join(&found.folder);
  let manifest: Value = serde_json::from_slice(&fs::read(folder.join("package.json")).map_err(err)?)
    .map_err(err)?;
  Ok(json!({
    "id": found.id,
    "folder": folder.to_string_lossy(),
    "enabled": found.enabled,
    "manifest": manifest,
  }))
}

/// Installs a package the page downloaded into memory. A registry install
/// never has a path on disk to hand over, so the bytes are staged next to the
/// registry and unpacked from there.
#[tauri::command]
pub fn extensions_install_bytes(
  app: AppHandle,
  file_name: String,
  bytes: Vec<u8>,
) -> Outcome<Extension> {
  if bytes.is_empty() {
    return Err("The downloaded package is empty.".into());
  }
  if bytes.len() as u64 > MAX_PACKAGE_SIZE {
    return Err("That package is larger than Vekt will install.".into());
  }
  let root = registry_root(&app)?;
  let staging = root.join(format!(
    ".download-{}-{}",
    std::process::id(),
    NEXT_ID.fetch_add(1, Ordering::Relaxed)
  ));
  fs::create_dir(&staging).map_err(err)?;
  let name = Path::new(&file_name)
    .file_name()
    .and_then(|n| n.to_str())
    .filter(|n| !n.is_empty())
    .unwrap_or("package.vsix");
  let package = staging.join(name);
  let written = fs::write(&package, &bytes).map_err(err).and_then(|_| {
    let manifest = unpack(&package, &staging)?;
    let id = extension_id(&manifest);
    if scan(&root)?.iter().any(|entry| entry.id == id) {
      return Err("Remove the installed copy of this extension first.".into());
    }
    let destination = root.join(folder_name(&manifest));
    if destination.exists() {
      return Err("That extension version is already installed.".into());
    }
    fs::rename(&staging, &destination).map_err(err)?;
    Ok(info(manifest, true))
  });
  if written.is_err() {
    let _ = fs::remove_dir_all(&staging);
  }
  written
}
