import type { FileUIPart } from "ai";
import { extractText } from "unpdf";

export type AttachmentKind = "document" | "code" | "image" | "audio";

export interface PreparedAttachment {
  id: string;
  name: string;
  sizeBytes: number;
  mediaType: string;
  kind: AttachmentKind;
  /** Extracted text for documents, code, CSV, PDFs, or Whisper-transcribed audio */
  extractedText?: string;
  /** Short subtitle like "PDF · 3 pages" or "TypeScript · 14 KB" or "Transcribed audio" */
  metaLabel: string;
  /** Data URL for image thumbnails & vision models */
  imageDataUrl?: string;
}

const MAX_FILE_BYTES = 20 * 1024 * 1024; // 20 MB
// Store full multi-page text locally; `compactMessagesForGroqBudget` selects query-relevant excerpts per request.
const MAX_EXTRACTED_CHARS = 120_000;

const CODE_EXTENSIONS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "kt",
  "swift",
  "c",
  "cpp",
  "h",
  "cs",
  "php",
  "sql",
  "sh",
  "bash",
  "zsh",
  "css",
  "scss",
  "html",
  "vue",
  "svelte",
]);

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "jsonl",
  "csv",
  "tsv",
  "yaml",
  "yml",
  "toml",
  "xml",
  "ini",
  "conf",
  "log",
  "svg",
]);

const AUDIO_EXTENSIONS = new Set([
  "mp3",
  "wav",
  "m4a",
  "ogg",
  "opus",
  "webm",
  "flac",
  "mpeg",
  "mpga",
]);

function getExtension(filename: string): string {
  const parts = filename.toLowerCase().split(".");
  return parts.length > 1 ? parts.pop()! : "";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () =>
      reject(reader.error ?? new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function transcribeAudioWithGroq(
  file: File,
  groqApiKey?: string
): Promise<string> {
  if (!groqApiKey?.trim()) {
    throw new Error(
      "Insert or unlock your Groq API key first so audio files can be transcribed with Whisper."
    );
  }

  const form = new FormData();
  form.append("file", file, file.name);
  form.append("model", "whisper-large-v3-turbo");

  const res = await fetch(
    "https://api.groq.com/openai/v1/audio/transcriptions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${groqApiKey.trim()}`,
      },
      body: form,
    }
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `Audio transcription failed (HTTP ${res.status})${
        errText ? `: ${errText.slice(0, 120)}` : ""
      }`
    );
  }

  const data = (await res.json()) as { text?: string };
  return (data.text ?? "").trim();
}

export async function prepareAttachment(
  file: File,
  options?: { groqApiKey?: string }
): Promise<PreparedAttachment> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(
      `"${file.name}" is ${formatBytes(file.size)} (max supported size is 20 MB).`
    );
  }

  const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const ext = getExtension(file.name);
  const mime = file.type.toLowerCase();

  // 1. Images
  if (mime.startsWith("image/") && ext !== "svg") {
    const dataUrl = await readFileAsDataUrl(file);
    return {
      id,
      name: file.name,
      sizeBytes: file.size,
      mediaType: file.type || "image/png",
      kind: "image",
      imageDataUrl: dataUrl,
      metaLabel: `Image · ${formatBytes(file.size)}`,
    };
  }

  // 2. PDFs
  if (mime === "application/pdf" || ext === "pdf") {
    const buffer = await file.arrayBuffer();
    const extracted = await extractText(new Uint8Array(buffer));
    const fullText = (
      Array.isArray(extracted.text)
        ? extracted.text.join("\n\n")
        : String(extracted.text ?? "")
    ).trim();

    if (!fullText) {
      throw new Error(
        `"${file.name}" contains no selectable text (scanned image PDFs need OCR).`
      );
    }

    return {
      id,
      name: file.name,
      sizeBytes: file.size,
      mediaType: "application/pdf",
      kind: "document",
      extractedText: fullText.slice(0, MAX_EXTRACTED_CHARS),
      metaLabel: `PDF · ${extracted.totalPages} ${
        extracted.totalPages === 1 ? "page" : "pages"
      }`,
    };
  }

  // 3. Audio (transcribed via Groq Whisper)
  if (mime.startsWith("audio/") || AUDIO_EXTENSIONS.has(ext)) {
    const transcript = await transcribeAudioWithGroq(
      file,
      options?.groqApiKey
    );
    return {
      id,
      name: file.name,
      sizeBytes: file.size,
      mediaType: file.type || "audio/mpeg",
      kind: "audio",
      extractedText: transcript.slice(0, MAX_EXTRACTED_CHARS),
      metaLabel: `Audio transcript · ${formatBytes(file.size)}`,
    };
  }

  // 4. Code, Markdown, CSV, JSON, plain text
  if (
    CODE_EXTENSIONS.has(ext) ||
    TEXT_EXTENSIONS.has(ext) ||
    mime.startsWith("text/") ||
    mime.includes("json") ||
    mime.includes("xml") ||
    mime.includes("javascript") ||
    mime.includes("typescript")
  ) {
    const text = (await file.text()).trim();
    const isCode = CODE_EXTENSIONS.has(ext);
    return {
      id,
      name: file.name,
      sizeBytes: file.size,
      mediaType: file.type || "text/plain",
      kind: isCode ? "code" : "document",
      extractedText: text.slice(0, MAX_EXTRACTED_CHARS),
      metaLabel: `${ext ? ext.toUpperCase() : "TEXT"} · ${formatBytes(
        file.size
      )}`,
    };
  }

  throw new Error(
    `Unsupported file type "${file.name}". Upload PDFs, code, Markdown, CSV, JSON, text, images, or audio.`
  );
}

/**
 * Formats extracted text/PDF/code/audio attachments into a structured prompt prefix
 * and returns image attachments as AI SDK `FileUIPart[]`.
 */
export function buildMessagePayloadFromAttachments(
  userText: string,
  attachments: PreparedAttachment[]
): { text: string; files?: FileUIPart[] } {
  const textBlocks: string[] = [];
  const imageFiles: FileUIPart[] = [];

  for (const att of attachments) {
    if (att.kind === "image" && att.imageDataUrl) {
      imageFiles.push({
        type: "file",
        mediaType: att.mediaType,
        filename: att.name,
        url: att.imageDataUrl,
      });
    } else if (att.extractedText) {
      const tag =
        att.kind === "audio"
          ? `Audio Transcript (${att.name})`
          : `Attached File: ${att.name} (${att.metaLabel})`;
      textBlocks.push(
        `<attachment name="${att.name}" meta="${att.metaLabel}">\n[${tag}]\n${att.extractedText}\n</attachment>`
      );
    }
  }

  const trimmedPrompt =
    userText.trim() ||
    (attachments.length > 0
      ? "Please review and summarize what I attached."
      : "");

  const combinedText =
    textBlocks.length > 0
      ? `${textBlocks.join("\n\n")}\n\n${trimmedPrompt}`
      : trimmedPrompt;

  return {
    text: combinedText,
    ...(imageFiles.length > 0 ? { files: imageFiles } : {}),
  };
}
