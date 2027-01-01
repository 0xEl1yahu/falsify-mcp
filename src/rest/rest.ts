import type { IncomingMessage, ServerResponse } from 'node:http'
import { restFramework } from './contract.ts'

export function sendJson(res: ServerResponse, status: number, value: unknown): void {
  if (res.headersSent || res.destroyed || !res.writable) return
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(value))
}

function sendMethodNotAllowed(res: ServerResponse, allow: string): void {
  if (res.headersSent || res.destroyed || !res.writable) return
  res.writeHead(405, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    allow,
  })
  res.end(
    JSON.stringify({
      error: { code: 'method_not_allowed', message: `Use ${allow} for this route.` },
    }),
  )
}

export async function handleRest(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  if (req.url === '/v1/framework') {
    if (req.method !== 'GET') {
      sendMethodNotAllowed(res, 'GET')
      return true
    }
    sendJson(res, 200, restFramework)
    return true
  }
  return false
}
