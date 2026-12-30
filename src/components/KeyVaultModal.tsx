"use client";

import React, { useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  ShieldCheck,
  Trash2,
  Unlock,
} from "lucide-react";
import {
  clearVault,
  decryptSecrets,
  encryptAndSaveSecrets,
  lockPassphraseSession,
  maskApiKey,
  type EncryptedVaultEnvelope,
  type StoredSecrets,
  type VaultMode,
} from "@/lib/crypto-vault";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

interface KeyVaultModalProps {
  isOpen: boolean;
  onClose: () => void;
  envelope: EncryptedVaultEnvelope | null;
  isUnlocked: boolean;
  isExtension?: boolean;
  onVaultUpdated: (
    envelope: EncryptedVaultEnvelope | null,
    secrets: StoredSecrets | null
  ) => void;
}

export async function verifyGroqApiKey(candidateKey: string): Promise<void> {
  const res = await fetch("https://api.groq.com/openai/v1/models", {
    method: "GET",
    headers: {
      Authorization: `Bearer ${candidateKey.trim()}`,
    },
    signal: AbortSignal.timeout(8_000),
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      "Groq rejected this key (401). Confirm it starts with gsk_ and has not been revoked."
    );
  }
}

export function KeyVaultModal({
  isOpen,
  onClose,
  envelope,
  isUnlocked,
  isExtension = false,
  onVaultUpdated,
}: KeyVaultModalProps) {
  const [groqKey, setGroqKey] = useState("");
  const [tavilyKey, setTavilyKey] = useState("");
  const [vercelAppUrl, setVercelAppUrl] = useState("");
  const [mode, setMode] = useState<VaultMode>("device");
  const [passphrase, setPassphrase] = useState("");
  const [unlockPassphrase, setUnlockPassphrase] = useState("");

  const [showGroqKey, setShowGroqKey] = useState(false);
  const [showOptional, setShowOptional] = useState(false);
  const [isReplacingKey, setIsReplacingKey] = useState(false);
  const [maskedKey, setMaskedKey] = useState<string | null>(null);

  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSavedNotice(null);
    setUnlockPassphrase("");

    if (envelope) {
      setMode(envelope.mode);
      if (envelope.mode === "device" || isUnlocked) {
        decryptSecrets()
          .then((secrets) => {
            if (secrets) {
              setMaskedKey(maskApiKey(secrets.groqApiKey));
              setTavilyKey(secrets.tavilyApiKey ?? "");
              setVercelAppUrl(secrets.vercelAppUrl ?? "");
              if (secrets.tavilyApiKey || secrets.vercelAppUrl) {
                setShowOptional(true);
              }
            }
          })
          .catch(() => {
            setMaskedKey(null);
          });
      }
    } else {
      setMaskedKey(null);
      setIsReplacingKey(false);
      setMode("device");
    }
  }, [isOpen, envelope, isUnlocked]);

  const requiresUnlock =
    Boolean(envelope) &&
    envelope?.mode === "passphrase" &&
    !isUnlocked &&
    !isReplacingKey;

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const secrets = await decryptSecrets(unlockPassphrase);
      if (secrets) {
        setMaskedKey(maskApiKey(secrets.groqApiKey));
        onVaultUpdated(envelope, secrets);
        onClose();
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Incorrect passphrase. Try again or replace the stored key."
      );
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSavedNotice(null);

    let effectiveKey = groqKey.trim();
    if (
      !effectiveKey &&
      envelope &&
      (envelope.mode === "device" || isUnlocked) &&
      !isReplacingKey
    ) {
      const existing = await decryptSecrets().catch(() => null);
      if (existing?.groqApiKey) {
        effectiveKey = existing.groqApiKey;
      }
    }

    if (!effectiveKey) {
      setError("Paste your Groq API key (gsk_...) to encrypt and save.");
      return;
    }

    if (mode === "passphrase" && passphrase.length < 4) {
      setError("Enter a passphrase of at least 4 characters.");
      return;
    }

    setIsSaving(true);
    try {
      await verifyGroqApiKey(effectiveKey);

      const secrets: StoredSecrets = {
        groqApiKey: effectiveKey,
        tavilyApiKey: tavilyKey.trim() || undefined,
        vercelAppUrl: vercelAppUrl.trim() || undefined,
      };

      const nextEnvelope = await encryptAndSaveSecrets(secrets, {
        mode,
        passphrase: mode === "passphrase" ? passphrase : undefined,
      });

      setGroqKey("");
      setPassphrase("");
      setIsReplacingKey(false);
      setMaskedKey(maskApiKey(effectiveKey));
      onVaultUpdated(nextEnvelope, secrets);
      setSavedNotice("Key verified & encrypted with AES-256-GCM.");
      setTimeout(() => onClose(), 550);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not verify or encrypt the API key."
      );
    } finally {
      setIsSaving(false);
    }
  }

  async function handleRemoveKey() {
    await clearVault();
    setGroqKey("");
    setTavilyKey("");
    setVercelAppUrl("");
    setPassphrase("");
    setMaskedKey(null);
    setIsReplacingKey(false);
    onVaultUpdated(null, null);
  }

  function handleLockSession() {
    lockPassphraseSession();
    onVaultUpdated(envelope, null);
    onClose();
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <div className="flex items-center gap-2.5 pr-6">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
              <KeyRound className="h-4 w-4" />
            </div>
            <div>
              <DialogTitle>Encrypted API Key</DialogTitle>
              <DialogDescription>
                Encrypted locally via WebCrypto AES-256-GCM. Never stored in
                Vercel or <code className="font-mono text-xs">.env</code>.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {requiresUnlock ? (
          <form onSubmit={handleUnlock}>
            <div className="px-5 py-4 space-y-3.5">
              <p className="text-[13px] text-muted-foreground leading-relaxed">
                This key is locked with a PBKDF2-SHA256 passphrase. Enter your
                passphrase to decrypt it in memory for this session.
              </p>

              <div className="space-y-1.5">
                <label
                  htmlFor="unlock-passphrase"
                  className="block text-xs font-medium text-foreground"
                >
                  Session passphrase
                </label>
                <Input
                  id="unlock-passphrase"
                  type="password"
                  autoFocus
                  value={unlockPassphrase}
                  onChange={(e) => setUnlockPassphrase(e.target.value)}
                  placeholder="Enter passphrase"
                />
              </div>

              {error && (
                <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {error}
                </p>
              )}
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setIsReplacingKey(true)}
              >
                Replace key instead
              </Button>
              <Button type="submit" size="sm">
                <Unlock className="h-3.5 w-3.5" />
                Unlock session
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <form onSubmit={handleSave}>
            <div className="px-5 py-4 space-y-4 max-h-[68vh] overflow-y-auto">
              {/* Active encrypted key summary */}
              {envelope && maskedKey && !isReplacingKey ? (
                <div className="rounded-xl border border-border bg-muted/45 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-verified">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Encrypted in browser keystore
                    </span>
                    <Badge variant="verified">
                      {envelope.mode === "passphrase"
                        ? "PBKDF2 · AES-256-GCM"
                        : "IndexedDB · AES-256-GCM"}
                    </Badge>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <code className="font-mono text-xs text-foreground">
                      {maskedKey}
                    </code>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      onClick={() => setIsReplacingKey(true)}
                    >
                      Replace key
                    </Button>
                  </div>

                  <p className="font-mono text-[11px] text-muted-foreground truncate">
                    iv:{envelope.iv} · ct:{envelope.ciphertext.slice(0, 28)}…
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="groq-api-key"
                      className="text-xs font-medium text-foreground"
                    >
                      Groq API key
                    </label>
                    <a
                      href="https://console.groq.com/keys"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-primary hover:underline underline-offset-4"
                    >
                      Get free key at console.groq.com
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>

                  <div className="relative">
                    <Input
                      id="groq-api-key"
                      type={showGroqKey ? "text" : "password"}
                      autoFocus
                      value={groqKey}
                      onChange={(e) => setGroqKey(e.target.value)}
                      placeholder="gsk_..."
                      autoComplete="off"
                      spellCheck={false}
                      className="pr-9 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowGroqKey((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                      aria-label={showGroqKey ? "Hide API key" : "Show API key"}
                    >
                      {showGroqKey ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              {/* Passphrase Switch — clean single row, no nested card boxes */}
              <div className="flex items-start justify-between gap-3 py-1">
                <div className="space-y-0.5">
                  <label
                    htmlFor="passphrase-mode"
                    className="text-[13px] font-medium text-foreground cursor-pointer"
                  >
                    Require passphrase each session
                  </label>
                  <p className="text-xs text-muted-foreground leading-snug">
                    {mode === "passphrase"
                      ? "Derives key via PBKDF2-SHA256 (210,000 rounds) and locks when closed."
                      : "Uses a non-extractable WebCrypto key stored in IndexedDB."}
                  </p>
                </div>
                <Switch
                  id="passphrase-mode"
                  checked={mode === "passphrase"}
                  onCheckedChange={(checked) =>
                    setMode(checked ? "passphrase" : "device")
                  }
                />
              </div>

              {mode === "passphrase" && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="new-passphrase"
                    className="block text-xs font-medium text-foreground"
                  >
                    Encryption passphrase
                  </label>
                  <Input
                    id="new-passphrase"
                    type="password"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder="At least 4 characters"
                  />
                </div>
              )}

              {/* Optional Search & Extension Proxy */}
              <Collapsible open={showOptional} onOpenChange={setShowOptional}>
                <CollapsibleTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                  >
                    {showOptional ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    Optional search key{isExtension ? " & Vercel endpoint" : ""}
                  </button>
                </CollapsibleTrigger>

                <CollapsibleContent className="pt-3 space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="tavily-key"
                        className="text-xs font-medium text-foreground"
                      >
                        Tavily Search API key{" "}
                        <span className="text-muted-foreground font-normal">
                          (optional)
                        </span>
                      </label>
                      <a
                        href="https://app.tavily.com"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                      >
                        tavily.com
                        <ExternalLink className="h-2.5 w-2.5" />
                      </a>
                    </div>
                    <Input
                      id="tavily-key"
                      type="password"
                      value={tavilyKey}
                      onChange={(e) => setTavilyKey(e.target.value)}
                      placeholder="tvly-... (built-in live search works without this)"
                      className="font-mono text-xs"
                    />
                  </div>

                  {isExtension && (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="vercel-url"
                        className="block text-xs font-medium text-foreground"
                      >
                        Hosted Vercel URL{" "}
                        <span className="text-muted-foreground font-normal">
                          (optional)
                        </span>
                      </label>
                      <Input
                        id="vercel-url"
                        type="url"
                        value={vercelAppUrl}
                        onChange={(e) => setVercelAppUrl(e.target.value)}
                        placeholder="https://your-app.vercel.app (blank = direct streaming)"
                        className="font-mono text-xs"
                      />
                    </div>
                  )}
                </CollapsibleContent>
              </Collapsible>

              {error && (
                <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {error}
                </p>
              )}

              {savedNotice && (
                <p className="inline-flex w-full items-center gap-1.5 rounded-lg border border-verified/30 bg-verified/10 px-3 py-2 text-xs text-verified">
                  <Check className="h-3.5 w-3.5 shrink-0" />
                  {savedNotice}
                </p>
              )}
            </div>

            <DialogFooter>
              <div className="flex items-center gap-1.5">
                {envelope && (
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={handleRemoveKey}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove
                  </Button>
                )}
                {envelope?.mode === "passphrase" && isUnlocked && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleLockSession}
                  >
                    <Lock className="h-3.5 w-3.5" />
                    Lock
                  </Button>
                )}
              </div>

              <Button type="submit" size="sm" disabled={isSaving}>
                {isSaving ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Encrypting…
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Encrypt & save
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
