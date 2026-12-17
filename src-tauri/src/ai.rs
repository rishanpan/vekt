//! HTTP to OpenRouter for the two AI features. The webview never holds the key:
//! the frontend sends a secret name and the key is read here, so a stray script
//! in the page cannot lift it out of the window.
use crate::secrets;
use serde_json::{json, Value};

const API: &str = "https://openrouter.ai/api/v1";
const SITE: &str = "https://github.com/rishanpan/vekt";

fn agent() -> ureq::Agent {
  ureq::Agent::config_builder()
    .http_status_as_error(false)
    .timeout_global(Some(std::time::Duration::from_secs(40)))
    .build()
    .new_agent()
}

fn body_text(response: ureq::http::Response<ureq::Body>) -> Result<(u16, String), String> {
  let status = response.status().as_u16();
  let text = response
    .into_body()
    .read_to_string()
    .map_err(|e| e.to_string())?;
  Ok((status, text))
}

fn failure(status: u16, text: &str) -> String {
  if status == 401 || status == 403 {
    return "OpenRouter rejected the key. Save a valid key in Settings.".into();
  }
  if status == 402 {
    return "The OpenRouter account has no credit left.".into();
  }
  if status == 429 {
    return "OpenRouter is rate limiting; try again in a moment.".into();
  }
  let detail: Value = serde_json::from_str(text).unwrap_or(Value::Null);
  let message = detail
    .pointer("/error/message")
    .and_then(Value::as_str)
    .unwrap_or("request failed");
  format!("OpenRouter: {message} ({status})")
}

fn key(name: &str) -> Result<String, String> {
  let value = tauri::async_runtime::block_on(secrets::secrets_get(name.to_string()))?;
  if value.is_empty() {
    return Err("No key saved. Add one in Settings.".into());
  }
  Ok(value)
}

/// One cheap request so a save can prove the key works before the user trusts it.
#[tauri::command]
pub async fn ai_check_key(name: String) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    let key = key(&name)?;
    let response = agent()
      .get(&format!("{API}/key"))
      .header("Authorization", &format!("Bearer {key}"))
      .header("HTTP-Referer", SITE)
      .header("X-Title", "VEKT")
      .call()
      .map_err(|e| format!("OpenRouter is unreachable: {e}"))?;
    let (status, text) = body_text(response)?;
    if !(200..300).contains(&status) {
      return Err(failure(status, &text));
    }
    Ok(())
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ai_models(name: String) -> Result<Vec<Value>, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let key = key(&name)?;
    let response = agent()
      .get(&format!("{API}/models"))
      .header("Authorization", &format!("Bearer {key}"))
      .header("HTTP-Referer", SITE)
      .header("X-Title", "VEKT")
      .call()
      .map_err(|e| format!("OpenRouter is unreachable: {e}"))?;
    let (status, text) = body_text(response)?;
    if !(200..300).contains(&status) {
      return Err(failure(status, &text));
    }
    let parsed: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let models = parsed
      .get("data")
      .and_then(Value::as_array)
      .cloned()
      .unwrap_or_default();
    Ok(
      models
        .into_iter()
        .filter_map(|m| {
          let id = m.get("id")?.as_str()?.to_string();
          let pricing = m.get("pricing").cloned().unwrap_or(Value::Null);
          Some(json!({
            "id": id,
            "name": m.get("name").and_then(Value::as_str).unwrap_or(""),
            "prompt": pricing.get("prompt").and_then(Value::as_str).unwrap_or(""),
            "completion": pricing.get("completion").and_then(Value::as_str).unwrap_or(""),
            "context": m.get("context_length").and_then(Value::as_u64).unwrap_or(0),
          }))
        })
        .collect(),
    )
  })
  .await
  .map_err(|e| e.to_string())?
}

/// The inline completion request, as the editor sends it.
#[derive(serde::Deserialize)]
pub struct InlineRequest {
  language: String,
  prefix: String,
  path: String,
  #[serde(default)]
  model: String,
  #[serde(default)]
  max_lines: usize,
}

const DEFAULT_INLINE_MODEL: &str = "mistralai/codestral-2508";
const MAX_PREFIX: usize = 2000;

/// One inline completion. Cheap by design: 80 output tokens, a capped prefix,
/// and a per-request deadline so a slow model cannot pile up behind the editor.
#[tauri::command]
pub async fn ai_inline_complete(name: String, request: InlineRequest) -> Result<Value, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let key = key(&name)?;
    let model = if request.model.trim().is_empty() {
      DEFAULT_INLINE_MODEL
    } else {
      request.model.trim()
    };
    let prefix: String = request.prefix.chars().rev().take(MAX_PREFIX).collect::<String>().chars().rev().collect();
    let lines = request.max_lines.clamp(1, 5);
    let prompt = format!(
      "Continue the following {} code from the cursor. Reply with only the code that comes next: at most {} lines, no explanation, no fences.\n\nFile: {}\n{}",
      request.language, lines, request.path, prefix
    );
    let body = json!({
      "model": model,
      "max_tokens": 80,
      "temperature": 0.2,
      "messages": [
        { "role": "system", "content": "You complete code exactly at the cursor and return nothing else." },
        { "role": "user", "content": prompt }
      ],
      "stop": ["\n\n\n"]
    });
    let response = agent()
      .post(&format!("{API}/chat/completions"))
      .header("Authorization", &format!("Bearer {key}"))
      .header("HTTP-Referer", SITE)
      .header("X-Title", "VEKT")
      .send_json(&body)
      .map_err(|e| format!("OpenRouter is unreachable: {e}"))?;
    let (status, text) = body_text(response)?;
    if !(200..300).contains(&status) {
      return Ok(json!({ "text": "", "error": failure(status, &text) }));
    }
    let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let answer = parsed
      .pointer("/choices/0/message/content")
      .and_then(Value::as_str)
      .unwrap_or("")
      .to_string();
    Ok(json!({ "text": answer, "model": model }))
  })
  .await
  .map_err(|e| e.to_string())?
}

/// The models the coding agent knows how to drive, without the key: the picker
/// for Codemonkey must offer only what the agent can actually use.
#[tauri::command]
pub fn ai_agent_models() -> Vec<Value> {
  let list = include_str!("../agent-models.json");
  serde_json::from_str::<Vec<Value>>(list).unwrap_or_default()
}

/// Reprints the key hint for the settings row without handing the key itself to the page.
#[tauri::command]
pub async fn ai_status(name: String) -> Result<Value, String> {
  let tail = secrets::secrets_hint(name).await.unwrap_or_default();
  Ok(json!({ "present": !tail.is_empty(), "last4": tail }))
}
