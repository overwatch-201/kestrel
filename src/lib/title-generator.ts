import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText } from "ai";
import { fetchModelsForKeys, parseCompositeModelId } from "./models";

const ATTACHMENT_STRIP_RE =
  /<attachment\s+name="([^"]+)"\s+meta="([^"]+)">[\s\S]*?<\/attachment>/g;
const REPLY_STRIP_RE =
  /<reply_context(?:\s+[^>]*)?>[\s\S]*?<\/reply_context>/g;

export function extractCleanSummarySeed(userRawText: string): {
  attachmentNames: string[];
  cleanPrompt: string;
} {
  const attachmentNames: string[] = [];
  const cleanPrompt = userRawText
    .replace(ATTACHMENT_STRIP_RE, (_, name: string) => {
      attachmentNames.push(name);
      return "";
    })
    .replace(REPLY_STRIP_RE, "")
    .replace(/\s+/g, " ")
    .trim();

  return { attachmentNames, cleanPrompt };
}

export async function generateSmartThreadTitle(params: {
  groqApiKey?: string;
  openrouterApiKey?: string;
  modelId?: string;
  firstUserText: string;
  firstAssistantText?: string;
}): Promise<string | null> {
  const groqKey = params.groqApiKey?.trim() || "";
  const openrouterKey = params.openrouterApiKey?.trim() || "";
  if (!groqKey && !openrouterKey) return null;

  let targetComposite = params.modelId?.trim() || "";
  if (!targetComposite) {
    const models = await fetchModelsForKeys({
      groqApiKey: groqKey,
      openrouterApiKey: openrouterKey,
    });
    const fast =
      models.find((m) => /20b|8b|instant|qwen/i.test(m.rawModelId)) ??
      models[0];
    if (!fast) return null;
    targetComposite = fast.id;
  }

  const { provider, rawModelId } = parseCompositeModelId(targetComposite);

  const { attachmentNames, cleanPrompt } = extractCleanSummarySeed(
    params.firstUserText
  );
  const assistantSnippet = (params.firstAssistantText ?? "")
    .replace(/[#*`_>|[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);

  const seedLines = [
    attachmentNames.length > 0
      ? `Uploaded file(s): ${attachmentNames.join(", ")}`
      : null,
    cleanPrompt ? `User message: ${cleanPrompt.slice(0, 200)}` : null,
    assistantSnippet ? `Assistant reply excerpt: ${assistantSnippet}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  if (!seedLines) return null;

  const model =
    provider === "openrouter" && openrouterKey
      ? createOpenAICompatible({
          name: "openrouter",
          baseURL: "https://openrouter.ai/api/v1",
          apiKey: openrouterKey,
        })(rawModelId)
      : groqKey
      ? createGroq({ apiKey: groqKey })(rawModelId)
      : null;

  if (!model) return null;

  const { text } = await generateText({
    model,
    maxRetries: 0,
    maxOutputTokens: 240,
    ...(provider === "groq"
      ? {
          providerOptions: {
            groq: {
              reasoningEffort: "low",
            },
          },
        }
      : {}),
    system:
      "Write a concise, specific 3 to 5 word title for this conversation. Output ONLY the plain title words—no quotes, no trailing period, no markdown, no XML tags.",
    prompt: seedLines,
  });

  const cleaned = text
    .replace(/^["'“”`#*\-\s]+|["'“”`.\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned || cleaned.length < 3) return null;
  return cleaned.length > 48 ? `${cleaned.slice(0, 48).trim()}…` : cleaned;
}
