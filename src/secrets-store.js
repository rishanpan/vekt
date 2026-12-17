// Pure helpers for the settings page, kept away from Tauri calls so they can be
// tested without a window.
export const SECRET_NAMES = ["openrouter", "openrouter_inline"];

export const KEYCHAIN_LOCKED =
  "The system keychain is locked or unavailable. Unlock it and try again.";

export function validSecretName(name) {
  return (
    typeof name === "string" &&
    name.length >= 1 &&
    name.length <= 64 &&
    !/[^a-z0-9._-]/.test(name)
  );
}

/** "Saved ends 4f2a" only when a tail is known, so a key never renders on screen. */
export function describeKeyStatus({ present, last4 }) {
  if (present !== true) return "Not saved";
  return last4 ? `Saved, ending ${last4}` : "Saved";
}

/** A fixed mask, because a mask that copies the length leaks the key length. */
export function maskKeyInput(value) {
  return typeof value === "string" && value.length ? "•".repeat(12) : "";
}

export function normalizePastedKey(raw) {
  if (typeof raw !== "string") return "";
  let value = raw.trim();
  if (value.length >= 2 && /^["'`]/.test(value) && value.at(-1) === value[0]) value = value.slice(1, -1);
  // An inner space means a copied line of text rather than a key.
  return /\s/.test(value) ? "" : value;
}

/** Unknown keys never reach storage; only keys the defaults already name are kept. */
export function mergeSettings(base, patch) {
  const out = { ...base };
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return out;
  for (const key of Object.keys(base)) if (Object.hasOwn(patch, key)) out[key] = patch[key];
  return out;
}

/** True when the field holds something the Save button should act on. */
export function readyToSave(name, raw) {
  const value = normalizePastedKey(raw);
  return validSecretName(name) && value.length >= 8;
}
