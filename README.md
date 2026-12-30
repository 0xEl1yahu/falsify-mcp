# Falsify • idea investigation MCP v0.8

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

## Research a product or feature

Use the optional `falsify_assessment` MCP prompt or ask the host to follow `prompt.md`.

The host (e.g. Codex) uses its own web search to investigate buyer behaviour, alternatives, documented failures and reasons to walk away. The MCP supplies the research method and Loot Drop's advisory risk context. A web-enabled host is required for market research.

Call `research_idea` with a description and optional `kind` (`product` or `feature`), `proposalName`, up to four public `terms`, and a generic `category`. Only the category slug goes to Loot Drop. When available, structured Loot Drop JSON enrichment adds the category playbook, red flags, global baseline, freshness gap, and small-sample warnings, falling back to HTML parsing when JSON is unavailable. Missing shares stay null. The server no longer crawls or ranks rebuilds.

If direct access fails (including DNS errors), the tool still returns guidance and warnings. The host can open the returned `categoryUrl` and repeat the call with `categoryEvidence` containing `url` and `excerpt` (the published failure count and percentage rows, one per line). Falsify checks the URL against the category and validates the distribution. Host excerpts are labelled `host-excerpt` and their authenticity depends on the host. If both paths fail, continue the web investigation without weights.

Evaluation uses a clean break at the MCP boundary around five externally verifiable pre-build dimensions (`Market Crowding & Differentiation`, `Buyer Pain & Switching Urgency`, `Structural Unit Economics`, `Technical & Distribution Feasibility`, and `Legal & Regulatory Exposure`). Internal-only failure causes (`Ran Out of Cash` and `Team/Founder Conflict`) cannot be inferred from public category base rates and are flagged as unassessed internal risks requiring founder-supplied operating metrics.

The research prompt requires a dedicated incumbent shutdown search (checking whether direct incumbents or named rivals shut down, wound down, became inactive, or published a post-mortem) and applies calibrated `stop` / `narrow` / `test` / `build` verdicts—recognizing that profitable indie or bootstrapped niches can warrant a `build` verdict even when incumbents exist.

After completing the web investigation, call `score_assessment` with the same category inputs and evidence-backed answers (`0`, `1`, `2` or `null`) across the five pre-build dimensions to produce the weighted diagnostic. Missing evidence limits coverage. Historical shares cannot predict failure.

`npm test` typechecks the server and runs offline core and SDK tests. Pipe a JSON object into `npm run test:live --silent` for a live stdio research call. The host conducts the subsequent searches.

Remove registrations with `claude mcp remove falsify -s user`, `codex mcp remove falsify` and `agy mcp remove falsify`. Remove only the falsify entry from project or desktop configs if used.

[Claude](https://code.claude.com/docs/en/mcp) · [Codex/ChatGPT](https://developers.openai.com/codex/mcp/) · [Antigravity](https://antigravity.google/docs/mcp/?tab=cli) · [Private tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)

## One-step macOS registration

From a permanent checkout run `sh install.command`. Requires Node 22.18+, installed npm dependencies, claude, codex and agy on PATH. It registers user-scoped stdio servers with the CLIs and merges the Claude Desktop JSON entry with a local backup. It skips matching entries and refuses conflicting names. Compatible ChatGPT desktop clients use the Codex entry. This does not provision a ChatGPT web connection.

## Roadmap

Future work may evaluate a separate optional `diagnose_operating` MCP tool for post-launch companies with user-supplied internal operating metrics (P&L, unit costs, lost-deal history, and team/runway data).
