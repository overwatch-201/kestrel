import { createGroq } from "@ai-sdk/groq";
import { generateText } from "ai";
import { fetchModelsForApiKey } from "./models";

const ATTACHMENT_STRIP_RE =
  /<attachment\s+name="([^"]+)"\s+meta="([^"]+)">[\s\S]*?<\/attachment>/g;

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
    .replace(/\s+/g, " ")
    .trim();

  return { attachmentNames, cleanPrompt };
}

/**
 * Generates a concise 3–5 word conversation title (like Claude & ChatGPT) using minimal tokens (~55 tokens).
 */
export async function generateSmartThreadTitle(params: {
  groqApiKey: string;
  modelId?: string;
  firstUserText: string;
  firstAssistantText?: string;
}): Promise<string | null> {
  const apiKey = params.groqApiKey.trim();
  if (!apiKey) return null;

  let targetModel = params.modelId?.trim() || "";
  if (!targetModel) {
    const models = await fetchModelsForApiKey(apiKey);
    // Prefer a fast lightweight model if present on the key
    const fast =
      models.find((m) => /20b|8b|instant/i.test(m.id)) ?? models[0];
    if (!fast) return null;
    targetModel = fast.id;
  }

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

  const groq = createGroq({ apiKey });
  const { text } = await generateText({
    model: groq(targetModel),
    maxRetries: 0,
    maxOutputTokens: 240,
    providerOptions: {
      groq: {
        reasoningEffort: "low",
      },
    },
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
