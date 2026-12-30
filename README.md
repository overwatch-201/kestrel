# Kestrel — Personal Encrypted AI Workspace (Vercel Web App + Chrome Extension)

A swift, editorial personal AI chat interface built from one shared codebase for **Vercel** and **Chrome Manifest V3**.

## Highlights

- **Zero `.env` / Zero Server Secrets**: API keys are **never** stored in Vercel environment variables or `.env` files. Clicking **Insert key** (or the Key icon in the top bar) verifies your key with Groq and encrypts it locally in your browser using the **Web Crypto API (`AES-256-GCM`)**:
  - **Device Keystore (default)**: Non-extractable 256-bit `CryptoKey` (`extractable: false`) in IndexedDB while persisting only `{ iv, ciphertext }` in `localStorage` / `chrome.storage.local`.
  - **Passphrase Lock (optional)**: Derives a 256-bit `AES-GCM` key via `PBKDF2-SHA256` (210,000 iterations + random 16-byte salt) held strictly in volatile session memory.
- **Dynamic API-Key Model Discovery**: Automatically loads the exact active chat models enabled on your Groq API key (`https://api.groq.com/openai/v1/models`) with zero hardcoded default models.
- **Live Web Search & Page Reading**: Multi-step tool loop (`webSearch` and `readWebpage`) backed by Google News RSS, GitHub Repositories API, Hacker News Algolia API, and Wikipedia—plus optional Tavily key support inside the encrypted vault.
- **File, PDF, Code, Audio & Image Uploads**: Drag & drop, paste (`Cmd+V`), or click the Paperclip icon to attach multi-page PDFs (extracted locally via `unpdf` with query-aware token budgeting for Groq's 8k TPM free tier), Markdown, CSV, JSON, code files, images, or audio (transcribed via Groq Whisper).
- **Chrome Side Panel Extension**: Shares 100% of the `shadcn/ui` interface, WebCrypto vault, and AI SDK streaming engine—plus a **Read active tab** toggle to ask questions about whatever webpage you are viewing.

## Development & Build

```bash
# Run Next.js web app locally
npm run dev

# Build standalone Chrome Manifest V3 extension -> extension/dist
npm run build:extension

# Typecheck & build both Web + Extension
npm run typecheck && npm run build:all
```

## Loading the Chrome Extension

1. Run `npm run build:extension`.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select `extension/dist`.
4. Click the **Kestrel** wing icon in Chrome's toolbar to open the Side Panel.
