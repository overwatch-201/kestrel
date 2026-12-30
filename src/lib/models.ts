export type ModelProviderKind = "groq" | "openrouter";

export interface GroqLiveModel {
  /** Composite ID (`groq:<id>` or `openrouter:<id>`) or raw Groq ID */
  id: string;
  rawModelId: string;
  provider: ModelProviderKind;
  name: string;
  ownedBy: string;
  contextWindow?: number;
  maxCompletionTokens?: number;
  note?: string;
}

function isNonChatEndpoint(model: {
  id: string;
  context_window?: number;
}): boolean {
  if (
    /whisper|orpheus|playai|tts|embed|prompt-guard|llama-guard|safeguard|lyria/i.test(
      model.id
    )
  ) {
    return true;
  }
  if (typeof model.context_window === "number" && model.context_window <= 512) {
    return true;
  }
  return false;
}

function formatModelDisplayName(id: string): string {
  const withoutTag = id.replace(/:free$/i, "");
  const rawSlug = withoutTag.includes("/")
    ? withoutTag.split("/").pop()!
    : withoutTag;
  return rawSlug
    .replace(/^~/, "")
    .split("-")
    .map((token) => {
      if (/^\d+(\.\d+)?[bkm]$/i.test(token)) return token.toUpperCase();
      if (/^(gpt|oss|moe|lpu|it|vl|glm)$/i.test(token)) {
        return token.toUpperCase();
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

export function parseCompositeModelId(modelId: string): {
  provider: ModelProviderKind;
  rawModelId: string;
} {
  if (modelId.startsWith("openrouter:")) {
    return {
      provider: "openrouter",
      rawModelId: modelId.slice("openrouter:".length),
    };
  }
  if (modelId.startsWith("groq:")) {
    return {
      provider: "groq",
      rawModelId: modelId.slice("groq:".length),
    };
  }
  return {
    provider: "groq",
    rawModelId: modelId,
  };
}

export async function fetchGroqModels(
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
    .map((m): GroqLiveModel => {
      const isStrictOpenAiOss = /^openai\/gpt-oss/i.test(m.id);
      return {
        id: `groq:${m.id}`,
        rawModelId: m.id,
        provider: "groq",
        name: formatModelDisplayName(m.id),
        ownedBy: `${m.owned_by || "Groq"} · Groq`,
        contextWindow: m.context_window,
        maxCompletionTokens: m.max_completion_tokens,
        ...(isStrictOpenAiOss ? { note: "OpenAI strict policy" } : {}),
      };
    });

  // Sort non-OpenAI-strict large-context models (like Qwen / Llama / Kimi) first so false-positive refusals are avoided by default
  return models.sort((a, b) => {
    const aStrict = a.note ? 1 : 0;
    const bStrict = b.note ? 1 : 0;
    if (aStrict !== bStrict) return aStrict - bStrict;
    const ctxDiff = (b.contextWindow ?? 0) - (a.contextWindow ?? 0);
    if (ctxDiff !== 0) return ctxDiff;
    return a.rawModelId.localeCompare(b.rawModelId);
  });
}

export async function fetchOpenRouterModels(
  apiKey: string
): Promise<GroqLiveModel[]> {
  const trimmed = apiKey.trim();
  if (!trimmed) return [];

  const res = await fetch("https://openrouter.ai/api/v1/models", {
    method: "GET",
    headers: {
      Authorization: `Bearer ${trimmed}`,
    },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    throw new Error(
      `Failed to load models from OpenRouter (HTTP ${res.status}).`
    );
  }

  const payload = (await res.json()) as {
    data?: Array<{
      id: string;
      name?: string;
      context_length?: number;
      top_provider?: { max_completion_tokens?: number };
      pricing?: { prompt?: string; completion?: string };
    }>;
  };

  // Surface all free models (:free / $0 pricing) + notable unrestricted open-weight models (Venice / Dolphin / Hermes / Mistral / Qwen / DeepSeek)
  const curatedOpenRe =
    /venice|uncensored|dolphin|hermes-3|mistral-nemo|qwen|deepseek/i;

  const filtered = (payload.data ?? []).filter((m) => {
    if (!m.id || isNonChatEndpoint({ id: m.id, context_window: m.context_length })) {
      return false;
    }
    const isFree =
      m.id.endsWith(":free") ||
      m.id === "openrouter/free" ||
      (m.pricing !== undefined &&
        Number(m.pricing.prompt) === 0 &&
        Number(m.pricing.completion) === 0);
    return isFree || curatedOpenRe.test(m.id);
  });

  return filtered
    .map((m): GroqLiveModel => {
      const isFree =
        m.id.endsWith(":free") ||
        m.id === "openrouter/free" ||
        (m.pricing !== undefined &&
          Number(m.pricing.prompt) === 0 &&
          Number(m.pricing.completion) === 0);

      const cleanName = m.name
        ? m.name.replace(/\s*\(free\)\s*/i, "").trim()
        : formatModelDisplayName(m.id);

      return {
        id: `openrouter:${m.id}`,
        rawModelId: m.id,
        provider: "openrouter",
        name: cleanName,
        ownedBy: isFree ? "OpenRouter · Free" : "OpenRouter",
        contextWindow: m.context_length,
        maxCompletionTokens: m.top_provider?.max_completion_tokens,
        note: isFree ? "Free" : undefined,
      };
    })
    .sort((a, b) => {
      const aFree = a.note === "Free" ? 0 : 1;
      const bFree = b.note === "Free" ? 0 : 1;
      if (aFree !== bFree) return aFree - bFree;
      return (b.contextWindow ?? 0) - (a.contextWindow ?? 0);
    })
    .slice(0, 35);
}

export async function fetchModelsForKeys(keys: {
  groqApiKey?: string;
  openrouterApiKey?: string;
}): Promise<GroqLiveModel[]> {
  const tasks: Promise<GroqLiveModel[]>[] = [];
  if (keys.groqApiKey?.trim()) {
    tasks.push(fetchGroqModels(keys.groqApiKey));
  }
  if (keys.openrouterApiKey?.trim()) {
    tasks.push(fetchOpenRouterModels(keys.openrouterApiKey));
  }
  if (tasks.length === 0) return [];

  const settled = await Promise.allSettled(tasks);
  const combined: GroqLiveModel[] = [];
  const errors: string[] = [];

  for (const res of settled) {
    if (res.status === "fulfilled") {
      combined.push(...res.value);
    } else {
      errors.push(
        res.reason instanceof Error ? res.reason.message : String(res.reason)
      );
    }
  }

  if (combined.length === 0 && errors.length > 0) {
    throw new Error(errors[0]);
  }
  return combined;
}

/** Backwards-compatible single-key helper */
export async function fetchModelsForApiKey(
  apiKey: string
): Promise<GroqLiveModel[]> {
  return fetchGroqModels(apiKey);
}
