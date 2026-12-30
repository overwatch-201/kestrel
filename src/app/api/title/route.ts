import { generateSmartThreadTitle } from "@/lib/title-generator";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, x-groq-api-key",
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(req: Request) {
  try {
    const groqApiKey = req.headers.get("x-groq-api-key") ?? "";
    if (!groqApiKey.trim()) {
      return Response.json({ title: null }, { status: 401, headers: CORS_HEADERS });
    }

    const body = (await req.json()) as {
      modelId?: string;
      firstUserText?: string;
      firstAssistantText?: string;
    };

    const title = await generateSmartThreadTitle({
      groqApiKey,
      modelId: body.modelId,
      firstUserText: body.firstUserText ?? "",
      firstAssistantText: body.firstAssistantText ?? "",
    });

    return Response.json({ title }, { headers: CORS_HEADERS });
  } catch {
    return Response.json({ title: null }, { headers: CORS_HEADERS });
  }
}
