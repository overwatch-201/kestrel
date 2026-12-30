import type { UIMessage } from "ai";

/**
 * Groq free `on_demand` tier enforces an 8,000 TPM (6,000 TPM on allam-2-7b) ceiling
 * covering prompt + reasoning + output tokens within a rolling minute.
 *
 * Keeping total input prompt tokens <= ~4,600 tokens (~16,500 chars) leaves ample room
 * for reasoning + output tokens and allows uploaded 20+ page PDFs and multi-turn threads
 * to work reliably via query-aware section retrieval.
 */
const DEFAULT_MAX_PROMPT_CHARS = 16_500;
const ACTIVE_ATTACHMENT_BUDGET_CHARS = 11_000;
const HISTORICAL_ATTACHMENT_BUDGET_CHARS = 3_200;
const CHUNK_TARGET_CHARS = 950;

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "that",
  "this",
  "with",
  "from",
  "what",
  "about",
  "can",
  "you",
  "tell",
  "please",
  "explain",
  "summarize",
  "give",
  "into",
  "have",
  "does",
  "how",
  "are",
  "was",
  "were",
  "will",
  "would",
  "could",
  "should",
  "there",
  "their",
  "they",
  "them",
  "also",
  "more",
  "some",
  "than",
  "then",
  "when",
  "where",
  "which",
]);

function extractQueryTerms(query: string): string[] {
  const clean = query
    .replace(/<attachment[\s\S]*?<\/attachment>/g, " ")
    .toLowerCase();
  const tokens = clean.match(/[a-z0-9][a-z0-9_-]{2,}/g) ?? [];
  return [...new Set(tokens.filter((t) => !STOP_WORDS.has(t)))];
}

function splitIntoChunks(text: string, targetChars = CHUNK_TARGET_CHARS): string[] {
  const paragraphs = text.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = "";

  for (const rawPara of paragraphs) {
    const para = rawPara.trim();
    if (!para) continue;

    if (current.length + para.length + 2 <= targetChars) {
      current = current ? `${current}\n\n${para}` : para;
    } else {
      if (current) chunks.push(current);
      if (para.length <= targetChars) {
        current = para;
      } else {
        // Hard-slice very long paragraphs (e.g. dense PDF text blocks)
        for (let i = 0; i < para.length; i += targetChars) {
          chunks.push(para.slice(i, i + targetChars));
        }
        current = "";
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * Selects the opening overview, closing conclusion, and highest-scoring query-matched
 * sections of a large document in their original reading order so any multi-page PDF/MD
 * fits cleanly inside `budgetChars`.
 */
function selectRelevantExcerpts(
  fullBody: string,
  queryTerms: string[],
  budgetChars: number
): string {
  if (fullBody.length <= budgetChars) {
    return fullBody;
  }

  const chunks = splitIntoChunks(fullBody, CHUNK_TARGET_CHARS);
  if (chunks.length <= 2) {
    return fullBody.slice(0, budgetChars);
  }

  const selectedIndices = new Set<number>();
  let usedChars = 0;

  const trySelect = (idx: number) => {
    if (selectedIndices.has(idx) || idx < 0 || idx >= chunks.length) return;
    const cost = chunks[idx].length + 24;
    if (usedChars + cost <= budgetChars) {
      selectedIndices.add(idx);
      usedChars += cost;
    }
  };

  // Always anchor opening (title/abstract/intro) and closing (summary/conclusion)
  trySelect(0);
  if (chunks.length > 3) {
    trySelect(1);
  }
  trySelect(chunks.length - 1);

  // Score middle chunks by query term hits (or evenly sample across document if generic prompt)
  if (queryTerms.length > 0) {
    const scored = chunks
      .map((chunk, idx) => {
        if (selectedIndices.has(idx)) return { idx, score: -1 };
        const lower = chunk.toLowerCase();
        let score = 0;
        for (const term of queryTerms) {
          let pos = 0;
          let hits = 0;
          while ((pos = lower.indexOf(term, pos)) !== -1) {
            hits += 1;
            pos += term.length;
          }
          if (hits > 0) {
            // Reward distinct term matches + diminishing bonus for frequency
            score += 3 + Math.min(hits, 4);
          }
        }
        return { idx, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);

    for (const item of scored) {
      trySelect(item.idx);
      if (usedChars >= budgetChars - 250) break;
    }
  }

  // Fill remaining budget with evenly spaced structural sections across the document
  const remainingSlots = Math.max(
    1,
    Math.floor((budgetChars - usedChars) / CHUNK_TARGET_CHARS)
  );
  if (remainingSlots > 0 && usedChars < budgetChars - 350) {
    const stride = Math.max(1, Math.floor(chunks.length / (remainingSlots + 1)));
    for (let idx = stride; idx < chunks.length - 1; idx += stride) {
      trySelect(idx);
      if (usedChars >= budgetChars - 250) break;
    }
  }

  const ordered = [...selectedIndices].sort((a, b) => a - b);
  const parts: string[] = [];
  let prevIdx = -1;

  for (const idx of ordered) {
    if (prevIdx !== -1 && idx > prevIdx + 1) {
      parts.push(`[…sections ${prevIdx + 2}–${idx} omitted to fit token limit…]`);
    }
    parts.push(chunks[idx]);
    prevIdx = idx;
  }

  return parts.join("\n\n");
}

const ATTACHMENT_TAG_RE =
  /<attachment\s+name="([^"]+)"\s+meta="([^"]+)">([\s\S]*?)<\/attachment>/g;

function compactMessageText(
  text: string,
  queryTerms: string[],
  perAttachmentBudget: number
): string {
  if (!text.includes("<attachment ")) {
    return text.length > perAttachmentBudget * 1.4
      ? `${text.slice(0, Math.floor(perAttachmentBudget * 1.4))}\n[…truncated…]`
      : text;
  }

  const matches = [...text.matchAll(ATTACHMENT_TAG_RE)];
  if (matches.length === 0) return text;

  const splitBudget = Math.max(
    1_400,
    Math.floor(perAttachmentBudget / matches.length)
  );

  return text.replace(
    ATTACHMENT_TAG_RE,
    (_, name: string, meta: string, body: string) => {
      const trimmedBody = body.trim();
      const excerpt = selectRelevantExcerpts(
        trimmedBody,
        queryTerms,
        splitBudget
      );
      return `<attachment name="${name}" meta="${meta}">\n${excerpt}\n</attachment>`;
    }
  );
}

/**
 * Compacts a conversation's UIMessages in-memory before sending to Groq so multi-page PDFs
 * and multi-turn threads stay comfortably below Groq's 8,000 TPM (or 6,000 TPM) limit.
 * Never mutates the full messages saved in the user's browser storage.
 */
export function compactMessagesForGroqBudget(
  messages: UIMessage[],
  modelId?: string
): UIMessage[] {
  if (messages.length === 0) return messages;

  const maxTotalChars =
    modelId && /^allam-/i.test(modelId) ? 12_000 : DEFAULT_MAX_PROMPT_CHARS;

  const lastUserIdx = [...messages]
    .map((m, i) => (m.role === "user" ? i : -1))
    .filter((i) => i >= 0)
    .pop();

  const lastUserText =
    lastUserIdx !== undefined
      ? messages[lastUserIdx].parts
          .filter((p) => p.type === "text")
          .map((p) => ("text" in p ? p.text : ""))
          .join("\n")
      : "";

  const queryTerms = extractQueryTerms(lastUserText);
  const lastTurnHasAttachment = lastUserText.includes("<attachment ");

  // Step 1: Compact attachments in each message (give active attachment the largest budget;
  // if the latest turn is a follow-up question WITHOUT a new attachment, give the most recent
  // historical attachment a generous budget scored against the new follow-up question!)
  let mostRecentAttachmentIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const hasAtt = messages[i].parts.some(
      (p) => p.type === "text" && "text" in p && p.text.includes("<attachment ")
    );
    if (hasAtt) {
      mostRecentAttachmentIdx = i;
      break;
    }
  }

  const compacted: UIMessage[] = messages.map((msg, idx) => {
    const isPrimaryAttachmentTurn =
      idx === lastUserIdx ||
      (!lastTurnHasAttachment && idx === mostRecentAttachmentIdx);

    const budget = isPrimaryAttachmentTurn
      ? ACTIVE_ATTACHMENT_BUDGET_CHARS
      : HISTORICAL_ATTACHMENT_BUDGET_CHARS;

    return {
      ...msg,
      parts: msg.parts.map((part) => {
        if (part.type === "text" && part.text) {
          return {
            ...part,
            text: compactMessageText(part.text, queryTerms, budget),
          };
        }
        return part;
      }),
    };
  });

  // Step 2: Enforce overall sliding-window character budget from newest to oldest
  // while always preserving the latest user turn (and primary attachment turn if referenced).
  const measureMessage = (m: UIMessage) =>
    m.parts.reduce(
      (acc, p) => acc + (p.type === "text" && "text" in p ? p.text.length : 120),
      40
    );

  let runningChars = 0;
  const keptIndices = new Set<number>();

  for (let i = compacted.length - 1; i >= 0; i--) {
    const len = measureMessage(compacted[i]);
    if (i === compacted.length - 1 || runningChars + len <= maxTotalChars) {
      keptIndices.add(i);
      runningChars += len;
    } else if (
      !lastTurnHasAttachment &&
      i === mostRecentAttachmentIdx &&
      runningChars + 4_000 <= maxTotalChars + 1_500
    ) {
      // Re-compact the referenced attachment tighter so follow-up context still fits
      compacted[i] = {
        ...compacted[i],
        parts: compacted[i].parts.map((p) =>
          p.type === "text" && p.text
            ? {
                ...p,
                text: compactMessageText(p.text, queryTerms, 3_600),
              }
            : p
        ),
      };
      keptIndices.add(i);
      runningChars += measureMessage(compacted[i]);
    }
  }

  return compacted.filter((_, idx) => keptIndices.has(idx));
}
