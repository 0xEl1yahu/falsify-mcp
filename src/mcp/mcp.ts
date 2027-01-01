import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import type { CategoryBundleReader, CategoryReader } from '../domain/types.ts'
import { research, assess } from '../domain/research.ts'
import { assessmentSchema, ideaText, researchSchema } from '../domain/schemas.ts'
import {
  createSpanId,
  createTraceId,
  emitSpan,
  getTraceContext,
  isTelemetryEnabled,
  runWithTraceContext,
} from '../domain/telemetry.ts'
import type { TelemetryStatus } from '../domain/telemetry.ts'

const method = readFileSync(new URL('../../prompt.md', import.meta.url), 'utf8')

const result = (payload: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
})

const toolError = (code: 'invalid_input' | 'internal_error', message: string) => ({
  isError: true,
  content: [{ type: 'text' as const, text: JSON.stringify({ error: { code, message } }) }],
})

function isInvalidInputMessage(message: string): boolean {
  return (
    message === 'Invalid product category' ||
    message === 'Describe the proposal or supply functional terms.' ||
    message === 'Supply a generic Loot Drop product category.' ||
    message === 'Supply the matching category for the excerpt.' ||
    message === 'Unit cost must be nonnegative and finite.' ||
    message.startsWith('The excerpt URL must match ') ||
    message === 'Precomputed search spec category does not match input category.'
  )
}

function handleToolError(err: unknown) {
  if (err instanceof Error && isInvalidInputMessage(err.message)) {
    return toolError('invalid_input', err.message)
  }
  return toolError('internal_error', 'An unexpected error occurred.')
}

const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
}

interface ToolResponse {
  content: { type: 'text'; text: string }[]
  isError?: boolean
}

async function withToolSpan<T extends ToolResponse>(
  tool: 'research_idea' | 'score_assessment',
  fn: () => Promise<T>,
): Promise<T> {
  if (!isTelemetryEnabled()) return fn()
  const existing = getTraceContext()
  const traceId = existing?.traceId ?? createTraceId()
  const parentSpanId = existing?.parentSpanId ?? null
  const iface = existing?.interface ?? 'mcp-stdio'
  const spanId = createSpanId()
  const start = performance.now()
  let status: TelemetryStatus = 'ok'
  let spanError: { name: string; code: 'invalid_input' | 'internal_error' } | undefined

  try {
    const response = await runWithTraceContext(
      { traceId, parentSpanId: spanId, interface: iface },
      fn,
    )
    if (response.isError) {
      status = 'error'
    }
    return response
  } catch (err) {
    status = 'error'
    spanError = { name: 'Error', code: 'internal_error' }
    throw err
  } finally {
    emitSpan({
      traceId,
      spanId,
      parentSpanId,
      durationMs: performance.now() - start,
      interface: iface,
      op: 'transport.request',
      status,
      attrs: { tool, method: 'tools/call' },
      error: spanError,
    })
  }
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
    async (input) =>
      withToolSpan('research_idea', async () => {
        try {
          const output = await research(input, deps.category)
          return result({ method, ...output })
        } catch (err) {
          return handleToolError(err)
        }
      }),
  )
  server.registerTool(
    'score_assessment',
    {
      description:
        'Score the investigation after host web search using evidence-backed levels across the 5 externally verifiable pre-build dimensions (or null for unknowns). Internal-only causes remain unassessed. Historical shares guide inquiry and cannot estimate success or failure probability.',
      annotations,
      inputSchema: assessmentSchema,
    },
    async (input) =>
      withToolSpan('score_assessment', async () => {
        try {
          return result(await assess(input, deps.category))
        } catch (err) {
          return handleToolError(err)
        }
      }),
  )
  return server
}
