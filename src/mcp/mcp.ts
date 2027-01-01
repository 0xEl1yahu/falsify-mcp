import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { readFileSync } from 'node:fs'
import type { CategoryBundleReader, CategoryReader } from '../domain/types.ts'
import { research, assess } from '../domain/research.ts'
import { assessmentSchema, ideaText, researchSchema } from '../domain/schemas.ts'

const method = readFileSync(new URL('../../prompt.md', import.meta.url), 'utf8')

const result = (payload: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
})

const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
}

export function createFalsifyServer(
  deps: { category?: CategoryBundleReader | CategoryReader } = {},
) {
  const server = new McpServer({ name: 'falsify', version: '0.8.0' }, { instructions: method })
  server.registerPrompt(
    'falsify_assessment',
    {
      description:
        'Test a product or feature against current web evidence using Loot Drop risk questions.',
      argsSchema: { idea: ideaText },
    },
    ({ idea }) => ({
      messages: [
        { role: 'user', content: { type: 'text', text: method + '\n\nUser proposal:\n' + idea } },
      ],
    }),
  )
  server.registerTool(
    'research_idea',
    {
      description:
        'Start a product or feature investigation. Returns the 5 externally verifiable pre-build dimensions, category playbook context, and advisory Loot Drop weights to guide host web searches. Continue research if weights are unavailable. Supply public terms separately.',
      annotations,
      inputSchema: researchSchema,
    },
    async (input) => {
      const output = await research(input, deps.category)
      return result({ method, ...output })
    },
  )
  server.registerTool(
    'score_assessment',
    {
      description:
        'Score the investigation after host web search using evidence-backed levels across the 5 externally verifiable pre-build dimensions (or null for unknowns). Internal-only causes remain unassessed. Historical shares guide inquiry and cannot estimate success or failure probability.',
      annotations,
      inputSchema: assessmentSchema,
    },
    async (input) => result(await assess(input, deps.category)),
  )
  return server
}
