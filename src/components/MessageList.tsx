"use client";

import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { getToolName, isToolUIPart, type UIMessage } from "ai";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerUpLeft,
  FileCode2,
  FileText,
  Globe,
  KeyRound,
  Loader2,
  Mic,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import type { ReadWebpageOutput, WebSearchOutput } from "@/lib/live-search";
import { KestrelMark } from "@/components/KestrelMark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  encryptAndSaveSecrets,
  type EncryptedVaultEnvelope,
  type StoredSecrets,
} from "@/lib/crypto-vault";
import { verifyGroqApiKey } from "@/components/KeyVaultModal";

export interface ReplyReference {
  messageId: string;
  author: "You" | "Kestrel";
  excerpt: string;
}

interface MessageListProps {
  messages: UIMessage[];
  status: "submitted" | "streaming" | "ready" | "error";
  onRetryMessage: (messageId?: string) => void;
  onReplyToMessage: (ref: ReplyReference) => void;
  onQuickPrompt: (prompt: string) => void;
  hasKey: boolean;
  onOpenKeyModal: () => void;
  onInlineKeySaved: (
    envelope: EncryptedVaultEnvelope,
    secrets: StoredSecrets
  ) => void;
  isExtension?: boolean;
}

function CodeBlock({
  language,
  value,
}: {
  language: string;
  value: string;
}) {
  const [copied, setCopied] = useState(false);

  function handleCopy() {
    navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  return (
    <div className="my-3.5 overflow-hidden rounded-xl border border-border bg-code-bg">
      <div className="flex items-center justify-between border-b border-border px-3.5 py-1.5 text-xs text-muted-foreground">
        <span className="font-mono text-[11px]">{language || "text"}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-verified" />
              <span className="text-verified">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 text-[12.5px] font-mono leading-[1.6] text-foreground">
        <code>{value}</code>
      </pre>
    </div>
  );
}

function ReasoningDisclosure({
  text,
  isStreaming,
}: {
  text: string;
  isStreaming: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mb-2.5">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 -ml-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
          <span>{isStreaming ? "Reasoning…" : "View reasoning"}</span>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1.5 rounded-xl border border-border bg-muted/45 px-3.5 py-2.5 text-xs text-muted-foreground whitespace-pre-wrap leading-relaxed">
        {text}
      </CollapsibleContent>
    </Collapsible>
  );
}

function WebSearchDisclosure({
  state,
  query,
  output,
  errorText,
}: {
  state: string;
  query?: string;
  output?: WebSearchOutput;
  errorText?: string;
}) {
  const [open, setOpen] = useState(false);
  const isRunning = state === "input-streaming" || state === "input-available";
  const results = output?.results ?? [];

  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => {
        if (results.length > 0) setOpen(next);
      }}
      className="my-2.5 rounded-xl border border-border bg-card overflow-hidden"
    >
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs transition-colors hover:bg-accent/55 cursor-pointer"
        >
          <div className="flex items-center gap-2 min-w-0">
            {isRunning ? (
              <Loader2 className="h-3.5 w-3.5 text-primary animate-spin shrink-0" />
            ) : (
              <Globe className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            )}
            <span className="font-medium text-foreground truncate">
              {isRunning
                ? `Searching the web${query ? ` for “${query}”` : "…"}`
                : state === "output-error"
                ? `Web search unavailable${errorText ? ` (${errorText})` : ""}`
                : `Searched the web${query ? ` · “${query}”` : ""}`}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0 text-muted-foreground">
            {!isRunning && results.length > 0 && (
              <span className="tabular-nums text-[11px]">
                {results.length} sources
              </span>
            )}
            {results.length > 0 &&
              (open ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              ))}
          </div>
        </button>
      </CollapsibleTrigger>

      {!open && !isRunning && results.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto px-3.5 pb-2.5 pt-0.5">
          {results.slice(0, 4).map((item, idx) => (
            <a
              key={`${item.url}-${idx}`}
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/65 px-2.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground hover:border-foreground/25 shrink-0 max-w-[190px] transition-colors"
            >
              <span className="truncate">{item.source}</span>
              <ArrowUpRight className="h-2.5 w-2.5 shrink-0" />
            </a>
          ))}
        </div>
      )}

      <CollapsibleContent className="border-t border-border divide-y divide-border">
        {results.map((item, idx) => (
          <a
            key={`${item.url}-${idx}`}
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            className="block px-3.5 py-2.5 hover:bg-accent/45 transition-colors"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground truncate">
                {item.title}
              </span>
              <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground shrink-0">
                {item.source}
                <ArrowUpRight className="h-3 w-3" />
              </span>
            </div>
            {item.snippet && (
              <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                {item.snippet}
              </p>
            )}
          </a>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

function ReadWebpageRow({
  state,
  url,
  output,
}: {
  state: string;
  url?: string;
  output?: ReadWebpageOutput;
}) {
  const isRunning = state === "input-streaming" || state === "input-available";
  return (
    <div className="my-2 flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2 text-xs">
      <div className="flex items-center gap-2 min-w-0">
        {isRunning ? (
          <Loader2 className="h-3.5 w-3.5 text-primary animate-spin shrink-0" />
        ) : (
          <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        )}
        <span className="truncate text-foreground">
          {isRunning
            ? `Reading ${url ?? "page…"}`
            : `Read ${output?.title || url}`}
        </span>
      </div>
      {(output?.url || url) && (
        <a
          href={output?.url || url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground shrink-0"
        >
          Source
          <ArrowUpRight className="h-3 w-3" />
        </a>
      )}
    </div>
  );
}

function parseUserDisplayContent(raw: string): {
  attachments: Array<{ name: string; meta: string }>;
  replyQuotes: Array<{ targetId?: string; author: string; excerpt: string }>;
  cleanText: string;
} {
  const attachments: Array<{ name: string; meta: string }> = [];
  const replyQuotes: Array<{
    targetId?: string;
    author: string;
    excerpt: string;
  }> = [];

  const withoutAttachments = raw.replace(
    /<attachment\s+name="([^"]+)"\s+meta="([^"]+)">[\s\S]*?<\/attachment>\s*/g,
    (_, name: string, meta: string) => {
      attachments.push({ name, meta });
      return "";
    }
  );

  const withoutReplies = withoutAttachments
    .replace(
      /<reply_context(?:\s+id="([^"]*)")?(?:\s+author="([^"]*)")?>([\s\S]*?)<\/reply_context>\s*/g,
      (_, id: string | undefined, author: string | undefined, body: string) => {
        replyQuotes.push({
          targetId: id || undefined,
          author: author || "Message",
          excerpt: body.trim(),
        });
        return "";
      }
    )
    .trim();

  return { attachments, replyQuotes, cleanText: withoutReplies };
}

function extractReplySnippet(
  messageElementId: string,
  fallbackFullText: string
): string {
  if (typeof window !== "undefined") {
    const sel = window.getSelection();
    const selectedText = sel?.toString().trim() ?? "";
    if (selectedText && sel?.anchorNode) {
      const container = document.getElementById(messageElementId);
      if (container && container.contains(sel.anchorNode)) {
        return selectedText.slice(0, 320);
      }
    }
  }
  const compact = fallbackFullText.replace(/\s+/g, " ").trim();
  return compact.length > 260 ? `${compact.slice(0, 260).trim()}…` : compact;
}

function CopyResponseButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  if (!text.trim()) return null;

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-7 px-2 text-xs"
      onClick={() => {
        navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? (
        <>
          <Check className="h-3 w-3 text-verified" />
          <span className="text-verified">Copied</span>
        </>
      ) : (
        <>
          <Copy className="h-3 w-3" />
          <span>Copy</span>
        </>
      )}
    </Button>
  );
}

const SUGGESTED_PROMPTS = [
  "Search the web for this week's notable open-source AI releases and summarize what matters",
  "Compare SQLite, Postgres, and DuckDB for a local-first analytics tool in a concise table",
  "Write a dependency-free WebCrypto AES-256-GCM helper in TypeScript and explain the IV lifecycle",
  "Explain why LPU SRAM determinism changes token streaming latency compared with HBM GPUs",
];

export function MessageList({
  messages,
  status,
  onRetryMessage,
  onReplyToMessage,
  onQuickPrompt,
  hasKey,
  onOpenKeyModal,
  onInlineKeySaved,
  isExtension = false,
}: MessageListProps) {
  const [inlineKey, setInlineKey] = useState("");
  const [inlineBusy, setInlineBusy] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const isBusy = status === "submitted" || status === "streaming";

  function jumpToReferencedMessage(targetId?: string) {
    if (!targetId || typeof document === "undefined") return;
    const el = document.getElementById(`msg-${targetId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setHighlightedId(targetId);
      setTimeout(() => setHighlightedId(null), 1600);
    }
  }

  async function handleInlineKeyEncrypt(e: React.FormEvent) {
    e.preventDefault();
    const candidate = inlineKey.trim();
    if (!candidate) return;
    setInlineError(null);
    setInlineBusy(true);
    try {
      const isOpenRouter = candidate.startsWith("sk-or-");
      if (!isOpenRouter) {
        await verifyGroqApiKey(candidate);
      }
      const secrets: StoredSecrets = isOpenRouter
        ? { groqApiKey: "", openrouterApiKey: candidate }
        : { groqApiKey: candidate };
      const env = await encryptAndSaveSecrets(secrets, { mode: "device" });
      setInlineKey("");
      onInlineKeySaved(env, secrets);
    } catch (err) {
      setInlineError(
        err instanceof Error
          ? err.message
          : "Failed to verify or encrypt API key."
      );
    } finally {
      setInlineBusy(false);
    }
  }

  if (messages.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-4 sm:px-6 py-8 w-full min-w-0">
        <div className="w-full max-w-[40rem] min-w-0 space-y-6 animate-enter">
          <div className="space-y-2 min-w-0">
            <div className="flex items-center gap-2.5 text-primary">
              <KestrelMark className="h-5 w-5" />
            </div>
            <h1
              className={`font-serif tracking-[-0.02em] text-foreground text-balance ${
                isExtension
                  ? "text-[1.55rem] leading-[1.22]"
                  : "text-[2.1rem] sm:text-[2.35rem] leading-[1.18]"
              }`}
            >
              What would you like to think through?
            </h1>
            <p className="text-[13.5px] text-muted-foreground max-w-[54ch] leading-relaxed">
              Groq LPU & OpenRouter streaming with live web search and file
              uploads. API keys stay encrypted locally via WebCrypto
              AES-256-GCM—never in Vercel or{" "}
              <code className="font-mono text-xs">.env</code>.
            </p>
          </div>

          {!hasKey && (
            <form
              onSubmit={handleInlineKeyEncrypt}
              className="rounded-2xl border border-border bg-card p-4 space-y-3 min-w-0"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="inline-flex items-center gap-2 text-[13px] font-medium text-foreground">
                  <KeyRound className="h-3.5 w-3.5 text-primary shrink-0" />
                  Connect Groq or OpenRouter key
                </span>
                <button
                  type="button"
                  onClick={onOpenKeyModal}
                  className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-4 cursor-pointer"
                >
                  Passphrase & providers
                </button>
              </div>

              <div className="flex flex-col sm:flex-row gap-2 min-w-0">
                <Input
                  type="password"
                  value={inlineKey}
                  onChange={(e) => setInlineKey(e.target.value)}
                  placeholder="Paste gsk_... or sk-or-... key to encrypt locally"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-xs flex-1 min-w-0"
                />
                <Button
                  type="submit"
                  size="default"
                  disabled={!inlineKey.trim() || inlineBusy}
                >
                  {inlineBusy ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Encrypting…
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Encrypt key
                    </>
                  )}
                </Button>
              </div>

              {inlineError && (
                <p className="text-xs text-destructive">{inlineError}</p>
              )}
            </form>
          )}

          <div className="divide-y divide-border/70 border-y border-border/70 min-w-0">
            {SUGGESTED_PROMPTS.slice(0, isExtension ? 3 : 4).map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => onQuickPrompt(prompt)}
                className="group flex w-full min-w-0 items-center justify-between gap-3 px-2 py-2.5 text-left text-[13px] sm:text-[13.5px] text-muted-foreground hover:bg-accent/55 hover:text-foreground transition-colors duration-150 cursor-pointer"
              >
                <span className="min-w-0 flex-1 line-clamp-2 sm:line-clamp-1 leading-snug">
                  {prompt}
                </span>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-45 group-hover:opacity-100 transition-opacity text-primary" />
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 w-full max-w-[44rem] mx-auto px-4 sm:px-6 py-6 space-y-6">
      {messages.map((message, index) => {
        const isUser = message.role === "user";
        const isLastMessage = index === messages.length - 1;
        const isLastAssistant = !isUser && isLastMessage;
        const isUnansweredUser = isUser && isLastMessage && !isBusy;
        const domId = `msg-${message.id}`;
        const isHighlighted = highlightedId === message.id;

        const combinedText = message.parts
          .filter((p) => p.type === "text")
          .map((p) => ("text" in p ? p.text : ""))
          .join("\n");

        if (isUser) {
          const parsed = parseUserDisplayContent(combinedText);
          const imageParts = message.parts.filter(
            (p) =>
              p.type === "file" &&
              "mediaType" in p &&
              typeof p.mediaType === "string" &&
              p.mediaType.startsWith("image/")
          );

          return (
            <div
              key={message.id}
              id={domId}
              className={`group flex justify-end rounded-2xl transition-colors duration-300 ${
                isHighlighted ? "bg-primary/8 p-1.5 -m-1.5" : ""
              }`}
            >
              <div className="max-w-[85%] space-y-1.5 flex flex-col items-end">
                {/* Quoted Reply Reference Pill */}
                {parsed.replyQuotes.map((quote, qIdx) => (
                  <button
                    key={`${message.id}-quote-${qIdx}`}
                    type="button"
                    onClick={() => jumpToReferencedMessage(quote.targetId)}
                    className="flex items-start gap-2 rounded-xl border border-border bg-muted/55 px-3 py-2 text-left text-xs text-muted-foreground hover:border-foreground/25 hover:text-foreground transition-colors max-w-full cursor-pointer"
                  >
                    <CornerUpLeft className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-foreground">
                        Replying to {quote.author}
                      </div>
                      <p className="line-clamp-2 text-xs text-muted-foreground leading-snug">
                        {quote.excerpt}
                      </p>
                    </div>
                  </button>
                ))}

                {/* Uploaded File / Image Chips */}
                {(parsed.attachments.length > 0 || imageParts.length > 0) && (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {imageParts.map((img, imgIdx) =>
                      "url" in img ? (
                        <img
                          key={`${message.id}-img-${imgIdx}`}
                          src={img.url}
                          alt={
                            ("filename" in img && img.filename) ||
                            "Attached image"
                          }
                          className="h-24 w-auto max-w-[200px] rounded-xl border border-border object-cover"
                        />
                      ) : null
                    )}

                    {parsed.attachments.map((att, attIdx) => {
                      const isAudio = /audio/i.test(att.meta);
                      const isCode =
                        /^(TS|TSX|JS|JSX|PY|GO|RS|SQL|HTML|CSS)\b/i.test(
                          att.meta
                        );
                      return (
                        <div
                          key={`${message.id}-att-${attIdx}`}
                          className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-1.5 text-xs"
                        >
                          {isAudio ? (
                            <Mic className="h-3.5 w-3.5 text-primary shrink-0" />
                          ) : isCode ? (
                            <FileCode2 className="h-3.5 w-3.5 text-primary shrink-0" />
                          ) : (
                            <FileText className="h-3.5 w-3.5 text-primary shrink-0" />
                          )}
                          <div className="min-w-0 text-left">
                            <div className="font-medium text-foreground truncate max-w-[180px]">
                              {att.name}
                            </div>
                            <div className="text-[10.5px] text-muted-foreground">
                              {att.meta}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {parsed.cleanText && (
                  <div className="rounded-2xl bg-user-bubble px-4 py-2.5 text-[14.5px] text-foreground whitespace-pre-wrap leading-[1.6]">
                    {parsed.cleanText}
                  </div>
                )}

                {/* User Message Actions: Always visible when unanswered/failed; hover-revealed otherwise */}
                {!isBusy && (
                  <div
                    className={`flex items-center gap-0.5 transition-opacity ${
                      isUnansweredUser
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
                    }`}
                  >
                    <Button
                      type="button"
                      variant={isUnansweredUser ? "secondary" : "ghost"}
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => onRetryMessage(message.id)}
                      title="Retry generating a response for this message"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Retry</span>
                    </Button>

                    {parsed.cleanText && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        onClick={() =>
                          onReplyToMessage({
                            messageId: message.id,
                            author: "You",
                            excerpt: extractReplySnippet(
                              domId,
                              parsed.cleanText
                            ),
                          })
                        }
                        title="Quote & reply to this message"
                      >
                        <CornerUpLeft className="h-3 w-3" />
                        <span>Reply</span>
                      </Button>
                    )}

                    {parsed.cleanText && (
                      <CopyResponseButton text={parsed.cleanText} />
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        }

        return (
          <article
            key={message.id}
            id={domId}
            className={`group flex gap-3.5 items-start rounded-2xl transition-colors duration-300 ${
              isHighlighted ? "bg-primary/8 p-2 -m-2" : ""
            }`}
          >
            <div className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-secondary text-primary">
              <KestrelMark className="h-3.5 w-3.5" />
            </div>

            <div className="min-w-0 flex-1">
              {message.parts.map((part, partIdx) => {
                if (part.type === "reasoning") {
                  return (
                    <ReasoningDisclosure
                      key={`${message.id}-reasoning-${partIdx}`}
                      text={part.text}
                      isStreaming={part.state === "streaming"}
                    />
                  );
                }

                if (isToolUIPart(part)) {
                  const toolName = getToolName(part);
                  if (toolName === "webSearch") {
                    const inputObj = part.input as
                      | { query?: string }
                      | undefined;
                    const outputObj =
                      part.state === "output-available"
                        ? (part.output as WebSearchOutput)
                        : undefined;
                    const errorText =
                      part.state === "output-error"
                        ? part.errorText
                        : undefined;
                    return (
                      <WebSearchDisclosure
                        key={part.toolCallId}
                        state={part.state}
                        query={inputObj?.query}
                        output={outputObj}
                        errorText={errorText}
                      />
                    );
                  }

                  if (toolName === "readWebpage") {
                    const inputObj = part.input as { url?: string } | undefined;
                    const outputObj =
                      part.state === "output-available"
                        ? (part.output as ReadWebpageOutput)
                        : undefined;
                    return (
                      <ReadWebpageRow
                        key={part.toolCallId}
                        state={part.state}
                        url={inputObj?.url}
                        output={outputObj}
                      />
                    );
                  }
                }

                if (part.type === "text" && part.text) {
                  return (
                    <div
                      key={`${message.id}-text-${partIdx}`}
                      className="prose-editorial"
                    >
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={{
                          a: ({ href, children }) => (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-primary underline decoration-primary/45 underline-offset-[3px] hover:decoration-primary transition-colors"
                            >
                              {children}
                            </a>
                          ),
                          code: ({ className, children, ...props }) => {
                            const match = /language-(\w+)/.exec(
                              className || ""
                            );
                            const rawText = String(children).replace(/\n$/, "");
                            const isMultiline =
                              Boolean(match) || rawText.includes("\n");
                            if (isMultiline) {
                              return (
                                <CodeBlock
                                  language={match?.[1] || ""}
                                  value={rawText}
                                />
                              );
                            }
                            return (
                              <code
                                className="rounded-md border border-border bg-code-bg px-1.5 py-0.5 text-[12.5px] font-mono text-foreground"
                                {...props}
                              >
                                {children}
                              </code>
                            );
                          },
                          table: ({ children }) => (
                            <div className="my-3.5 overflow-x-auto rounded-xl border border-border">
                              <table className="w-full border-collapse text-xs">
                                {children}
                              </table>
                            </div>
                          ),
                          th: ({ children }) => (
                            <th className="border-b border-border bg-muted/60 px-3 py-2 text-left font-semibold text-foreground">
                              {children}
                            </th>
                          ),
                          td: ({ children }) => (
                            <td className="border-b border-border/65 px-3 py-2 text-foreground/90">
                              {children}
                            </td>
                          ),
                        }}
                      >
                        {part.text}
                      </ReactMarkdown>
                    </div>
                  );
                }

                return null;
              })}

              {isLastAssistant && isBusy && message.parts.length === 0 && (
                <div className="inline-flex items-center gap-2 py-1 text-xs text-muted-foreground">
                  <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
                  <span>Thinking…</span>
                </div>
              )}

              {/* Assistant Action Row: Reply, Copy, Retry (available on ready AND error states) */}
              {!isBusy && (combinedText || isLastAssistant) && (
                <div className="flex items-center gap-0.5 pt-1.5 -ml-2">
                  {combinedText && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() =>
                        onReplyToMessage({
                          messageId: message.id,
                          author: "Kestrel",
                          excerpt: extractReplySnippet(domId, combinedText),
                        })
                      }
                      title="Select text or click to reply with context"
                    >
                      <CornerUpLeft className="h-3 w-3" />
                      <span>Reply</span>
                    </Button>
                  )}

                  {combinedText && <CopyResponseButton text={combinedText} />}

                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => onRetryMessage(message.id)}
                    title="Regenerate this response with the currently selected model"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Retry</span>
                  </Button>
                </div>
              )}
            </div>
          </article>
        );
      })}

      {status === "submitted" &&
        messages[messages.length - 1]?.role === "user" && (
          <div className="flex gap-3.5 items-center">
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-secondary text-primary">
              <KestrelMark className="h-3.5 w-3.5" />
            </div>
            <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
              <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
              Connecting…
            </span>
          </div>
        )}
    </div>
  );
}
