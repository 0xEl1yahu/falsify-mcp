# Falsify • idea investigation MCP v0.1

Node 22 or newer. No package install. Unzip into a permanent directory, open a terminal there and run `node test.mjs`. The stdio server starts on demand. No background process is needed.

## Connect

For one workspace run `node setup.mjs` in this directory. It writes three project configurations with absolute paths for this machine. Open this folder in a trusted client and approve the local server when prompted. It refuses to overwrite different configurations.

For use across projects, run the desired lines from this directory. Check for an existing server named falsify first, since some clients replace an existing registration. Use one scope per client.

```sh
sh connect.sh claude
sh connect.sh codex
sh connect.sh antigravity
```

Restart the clients. Verify with `claude mcp get falsify`, `codex mcp get falsify` and Antigravity's `/mcp`. Claude Code uses the first command. For Claude Desktop, merge the falsify entry printed by setup.mjs into mcpServers in the desktop app's developer configuration. For Antigravity IDE builds using a separate settings file, use Manage MCP Servers and merge the same entry. Keep other entries. Codex and compatible ChatGPT desktop builds use the shared Codex configuration. Availability depends on client version, workspace trust and policy.

For ChatGPT web, local stdio entries do not connect directly. Run `node test.mjs --live` then `node server.mjs --http` on a machine that allows loopback listeners. This provides a stateless Streamable HTTP JSON POST endpoint at http://127.0.0.1:8765/mcp. Connect via a supported private OpenAI Secure MCP Tunnel or access-controlled gateway with a private upstream, and configure that endpoint in the account. No tunnel, OAuth or public exposure is included. Never publish this unauthenticated listener. It accepts loopback Host values and no Origin header. Keep the Exa key off shared deployments. Ctrl-C stops HTTP.

## Try it

“Use Falsify to investigate a dependency checker for parallel coding agents. The buyer is a platform engineering lead. Plan the searches, research alternatives and contradictory findings with web search, audit the evidence, and give separate business and engineering recommendations.”

The host model writes the memo. plan_investigation returns the reusable methodology and query suggestions. Use the host's web tool or search_public. The latter sends a public query to Exa and may incur charges only when EXA_API_KEY is provided to the server process. No key is bundled. No search runs automatically. Never send confidential repository details. The server reads its prompt and supplied inputs only. It does not crawl private repositories, save history or independently verify facts.

audit_evidence accepts idea and an evidence array. Each row needs claim, lens, stance (supports/challenges/unclear), source, date, event and limitation. Use stable event IDs across duplicate reporting. Matching uses trimmed, lowercased claim and event text. The tool flags missing lenses and conflicting stances. It cannot infer that differently worded claims are equivalent. See prompt.md for the seven lenses.

Remove registrations with `claude mcp remove falsify -s user`, `codex mcp remove falsify` and `agy mcp remove falsify`. Remove only the falsify entry from project or desktop configs if used.

[Claude](https://code.claude.com/docs/en/mcp) · [Codex/ChatGPT](https://developers.openai.com/codex/mcp/) · [Antigravity](https://antigravity.google/docs/mcp/?tab=cli) · [Private tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)

## One-step macOS registration

From a permanent checkout run `sh install.command`. Requires Node 22+, claude, codex and agy on PATH. It registers user-scoped stdio servers with the CLIs and merges the Claude Desktop JSON entry with a local backup. It skips matching entries and refuses conflicting names. Compatible ChatGPT desktop clients use the Codex entry. This does not provision a ChatGPT web connection.
