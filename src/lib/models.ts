export interface GroqLiveModel {
  id: string;
  name: string;
  ownedBy: string;
  contextWindow?: number;
  maxCompletionTokens?: number;
}

/**
 * Endpoints on `/openai/v1/models` that use non-chat routes
 * (`/audio/transcriptions`, `/audio/speech`, `/embeddings`) or tiny 512-token prompt classifiers.
 */
function isNonChatEndpoint(model: {
  id: string;
  context_window?: number;
}): boolean {
  if (/whisper|orpheus|playai|tts|embed|prompt-guard|llama-guard|safeguard/i.test(model.id)) {
    return true;
  }
  if (typeof model.context_window === "number" && model.context_window <= 512) {
    return true;
  }
  return false;
}

function formatModelDisplayName(id: string): string {
  const rawSlug = id.includes("/") ? id.split("/").pop()! : id;
  return rawSlug
    .split("-")
    .map((token) => {
      if (/^\d+(\.\d+)?[bkm]$/i.test(token)) return token.toUpperCase();
      if (/^(gpt|oss|moe|lpu|it|instruct|versatile|instant)$/i.test(token)) {
        return /^(gpt|oss|moe|lpu|it)$/i.test(token)
          ? token.toUpperCase()
          : token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
      }
      return token.charAt(0).toUpperCase() + token.slice(1);
    })
    .join(" ");
}

export function formatContextWindow(tokens?: number): string | null {
  if (!tokens || tokens <= 0) return null;
  if (tokens >= 1024) {
    return `${Math.round(tokens / 1024)}k ctx`;
  }
  return `${tokens} ctx`;
}

/**
 * Fetches all active chat-capable models directly from Groq using the user's API key.
 * No hardcoded fallback models — always reflects the exact API key's permissions and Groq's live catalog.
 */
export async function fetchModelsForApiKey(
  apiKey: string
): Promise<GroqLiveModel[]> {
  const trimmed = apiKey.trim();
  if (!trimmed) return [];

  const res = await fetch("https://api.groq.com/openai/v1/models", {
    method: "GET",
    headers: {
      Authorization: `Bearer ${trimmed}`,
    },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error("Groq rejected this API key (401 Unauthorized).");
  }

  if (!res.ok) {
    throw new Error(`Failed to load models from Groq (HTTP ${res.status}).`);
  }

  const payload = (await res.json()) as {
    data?: Array<{
      id: string;
      owned_by?: string;
      context_window?: number;
      max_completion_tokens?: number;
      active?: boolean;
    }>;
  };

  const models = (payload.data ?? [])
    .filter((m) => Boolean(m.id) && m.active !== false && !isNonChatEndpoint(m))
    .map(
      (m): GroqLiveModel => ({
        id: m.id,
        name: formatModelDisplayName(m.id),
        ownedBy: m.owned_by || "Groq",
        contextWindow: m.context_window,
        maxCompletionTokens: m.max_completion_tokens,
      })
    );

  // Sort larger context window & larger completion budget first, then alphabetically
  return models.sort((a, b) => {
    const ctxDiff = (b.contextWindow ?? 0) - (a.contextWindow ?? 0);
    if (ctxDiff !== 0) return ctxDiff;
    const maxTokDiff =
      (b.maxCompletionTokens ?? 0) - (a.maxCompletionTokens ?? 0);
    if (maxTokDiff !== 0) return maxTokDiff;
    return a.id.localeCompare(b.id);
  });
}
