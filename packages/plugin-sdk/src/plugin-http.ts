import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { CALLER_HEADER, verifyCaller, type CallerClaims } from './caller-assertion'
import { pandosHost, type PandosHost } from './host-client'
import { McpHttpEndpoint, type McpHttpServer } from './http-endpoint'

/**
 * The shared server of a plugin MCP part that needs its caller, as Pandos runs one (once for the plugin, or
 * once per sign-in): Streamable HTTP on the loopback address, every request with the cockpit's key and a caller
 * assertion the cockpit signed for this plugin (caller-assertion.ts). An MCP session belongs to the caller that opened
 * it (McpHttpEndpoint): a request on it from another session or space is refused. The cockpit's relay is the only
 * caller; sessions never see this port or key. Beside MCP, a plugin may serve routes of its own to the cockpit (`routes`)
 * and take over upgraded connections (`upgrade`): both only after the key check, and without a caller assertion,
 * since the cockpit itself calls them.
 */

/** The line the process writes to stdout once it listens; the cockpit reads its port from it. */
export const LISTENING_PREFIX = 'EML_MCP_LISTENING '

/** The variables the cockpit starts a shared plugin process with. */
export const SHARED_PLUGIN_ENV = { key: 'EML_MCP_HTTP_KEY', publicKey: 'EML_CALLER_PUBLIC_KEY', audience: 'EML_CALLER_AUDIENCE', url: 'EML_COCKPIT_URL', pluginKey: 'EML_PLUGIN_KEY' } as const

/** How the process reaches the cockpit back: its address and the plugin's key. */
export interface PluginHostSettings {
  url: string
  pluginKey: string
}

/**
 * What the cockpit gives the process at start: its bearer key, the caller assertions' public key, and, for a plugin it
 * grants host routes, the way back.
 */
export interface SharedPluginSettings {
  key: string
  publicKey: string
  /** Whom the caller assertions are made for, where it is not the plugin's id alone: a process of one sign-in. */
  audience?: string
  host?: PluginHostSettings
}

/** A variable's value, or the plugin's error for it missing. */
const reader = (env: NodeJS.ProcessEnv, missing: (name: string) => Error) => (name: string): string => {
  const value = env[name]
  if (!value) throw missing(name)
  return value
}

/**
 * The settings from the environment the cockpit starts the process with. Without the key or the public key it does
 * not start: the plugin's `missing` makes the error, in its own words. The way back is there when both its values are:
 * the cockpit passes them only to a plugin it grants host routes.
 */
export function sharedPluginSettingsFrom(env: NodeJS.ProcessEnv, missing: (name: string) => Error): SharedPluginSettings {
  const read = reader(env, missing)
  const audience = env[SHARED_PLUGIN_ENV.audience]
  const settings: SharedPluginSettings = { key: read(SHARED_PLUGIN_ENV.key), publicKey: read(SHARED_PLUGIN_ENV.publicKey), ...(audience ? { audience } : {}) }
  const url = env[SHARED_PLUGIN_ENV.url]
  const pluginKey = env[SHARED_PLUGIN_ENV.pluginKey]
  return url && pluginKey ? { ...settings, host: { url, pluginKey } } : settings
}

/** The way back to the cockpit, for a plugin that calls it; without one of its values, the plugin's error for the first. */
export function hostSettingsFrom(env: NodeJS.ProcessEnv, missing: (name: string) => Error): PluginHostSettings {
  const read = reader(env, missing)
  const url = read(SHARED_PLUGIN_ENV.url)
  return { url, pluginKey: read(SHARED_PLUGIN_ENV.pluginKey) }
}

export interface SharedPluginOptions {
  /** The plugin's id: the audience a caller assertion must be made for, unless `audience` names another. */
  pluginId: string
  audience?: string
  /** The bearer key every request must carry (the cockpit sets it; nothing else on the machine knows it). */
  key: string
  /** The public key the caller assertions are verified with. */
  publicKey: string
  /** The MCP server of a new MCP session, for the caller that opens it; one per session that connects. */
  newServer: (caller: PluginCaller) => McpHttpServer
  /**
   * @internal
   * The plugin's own routes for the cockpit, asked first for every request with the key: true when it answered the
   * request, false to leave it to MCP.
   */
  routes?: (req: IncomingMessage, res: ServerResponse) => boolean | Promise<boolean>
  /** @internal A connection upgrade (a WebSocket) with the key; without it, every upgrade is refused. */
  upgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void
  /** @internal What a request without a valid caller assertion is told. */
  refusal?: string
  /** @internal An MCP session no request reached this long is closed; its client starts a new one. */
  idleMs?: number
  /** @internal A free one, unless it is given. */
  port?: number
}

/** Who opened an MCP session: the agent session and its space, from the caller assertion. */
export type PluginCaller = Pick<CallerClaims, 'sessionId' | 'space'>

export interface SharedPluginServer {
  port: number
  /** The MCP sessions open now. */
  sessions(): number
  close(): Promise<void>
}

const SWEEP_MS = 10 * 60_000
const NO_CALLER = 'No valid caller: Pandos names the calling session'

export async function serveSharedPlugin(options: SharedPluginOptions): Promise<SharedPluginServer> {
  const key = Buffer.from(options.key)
  const endpoint = new McpHttpEndpoint({ createServer: (caller) => options.newServer({ sessionId: caller.sessionId, space: caller.owner }) })
  const idleMs = options.idleMs ?? 24 * 60 * 60_000

  const fail = (res: ServerResponse, status: number, message: string) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }))
  }

  const keyed = (req: IncomingMessage) => {
    const given = Buffer.from(String(req.headers.authorization ?? '').replace(/^Bearer /, ''))
    return given.length === key.length && timingSafeEqual(given, key)
  }

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (!keyed(req)) return fail(res, 401, 'Wrong key')
    if (options.routes && await options.routes(req, res)) return
    const header = req.headers[CALLER_HEADER]
    const caller = verifyCaller(Array.isArray(header) ? header[0] : header, options.publicKey, options.audience ?? options.pluginId)
    // 409, not 403: the answer reaches the session's agent CLI through the relay, and Claude Code skips a server
    // that answered 401 or 403 in every session after.
    if (!caller) return fail(res, 409, options.refusal ?? NO_CALLER)
    return endpoint.handle(req, res, { owner: caller.space, sessionId: caller.sessionId })
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((err: Error) => { if (!res.headersSent) fail(res, 500, err.message) })
  })
  server.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
    const refuse = (status: string) => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`) }
    if (!keyed(req)) return refuse('401 Unauthorized')
    if (!options.upgrade) return refuse('404 Not Found')
    options.upgrade(req, socket, head)
  })
  const sweep = setInterval(() => { void endpoint.closeIdle(idleMs) }, Math.min(SWEEP_MS, idleMs))
  sweep.unref()

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, '127.0.0.1', () => resolve())
  })
  return {
    port: (server.address() as AddressInfo).port,
    sessions: () => endpoint.size,
    close: async () => {
      clearInterval(sweep)
      await endpoint.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

export interface PluginToolsOptions {
  pluginId: string
  /** The MCP server of a new MCP session. `host`: the way back to Pandos; null for a plugin without the grant `chats`, `session-files` or `task-replies` and without an `oauth2` sign-in. */
  newServer: (caller: PluginCaller, host: PandosHost | null) => McpHttpServer
}

/**
 * Runs the tool server of a plugin package: a script that calls this, and nothing else at its top, is the package's
 * `parts.mcp.entry`. Pandos starts it, reads its port from stdout, and closes its stdin to end it.
 */
export async function runPluginTools({ pluginId, newServer }: PluginToolsOptions): Promise<void> {
  try {
    const { host: back, ...settings } = sharedPluginSettingsFrom(process.env, (name) => new Error(`${name} is not set: Pandos starts this server`))
    const host = back ? pandosHost(back) : null
    const shared = await serveSharedPlugin({ ...settings, pluginId, newServer: (caller) => newServer(caller, host) })
    process.stdout.write(`${LISTENING_PREFIX}${shared.port}\n`)
    const stop = () => { void shared.close().finally(() => process.exit(0)) }
    process.stdin.on('end', stop).on('error', stop).resume()
    process.on('SIGTERM', stop)
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`)
    process.exitCode = 1
  }
}
