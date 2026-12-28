/**
 * Short-lived local drafts, keyed to the active license. Keep them separate from
 * history so recovery never replays requests or secrets. Each write replaces a
 * single value atomically. A late encryption must not resurrect a discarded draft.
 */
type Slot = "interview" | "practice";
const keys: Record<Slot, string> = {
  interview: "ai-interview.recovery.v1",
  practice: "ai-interview.practice.v1",
};
const revision = { interview: 0, practice: 0 };
const DAY = 86_400_000;
const writes: Partial<Record<Slot, Promise<boolean>>> = {};
const encode = (value: string) => new TextEncoder().encode(value);

function base64(bytes: Uint8Array) {
  let text = "";
  for (let pos = 0; pos < bytes.length; pos += 8192) {
    text += String.fromCharCode(...bytes.subarray(pos, pos + 8192));
  }
  return btoa(text);
}

function bytes(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

async function keyFor(slot: Slot, license: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey("raw", encode(license.trim()), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: encode(keys[slot]) },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

export function clearCheckpoint(slot: Slot): void {
  revision[slot]++;
  delete writes[slot];
  try {
    window.localStorage.removeItem(keys[slot]);
  } catch {
    // Storage can be disabled by the host.
  }
}

export function saveCheckpoint(slot: Slot, license: string, value: unknown): Promise<boolean> {
  const write = encryptAndSave(slot, license, value);
  writes[slot] = write;
  void write.then(() => {
    if (writes[slot] === write) delete writes[slot];
  });
  return write;
}

async function encryptAndSave(slot: Slot, license: string, value: unknown): Promise<boolean> {
  if (!license.trim()) return false;
  const current = ++revision[slot];
  try {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const saved = Date.now();
    const plaintext = encode(JSON.stringify(value));
    const key = await keyFor(slot, license, salt);
    const payload = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encode(String(saved)) }, key, plaintext);
    if (current !== revision[slot]) return true;
    window.localStorage.setItem(keys[slot], JSON.stringify({
      saved, salt: base64(salt), iv: base64(iv), data: base64(new Uint8Array(payload)),
    }));
    return true;
  } catch {
    return false;
  }
}

export async function readCheckpoint<T>(slot: Slot, license: string): Promise<T | null> {
  try {
    // A view transition can immediately follow a flush of the previous page.
    while (writes[slot]) await writes[slot];
    const raw = window.localStorage.getItem(keys[slot]);
    if (!raw) return null;
    const { saved, iv, salt, data } = JSON.parse(raw);
    if (!Number.isFinite(saved) || Date.now() - saved > DAY || saved > Date.now() + 60_000) {
      clearCheckpoint(slot);
      return null;
    }
    if (!license.trim()) return null;
    const current = revision[slot];
    const key = await keyFor(slot, license, bytes(salt));
    const decoded = await crypto.subtle.decrypt({
      name: "AES-GCM", iv: bytes(iv), additionalData: encode(String(saved)),
    }, key, bytes(data));
    if (revision[slot] !== current) return null;
    return JSON.parse(new TextDecoder().decode(decoded)) as T;
  } catch {
    return null;
  }
}
