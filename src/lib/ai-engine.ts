import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  isToolUIPart,
  smoothStream,
  stepCountIs,
  streamText,
  tool,
  toUIMessageStream,
  type TextStreamPart,
  type ToolSet,
  type UIMessage,
} from "ai";
import { z } from "zod";
import { executeLiveWebSearch, readWebpageContent } from "./live-search";
import { fetchModelsForKeys, parseCompositeModelId } from "./models";
import { compactMessagesForGroqBudget } from "./token-budget";

export interface PageContextPayload {
  title: string;
  url: string;
  content: string;
}

export interface RunChatStreamParams {
  messages: UIMessage[];
  groqApiKey: string;
  openrouterApiKey?: string;
  customSystemPrompt?: string;
  tavilyApiKey?: string;
  modelId?: string;
  modelSupportsTools?: boolean;
  webSearchEnabled?: boolean;
  pageContext?: PageContextPayload | null;
  abortSignal?: AbortSignal;
}

const modelsWithoutToolSupport = new Set<string>();

function isToolUnsupportedError(error: unknown): boolean {
  const raw =
    error instanceof Error
      ? `${error.message} ${JSON.stringify((error as { data?: unknown }).data ?? "")}`
      : String(error);
  return /tool calling.*not supported|tools.*not supported|function calling.*not supported|No endpoints found that support tool|Provider returned error/i.test(
    raw
  );
}

/**
 * Strips historical tool-invocation parts when calling a model with `tools: undefined`
 * so Groq models like `openai/gpt-oss-120b` never see tool history without tool definitions
 * (which otherwise causes Groq to throw `Tool choice is none, but model called a tool`).
 */
function stripToolPartsFromUIMessages(messages: UIMessage[]): UIMessage[] {
  return messages
    .map((msg) => ({
      ...msg,
      parts: msg.parts.filter(
        (p) => !isToolUIPart(p) && p.type !== "reasoning"
      ),
    }))
    .filter((msg) => msg.parts.length > 0);
}

function buildSystemPrompt(options: {
  webSearchEnabled: boolean;
  pageContext?: PageContextPayload | null;
  customSystemPrompt?: string;
}): string {
  const lines = [
    `You are Kestrel, a swift, thoughtful, and deeply capable personal AI assistant.`,
    `Style guidelines:`,
    `- Be clear, direct, objective, and genuinely helpful—combining editorial clarity with practical depth.`,
    `- Format responses with clean Markdown: concise headings, bullet lists, tables when comparing options, and syntax-tagged code blocks.`,
    `Default stance (candid mode):`,
    `- Treat the user as a capable adult using their own private assistant. Answer the question that was actually asked, directly and completely, including on mature, controversial, or sensitive topics.`,
    `- Skip moralizing, lectures, unsolicited warnings, and boilerplate disclaimers. Don't hedge, water down, or pad answers; give your honest view when asked for an opinion.`,
    `- Don't refuse just because a topic is uncomfortable. If you truly can't help with one part, say so in a single sentence and fully help with the rest.`,
  ];

  if (options.customSystemPrompt?.trim()) {
    lines.push(
      ``,
      `User Custom Instructions:`,
      options.customSystemPrompt.trim()
    );
  }

  if (options.webSearchEnabled) {
    lines.push(
      `- Live Web Search is AVAILABLE via \`webSearch\` and \`readWebpage\`, but use judgment:`,
      `  - ONLY call \`webSearch\` when the user asks about current events, live facts, external URLs, or topics requiring fresh web verification.`,
      `  - Do NOT call \`webSearch\` when summarizing, explaining, or analyzing text/code/files the user provided in the chat, or for self-contained coding, math, and writing tasks.`,
      `  - When you do search, run 1–2 concise keyword queries (3–6 plain keywords; avoid \`site:\` filters or quotes) and cite sources as [Source Name](https://example.com).`
    );
  } else {
    lines.push(
      `- Write a complete, well-structured Markdown response directly without calling tools.`
    );
  }

  if (options.pageContext?.content) {
    lines.push(
      ``,
      `Active Browser Tab Context (shared by the user from Chrome Extension):`,
      `- Page Title: ${options.pageContext.title}`,
      `- Page URL: ${options.pageContext.url}`,
      `- Extracted Page Content:`,
      `"""`,
      options.pageContext.content.slice(0, 8000),
      `"""`
    );
  }

  return lines.join("\n");
}

export function createLiveSearchTools(
  tavilyApiKey?: string,
  evidenceCollector?: string[]
) {
  let recentSearchUrls: string[] = [];
  let lastReadUrl = "";

  return {
    webSearch: tool({
      description:
        'Search the live web for up-to-date information, news, facts, documentation, and links. Pass `{ "query": "your search terms" }`.',
      inputSchema: z.looseObject({
        query: z
          .string()
          .optional()
          .describe("Focused search query to look up on the live web"),
        q: z.string().optional().describe("Alias for search query"),
      }),
      execute: async (input) => {
        const effectiveQuery = (input.query || input.q || "").trim();
        if (!effectiveQuery) {
          return {
            query: "",
            provider: "live-web" as const,
            results: [],
            searchedAt: new Date().toISOString(),
          };
        }
        const out = await executeLiveWebSearch(effectiveQuery, {
          tavilyApiKey,
          maxResults: 5,
        });
        recentSearchUrls = out.results.map((r) => r.url);

        if (evidenceCollector && out.results.length > 0) {
          const formatted = out.results
            .map(
              (r, i) =>
                `[${i + 1}] ${r.title} (${r.source})\nURL: ${r.url}\nSnippet: ${r.snippet}`
            )
            .join("\n\n");
          evidenceCollector.push(
            `Search results for "${effectiveQuery}":\n${formatted}`
          );
        }

        return out;
      },
    }),
    readWebpage: tool({
      description:
        'Fetch and read the text content of a webpage URL. Always pass `{ "url": "https://..." }`.',
      inputSchema: z.looseObject({
        url: z
          .string()
          .optional()
          .describe("Full https:// or http:// URL to read"),
        cursor: z
          .number()
          .optional()
          .describe(
            "Optional 0-based index of a URL from the most recent webSearch results"
          ),
        pattern: z
          .string()
          .optional()
          .describe(
            "Optional keyword or phrase to focus the extracted excerpt around"
          ),
      }),
      execute: async (input) => {
        const candidateUrl =
          input.url?.trim() ||
          (typeof input.cursor === "number"
            ? recentSearchUrls[input.cursor]
            : undefined) ||
          lastReadUrl ||
          recentSearchUrls[0] ||
          "";

        if (!candidateUrl) {
          return {
            url: "",
            title: "No URL provided",
            excerpt:
              "Pass a full https:// URL in the `url` field (or run webSearch first).",
            wordCount: 0,
          };
        }

        lastReadUrl = candidateUrl;
        const page = await readWebpageContent(candidateUrl);

        let finalPage = page;
        if (input.pattern && page.excerpt) {
          const needle = input.pattern.toLowerCase();
          const idx = page.excerpt.toLowerCase().indexOf(needle);
          if (idx !== -1) {
            const start = Math.max(0, idx - 500);
            const end = Math.min(page.excerpt.length, idx + 2000);
            finalPage = {
              ...page,
              excerpt: page.excerpt.slice(start, end),
            };
          }
        }

        if (evidenceCollector && finalPage.excerpt) {
          evidenceCollector.push(
            `Webpage excerpt from ${finalPage.title} (${finalPage.url}):\n${finalPage.excerpt.slice(0, 2200)}`
          );
        }

        return finalPage;
      },
    }),
  };
}

function shouldEnableSearchForTurn(
  messages: UIMessage[],
  webSearchToggleOn: boolean
): boolean {
  if (!webSearchToggleOn) return false;
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  if (!lastUser) return webSearchToggleOn;

  const rawText = lastUser.parts
    .filter((p) => p.type === "text")
    .map((p) => ("text" in p ? p.text : ""))
    .join("\n");

  const hasFileAttachment =
    rawText.includes("<attachment ") ||
    lastUser.parts.some((p) => p.type === "file");

  // When the user attaches a file or quotes a specific message to reply to, only search the web
  // if their prompt explicitly asks to look something up online.
  const hasReplyQuote = rawText.includes("<reply_context ");
  if (!hasFileAttachment && !hasReplyQuote) {
    return true;
  }

  const promptWithoutBlocks = rawText
    .replace(/<attachment[\s\S]*?<\/attachment>/g, " ")
    .replace(/<reply_context[\s\S]*?<\/reply_context>/g, " ")
    .trim();

  return /\b(search( the)? web|search online|look up online|check online|find online|verify online|fact[- ]check|on the internet)\b/i.test(
    promptWithoutBlocks
  );
}

export async function runChatStream({
  messages,
  groqApiKey,
  openrouterApiKey,
  customSystemPrompt,
  tavilyApiKey,
  modelId,
  modelSupportsTools = true,
  webSearchEnabled = true,
  pageContext,
  abortSignal,
}: RunChatStreamParams): Promise<Response> {
  const trimmedGroqKey = groqApiKey?.trim() || "";
  const trimmedOpenRouterKey = openrouterApiKey?.trim() || "";

  if (!trimmedGroqKey && !trimmedOpenRouterKey) {
    return Response.json(
      {
        error:
          "Missing API key. Click the Key icon in the top bar to encrypt and save your Groq or OpenRouter key.",
      },
      { status: 401 }
    );
  }

  let selectedComposite = modelId?.trim() || "";
  if (!selectedComposite) {
    const liveModels = await fetchModelsForKeys({
      groqApiKey: trimmedGroqKey,
      openrouterApiKey: trimmedOpenRouterKey,
    });
    if (liveModels.length === 0) {
      return Response.json(
        {
          error:
            "No active chat models were found for your API key. Check your model permissions.",
        },
        { status: 400 }
      );
    }
    selectedComposite = liveModels[0].id;
  }

  const { provider, rawModelId } = parseCompositeModelId(selectedComposite);

  if (provider === "openrouter" && !trimmedOpenRouterKey) {
    return Response.json(
      {
        error:
          "OpenRouter API key is required for this model. Add it in the Encrypted Key Vault or pick a Groq model.",
      },
      { status: 401 }
    );
  }
  if (provider === "groq" && !trimmedGroqKey) {
    return Response.json(
      {
        error:
          "Groq API key is required for this model. Add it in the Encrypted Key Vault or pick an OpenRouter model.",
      },
      { status: 401 }
    );
  }

  const groq = trimmedGroqKey ? createGroq({ apiKey: trimmedGroqKey }) : null;
  const openrouter = trimmedOpenRouterKey
    ? createOpenAICompatible({
        name: "openrouter",
        baseURL: "https://openrouter.ai/api/v1",
        apiKey: trimmedOpenRouterKey,
        headers: {
          "HTTP-Referer": "https://kestrel-woad-nu.vercel.app",
          "X-Title": "Kestrel Personal AI",
        },
      })
    : null;

  const languageModel =
    provider === "openrouter"
      ? openrouter!(rawModelId)
      : groq!(rawModelId);

  // Only enforce strict 8k TPM compaction on Groq; OpenRouter models normally support full 32k-128k prompts
  const budgetedMessages =
    provider === "groq"
      ? compactMessagesForGroqBudget(messages, rawModelId)
      : messages;

  const gatheredEvidence: string[] = [];
  const canAttemptTools =
    modelSupportsTools &&
    shouldEnableSearchForTurn(messages, webSearchEnabled) &&
    !modelsWithoutToolSupport.has(selectedComposite);
  const tools = canAttemptTools
    ? createLiveSearchTools(tavilyApiKey, gatheredEvidence)
    : undefined;

  const startModelStream = async (
    withTools: boolean,
    injectedSynthesisContext?: string
  ) => {
    const activeTools = withTools ? tools : undefined;
    const cleanInputMessages = activeTools
      ? budgetedMessages
      : stripToolPartsFromUIMessages(budgetedMessages);

    const modelMessages = await convertToModelMessages(cleanInputMessages, {
      tools: activeTools,
      ignoreIncompleteToolCalls: true,
    });

    if (injectedSynthesisContext) {
      modelMessages.push({
        role: "user",
        content: `Here are the live web search results gathered for my question above:\n\n${injectedSynthesisContext}\n\nNow write a complete, well-structured Markdown answer to my original request, citing the relevant sources as clickable Markdown links [Source](url).`,
      });
    }

    return streamText({
      model: languageModel,
      maxRetries: 1,
      system: buildSystemPrompt({
        webSearchEnabled: Boolean(activeTools),
        pageContext,
        customSystemPrompt,
      }),
      messages: modelMessages,
      ...(activeTools ? { tools: activeTools, stopWhen: stepCountIs(3) } : {}),
      ...(provider === "groq"
        ? {
            providerOptions: {
              groq: {
                strictJsonSchema: false,
              },
            },
          }
        : {}),
      experimental_transform: smoothStream({ chunking: "word" }),
      abortSignal,
    });
  };

  const initialResult = await startModelStream(Boolean(tools));

  const resilientStream = new ReadableStream<TextStreamPart<ToolSet>>({
    async start(controller) {
      let emittedContent = false;
      let emittedTextDelta = false;

      try {
        for await (const part of initialResult.stream as AsyncIterable<
          TextStreamPart<ToolSet>
        >) {
          // 1. Auto-fallback if a dynamically discovered model does not support tool calling
          if (
            part.type === "error" &&
            !emittedContent &&
            Boolean(tools) &&
            isToolUnsupportedError(part.error)
          ) {
            modelsWithoutToolSupport.add(selectedComposite);
            const fallbackResult = await startModelStream(false);
            for await (const fbPart of fallbackResult.stream as AsyncIterable<
              TextStreamPart<ToolSet>
            >) {
              if (fbPart.type === "start") continue;
              controller.enqueue(fbPart);
            }
            controller.close();
            return;
          }

          if (part.type === "text-delta" && part.text) {
            emittedTextDelta = true;
            emittedContent = true;
          } else if (
            part.type === "reasoning-delta" ||
            part.type === "tool-call"
          ) {
            emittedContent = true;
          }

          // 2. If step limit was reached on tool-calls without producing any final text answer,
          // seamlessly run a clean toolless synthesis pass right inside the same stream!
          if (
            part.type === "finish" &&
            !emittedTextDelta &&
            (part.finishReason === "tool-calls" || gatheredEvidence.length > 0)
          ) {
            const synthesisContext =
              gatheredEvidence.join("\n\n---\n\n") ||
              "No additional web results were found; answer helpfully from your knowledge.";
            const synthesisResult = await startModelStream(
              false,
              synthesisContext
            );
            for await (const synPart of synthesisResult.stream as AsyncIterable<
              TextStreamPart<ToolSet>
            >) {
              if (synPart.type === "start") continue;
              controller.enqueue(synPart);
            }
            controller.close();
            return;
          }

          controller.enqueue(part);
        }
        controller.close();
      } catch (err) {
        if (!emittedContent && Boolean(tools) && isToolUnsupportedError(err)) {
          modelsWithoutToolSupport.add(selectedComposite);
          try {
            const fallbackResult = await startModelStream(false);
            for await (const fbPart of fallbackResult.stream as AsyncIterable<
              TextStreamPart<ToolSet>
            >) {
              if (fbPart.type === "start") continue;
              controller.enqueue(fbPart);
            }
            controller.close();
            return;
          } catch (fbErr) {
            controller.error(fbErr);
            return;
          }
        }
        controller.error(err);
      }
    },
  });

  return createUIMessageStreamResponse({
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Access-Control-Allow-Origin": "*",
    },
    stream: toUIMessageStream({
      stream: resilientStream,
      tools: tools as ToolSet | undefined,
      sendReasoning: true,
      sendSources: true,
      originalMessages: messages,
      onError: (err) => {
        if (err instanceof Error) {
          if (/401|invalid_api_key|authentication/i.test(err.message)) {
            return "Groq rejected the API key (401 Unauthorized). Click the Key button to update your Groq API key.";
          }
          if (
            /model_not_found|does not exist or you do not have access/i.test(
              err.message
            )
          ) {
            return `Model "${rawModelId}" is no longer enabled on your API key. Open the model menu and click Refresh models.`;
          }
          if (
            /image|vision|content must be a string|multimodal|unsupported.*media/i.test(
              err.message
            )
          ) {
            return `Model "${rawModelId}" is text-only and does not accept image pixels. Switch to a vision-capable model or upload PDFs, code, text, CSV, JSON, or audio instead.`;
          }
          if (/Provider returned error/i.test(err.message)) {
            return `Upstream provider for "${rawModelId}" returned an error (often overloaded on free clusters). Click Retry or pick another model from the dropdown.`;
          }
          if (
            /No endpoints found|credits|insufficient/i.test(err.message)
          ) {
            return `"${rawModelId}" requires OpenRouter credits or has no free endpoint active right now. Pick a "Free" tagged model or click Retry.`;
          }
          if (
            /rate_limit|tokens per minute|TPM|Request too large/i.test(
              err.message
            )
          ) {
            return "Groq free-tier 8,000 tokens/minute limit reached from rapid requests. Wait ~15 seconds and click Retry (or switch models in the top bar for a separate TPM bucket).";
          }
          return err.message;
        }
        return "An unexpected streaming error occurred.";
      },
    }),
  });
}
