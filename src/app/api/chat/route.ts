import { runChatStream, type PageContextPayload } from "@/lib/ai-engine";
import type { UIMessage } from "ai";

export const maxDuration = 60;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, x-groq-api-key, x-tavily-api-key",
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(req: Request) {
  try {
    // Strictly stateless: API keys come ONLY per-request from the client's encrypted WebCrypto vault.
    // Nothing is read from process.env and nothing is persisted or logged on the server.
    const groqApiKey = req.headers.get("x-groq-api-key") ?? "";
    const tavilyApiKey = req.headers.get("x-tavily-api-key") || undefined;

    if (!groqApiKey.trim()) {
      return Response.json(
        {
          error:
            "No Groq API key provided. Click the Key icon to insert and encrypt your key.",
        },
        { status: 401, headers: CORS_HEADERS }
      );
    }

    const body = (await req.json()) as {
      messages?: UIMessage[];
      modelId?: string;
      webSearchEnabled?: boolean;
      pageContext?: PageContextPayload | null;
    };

    if (!Array.isArray(body.messages)) {
      return Response.json(
        { error: "Invalid request payload: messages array is required." },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    return await runChatStream({
      messages: body.messages,
      groqApiKey,
      tavilyApiKey,
      modelId: body.modelId,
      webSearchEnabled: body.webSearchEnabled ?? true,
      pageContext: body.pageContext,
      abortSignal: req.signal,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unexpected server error";
    return Response.json(
      { error: message },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
