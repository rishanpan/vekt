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
  // A desktop may expose one collection without the `default` alias, so either
  // lookup is accepted here; the write below picks the same one.
  let collection = service
    .get_default_collection()
    .or_else(|_| service.get_any_collection())
    .map_err(unavailable)?;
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

/// True when the keyring crate can reach the store through the `default` alias.
#[cfg(target_os = "linux")]
fn has_default_alias() -> bool {
  use dbus_secret_service::{EncryptionType, SecretService};
  match SecretService::connect(EncryptionType::Dh) {
    Ok(service) => service.get_default_collection().is_ok(),
    Err(_) => false,
  }
}

/// A small direct client for desktops the keyring crate cannot reach, because
/// they expose one collection with no alias. Same store, same attributes.
#[cfg(target_os = "linux")]
mod direct {
  use super::KEYCHAIN_UNAVAILABLE;
  use dbus_secret_service::{EncryptionType, SecretService};
  use std::collections::HashMap;


  fn open(service: &SecretService) -> Result<(), String> {
    let collection = service
      .get_default_collection()
      .or_else(|_| service.get_any_collection())
      .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?;
    if collection
      .is_locked()
      .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?
    {
      return Err(KEYCHAIN_UNAVAILABLE.to_string());
    }
    Ok(())
  }

  fn connect() -> Result<SecretService, String> {
    let service = SecretService::connect(EncryptionType::Dh)
      .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?;
    open(&service)?;
    Ok(service)
  }

  fn attributes(name: &str) -> HashMap<String, String> {
    HashMap::from([
      ("service".to_string(), "vekt".to_string()),
      ("username".to_string(), name.to_string()),
    ])
  }

  pub fn set(name: &str, value: &str) -> Result<(), String> {
    if !super::valid_name(name) {
      return Err("That key name is not allowed.".to_string());
    }
    let service = connect()?;
    let collection = service
      .get_default_collection()
      .or_else(|_| service.get_any_collection())
      .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?;
    let attributes = attributes(name);
    let borrowed: HashMap<&str, &str> = attributes
      .iter()
      .map(|(key, value)| (key.as_str(), value.as_str()))
      .collect();
    collection
      .create_item(
        &format!("vekt: {name}"),
        borrowed,
        value.as_bytes(),
        true,
        "text/plain",
      )
      .map(|_| ())
      .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())
  }

  pub fn get(name: &str) -> Result<Option<String>, String> {
    if !super::valid_name(name) {
      return Err("That key name is not allowed.".to_string());
    }
    let service = connect()?;
    let collection = service
      .get_default_collection()
      .or_else(|_| service.get_any_collection())
      .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?;
    let attributes = attributes(name);
    let borrowed: HashMap<&str, &str> = attributes
      .iter()
      .map(|(key, value)| (key.as_str(), value.as_str()))
      .collect();
    let mut found = collection
      .search_items(borrowed)
      .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?;
    match found.pop() {
      None => Ok(None),
      Some(item) => item
        .get_secret()
        .map(|bytes| Some(String::from_utf8_lossy(&bytes).to_string()))
        .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string()),
    }
  }

  pub fn delete(name: &str) -> Result<(), String> {
    if !super::valid_name(name) {
      return Err("That key name is not allowed.".to_string());
    }
    let service = connect()?;
    let collection = service
      .get_default_collection()
      .or_else(|_| service.get_any_collection())
      .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?;
    let attributes = attributes(name);
    let borrowed: HashMap<&str, &str> = attributes
      .iter()
      .map(|(key, value)| (key.as_str(), value.as_str()))
      .collect();
    let mut found = collection
      .search_items(borrowed)
      .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?;
    match found.pop() {
      None => Ok(()),
      Some(item) => item
        .delete()
        .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string()),
    }
  }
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
    #[cfg(target_os = "linux")]
    if !has_default_alias() {
      return direct::set(&name, value.trim());
    }
    entry(&name)?.set_password(value.trim()).map_err(map_error)
  })
  .await
  .map_err(|_| KEYCHAIN_UNAVAILABLE.to_string())?
}

/// An absent key is normal, so it comes back as an empty string.
#[tauri::command]
pub async fn secrets_get(name: String) -> Result<String, String> {
  tauri::async_runtime::spawn_blocking(move || {
    #[cfg(target_os = "linux")]
    if !has_default_alias() {
      return Ok(direct::get(&name)?.unwrap_or_default());
    }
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
    #[cfg(target_os = "linux")]
    if !has_default_alias() {
      return direct::delete(&name);
    }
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
  Ok(!secrets_get(name).await?.is_empty())
}

/// Last four characters of a stored key, so the settings page can show which
/// key is in the keychain without reading it back into the page.
#[tauri::command]
pub async fn secrets_hint(name: String) -> Result<String, String> {
  let value = secrets_get(name).await?;
  let tail: String = value.chars().rev().take(4).collect();
  Ok(tail.chars().rev().collect())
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

  /// The keyring-crate path validates in `entry`, but the direct secret
  /// service module builds its own attribute map and used to take the name as
  /// given. A rejected name reached the keychain there, so a long name, a
  /// space or a newline was accepted on a desktop with an unaliased
  /// collection where every other path refused it. Each call must refuse
  /// before it touches the service at all.
  #[cfg(target_os = "linux")]
  #[test]
  fn direct_calls_refuse_a_name_the_rest_of_the_module_refuses() {
    const REFUSED: &str = "That key name is not allowed.";
    let long = "a".repeat(65);
    let spaced = "Open Router";
    let newline = "key\nvalue";
    for name in [long.as_str(), spaced, newline] {
      assert_eq!(super::direct::set(name, "value").unwrap_err(), REFUSED, "set {name:?}");
      assert_eq!(super::direct::get(name).unwrap_err(), REFUSED, "get {name:?}");
      assert_eq!(super::direct::delete(name).unwrap_err(), REFUSED, "delete {name:?}");
    }
  }
}
