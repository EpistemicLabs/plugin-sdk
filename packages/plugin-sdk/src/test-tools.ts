import { spawn } from 'child_process'
import { generateKeyPairSync, randomUUID, sign } from 'crypto'
import { readFileSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { createInterface } from 'readline'
import { madeUpToken, startTestPandos } from './test-pandos'
import type { TestAccessToken, TestPandos } from './test-pandos'
import { workerEnv } from './worker-env'

export interface TestToolsOptions {
  /** The built package's plugin.json; the tool server starts from the script it names. */
  manifest: string
  /** A sign-in's values: its secrets and settings. The server gets those its `env` names. */
  values?: Record<string, string>
  /** The access tokens of an `oauth2` sign-in; a made-up one, unless told otherwise. */
  accessToken?: TestAccessToken
}

/** What a tool answers. `_meta` holds a send tool's receipt (`sendOutcomeOf`). */
export interface TestToolResult {
  content: { type: string; text?: string }[]
  isError?: boolean
  _meta?: Record<string, unknown>
}

/** A built tool server in a process of its own, called as Pandos calls it for one session. */
export interface TestTools {
  /** The names of its tools. */
  list(): Promise<string[]>
  call(tool: string, input?: Record<string, unknown>): Promise<TestToolResult>
  /** The status it answers a request with that lacks something Pandos sends. */
  statusWithout(what: 'key' | 'caller'): Promise<number>
  /** The made-up Pandos it calls back. Without the grant `chats`, `session-files` or `task-replies`, or an `oauth2` sign-in, it is told no way there, as by the real one. */
  readonly pandos: TestPandos
  /** Ends it as Pandos does, and says how it ended. */
  stop(): Promise<{ code: number | null; killed: boolean }>
}

interface ManifestTools {
  id: string
  auth?: { method: string }
  grants?: string[]
  parts: { mcp?: { entry: string; env?: Record<string, string | { secret: string } | { setting: string }> } }
}

const STEP_MS = 10_000
const LISTENING = /^EML_MCP_LISTENING (\d+)$/
const CONNECTION = 'test-sign-in'

/** The messages of an event stream: events named `message`, or not named at all. Pandos and the agent CLIs read no other. */
function messagesOf(stream: string): string[] {
  return stream.split(/\r?\n\r?\n/).flatMap((event) => {
    const lines = event.split(/\r?\n/)
    const name = lines.filter((line) => line.startsWith('event:')).at(-1)?.slice(6).trim() || 'message'
    const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5))
    return name === 'message' && data.length > 0 ? [data.join('\n')] : []
  })
}

/** Starts a built package's tool server; settles once it listens. */
export async function startTestTools({ manifest, values = {}, accessToken = madeUpToken }: TestToolsOptions): Promise<TestTools> {
  const { id, auth, grants = [], parts: { mcp } } = JSON.parse(readFileSync(manifest, 'utf8')) as ManifestTools
  if (!mcp) throw new Error('the manifest has no tool server')
  const root = dirname(resolve(manifest))
  const kept = Object.entries(mcp.env ?? {}).flatMap(([name, value]): [string, string][] => {
    if (typeof value === 'string') return [[name, value]]
    const own = values['secret' in value ? value.secret : value.setting]
    return own === undefined ? [] : [[name, own]]
  })
  const oauth = auth?.method === 'oauth2'
  const perSignIn = oauth || Object.values(mcp.env ?? {}).some((value) => typeof value !== 'string')
  const audience = perSignIn ? `${id}/${CONNECTION}` : id
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const key = randomUUID()
  const publicKeyText = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  const pluginKey = randomUUID()
  const { url, close, ...pandos } = await startTestPandos({ grants, pluginKey, publicKey: publicKeyText, audience, ...(oauth ? { accessToken } : {}) })
  const child = spawn(process.execPath, [join(root, mcp.entry)], {
    cwd: root, stdio: ['pipe', 'pipe', 'inherit'],
    env: {
      ...workerEnv(process.env), ...Object.fromEntries(kept),
      EML_MCP_HTTP_KEY: key, EML_CALLER_AUDIENCE: audience,
      EML_CALLER_PUBLIC_KEY: publicKeyText,
      ...(oauth || ['chats', 'session-files', 'task-replies'].some((grant) => grants.includes(grant)) ? { EML_COCKPIT_URL: url, EML_PLUGIN_KEY: pluginKey } : {}),
    },
  })
  const ended = new Promise<{ code: number | null; killed: boolean }>((done) => child.once('exit', (code, signal) => done({ code, killed: signal !== null })))
  void ended.then(close)
  const port = await new Promise<string>((done, fail) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); fail(new Error(`the tool server did not say where it listens within ${STEP_MS / 1000} seconds`)) }, STEP_MS)
    createInterface({ input: child.stdout }).on('line', (line) => {
      const found = LISTENING.exec(line)?.[1]
      if (found) { clearTimeout(timer); done(found) }
    })
    void ended.then(({ code }) => { clearTimeout(timer); fail(new Error(`the tool server ended as it started (${code ?? 'by a signal'})`)) })
  })

  /** Pandos names the caller anew for every request (caller-assertion.ts). */
  const caller = (): string => {
    const iat = Math.floor(Date.now() / 1000)
    const encoded = [{ alg: 'EdDSA', typ: 'JWT' }, { sub: 'test-session', space: 'test-space', task: 'test-task', aud: audience, iat, exp: iat + 60, jti: randomUUID() }]
    const signed = encoded.map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.')
    return `${signed}.${sign(null, Buffer.from(signed), privateKey).toString('base64url')}`
  }
  let session: Record<string, string> = {}
  let last = 0
  const post = (body: object, without?: 'key' | 'caller'): Promise<Response> => fetch(`http://127.0.0.1:${port}/mcp`, {
    // Followed, a redirect could make a send twice: Pandos follows none.
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(STEP_MS), body: JSON.stringify({ jsonrpc: '2.0', ...body }),
    headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream', ...session,
      ...(without === 'key' ? {} : { authorization: `Bearer ${key}` }), ...(without === 'caller' ? {} : { 'x-eml-caller': caller() }),
    },
  })
  const ask = async (method: string, params: object): Promise<{ result: unknown; headers: Headers }> => {
    const id = ++last
    const response = await post({ id, method, params })
    const text = await response.text()
    const messages = response.headers.get('content-type')?.startsWith('text/event-stream')
      ? messagesOf(text)
      : [text]
    const answer = messages.map((each) => JSON.parse(each) as { id?: number; result?: unknown; error?: { message: string } }).find((each) => each.id === id)
    if (!response.ok || !answer || answer.error) throw new Error(`${method}: ${answer?.error?.message ?? `no answer (status ${response.status})`}`)
    return { result: answer.result, headers: response.headers }
  }
  const stop = async (): Promise<{ code: number | null; killed: boolean }> => {
    const kill = setTimeout(() => child.kill('SIGKILL'), STEP_MS)
    child.stdin.end()
    return ended.finally(() => clearTimeout(kill))
  }

  const INITIALIZE = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'pandos-test', version: '1.0.0' } }
  try {
    const { headers } = await ask('initialize', INITIALIZE)
    const opened = headers.get('mcp-session-id')
    session = { 'mcp-protocol-version': INITIALIZE.protocolVersion, ...(opened ? { 'mcp-session-id': opened } : {}) }
    await post({ method: 'notifications/initialized' })
  } catch (error) {
    await stop()
    throw error
  }

  return {
    list: async () => ((await ask('tools/list', {})).result as { tools: { name: string }[] }).tools.map(({ name }) => name),
    call: async (name, input = {}) => (await ask('tools/call', { name, arguments: input })).result as TestToolResult,
    statusWithout: async (what) => (await post({ id: ++last, method: 'tools/list', params: {} }, what)).status,
    pandos, stop,
  }
}
