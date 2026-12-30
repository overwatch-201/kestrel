/**
 * Client-Side AES-256-GCM Encrypted Key Vault
 *
 * Security properties:
 * - Zero server/env storage: API keys never live in Vercel env vars or .env files.
 * - Authenticated encryption: Web Crypto API AES-256-GCM with fresh 96-bit random IV per write.
 * - Two protection modes:
 *   1. "device" (default): Non-extractable 256-bit AES-GCM CryptoKey stored in IndexedDB.
 *      Raw key bytes cannot be exported via JavaScript, and storage holds only ciphertext.
 *   2. "passphrase": Key derived via PBKDF2-SHA256 (210,000 iterations + 128-bit random salt).
 *      Derived CryptoKey lives strictly in volatile memory until locked or tab closes.
 * - Dual runtime storage: Automatically syncs encrypted envelope to chrome.storage.local
 *   when running inside the Chrome Extension, or localStorage in the Vercel Web App.
 */

export type VaultMode = "device" | "passphrase";

export interface StoredSecrets {
  groqApiKey: string;
  openrouterApiKey?: string;
  customSystemPrompt?: string;
  tavilyApiKey?: string;
  vercelAppUrl?: string;
}

export interface EncryptedVaultEnvelope {
  version: 1;
  mode: VaultMode;
  iv: string; // base64 12-byte IV
  ciphertext: string; // base64 AES-GCM ciphertext + 128-bit auth tag
  salt?: string; // base64 16-byte salt (passphrase mode only)
  hasGroqKey: boolean;
  hasOpenRouterKey?: boolean;
  hasTavilyKey: boolean;
  updatedAt: number;
}

const STORAGE_KEY = "aether_encrypted_vault_v1";
const IDB_NAME = "aether_crypto_keystore";
const IDB_STORE = "device_keys";
const IDB_MASTER_KEY_ID = "aes_gcm_256_master";
const PBKDF2_ITERATIONS = 210_000;

// Volatile in-memory session key for passphrase-protected vaults
let volatilePassphraseKey: CryptoKey | null = null;

function isChromeExtensionStorageAvailable(): boolean {
  return (
    typeof chrome !== "undefined" &&
    Boolean(chrome.storage && chrome.storage.local)
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function readEnvelopeRaw(): Promise<string | null> {
  if (typeof window === "undefined") return null;

  if (isChromeExtensionStorageAvailable()) {
    return new Promise((resolve) => {
      chrome.storage.local.get([STORAGE_KEY], (result) => {
        const val = result?.[STORAGE_KEY];
        if (typeof val === "string") {
          resolve(val);
        } else {
          resolve(window.localStorage.getItem(STORAGE_KEY));
        }
      });
    });
  }

  return window.localStorage.getItem(STORAGE_KEY);
}

async function writeEnvelopeRaw(serialized: string | null): Promise<void> {
  if (typeof window === "undefined") return;

  if (serialized === null) {
    window.localStorage.removeItem(STORAGE_KEY);
    if (isChromeExtensionStorageAvailable()) {
      await new Promise<void>((resolve) => {
        chrome.storage.local.remove([STORAGE_KEY], () => resolve());
      });
    }
    return;
  }

  window.localStorage.setItem(STORAGE_KEY, serialized);
  if (isChromeExtensionStorageAvailable()) {
    await new Promise<void>((resolve) => {
      chrome.storage.local.set({ [STORAGE_KEY]: serialized }, () => resolve());
    });
  }
}

function openKeyDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Failed to open IndexedDB keystore"));
  });
}

async function getOrCreateDeviceCryptoKey(): Promise<CryptoKey> {
  const db = await openKeyDatabase();
  try {
    const existing = await new Promise<CryptoKey | undefined>(
      (resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readonly");
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(IDB_MASTER_KEY_ID);
        req.onsuccess = () => resolve(req.result as CryptoKey | undefined);
        req.onerror = () => reject(req.error);
      }
    );

    if (existing) {
      return existing;
    }

    // Generate non-extractable 256-bit AES-GCM key
    const generated = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false, // non-extractable!
      ["encrypt", "decrypt"]
    );

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const store = tx.objectStore(IDB_STORE);
      const req = store.put(generated, IDB_MASTER_KEY_ID);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });

    return generated;
  } finally {
    db.close();
  }
}

async function deleteDeviceCryptoKey(): Promise<void> {
  const db = await openKeyDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const store = tx.objectStore(IDB_STORE);
      const req = store.delete(IDB_MASTER_KEY_ID);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function derivePassphraseKey(
  passphrase: string,
  salt: Uint8Array
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(passphrase),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );

  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: salt as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false, // non-extractable
    ["encrypt", "decrypt"]
  );
}

export async function getVaultEnvelope(): Promise<EncryptedVaultEnvelope | null> {
  const raw = await readEnvelopeRaw();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as EncryptedVaultEnvelope;
    if (parsed.version !== 1 || !parsed.ciphertext || !parsed.iv) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isPassphraseSessionUnlocked(): boolean {
  return volatilePassphraseKey !== null;
}

export function lockPassphraseSession(): void {
  volatilePassphraseKey = null;
}

export async function encryptAndSaveSecrets(
  secrets: StoredSecrets,
  options: { mode: VaultMode; passphrase?: string }
): Promise<EncryptedVaultEnvelope> {
  const cleanSecrets: StoredSecrets = {
    groqApiKey: secrets.groqApiKey?.trim() || "",
    openrouterApiKey: secrets.openrouterApiKey?.trim() || undefined,
    customSystemPrompt: secrets.customSystemPrompt?.trim() || undefined,
    tavilyApiKey: secrets.tavilyApiKey?.trim() || undefined,
    vercelAppUrl: secrets.vercelAppUrl?.trim() || undefined,
  };

  if (!cleanSecrets.groqApiKey && !cleanSecrets.openrouterApiKey) {
    throw new Error("Provide at least a Groq API key or an OpenRouter API key.");
  }

  const iv = crypto.getRandomValues(new Uint8Array(12));
  let cryptoKey: CryptoKey;
  let saltB64: string | undefined;

  if (options.mode === "passphrase") {
    if (!options.passphrase || options.passphrase.length < 4) {
      throw new Error("Passphrase must be at least 4 characters.");
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    cryptoKey = await derivePassphraseKey(options.passphrase, salt);
    volatilePassphraseKey = cryptoKey;
    saltB64 = bytesToBase64(salt);
  } else {
    volatilePassphraseKey = null;
    cryptoKey = await getOrCreateDeviceCryptoKey();
  }

  const encodedPayload = new TextEncoder().encode(JSON.stringify(cleanSecrets));
  const encryptedBuffer = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    cryptoKey,
    encodedPayload
  );

  const envelope: EncryptedVaultEnvelope = {
    version: 1,
    mode: options.mode,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
    ...(saltB64 ? { salt: saltB64 } : {}),
    hasGroqKey: Boolean(cleanSecrets.groqApiKey),
    hasOpenRouterKey: Boolean(cleanSecrets.openrouterApiKey),
    hasTavilyKey: Boolean(cleanSecrets.tavilyApiKey),
    updatedAt: Date.now(),
  };

  await writeEnvelopeRaw(JSON.stringify(envelope));
  return envelope;
}

export async function decryptSecrets(
  passphrase?: string
): Promise<StoredSecrets | null> {
  const envelope = await getVaultEnvelope();
  if (!envelope) return null;

  let cryptoKey: CryptoKey | null = null;

  if (envelope.mode === "passphrase") {
    if (passphrase) {
      if (!envelope.salt) {
        throw new Error("Corrupted vault: missing PBKDF2 salt.");
      }
      cryptoKey = await derivePassphraseKey(
        passphrase,
        base64ToBytes(envelope.salt)
      );
      volatilePassphraseKey = cryptoKey;
    } else if (volatilePassphraseKey) {
      cryptoKey = volatilePassphraseKey;
    } else {
      throw new Error("VAULT_LOCKED");
    }
  } else {
    cryptoKey = await getOrCreateDeviceCryptoKey();
  }

  try {
    const decryptedBuffer = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(envelope.iv) as BufferSource },
      cryptoKey,
      base64ToBytes(envelope.ciphertext) as BufferSource
    );
    const json = new TextDecoder().decode(decryptedBuffer);
    return JSON.parse(json) as StoredSecrets;
  } catch {
    if (envelope.mode === "passphrase") {
      volatilePassphraseKey = null;
      throw new Error("Incorrect passphrase or corrupted encrypted key.");
    }
    throw new Error("Failed to decrypt device key vault. Please re-enter your API key.");
  }
}

export async function clearVault(): Promise<void> {
  volatilePassphraseKey = null;
  await writeEnvelopeRaw(null);
  await deleteDeviceCryptoKey();
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 10) return "••••••••";
  return `${trimmed.slice(0, 4)}••••••••••••${trimmed.slice(-4)}`;
}
