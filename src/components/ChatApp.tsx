"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import {
  AlertCircle,
  ArrowUp,
  Check,
  ChevronDown,
  CornerUpLeft,
  FileCode2,
  FileText,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Mic,
  Moon,
  PanelLeft,
  Paperclip,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import {
  decryptSecrets,
  getVaultEnvelope,
  isPassphraseSessionUnlocked,
  type EncryptedVaultEnvelope,
  type StoredSecrets,
} from "@/lib/crypto-vault";
import {
  fetchModelsForKeys,
  formatContextWindow,
  type GroqLiveModel,
  type ModelProviderKind,
} from "@/lib/models";
import {
  deriveThreadTitle,
  loadConversations,
  saveConversations,
  type ConversationThread,
} from "@/lib/conversations-store";
import { runChatStream, type PageContextPayload } from "@/lib/ai-engine";
import { generateSmartThreadTitle } from "@/lib/title-generator";
import {
  buildMessagePayloadFromAttachments,
  prepareAttachment,
  type PreparedAttachment,
} from "@/lib/attachments";
import { KestrelMark } from "@/components/KestrelMark";
import { KeyVaultModal } from "@/components/KeyVaultModal";
import { MessageList, type ReplyReference } from "@/components/MessageList";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export interface ChatAppProps {
  isExtension?: boolean;
}

const THEME_STORAGE_KEY = "aether_theme_v1";
const SELECTED_MODEL_STORAGE_KEY = "aether_selected_model_v1";
const PROVIDER_LABELS: Record<ModelProviderKind, string> = {
  groq: "Groq",
  openrouter: "OpenRouter",
};

function makeThreadId(): string {
  return `thread_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function captureActiveChromeTab(): Promise<PageContextPayload | null> {
  if (typeof chrome === "undefined" || !chrome.tabs || !chrome.scripting) {
    return null;
  }

  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (!tab?.id || !tab.url || !/^https?:/i.test(tab.url)) {
      return null;
    }

    const injected = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        // Prefer <article> or <main> and strip ads/sidebars/footers so ad spam never triggers model refusals
        const rootCandidate =
          document.querySelector("article") ||
          document.querySelector("main") ||
          document.body;
        if (!rootCandidate) {
          return {
            title: document.title || "",
            url: window.location.href,
            content: "",
          };
        }

        const clone = rootCandidate.cloneNode(true) as HTMLElement;
        clone
          .querySelectorAll(
            'script, style, noscript, iframe, nav, footer, aside, [role="banner"], [role="complementary"], [class*="ad-"], [id*="ad-"], [class*="ads"], [class*="popup"], [class*="sponsor"], [class*="banner"]'
          )
          .forEach((el) => el.remove());

        const text = (clone.innerText || clone.textContent || "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 8000);
        return {
          title: document.title || "",
          url: window.location.href,
          content: text,
        };
      },
    });

    return injected?.[0]?.result ?? null;
  } catch {
    return null;
  }
}

export function ChatApp({ isExtension = false }: ChatAppProps) {
  const [threads, setThreads] = useState<ConversationThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string>(() =>
    makeThreadId()
  );
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  // Strictly dynamic models fetched from the user's API keys — zero hardcoded defaults
  const [availableModels, setAvailableModels] = useState<GroqLiveModel[]>([]);
  const [modelId, setModelId] = useState<string>("");
  const [modelFilter, setModelFilter] = useState<"all" | "open" | "free">(
    "all"
  );
  const [isLoadingModels, setIsLoadingModels] = useState<boolean>(false);
  // T3-style two-level picker: choose a provider, then one of its models
  const [providerTab, setProviderTab] = useState<ModelProviderKind | null>(
    null
  );

  const [webSearchEnabled, setWebSearchEnabled] = useState<boolean>(true);
  const [includeTabContext, setIncludeTabContext] = useState<boolean>(false);
  const [activeTabPreview, setActiveTabPreview] =
    useState<PageContextPayload | null>(null);

  const [envelope, setEnvelope] = useState<EncryptedVaultEnvelope | null>(null);
  const [vaultUnlocked, setVaultUnlocked] = useState<boolean>(false);
  const [keyModalOpen, setKeyModalOpen] = useState<boolean>(false);

  const [input, setInput] = useState<string>("");
  const [replyReference, setReplyReference] = useState<ReplyReference | null>(
    null
  );
  const [attachments, setAttachments] = useState<PreparedAttachment[]>([]);
  const [isProcessingFiles, setIsProcessingFiles] = useState<boolean>(false);
  const [isDraggingOver, setIsDraggingOver] = useState<boolean>(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const titlingInFlightRef = useRef<Set<string>>(new Set());

  const currentModel =
    availableModels.find((m) => m.id === modelId) ?? availableModels[0] ?? null;

  const runtimeConfigRef = useRef({
    modelId: currentModel?.id || modelId,
    modelSupportsTools: currentModel?.supportsTools ?? true,
    webSearchEnabled,
    includeTabContext,
    isExtension,
  });
  runtimeConfigRef.current = {
    modelId: currentModel?.id || modelId,
    modelSupportsTools: currentModel?.supportsTools ?? true,
    webSearchEnabled,
    includeTabContext,
    isExtension,
  };

  const syncModelsFromSecrets = useCallback(
    async (secrets: Pick<StoredSecrets, "groqApiKey" | "openrouterApiKey">) => {
      setIsLoadingModels(true);
      try {
        const liveModels = await fetchModelsForKeys({
          groqApiKey: secrets.groqApiKey,
          openrouterApiKey: secrets.openrouterApiKey,
        });
        setAvailableModels(liveModels);

        const savedModel =
          typeof window !== "undefined"
            ? window.localStorage.getItem(SELECTED_MODEL_STORAGE_KEY)
            : null;

        setModelId((curr) => {
          const matchesId = (candidate: string | null) =>
            candidate
              ? liveModels.find(
                  (m) => m.id === candidate || m.rawModelId === candidate
                )?.id
              : undefined;

          const keptCurr = matchesId(curr);
          if (keptCurr) return keptCurr;

          const keptSaved = matchesId(savedModel);
          if (keptSaved) return keptSaved;

          const firstId = liveModels[0]?.id ?? "";
          if (firstId && typeof window !== "undefined") {
            window.localStorage.setItem(SELECTED_MODEL_STORAGE_KEY, firstId);
          }
          return firstId;
        });
      } catch (err) {
        setAvailableModels([]);
        setModelId("");
        setLocalError(
          err instanceof Error
            ? err.message
            : "Could not fetch models for your API key."
        );
      } finally {
        setIsLoadingModels(false);
      }
    },
    []
  );

  const handleRefreshModels = useCallback(async () => {
    setLocalError(null);
    const secrets = await decryptSecrets().catch(() => null);
    if (secrets?.groqApiKey || secrets?.openrouterApiKey) {
      await syncModelsFromSecrets(secrets);
    } else {
      setKeyModalOpen(true);
    }
  }, [syncModelsFromSecrets]);

  function selectModel(nextId: string) {
    setModelId(nextId);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(SELECTED_MODEL_STORAGE_KEY, nextId);
    }
  }

  useEffect(() => {
    const savedTheme =
      typeof window !== "undefined"
        ? (window.localStorage.getItem(THEME_STORAGE_KEY) as
            | "dark"
            | "light"
            | null)
        : null;
    const initialTheme = savedTheme === "light" ? "light" : "dark";
    setTheme(initialTheme);
    document.documentElement.classList.toggle("dark", initialTheme === "dark");

    getVaultEnvelope().then(async (env) => {
      setEnvelope(env);
      if (env) {
        const unlocked =
          env.mode === "device" ? true : isPassphraseSessionUnlocked();
        setVaultUnlocked(unlocked);
        if (unlocked) {
          const secrets = await decryptSecrets().catch(() => null);
          if (secrets?.groqApiKey || secrets?.openrouterApiKey) {
            await syncModelsFromSecrets(secrets);
          }
        }
      }
    });

    loadConversations().then((loaded) => {
      setThreads(loaded);
    });
  }, [syncModelsFromSecrets]);

  useEffect(() => {
    if (
      !isExtension &&
      typeof window !== "undefined" &&
      window.innerWidth >= 1024
    ) {
      setSidebarOpen(true);
    }
  }, [isExtension]);

  useEffect(() => {
    if (!isExtension || !includeTabContext) {
      setActiveTabPreview(null);
      return;
    }
    captureActiveChromeTab().then((ctx) => setActiveTabPreview(ctx));
  }, [isExtension, includeTabContext]);

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.classList.toggle("dark", next === "dark");
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  }

  const transport = useMemo(() => {
    return new DefaultChatTransport({
      api: "/api/chat",
      fetch: async (url, init) => {
        const secrets = await decryptSecrets();
        if (!secrets?.groqApiKey && !secrets?.openrouterApiKey) {
          throw new Error(
            "No decrypted API key available. Click the Key button to insert or unlock your key."
          );
        }

        const cfg = runtimeConfigRef.current;
        const parsedBody = init?.body
          ? (JSON.parse(String(init.body)) as { messages: UIMessage[] })
          : { messages: [] };

        let pageContext: PageContextPayload | null = null;
        if (cfg.isExtension && cfg.includeTabContext) {
          pageContext = await captureActiveChromeTab();
        }

        if (cfg.isExtension && !secrets.vercelAppUrl) {
          return runChatStream({
            messages: parsedBody.messages,
            groqApiKey: secrets.groqApiKey,
            openrouterApiKey: secrets.openrouterApiKey,
            customSystemPrompt: secrets.customSystemPrompt,
            tavilyApiKey: secrets.tavilyApiKey,
            modelId: cfg.modelId,
            modelSupportsTools: cfg.modelSupportsTools,
            webSearchEnabled: cfg.webSearchEnabled,
            pageContext,
            abortSignal: init?.signal ?? undefined,
          });
        }

        const endpoint =
          cfg.isExtension && secrets.vercelAppUrl
            ? `${secrets.vercelAppUrl.replace(/\/$/, "")}/api/chat`
            : String(url);

        const headers = new Headers(init?.headers);
        headers.set("Content-Type", "application/json");
        if (secrets.groqApiKey) {
          headers.set("x-groq-api-key", secrets.groqApiKey);
        }
        if (secrets.openrouterApiKey) {
          headers.set("x-openrouter-api-key", secrets.openrouterApiKey);
        }
        if (secrets.tavilyApiKey) {
          headers.set("x-tavily-api-key", secrets.tavilyApiKey);
        }

        return fetch(endpoint, {
          ...init,
          headers,
          body: JSON.stringify({
            ...parsedBody,
            modelId: cfg.modelId,
            modelSupportsTools: cfg.modelSupportsTools,
            customSystemPrompt: secrets.customSystemPrompt,
            webSearchEnabled: cfg.webSearchEnabled,
            pageContext,
          }),
        });
      },
    });
  }, []);

  const {
    messages,
    setMessages,
    sendMessage,
    regenerate,
    stop,
    status,
    error,
    clearError,
  } = useChat({
    transport,
  });

  useEffect(() => {
    if (messages.length === 0) return;

    setThreads((prev) => {
      const now = Date.now();
      const existingIdx = prev.findIndex((t) => t.id === activeThreadId);
      const existing = existingIdx >= 0 ? prev[existingIdx] : undefined;
      const keepAiTitle = Boolean(existing?.aiTitled && existing?.title);

      const nextThread: ConversationThread = {
        id: activeThreadId,
        title: keepAiTitle ? existing!.title : deriveThreadTitle(messages),
        aiTitled: existing?.aiTitled,
        modelId,
        messages,
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now,
      };

      const updated =
        existingIdx >= 0
          ? prev.map((t, idx) => (idx === existingIdx ? nextThread : t))
          : [nextThread, ...prev];

      saveConversations(updated);
      return updated;
    });
  }, [messages, activeThreadId, modelId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, status]);

  // Generate a concise 3–5 word AI conversation title once the first assistant reply completes
  useEffect(() => {
    if (status !== "ready" || messages.length < 2) return;
    const currentThread = threads.find((t) => t.id === activeThreadId);
    if (currentThread?.aiTitled) return;
    if (titlingInFlightRef.current.has(activeThreadId)) return;

    const firstUser = messages.find((m) => m.role === "user");
    const firstAssistant = messages.find((m) => m.role === "assistant");
    if (!firstUser || !firstAssistant) return;

    const firstUserText = firstUser.parts
      .filter((p) => p.type === "text")
      .map((p) => ("text" in p ? p.text : ""))
      .join("\n");
    const firstAssistantText = firstAssistant.parts
      .filter((p) => p.type === "text")
      .map((p) => ("text" in p ? p.text : ""))
      .join("\n");

    if (!firstAssistantText.trim()) return;

    const targetThreadId = activeThreadId;
    titlingInFlightRef.current.add(targetThreadId);

    (async () => {
      try {
        const secrets = await decryptSecrets().catch(() => null);
        if (!secrets?.groqApiKey && !secrets?.openrouterApiKey) return;

        // Pick fastest available model on the key so titling costs ~50 tokens on a separate TPM bucket
        const fastModel =
          availableModels.find((m) =>
            /qwen|20b|8b|instant|free/i.test(m.rawModelId)
          )?.id || modelId;

        let generatedTitle: string | null = null;
        if (isExtension && !secrets.vercelAppUrl) {
          generatedTitle = await generateSmartThreadTitle({
            groqApiKey: secrets.groqApiKey,
            openrouterApiKey: secrets.openrouterApiKey,
            modelId: fastModel,
            firstUserText,
            firstAssistantText,
          });
        } else {
          const endpoint =
            isExtension && secrets.vercelAppUrl
              ? `${secrets.vercelAppUrl.replace(/\/$/, "")}/api/title`
              : "/api/title";
          const headers: Record<string, string> = {
            "Content-Type": "application/json",
          };
          if (secrets.groqApiKey) {
            headers["x-groq-api-key"] = secrets.groqApiKey;
          }
          if (secrets.openrouterApiKey) {
            headers["x-openrouter-api-key"] = secrets.openrouterApiKey;
          }
          const res = await fetch(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify({
              modelId: fastModel,
              firstUserText,
              firstAssistantText,
            }),
          });
          if (res.ok) {
            const data = (await res.json()) as { title?: string | null };
            generatedTitle = data.title ?? null;
          }
        }

        if (generatedTitle) {
          setThreads((prev) => {
            const updated = prev.map((t) =>
              t.id === targetThreadId
                ? { ...t, title: generatedTitle!, aiTitled: true }
                : t
            );
            saveConversations(updated);
            return updated;
          });
        }
      } finally {
        titlingInFlightRef.current.delete(targetThreadId);
      }
    })();
  }, [status, messages, activeThreadId, threads, availableModels, modelId, isExtension]);

  const hasEncryptedKey = Boolean(
    envelope?.hasGroqKey || envelope?.hasOpenRouterKey
  );
  const isKeyReady =
    hasEncryptedKey && (envelope?.mode === "device" || vaultUnlocked);

  const providerHasKey: Record<ModelProviderKind, boolean> = {
    groq: Boolean(envelope?.hasGroqKey),
    openrouter: Boolean(envelope?.hasOpenRouterKey),
  };
  const activeProvider: ModelProviderKind =
    providerTab ??
    currentModel?.provider ??
    (providerHasKey.groq ? "groq" : "openrouter");

  const providerModelCounts = useMemo(() => {
    const counts: Record<ModelProviderKind, number> = { groq: 0, openrouter: 0 };
    for (const m of availableModels) counts[m.provider] += 1;
    return counts;
  }, [availableModels]);

  const filteredModels = useMemo(() => {
    const ofProvider = availableModels.filter(
      (m) => m.provider === activeProvider
    );
    if (modelFilter === "open") {
      return ofProvider.filter((m) => m.restrictionLevel !== "strict");
    }
    if (modelFilter === "free") {
      return ofProvider.filter((m) => m.isFree);
    }
    return ofProvider;
  }, [availableModels, modelFilter, activeProvider]);

  async function handleRetryMessage(targetMessageId?: string) {
    if (messages.length === 0) return;
    setLocalError(null);
    clearError();
    if (!hasEncryptedKey || !isKeyReady) {
      setKeyModalOpen(true);
      return;
    }
    await regenerate(
      targetMessageId ? { messageId: targetMessageId } : undefined
    );
  }

  async function handleIncomingFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setLocalError(null);
    setIsProcessingFiles(true);
    try {
      const secrets = await decryptSecrets().catch(() => null);
      const prepared: PreparedAttachment[] = [];
      for (const file of files) {
        const item = await prepareAttachment(file, {
          groqApiKey: secrets?.groqApiKey,
        });
        prepared.push(item);
      }
      setAttachments((prev) => [...prev, ...prepared]);
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : "Could not attach selected file."
      );
    } finally {
      setIsProcessingFiles(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function submitPrompt(promptText: string) {
    const trimmed = promptText.trim();
    if (!trimmed && attachments.length === 0) return;

    setLocalError(null);
    clearError();

    if (!hasEncryptedKey || !isKeyReady) {
      setKeyModalOpen(true);
      setLocalError(
        !hasEncryptedKey
          ? "Insert your Groq API key to load your available models and start chatting."
          : "Unlock your passphrase-protected key to load your models."
      );
      return;
    }

    if (!currentModel) {
      setLocalError(
        isLoadingModels
          ? "Models are still loading from your Groq account—try again in a moment."
          : "No active chat models found on your Groq API key. Check model permissions in console.groq.com."
      );
      return;
    }

    const payload = buildMessagePayloadFromAttachments(trimmed, attachments);
    const replyBlock = replyReference
      ? `<reply_context id="${replyReference.messageId}" author="${replyReference.author}">\n${replyReference.excerpt}\n</reply_context>\n\n`
      : "";

    setInput("");
    setAttachments([]);
    setReplyReference(null);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }

    await sendMessage({
      text: `${replyBlock}${payload.text}`,
      ...(payload.files ? { files: payload.files } : {}),
    });
  }

  function handleNewChat() {
    if (status === "streaming" || status === "submitted") {
      stop();
    }
    setActiveThreadId(makeThreadId());
    setMessages([]);
    setReplyReference(null);
    setAttachments([]);
    setLocalError(null);
    clearError();
    if (isExtension || window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
  }

  function handleSelectThread(thread: ConversationThread) {
    if (status === "streaming" || status === "submitted") {
      stop();
    }
    setActiveThreadId(thread.id);
    setReplyReference(null);
    const matched = thread.modelId
      ? availableModels.find(
          (m) => m.id === thread.modelId || m.rawModelId === thread.modelId
        )
      : undefined;
    if (matched) {
      selectModel(matched.id);
    } else if (availableModels[0]) {
      selectModel(availableModels[0].id);
    }
    setMessages(thread.messages);
    setLocalError(null);
    clearError();
    if (isExtension || window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
  }

  function handleDeleteThread(id: string, e: React.MouseEvent) {
    e.stopPropagation();
    const updated = threads.filter((t) => t.id !== id);
    setThreads(updated);
    saveConversations(updated);
    if (id === activeThreadId) {
      setActiveThreadId(makeThreadId());
      setMessages([]);
    }
  }

  const displayedError = localError || error?.message || null;

  return (
    <TooltipProvider delayDuration={250}>
      <div className="flex h-screen w-full overflow-hidden bg-background text-foreground">
        {sidebarOpen && (
          <div
            onClick={() => setSidebarOpen(false)}
            className={`fixed inset-0 z-30 bg-black/45 transition-opacity ${
              isExtension ? "" : "lg:hidden"
            }`}
          />
        )}

        <aside
          className={`${
            sidebarOpen ? "translate-x-0" : "-translate-x-full"
          } ${
            isExtension
              ? "fixed inset-y-0 left-0 z-40 w-64"
              : "fixed inset-y-0 left-0 z-40 w-64 lg:static lg:z-auto"
          } ${
            !sidebarOpen && !isExtension ? "lg:hidden" : ""
          } flex flex-col border-r border-border bg-sidebar transition-transform duration-200 ease-out`}
        >
          <div className="flex items-center justify-between px-3.5 h-13 border-b border-border">
            <div className="flex items-center gap-2">
              <KestrelMark className="h-4 w-4 text-primary" />
              <span className="text-[14px] font-semibold tracking-[-0.01em]">
                Kestrel
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setSidebarOpen(false)}
              className={isExtension ? "" : "lg:hidden"}
              aria-label="Close sidebar"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          <div className="p-2.5">
            <Button
              type="button"
              variant="secondary"
              className="w-full justify-start"
              onClick={handleNewChat}
            >
              <Plus className="h-3.5 w-3.5" />
              New chat
            </Button>
          </div>

          <nav
            aria-label="Conversation history"
            className="flex-1 overflow-y-auto px-2 py-1 space-y-0.5"
          >
            {threads.length === 0 ? (
              <p className="px-3 py-6 text-xs text-muted-foreground leading-relaxed">
                Conversations stay in your browser storage. Start a chat to save
                it here.
              </p>
            ) : (
              threads.map((thread) => {
                const active = thread.id === activeThreadId;
                return (
                  <div
                    key={thread.id}
                    onClick={() => handleSelectThread(thread)}
                    className={`group flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[13px] transition-colors duration-120 ${
                      active
                        ? "bg-accent text-foreground font-medium"
                        : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                    }`}
                  >
                    <span className="truncate">{thread.title}</span>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteThread(thread.id, e)}
                      className="opacity-0 group-hover:opacity-100 rounded-md p-1 text-muted-foreground hover:text-destructive transition-opacity cursor-pointer"
                      aria-label={`Delete ${thread.title}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </nav>

          <div className="border-t border-border px-3.5 py-3 text-xs text-muted-foreground flex items-center justify-between">
            <span>Local AES-256-GCM vault</span>
            {availableModels.length > 0 && (
              <span className="tabular-nums">
                {availableModels.length} models
              </span>
            )}
          </div>
        </aside>

        <div
          className="relative flex flex-1 flex-col min-w-0"
          onDragOver={(e) => {
            if (e.dataTransfer?.types?.includes("Files")) {
              e.preventDefault();
              setIsDraggingOver(true);
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) {
              setIsDraggingOver(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingOver(false);
            if (e.dataTransfer?.files?.length) {
              handleIncomingFiles(e.dataTransfer.files);
            }
          }}
        >
          {isDraggingOver && (
            <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-background/85">
              <div className="text-center space-y-1">
                <p className="text-sm font-medium text-foreground">
                  Drop files to attach
                </p>
                <p className="text-xs text-muted-foreground">
                  PDF, code, Markdown, CSV, JSON, text, audio, or images
                </p>
              </div>
            </div>
          )}
          <header className="flex items-center justify-between gap-2 h-13 border-b border-border bg-background px-3 sm:px-5 z-20">
            <div className="flex items-center gap-1 min-w-0">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => setSidebarOpen((v) => !v)}
                    aria-label="Toggle conversations"
                  >
                    <PanelLeft className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Conversations</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={handleNewChat}
                    aria-label="New chat"
                  >
                    <Plus className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>New chat</TooltipContent>
              </Tooltip>

            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={toggleTheme}
                    aria-label={
                      theme === "dark"
                        ? "Switch to warm paper light mode"
                        : "Switch to warm obsidian dark mode"
                    }
                  >
                    {theme === "dark" ? (
                      <Sun className="h-4 w-4" />
                    ) : (
                      <Moon className="h-4 w-4" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {theme === "dark" ? "Light paper theme" : "Dark ink theme"}
                </TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant={!hasEncryptedKey ? "default" : "secondary"}
                    size="sm"
                    onClick={() => setKeyModalOpen(true)}
                    aria-label="Open Encrypted API Key Vault"
                  >
                    {!hasEncryptedKey ? (
                      <>
                        <KeyRound className="h-3.5 w-3.5" />
                        <span>{isExtension ? "Key" : "Insert key"}</span>
                      </>
                    ) : !isKeyReady ? (
                      <>
                        <Lock className="h-3.5 w-3.5 text-primary" />
                        <span>Unlock</span>
                      </>
                    ) : (
                      <>
                        <KeyRound className="h-3.5 w-3.5 text-verified" />
                        <span className="hidden sm:inline">Encrypted key</span>
                        <span className="h-1.5 w-1.5 rounded-full bg-verified" />
                      </>
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {!hasEncryptedKey
                    ? "Encrypt your Groq API key locally"
                    : !isKeyReady
                    ? "Passphrase required to unlock key"
                    : "AES-256-GCM encrypted key active"}
                </TooltipContent>
              </Tooltip>
            </div>
          </header>

          <main className="flex-1 overflow-y-auto flex flex-col">
            <MessageList
              messages={messages}
              status={status}
              onRetryMessage={(msgId) => handleRetryMessage(msgId)}
              onReplyToMessage={(ref) => {
                setReplyReference(ref);
                setTimeout(() => textareaRef.current?.focus(), 20);
              }}
              onQuickPrompt={(prompt) => submitPrompt(prompt)}
              hasKey={hasEncryptedKey}
              onOpenKeyModal={() => setKeyModalOpen(true)}
              onInlineKeySaved={async (nextEnv, secrets) => {
                setEnvelope(nextEnv);
                setVaultUnlocked(Boolean(secrets));
                setLocalError(null);
                if (secrets?.groqApiKey || secrets?.openrouterApiKey) {
                  await syncModelsFromSecrets(secrets);
                }
              }}
              isExtension={isExtension}
            />
            <div ref={bottomRef} className="h-4 shrink-0" />
          </main>

          {displayedError && (
            <div className="mx-auto w-full max-w-[44rem] px-4 sm:px-6 pb-2">
              <div className="flex items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2 text-xs text-destructive">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span className="line-clamp-2">{displayedError}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {messages.length > 0 &&
                    status !== "streaming" &&
                    status !== "submitted" && (
                      <button
                        type="button"
                        onClick={() => handleRetryMessage()}
                        className="inline-flex items-center gap-1 rounded-lg border border-destructive/35 bg-destructive/15 px-2.5 py-1 text-xs font-medium text-destructive hover:bg-destructive/25 transition-colors cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Retry
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => {
                      setLocalError(null);
                      clearError();
                    }}
                    className="rounded-md p-1 hover:bg-destructive/15 cursor-pointer"
                    aria-label="Dismiss error"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}

          <footer className="w-full max-w-[44rem] mx-auto px-4 sm:px-6 pb-4 sm:pb-6 pt-1">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitPrompt(input);
              }}
              className="rounded-2xl border border-border bg-card transition-colors duration-150 focus-within:border-foreground/30"
            >
              {isExtension && includeTabContext && activeTabPreview && (
                <div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-1.5 text-xs text-muted-foreground bg-muted/45 first:rounded-t-2xl">
                  <span className="truncate">
                    Reading tab:{" "}
                    <strong className="font-medium text-foreground">
                      {activeTabPreview.title}
                    </strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => setIncludeTabContext(false)}
                    className="text-muted-foreground hover:text-foreground cursor-pointer"
                    aria-label="Stop sharing active tab"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* Quoted Message Reference Strip (Reply to Chat) */}
              {replyReference && (
                <div className="flex items-start justify-between gap-2.5 border-b border-border bg-muted/40 px-3.5 py-2 text-xs first:rounded-t-2xl">
                  <div className="flex items-start gap-2 min-w-0">
                    <CornerUpLeft className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <span className="font-medium text-foreground">
                        Replying to {replyReference.author}
                      </span>
                      <p className="text-muted-foreground line-clamp-2 leading-snug mt-0.5">
                        {replyReference.excerpt}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyReference(null)}
                    className="rounded-md p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground shrink-0 cursor-pointer"
                    aria-label="Cancel reply reference"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* Pending File / Image / Audio Attachments Row */}
              {(attachments.length > 0 || isProcessingFiles) && (
                <div className="flex items-center gap-2 overflow-x-auto px-3.5 pt-3 pb-1">
                  {attachments.map((att) => (
                    <div
                      key={att.id}
                      className="group relative flex items-center gap-2 rounded-xl border border-border bg-secondary/70 px-2.5 py-1.5 text-xs shrink-0"
                    >
                      {att.kind === "image" && att.imageDataUrl ? (
                        <img
                          src={att.imageDataUrl}
                          alt={att.name}
                          className="h-8 w-8 rounded-lg object-cover border border-border"
                        />
                      ) : att.kind === "audio" ? (
                        <Mic className="h-3.5 w-3.5 text-primary shrink-0" />
                      ) : att.kind === "code" ? (
                        <FileCode2 className="h-3.5 w-3.5 text-primary shrink-0" />
                      ) : (
                        <FileText className="h-3.5 w-3.5 text-primary shrink-0" />
                      )}

                      <div className="min-w-0 max-w-[150px]">
                        <div className="font-medium text-foreground truncate">
                          {att.name}
                        </div>
                        <div className="text-[10.5px] text-muted-foreground truncate">
                          {att.metaLabel}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setAttachments((prev) =>
                            prev.filter((item) => item.id !== att.id)
                          )
                        }
                        className="rounded-md p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
                        aria-label={`Remove ${att.name}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}

                  {isProcessingFiles && (
                    <div className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-secondary/50 px-3 py-2 text-xs text-muted-foreground shrink-0">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                      <span>Reading file…</span>
                    </div>
                  )}
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.txt,.md,.markdown,.json,.jsonl,.csv,.tsv,.yaml,.yml,.toml,.xml,.html,.css,.scss,.ts,.tsx,.js,.jsx,.mjs,.py,.rb,.go,.rs,.java,.kt,.swift,.c,.cpp,.h,.cs,.php,.sql,.sh,.log,.svg,image/*,audio/*"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    handleIncomingFiles(e.target.files);
                  }
                }}
              />

              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onPaste={(e) => {
                  const files = e.clipboardData?.files;
                  if (files && files.length > 0) {
                    e.preventDefault();
                    handleIncomingFiles(files);
                  }
                }}
                onChange={(e) => {
                  setInput(e.target.value);
                  e.target.style.height = "auto";
                  e.target.style.height = `${Math.min(
                    e.target.scrollHeight,
                    180
                  )}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    if (
                      status !== "streaming" &&
                      status !== "submitted" &&
                      !isProcessingFiles
                    ) {
                      submitPrompt(input);
                    }
                  }
                }}
                placeholder={
                  hasEncryptedKey
                    ? currentModel
                      ? `Message ${currentModel.name}, or drop a file…`
                      : "Reply to Kestrel…"
                    : "Insert your Groq API key first, then ask anything…"
                }
                aria-label="Message Kestrel"
                className="w-full resize-none bg-transparent px-4 pt-3.5 pb-1.5 text-[14.5px] text-foreground placeholder:text-muted-foreground focus:outline-none max-h-44 leading-relaxed"
              />

              <div className="@container flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
                <div className="flex items-center gap-1.5 min-w-0 shrink-0">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={isProcessingFiles}
                        aria-label="Attach PDF, code, text, audio, or image"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground transition-colors duration-150 cursor-pointer disabled:opacity-50"
                      >
                        <Paperclip className="h-3.5 w-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>
                      Attach PDF, code, CSV, audio, or image
                    </TooltipContent>
                  </Tooltip>

                  <button
                    type="button"
                    onClick={() => setWebSearchEnabled((v) => !v)}
                    aria-pressed={webSearchEnabled}
                    aria-label="Live search"
                    title="Live search"
                    className={`inline-flex h-7 items-center justify-center gap-1.5 rounded-full border px-2 @[30rem]:px-2.5 text-xs font-medium transition-colors duration-150 cursor-pointer ${
                      webSearchEnabled
                        ? "border-primary/35 bg-primary/12 text-primary"
                        : "border-border bg-transparent text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Globe className="h-3.5 w-3.5" />
                    <span className="hidden @[30rem]:inline">Live search</span>
                  </button>

                  {isExtension && (
                    <button
                      type="button"
                      onClick={() => setIncludeTabContext((v) => !v)}
                      aria-pressed={includeTabContext}
                      aria-label="Read active tab"
                      title="Read active tab"
                      className={`inline-flex h-7 items-center justify-center gap-1.5 rounded-full border px-2 @[30rem]:px-2.5 text-xs font-medium transition-colors duration-150 cursor-pointer ${
                        includeTabContext
                          ? "border-primary/35 bg-primary/12 text-primary"
                          : "border-border bg-transparent text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <FileText className="h-3.5 w-3.5" />
                      <span className="hidden @[30rem]:inline">Read active tab</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-end gap-1.5 min-w-0 flex-1">
                    {/* Dynamic API-Key Model Selector — zero hardcoded models */}
                    {!hasEncryptedKey || !isKeyReady ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setKeyModalOpen(true)}
                        className="h-7 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground min-w-0 max-w-full @[30rem]:max-w-[260px]"
                      >
                        <span className="truncate">
                          {!hasEncryptedKey
                            ? "Add key to load models"
                            : "Unlock key to load models"}
                        </span>
                      </Button>
                    ) : isLoadingModels && availableModels.length === 0 ? (
                      <div className="inline-flex items-center gap-1.5 px-2.5 text-xs text-muted-foreground">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Loading models…</span>
                      </div>
                    ) : (
                      <DropdownMenu
                        onOpenChange={(open) => {
                          if (open) setProviderTab(null);
                        }}
                      >
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 gap-1.5 rounded-full px-2.5 text-xs text-foreground font-medium min-w-0 max-w-full @[30rem]:max-w-[320px]"
                          >
                            {currentModel && (
                              <span className="hidden @[30rem]:inline shrink-0 text-muted-foreground font-normal">
                                {PROVIDER_LABELS[currentModel.provider]}
                                <span className="mx-1 text-border">/</span>
                              </span>
                            )}
                            <span className="truncate">
                              {currentModel
                                ? currentModel.name
                                : "No chat models enabled"}
                            </span>
                            {currentModel &&
                              currentModel.restrictionLevel !== "strict" && (
                                <span
                                  className={`hidden sm:inline-block rounded-full border px-1.5 py-0.2 text-[10px] font-medium ${
                                    currentModel.restrictionLevel === "unrestricted"
                                      ? "border-verified/35 bg-verified/12 text-verified"
                                      : "border-primary/30 bg-primary/10 text-primary"
                                  }`}
                                >
                                  {currentModel.restrictionLevel === "unrestricted"
                                    ? "Unrestricted"
                                    : "No Filter"}
                                </span>
                              )}
                            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          side="top"
                          align="end"
                          sideOffset={8}
                          className="w-84 max-h-[min(72vh,560px)] overflow-y-auto"
                        >
                          {/* Provider switcher — pick a provider, then a model */}
                          <div
                            role="tablist"
                            aria-label="Provider"
                            className="grid grid-cols-2 gap-1 p-1 mx-1 mt-1 mb-1.5 rounded-xl bg-secondary/60"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {(["groq", "openrouter"] as const).map((prov) => {
                              const active = activeProvider === prov;
                              const hasKey = providerHasKey[prov];
                              return (
                                <button
                                  key={prov}
                                  type="button"
                                  role="tab"
                                  aria-selected={active}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setProviderTab(prov);
                                  }}
                                  className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                                    active
                                      ? "bg-background text-foreground shadow-sm"
                                      : "text-muted-foreground hover:text-foreground"
                                  }`}
                                >
                                  <span>{PROVIDER_LABELS[prov]}</span>
                                  <span className="font-mono text-[10px] text-muted-foreground">
                                    {hasKey ? providerModelCounts[prov] : "no key"}
                                  </span>
                                </button>
                              );
                            })}
                          </div>

                          {/* Quick Restriction & Free Filter Tabs */}
                          <div
                            className="flex items-center gap-1 px-1.5 pt-1 pb-2 border-b border-border mb-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {(
                              [
                                { id: "all", label: "All" },
                                { id: "open", label: "No Restrictions" },
                                { id: "free", label: "Free Only" },
                              ] as const
                            ).map((tab) => (
                              <button
                                key={tab.id}
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setModelFilter(tab.id);
                                }}
                                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                                  modelFilter === tab.id
                                    ? "bg-accent text-foreground"
                                    : "text-muted-foreground hover:text-foreground"
                                }`}
                              >
                                {tab.label}
                              </button>
                            ))}
                          </div>

                          {!providerHasKey[activeProvider] ? (
                            <div className="px-3 py-3 space-y-2">
                              <p className="text-xs text-muted-foreground">
                                Add a {PROVIDER_LABELS[activeProvider]} key to use
                                its models alongside your other provider.
                              </p>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                onClick={() => setKeyModalOpen(true)}
                              >
                                <KeyRound className="h-3.5 w-3.5" />
                                Add {PROVIDER_LABELS[activeProvider]} key
                              </Button>
                            </div>
                          ) : filteredModels.length === 0 ? (
                            <div className="px-3 py-2.5 text-xs text-muted-foreground">
                              {providerModelCounts[activeProvider] === 0
                                ? `Couldn't load ${PROVIDER_LABELS[activeProvider]} models. Try Refresh below.`
                                : "No models match this filter."}
                            </div>
                          ) : (
                            filteredModels.map((m) => {
                              const selected = m.id === (currentModel?.id ?? modelId);
                              const ctxBadge = formatContextWindow(m.contextWindow);
                              const badgeClass =
                                m.restrictionLevel === "unrestricted"
                                  ? "border-verified/35 bg-verified/12 text-verified"
                                  : m.restrictionLevel === "open"
                                  ? "border-primary/30 bg-primary/10 text-primary"
                                  : "border-border bg-secondary text-muted-foreground";

                              return (
                                <DropdownMenuItem
                                  key={m.id}
                                  onSelect={() => selectModel(m.id)}
                                  className="flex items-start justify-between gap-2"
                                >
                                  <div className="space-y-0.5 min-w-0 flex-1">
                                    <div className="flex items-center justify-between gap-1.5">
                                      <span className="font-medium text-foreground truncate">
                                        {m.name}
                                      </span>
                                      <span
                                        className={`rounded-full border px-1.5 py-0.2 text-[10px] font-medium shrink-0 ${badgeClass}`}
                                      >
                                        {m.policyLabel}
                                      </span>
                                    </div>
                                    <p className="font-mono text-[11px] text-muted-foreground truncate">
                                      {m.ownedBy}
                                      {ctxBadge ? ` · ${ctxBadge}` : ""} ·{" "}
                                      {m.rawModelId}
                                    </p>
                                  </div>
                                  {selected && (
                                    <Check className="h-3.5 w-3.5 text-primary shrink-0 mt-1" />
                                  )}
                                </DropdownMenuItem>
                              );
                            })
                          )}

                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            onSelect={(e) => {
                              e.preventDefault();
                              handleRefreshModels();
                            }}
                            className="flex items-center gap-2 text-xs text-muted-foreground"
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${
                                isLoadingModels ? "animate-spin" : ""
                              }`}
                            />
                            <span>Refresh models from API key</span>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  {status === "streaming" || status === "submitted" ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="icon"
                      onClick={() => stop()}
                      aria-label="Stop generating"
                      className="shrink-0"
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      size="icon"
                      disabled={
                        (!input.trim() && attachments.length === 0) ||
                        isProcessingFiles
                      }
                      aria-label="Send message"
                      className="shrink-0"
                    >
                      <ArrowUp className="h-4 w-4 stroke-[2.25]" />
                    </Button>
                  )}
                </div>
              </div>
            </form>
          </footer>
        </div>

        <KeyVaultModal
          isOpen={keyModalOpen}
          onClose={() => setKeyModalOpen(false)}
          envelope={envelope}
          isUnlocked={vaultUnlocked}
          isExtension={isExtension}
          onVaultUpdated={async (nextEnvelope, secrets) => {
            setEnvelope(nextEnvelope);
            setVaultUnlocked(Boolean(secrets));
            if (secrets?.groqApiKey || secrets?.openrouterApiKey) {
              setLocalError(null);
              await syncModelsFromSecrets(secrets);
            } else {
              setAvailableModels([]);
              setModelId("");
            }
          }}
        />
      </div>
    </TooltipProvider>
  );
}
