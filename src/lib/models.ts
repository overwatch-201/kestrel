export type ModelProviderKind = "groq" | "openrouter";
export type RestrictionLevel = "unrestricted" | "open" | "strict";

export interface GroqLiveModel {
  /** Composite ID (`groq:<id>` or `openrouter:<id>`) */
  id: string;
  rawModelId: string;
  provider: ModelProviderKind;
  name: string;
  ownedBy: string;
  contextWindow?: number;
  maxCompletionTokens?: number;
  supportsTools: boolean;
  isFree: boolean;
  restrictionLevel: RestrictionLevel;
  /** Short clear label shown in the UI badge, e.g. "Unrestricted", "No Filter · Free", "Strict" */
  policyLabel: string;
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

// Explicit uncensored / abliterated / unrestricted creative-writing & roleplay weights
const EXPLICIT_UNRESTRICTED_RE =
  /uncensored|venice|dolphin|abliterated|unslop|cydonia|skyfall|lunaris|mythomax|lumimaid|euryale|rocinante|magnum|midnight|thedrummer\/|cognitivecomputations\/|sao10k\/|neversleep\/|gryphe\//i;

// Weights known to carry heavy baked-in refusal chains (OpenAI Harmony, Google Gemma safety, Particle, SDAIA ALLaM)
const STRICT_WEIGHTS_RE =
  /^openai\/gpt-oss|^google\/gemma|^particle-ai\/|^allam-|claude-|gpt-4|gpt-5/i;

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
    return `${Math.round(tokens / 1024)}k`;
  }
  return `${tokens}`;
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
      const isStrict = STRICT_WEIGHTS_RE.test(m.id);
      const isUnrestricted = EXPLICIT_UNRESTRICTED_RE.test(m.id);
      const restrictionLevel: RestrictionLevel = isUnrestricted
        ? "unrestricted"
        : isStrict
        ? "strict"
        : "open";

      const policyLabel =
        restrictionLevel === "unrestricted"
          ? "Unrestricted · Free"
          : restrictionLevel === "open"
          ? "Unmoderated · Free"
          : "Strict Policy";

      return {
        id: `groq:${m.id}`,
        rawModelId: m.id,
        provider: "groq",
        name: formatModelDisplayName(m.id),
        ownedBy: `Groq LPU`,
        contextWindow: m.context_window,
        maxCompletionTokens: m.max_completion_tokens,
        supportsTools: !/^allam-/i.test(m.id),
        isFree: true,
        restrictionLevel,
        policyLabel,
      };
    });

  return sortModelsByFreedomAndCapability(models);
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
      description?: string;
      context_length?: number;
      supported_parameters?: string[];
      top_provider?: {
        max_completion_tokens?: number;
        is_moderated?: boolean;
      };
      pricing?: { prompt?: string; completion?: string };
    }>;
  };

  const curatedOpenRe =
    /venice|uncensored|dolphin|abliterated|unslop|cydonia|skyfall|lunaris|mythomax|hermes-3|mistral-nemo|deepseek\/deepseek-chat/i;

  const filtered = (payload.data ?? []).filter((m) => {
    if (
      !m.id ||
      isNonChatEndpoint({ id: m.id, context_window: m.context_length })
    ) {
      return false;
    }
    const isFree =
      m.id.endsWith(":free") ||
      m.id === "openrouter/free" ||
      (m.pricing !== undefined &&
        Number(m.pricing.prompt) === 0 &&
        Number(m.pricing.completion) === 0);
    return isFree || curatedOpenRe.test(`${m.id} ${m.name ?? ""}`);
  });

  const mapped = filtered.map((m): GroqLiveModel => {
    const isFree =
      m.id.endsWith(":free") ||
      m.id === "openrouter/free" ||
      (m.pricing !== undefined &&
        Number(m.pricing.prompt) === 0 &&
        Number(m.pricing.completion) === 0);

    const combinedText = `${m.id} ${m.name ?? ""}`;
    const isModeratedApi = Boolean(m.top_provider?.is_moderated);
    const isExplicitUnrestricted = EXPLICIT_UNRESTRICTED_RE.test(combinedText);
    const isStrictWeights = STRICT_WEIGHTS_RE.test(m.id) || isModeratedApi;

    const restrictionLevel: RestrictionLevel = isExplicitUnrestricted
      ? "unrestricted"
      : isStrictWeights
      ? "strict"
      : "open";

    const policyLabel =
      restrictionLevel === "unrestricted"
        ? isFree
          ? "Unrestricted · Free"
          : "Unrestricted"
        : restrictionLevel === "open"
        ? isFree
          ? "Unmoderated · Free"
          : "Unmoderated"
        : isFree
        ? "Strict · Free"
        : "Strict Policy";

    const cleanName = m.name
      ? m.name.replace(/\s*\(free\)\s*/i, "").trim()
      : formatModelDisplayName(m.id);

    const supportsTools = Array.isArray(m.supported_parameters)
      ? m.supported_parameters.includes("tools")
      : true;

    return {
      id: `openrouter:${m.id}`,
      rawModelId: m.id,
      provider: "openrouter",
      name: cleanName,
      ownedBy: isFree ? "OpenRouter · Free" : "OpenRouter · Credits",
      contextWindow: m.context_length,
      maxCompletionTokens: m.top_provider?.max_completion_tokens,
      supportsTools,
      isFree,
      restrictionLevel,
      policyLabel,
    };
  });

  return sortModelsByFreedomAndCapability(mapped).slice(0, 40);
}

function sortModelsByFreedomAndCapability(
  models: GroqLiveModel[]
): GroqLiveModel[] {
  const rank = (m: GroqLiveModel) => {
    // Prioritize free unmoderated/unrestricted models first so $0 accounts work immediately without refusals
    if (m.restrictionLevel === "unrestricted" && m.isFree) return 0;
    if (m.restrictionLevel === "open" && m.isFree) return 1;
    if (m.restrictionLevel === "unrestricted") return 2;
    if (m.restrictionLevel === "open") return 3;
    return 4;
  };

  return [...models].sort((a, b) => {
    const rDiff = rank(a) - rank(b);
    if (rDiff !== 0) return rDiff;
    const ctxDiff = (b.contextWindow ?? 0) - (a.contextWindow ?? 0);
    if (ctxDiff !== 0) return ctxDiff;
    return a.name.localeCompare(b.name);
  });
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
  return sortModelsByFreedomAndCapability(combined);
}

export async function fetchModelsForApiKey(
  apiKey: string
): Promise<GroqLiveModel[]> {
  return fetchGroqModels(apiKey);
}
