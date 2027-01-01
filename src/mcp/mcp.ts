import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { readFileSync } from 'node:fs'
import { PREBUILD_DIMENSIONS } from '../domain/types.ts'
import type { CategoryBundleReader, CategoryReader, PrebuildDimension } from '../domain/types.ts'
import { research, assess } from '../domain/research.ts'

const method = readFileSync(new URL('../../prompt.md', import.meta.url), 'utf8')
const text = z.string().trim().min(1).max(6000)
const reason = z.string().trim().min(1).max(2000)
const category = z.string().trim().min(1).max(80)

const guidance = {
  category: category
    .optional()
    .describe(
      'Generic Loot Drop product category, e.g. Developer Tools. Omit if there is no good fit.',
    ),
  categoryEvidence: z
    .object({
      url: z.string().max(256),
      excerpt: z.string().trim().min(1).max(4000),
    })
    .strict()
    .optional()
    .describe(
      'Optional host fallback. Copy the exact categoryUrl and the published failure count and percentage rows as plain text.',
    ),
}

const risk = z
  .object({
    level: z.union([z.literal(0), z.literal(1), z.literal(2), z.null()]),
    evidence: reason,
  })
  .strict()

const responses = z
  .object(
    Object.fromEntries(PREBUILD_DIMENSIONS.map((d) => [d, risk.optional()])) as Record<
      PrebuildDimension,
      ReturnType<typeof risk.optional>
    >,
  )
  .strict()

const inferredOpportunity = z
  .object({
    market: z
      .object({ value: z.enum(['low', 'medium', 'high']).nullable(), evidence: reason })
      .strict(),
    scalability: z
      .object({
        value: z.union([
          z.literal(1),
          z.literal(2),
          z.literal(3),
          z.literal(4),
          z.literal(5),
          z.null(),
        ]),
        evidence: reason,
      })
      .strict(),
    difficulty: z
      .object({ value: z.enum(['easy', 'medium', 'hard']).nullable(), evidence: reason })
      .strict(),
  })
  .strict()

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
      argsSchema: { idea: text },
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
      inputSchema: z
        .object({
          idea: text,
          kind: z.enum(['product', 'feature']).optional(),
          proposalName: text.optional(),
          ...guidance,
          terms: z.array(z.string().trim().min(1).max(60)).max(4).optional(),
        })
        .strict(),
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
      inputSchema: z
        .object({
          ...guidance,
          answers: responses,
          opportunity: inferredOpportunity.optional(),
          unitCost: z.number().finite().nonnegative().optional(),
        })
        .strict(),
    },
    async (input) => result(await assess(input, deps.category)),
  )
  return server
}
