# Local chat for Falsify

For a personal chatbot, start with React, Vite, assistant-ui, a Node loopback server, and SQLite. Use the existing signed-in Codex CLI for conversation and Falsify for research planning and scoring. This is a feasibility study. The chat endpoint and database below are proposed additions.

## What worked on the development Mac

| Trial | Observed result | Limit of the test |
| --- | --- | --- |
| CLI behind HTTP | A temporary loopback `POST /chat` called the domain planner with a synthetic bicycle repair idea, passed its query terms to `codex exec --json` over stdin, and returned HTTP 200 in 8.5 seconds. A foreign origin received 403. | One turn, with web search disabled. The test collected the final message. Streaming, cancellation, and conversation continuity still need testing. |
| REST | All three [v1 routes](../src/rest/rest.ts) returned 200 with synthetic data. Sending `buyer_pain: null` returned 422. The accepted form was `buyer_pain: { "level": null, "evidence": "No interviews yet." }`. | Tested independently of the CLI. No live evidence gathering. |
| History | Node's built-in SQLite driver saved all three REST responses to a temporary file. A second process reopened it and read all three rows. | The CLI trial recorded status and timing in memory. Persistent chat history remains to be implemented. |

The CLI trial used the existing ChatGPT login with API key environment variables omitted. It consumed account allowance and sent the synthetic prompt to OpenAI. A local HTTP address describes where the bridge runs. The selected model determines where inference happens. [Codex authentication](https://developers.openai.com/codex/auth/) · [Non-interactive execution](https://developers.openai.com/codex/noninteractive/)

## TypeScript choices

| Option | When to use it |
| --- | --- |
| [React with Vite](https://vite.dev/guide/) and [assistant-ui](https://www.assistant-ui.com/docs/runtimes/custom/local-runtime) | Recommended for a chat-first workspace. Connect a custom adapter to the bridge and render evidence and rubric cards beside the conversation. |
| [Vercel AI SDK](https://ai-sdk.dev/docs/reference/ai-sdk-ui/use-chat) | Choose `useChat` for a bespoke interface. A custom transport can translate CLI events into chat updates. |
| [Astro with React](https://docs.astro.build/en/guides/integrations-guide/react/) | Use an interactive chat island if reports, methodology, and mostly static research pages dominate the product. |
| [Mastra](https://mastra.ai/docs/agents/overview) | Consider an orchestration layer when automated search, source review, and retries span multiple steps. Falsify already owns the rubric and scoring. |

## Proposed request flow

1. Serve the browser app and `POST /chat` from one Node process on `127.0.0.1`. Check the exact Host and browser Origin, validate the JSON body with Zod, and cap request size and concurrent runs. Keep this listener separate from [Falsify's listener](../src/server.ts), which rejects any Origin header.
2. Start Falsify with `node server.mjs --http`. The bridge calls the fixed loopback URL (default `http://127.0.0.1:8765`) server-to-server. Read the five dimensions from `GET /v1/framework` and submit the idea to `POST /v1/research-plans`. Send only generic category information to Loot Drop. Respect `429` and `Retry-After`.
3. Use the plan to ask a focused follow-up. Launch a fixed CLI executable with fixed arguments, a dedicated working directory, and a minimal environment. Pass text through stdin, disable unnecessary tools, and set a deadline. Return only validated assistant messages and safe errors. Keep raw process output private.
4. Let the user attach evidence and source URLs. Send reviewed levels and evidence to `POST /v1/assessments`. Show coverage, the possible risk range, and unknowns alongside the reply. A generated query is a research lead. Live search and citation verification still need a host or a separate research step.
5. Store the conversation and assessment together so a later review can trace each score to the evidence available at the time. Load recent turns by conversation ID for the next prompt.

See the [REST design](superpowers/specs/2026-12-30-falsify-rest-api-design.md) and [request schemas](../src/domain/schemas.ts).

## Dependencies and local storage

| Area | Available | Proposed additions |
| --- | --- | --- |
| UI | The MCP server runs TypeScript directly. | Isolate the frontend in `web/`. Runtime packages are `react`, `react-dom`, and `@assistant-ui/react`. Development packages are `vite`, `@vitejs/plugin-react`, `typescript`, `@types/react`, and `@types/react-dom`. |
| Bridge | Node provides `node:http` and `node:child_process`. The repository already uses Zod. | A small server entry point and CLI adapter can use those existing dependencies. |
| Inference | Codex worked with ChatGPT sign-in. Antigravity (`agy`) and Claude Code were also installed. | For offline inference, benchmark the installed [llama-server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) with the existing 34 GB GGUF file on the 48 GB Mac. Model compatibility and usable context length are unverified. |
| Storage | [Node 22 SQLite](https://nodejs.org/download/release/v22.14.0/docs/api/sqlite.html) worked with an experimental warning. | Use `node:sqlite` and a local file. No separate database service or npm driver is required for the trial. |

Suggested macOS location: `~/Library/Application Support/Falsify/history.sqlite`. Keep conversations, ordered messages, research runs, evidence, and assessment snapshots linked by IDs. Record provider, duration, status, and sanitized error codes for each run. Exclude credentials, raw CLI output, and duplicate prompt text from diagnostic logs. Provide a way to delete a conversation with its related records.

The next end-to-end test should submit a synthetic idea in the browser, answer a follow-up, attach a source, score it, restart the app, and reopen the same evidence and result. Also check cancellation and CLI timeout handling before enabling automatic research.
