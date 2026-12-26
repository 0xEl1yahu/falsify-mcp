# Falsify • idea investigation MCP v0.7

Node 22.18 or newer. From a permanent checkout run `npm install` and `npm test`. The official MCP TypeScript SDK handles protocol negotiation, validation and transports; Node runs the erasable TypeScript directly. The stdio server starts on demand. No background process is needed.

## Connect

For one workspace run `node setup.mjs` in this directory. It writes three project configurations with absolute paths for this machine. Open this folder in a trusted client and approve the local server when prompted. It refuses to overwrite different configurations.

For use across projects, run the desired lines from this directory. Check for an existing server named falsify first, since some clients replace an existing registration. Use one scope per client.

```sh
sh connect.sh claude
sh connect.sh codex
sh connect.sh antigravity
```

Restart the clients. Verify with `claude mcp get falsify`, `codex mcp get falsify` and Antigravity's `/mcp`. Claude Code uses the first command. For Claude Desktop, merge the falsify entry printed by setup.mjs into mcpServers in the desktop app's developer configuration. For Antigravity IDE builds using a separate settings file, use Manage MCP Servers and merge the same entry. Keep other entries. Codex and compatible ChatGPT desktop builds use the shared Codex configuration. Availability depends on client version, workspace trust and policy.

For ChatGPT web, local stdio entries do not connect directly. Run `npm test` then `node server.mjs --http` on a machine that allows loopback listeners. This provides a stateless Streamable HTTP JSON POST endpoint at http://127.0.0.1:8765/mcp. Connect via a supported private OpenAI Secure MCP Tunnel or access-controlled gateway with a private upstream, and configure that endpoint in the account. No tunnel, OAuth or public exposure is included. Never publish this unauthenticated listener. It accepts loopback Host values and no Origin header.  Ctrl-C stops HTTP.

## Loot Drop only

Call research_idea with a functional description in idea. Optionally pass proposalName separately, category and up to four public product terms in terms. The server uses native HTTP GET requests to Loot Drop and parses public rebuild pages and category deep dives. It discovers published links from the rebuild index, category page and sitemap, checks at most twenty candidates per request and ranks them by matching public functional terms. The HTML index may be client-rendered, so this is a limited search, not a full-database query. If discovery or parsing is incomplete the response includes warnings. There is no browser, external search, API key, saved example or custom score. Missing ratings stay null. Network failures are returned as errors. The proposal name and functional description are not transmitted to the website. The proposal is always treated as new. Relevance matches and ranked opportunities are separate; the public HTML search may be incomplete.

### Assessment workflow

Use the optional `falsify_assessment` MCP prompt or ask the host to follow `prompt.md`.

- `research_idea` discovers comparable rebuilds and category statistics. It returns published market, scalability and build difficulty ratings. Opportunity ordering is market (5/3/1), scalability (1–5), published ease of building (5/3/2), phrase overlap, then URL. Unknown values sort last in their dimension. These are observed display mappings; there is no combined opportunity score.
- `score_assessment` accepts the seven native risk answers (0, 1, 2 or null) with supporting evidence, optional separate Falsify-inferred opportunity ratings and optional category. It retrieves historical failure percentages from Loot Drop directly, normalises their rounded sum and weights answered risks. Missing answers produce a possible range and historical-weight coverage. The index describes a diagnostic, never a probability of failure. Without suitable category data there is no weighted score.
- `npm run test:core` runs deterministic fixtures without network or SDK dependencies. `npm test` typechecks the whole server and runs both core and official SDK integration tests. For a live stdio handshake and investigation, pass a JSON research input on stdin to `npm run test:live --silent`. The input should stay outside the repository.

Remove registrations with `claude mcp remove falsify -s user`, `codex mcp remove falsify` and `agy mcp remove falsify`. Remove only the falsify entry from project or desktop configs if used.

[Claude](https://code.claude.com/docs/en/mcp) · [Codex/ChatGPT](https://developers.openai.com/codex/mcp/) · [Antigravity](https://antigravity.google/docs/mcp/?tab=cli) · [Private tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)

## One-step macOS registration

From a permanent checkout run `sh install.command`. Requires Node 22.18+, installed npm dependencies, claude, codex and agy on PATH. It registers user-scoped stdio servers with the CLIs and merges the Claude Desktop JSON entry with a local backup. It skips matching entries and refuses conflicting names. Compatible ChatGPT desktop clients use the Codex entry. This does not provision a ChatGPT web connection.
