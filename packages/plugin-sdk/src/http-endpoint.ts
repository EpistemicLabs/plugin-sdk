import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'

/**
 * One Streamable HTTP endpoint serving MCP tools to many agent sessions, instead of one stdio process per session.
 *
 * The embedding server authenticates every request and says who is calling (McpHttpCaller). An MCP session is created on
 * `initialize` for that caller, with a server of its own (`createServer`), and bound to it: a later request on the same
 * mcp-session-id from another caller is refused. That refusal is 409, never 403: Claude Code keeps a 401 or 403 from a
 * server as "needs authentication" and skips that server in every session it starts afterwards.
 */

export interface McpHttpCaller {
  /** Whom the session belongs to: in Pandos, its space. */
  owner: string
  /** The agent session, already checked by the embedder. */
  sessionId: string
}

/**
 * What the endpoint needs of an MCP server: the SDK's McpServer, not yet
 * connected. By shape, so an ESM embedder can pass one from its own load of the SDK.
 */
export interface McpHttpServer {
  connect(transport: StreamableHTTPServerTransport): Promise<void>
}

export interface McpHttpEndpointOptions {
  /** Builds the server of a new MCP session of `caller`. */
  createServer(caller: McpHttpCaller): McpHttpServer
}

interface Session {
  caller: McpHttpCaller
  server: McpHttpServer
  transport: StreamableHTTPServerTransport
  /** When a request last reached it (epoch ms). */
  used: number
}

/** Requests above this size are refused; a tool call is a few kilobytes. */
const MAX_BODY_BYTES = 4 * 1024 * 1024

export class McpHttpEndpoint {
  private readonly sessions = new Map<string, Session>()

  constructor(private readonly opts: McpHttpEndpointOptions) {}

  /** Open MCP sessions (tests, diagnostics). */
  get size(): number {
    return this.sessions.size
  }

  async handle(req: IncomingMessage, res: ServerResponse, caller: McpHttpCaller): Promise<void> {
    let body: unknown
    if (req.method === 'POST') {
      const parsed = await readJsonBody(req)
      if (!parsed.ok) return rpcError(res, parsed.status, -32700, parsed.message)
      body = parsed.value
    }

    const header = req.headers['mcp-session-id']
    const mcpSessionId = Array.isArray(header) ? header[0] : header
    if (mcpSessionId) {
      const session = this.sessions.get(mcpSessionId)
      // 404 tells the client to start a new MCP session (spec: session management).
      if (!session) return rpcError(res, 404, -32001, 'Session not found')
      if (session.caller.owner !== caller.owner || session.caller.sessionId !== caller.sessionId) {
        return rpcError(res, 409, -32003, 'This MCP session belongs to another caller')
      }
      session.used = Date.now()
      await session.transport.handleRequest(req, res, body)
      return
    }

    if (req.method !== 'POST' || !isInitializeRequest(body)) {
      return rpcError(res, 400, -32000, 'No MCP session: send initialize first')
    }
    const server = this.opts.createServer(caller)
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => { this.sessions.set(id, { caller, server, transport, used: Date.now() }) },
    })
    transport.onclose = () => {
      if (transport.sessionId) this.sessions.delete(transport.sessionId)
    }
    await server.connect(transport)
    await transport.handleRequest(req, res, body)
  }

  /** Close the MCP sessions no request reached for `idleMs`; their clients start new ones. */
  async closeIdle(idleMs: number, now: number = Date.now()): Promise<void> {
    const idle = [...this.sessions.values()].filter((s) => now - s.used > idleMs)
    await Promise.all(idle.map((s) => s.transport.close().catch(() => undefined)))
  }

  /** Close the MCP sessions of one agent session (it ended), or of every session. */
  async close(sessionId?: string): Promise<void> {
    const closing = [...this.sessions.values()].filter((s) => sessionId === undefined || s.caller.sessionId === sessionId)
    await Promise.all(closing.map((s) => s.transport.close().catch(() => undefined)))
  }
}

type BodyResult = { ok: true; value: unknown } | { ok: false; status: number; message: string }

function readJsonBody(req: IncomingMessage): Promise<BodyResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        resolve({ ok: false, status: 413, message: 'Request too large' })
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve({ ok: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
      } catch {
        resolve({ ok: false, status: 400, message: 'Parse error: the body is not JSON' })
      }
    })
    req.on('error', () => resolve({ ok: false, status: 400, message: 'Request body could not be read' }))
  })
}

function rpcError(res: ServerResponse, status: number, code: number, message: string): void {
  if (res.headersSent) return
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }))
}
