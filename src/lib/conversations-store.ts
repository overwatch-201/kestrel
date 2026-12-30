import type { UIMessage } from "ai";

export interface ConversationThread {
  id: string;
  title: string;
  aiTitled?: boolean;
  modelId: string;
  messages: UIMessage[];
  createdAt: number;
  updatedAt: number;
}

const THREADS_KEY = "aether_conversations_v1";
const MAX_THREADS = 50;

const ATTACHMENT_BLOCK_RE =
  /<attachment\s+name="([^"]+)"\s+meta="([^"]+)">[\s\S]*?<\/attachment>/g;
const REPLY_CONTEXT_RE =
  /<reply_context(?:\s+[^>]*)?>[\s\S]*?<\/reply_context>/g;

function hasChromeStorage(): boolean {
  return (
    typeof chrome !== "undefined" &&
    Boolean(chrome.storage && chrome.storage.local)
  );
}

function prettifyFilename(filename: string): string {
  return filename
    .replace(/\.[a-z0-9]{1,6}$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function deriveThreadTitle(messages: UIMessage[]): string {
  const firstUser = messages.find((m) => m.role === "user");
  if (!firstUser) return "New conversation";

  const textPart = firstUser.parts.find((p) => p.type === "text");
  const raw = textPart && "text" in textPart ? textPart.text.trim() : "";

  const attachmentNames: string[] = [];
  const cleanPrompt = raw
    .replace(ATTACHMENT_BLOCK_RE, (_, name: string) => {
      attachmentNames.push(name);
      return "";
    })
    .replace(REPLY_CONTEXT_RE, "")
    .replace(/\s+/g, " ")
    .trim();

  // Also inspect image file parts if no text/document attachment
  for (const part of firstUser.parts) {
    if (part.type === "file" && "filename" in part && part.filename) {
      attachmentNames.push(part.filename);
    }
  }

  const isGenericFileQuestion =
    !cleanPrompt ||
    (cleanPrompt.length <= 48 &&
      /\b(this|it|here|attached|file|document|notes|paper|pdf|summary|summarize|explain|review)\b/i.test(
        cleanPrompt
      ));

  let candidate = "";
  if (attachmentNames.length > 0 && isGenericFileQuestion) {
    candidate = prettifyFilename(attachmentNames[0]) || attachmentNames[0];
  } else if (attachmentNames.length > 0 && cleanPrompt) {
    const baseName = prettifyFilename(attachmentNames[0]);
    candidate =
      cleanPrompt.length <= 28
        ? `${baseName} — ${cleanPrompt}`
        : cleanPrompt;
  } else {
    candidate = cleanPrompt;
  }

  if (!candidate) return "New conversation";
  return candidate.length > 44 ? `${candidate.slice(0, 44).trim()}…` : candidate;
}

export async function loadConversations(): Promise<ConversationThread[]> {
  if (typeof window === "undefined") return [];

  let raw: string | null = null;
  if (hasChromeStorage()) {
    raw = await new Promise<string | null>((resolve) => {
      chrome.storage.local.get([THREADS_KEY], (res) => {
        const val = res?.[THREADS_KEY];
        resolve(
          typeof val === "string" ? val : window.localStorage.getItem(THREADS_KEY)
        );
      });
    });
  } else {
    raw = window.localStorage.getItem(THREADS_KEY);
  }

  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as ConversationThread[];
    if (!Array.isArray(parsed)) return [];

    // Auto-heal any earlier threads whose title leaked `<attachment name=...`
    let healedAny = false;
    const normalized = parsed.map((thread) => {
      if (
        !thread.title ||
        thread.title.includes("<attachment") ||
        thread.title.includes("<reply_context") ||
        thread.title === "New conversation"
      ) {
        const cleanTitle = deriveThreadTitle(thread.messages ?? []);
        if (cleanTitle !== thread.title) {
          healedAny = true;
          return { ...thread, title: cleanTitle };
        }
      }
      return thread;
    });

    const sorted = normalized.sort((a, b) => b.updatedAt - a.updatedAt);
    if (healedAny) {
      saveConversations(sorted).catch(() => {});
    }
    return sorted;
  } catch {
    return [];
  }
}

export async function saveConversations(
  threads: ConversationThread[]
): Promise<void> {
  if (typeof window === "undefined") return;
  const trimmed = [...threads]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_THREADS);
  const serialized = JSON.stringify(trimmed);
  window.localStorage.setItem(THREADS_KEY, serialized);
  if (hasChromeStorage()) {
    await new Promise<void>((resolve) => {
      chrome.storage.local.set({ [THREADS_KEY]: serialized }, () => resolve());
    });
  }
}
