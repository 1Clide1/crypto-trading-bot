# Gemini in this app

Checked on 2027-01-02 against Google's official terms and documentation.

## What Google allows and forbids

- **Antigravity (`agy` CLI) and consumer Google AI plans** ([Antigravity Additional Terms of Service](https://antigravity.google/terms)):
  > "You also may not modify or bypass the Antigravity runtime, repurpose the Antigravity harness as a raw model proxy for an external agent loop or inference backend, or share, pool, or resell individual entitlements across multiple users. Running the unmodified Antigravity harness through its supported interfaces is permitted—including wrapping it with a third-party UI (for example, via Agent Client Protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode, or configuring it through supported customization and extension mechanisms..."
  - While T3 Code wraps the unmodified Antigravity harness over ACP as a coding UI, this trading app would be calling `agy` with all tools disabled to feed raw JSON answers into its own trading loop. That falls under — or is at best unclearly close to — the ban on repurposing the Antigravity harness _"as a raw model proxy for an external agent loop or inference backend."_
  - Because the terms forbid or leave unclear using `agy` this way, **sign-in through `agy` is not built here**. This app uses the officially allowed **free-tier Gemini API key** instead, and leaves any decision about `agy` sign-in to the user.
- **Gemini CLI (`gemini`)** ([Gemini CLI Authentication](https://geminicli.com/docs/get-started/authentication/), [gemini-cli](https://github.com/google-gemini/gemini-cli)):
  - Piggybacking on Gemini CLI OAuth tokens or backend services from third-party apps or wrappers violates Google's terms and can result in account suspension.
- **Gemini Developer API (Google AI Studio — free tier)** ([Gemini API Additional Terms of Service](https://ai.google.dev/gemini-api/terms), [Pricing](https://ai.google.dev/gemini-api/docs/pricing), [Rate limits](https://ai.google.dev/gemini-api/docs/rate-limits), [generateContent reference](https://ai.google.dev/api/generate-content), [Structured outputs](https://ai.google.dev/gemini-api/docs/structured-output)):
  - This is the **only clearly permitted way** for this app to call Gemini.
  - The user creates a free-tier API key in [Google AI Studio](https://aistudio.google.com/apikey) without linking a billing account, and enters it in the private key field in **Settings -> Cloud models** (or in `.env.gemini`, which git ignores).
  - Outside the EEA, UK, and Switzerland, prompts and answers on the free tier may be used by Google to improve products and may be reviewed by humans. This app never sends wallet keys, passwords, tracked wallet addresses, or personal data to any model.

## How it is built here

- **Off by default:** Gemini is switched off until the user enters a free-tier API key and turns it on.
- **No tools:** Calls `generateContent` over HTTPS with `responseMimeType: "application/json"` and `responseJsonSchema`, and passes no tools, no web search, and no code execution.
- **Secret handling:** The key is sent only in the `x-goog-api-key` header (never in the URL), kept in memory (and optionally in `.env.gemini`, which `.gitignore` and `tools/checkSecrets.ts` block from git), and redacted from any error message before it can reach state, logs, or records.
- **Usage and limits:** Every call goes through `server/agents/gemini.ts` and is recorded by `UsageTracker`. Google's REST API does not return remaining quota percentages, so usage stays `unknown` (`null`, never `0`) until a `429` (`RESOURCE_EXHAUSTED`) response arrives, at which point the limit is shown as 100% used with its reset time and Gemini pauses until reset.
- **Never counts for real money:** `countsForRealMoney('gemini')` is `false`.

## Database note for ChatGPT

All PostgreSQL `CHECK` constraints in `server/db/migrations/` (`0001_records.ts`, `0013_model_trials.ts`, `0015_local_models.ts`, `0022_agent_exams.ts`) already include `'gemini'`.

One validation enum in `server/db/records.ts` still needs `'gemini'` added before records saved by Gemini can pass the Zod check:

- `server/db/records.ts` line 125: change `const provider = z.enum(['claude', 'grok', 'openai', 'local'])` to `const provider = z.enum(['claude', 'grok', 'openai', 'gemini', 'local'])`.
