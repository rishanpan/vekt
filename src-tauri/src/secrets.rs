//! API keys live in the OS keychain, never in files we control.
use keyring::{Entry, Error};

const KEYCHAIN_UNAVAILABLE: &str =
  "The system keychain is locked or unavailable. Unlock it and try again.";

pub fn valid_name(name: &str) -> bool {
  (1..=64).contains(&name.len())
    && name
      .bytes()
      .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-'))
}

fn map_error(error: Error) -> String {
  match error {
    Error::PlatformFailure(_) | Error::NoStorageAccess(_) => KEYCHAIN_UNAVAILABLE.to_string(),
    Error::NoEntry => "No key is stored for that name.".to_string(),
    _ => "The keychain operation failed.".to_string(),
  }
}

/// keyring unlocks a locked collection on its own, so a set on a locked
/// session can silently succeed and then fail at read time. Probing first is
/// the only way to keep the "never store when locked" promise. The state can
/// still change between this probe and the write below, and that window is
/// accepted.
#[cfg(target_os = "linux")]
fn keychain_ready(name: &str) -> Result<(), String> {
  use dbus_secret_service::{EncryptionType, SecretService};
  use std::collections::HashMap;

  let unavailable = |_| KEYCHAIN_UNAVAILABLE.to_string();
  let service = SecretService::connect(EncryptionType::Dh).map_err(unavailable)?;
  let collection = service.get_default_collection().map_err(unavailable)?;
  if collection.is_locked().map_err(unavailable)? {
    return Err(KEYCHAIN_UNAVAILABLE.to_string());
  }
  let attributes = HashMap::from([("service", "vekt"), ("username", name)]);
  let items = service.search_items(attributes).map_err(unavailable)?;
  if !items.locked.is_empty() {
    return Err(KEYCHAIN_UNAVAILABLE.to_string());
  }
  Ok(())
}

#[cfg(not(target_os = "linux"))]
fn keychain_ready(_name: &str) -> Result<(), String> {
  Ok(())
}

fn entry(name: &str) -> Result<Entry, String> {
  if !valid_name(name) {
    return Err("That key name is not allowed.".to_string());
  }
  keychain_ready(name)?;
  Entry::new("vekt", name).map_err(map_error)
}

#[tauri::command]
pub async fn secrets_set(name: String, value: String) -> Result<(), String> {
  if value.trim().is_empty() {
    return Err("The key is empty.".to_string());
  }
  tauri::async_runtime::spawn_blocking(move || {
    entry(&name)?
      .set_password(value.trim())
      .map_err(map_error)
  })
  .await
  .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?
}

/// An absent key is normal, so it comes back as an empty string.
#[tauri::command]
pub async fn secrets_get(name: String) -> Result<String, String> {
  tauri::async_runtime::spawn_blocking(move || {
    match entry(&name)?.get_password() {
      Ok(value) => Ok(value),
      Err(Error::NoEntry) => Ok(String::new()),
      Err(error) => Err(map_error(error)),
    }
  })
  .await
  .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?
}

#[tauri::command]
pub async fn secrets_delete(name: String) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    match entry(&name)?.delete_credential() {
      Ok(()) | Err(Error::NoEntry) => Ok(()),
      Err(error) => Err(map_error(error)),
    }
  })
  .await
  .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?
}

#[tauri::command]
pub async fn secrets_present(name: String) -> Result<bool, String> {
  tauri::async_runtime::spawn_blocking(move || {
    match entry(&name)?.get_password() {
      Ok(_) => Ok(true),
      Err(Error::NoEntry) => Ok(false),
      Err(error) => Err(map_error(error)),
    }
  })
  .await
  .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?
}

/// Last four characters of a stored key, so the settings page can show which
/// key is in the keychain without reading it back into the page.
#[tauri::command]
pub async fn secrets_hint(name: String) -> Result<String, String> {
  tauri::async_runtime::spawn_blocking(move || {
    match entry(&name)?.get_password() {
      Ok(value) => {
        let tail: String = value.chars().rev().take(4).collect();
        Ok(tail.chars().rev().collect())
      }
      Err(Error::NoEntry) => Ok(String::new()),
      Err(error) => Err(map_error(error)),
    }
  })
  .await
  .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?
}

#[cfg(test)]
mod tests {
  use super::valid_name;

  #[test]
  fn names_are_narrow() {
    assert!(valid_name("openrouter"));
    assert!(valid_name("openrouter_inline"));
    assert!(valid_name("a.b-c_1"));
    assert!(!valid_name(""));
    assert!(!valid_name("Open Router"));
    assert!(!valid_name("key\nvalue"));
    assert!(!valid_name(&"a".repeat(65)));
  }
}
