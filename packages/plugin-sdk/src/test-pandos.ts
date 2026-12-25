import { createHash } from 'crypto'
import { createServer } from 'http'
import type { IncomingMessage, ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import type { AccessToken } from './access-token'
import { CALLER_HEADER, verifyCaller } from './caller-assertion'
import type { VerifiedCaller } from './caller-assertion'
import type { OutgoingFile } from './chats'
import { FilePasses } from './file-passes'
import type { FileOfCall } from './file-passes'
import {
  ACCESS_TOKEN_PATH, accessTokenRequestSchema, CHAT_FILE_TOO_LARGE, CHAT_PATHS, chatRequestSchemas, DIFFERENT_MESSAGE, EMPTY_FILE, FILE_PASS_HEADER, FILE_TOO_LARGE, invalidInput, isOverChatFile,
  MAX_CHAT_FILE_BODY_BYTES, MAX_SESSION_FILE_BYTES, NO_FILE_NAME, NOT_ALLOWED, noToken, PLUGIN_KEY_HEADER, sanitizeFileName, SESSION_FILES_PATH, THREAD_LINK_PATH, threadLinkSchema, USED_BEFORE,
} from './host-calls'
import type { ChatCall } from './host-calls'
import type { ChannelUnavailable } from './unavailable'

/** A call about chats or threads as Pandos got it. `sendId` and `sent` of a message or a file: Pandos sends one once per id. */
export type TestChatCall =
  | { call: 'send'; to: string; text: string; sendId: string; sent: boolean }
  | { call: 'send-file'; to: string; file: OutgoingFile; caption: string; sendId: string; sent: boolean }
  | { call: 'join-group'; invite: string }
  | { call: 'read'; chat: string | null; limit: number }
  | { call: 'find'; query: string }
  | { call: 'link'; chat: string }
  | { call: 'link-thread'; conversationId: string; threadId: string | null; cursor: string; url: string | null }

/** `refused`: the user took the grant back. `reused`, `expired`: the plugin kept the caller of another call. `lost`: Pandos does what was asked, and the connection ends before its answer. `older`: a Pandos from before files, groups and links to threads, which refuses `sendFile`, `joinGroup` and `threads.link` and takes any other call. None of them is for the access token, whose answer the test gives itself. */
export type TestPandosFault = 'refused' | 'reused' | 'expired' | 'lost' | 'older'

/** The Pandos a tool server under test calls back, made up. It checks each call as Pandos does. */
export interface TestPandos {
  /** The files it stored, in order; `name` as Pandos stores it, which is not always the one sent. */
  readonly files: readonly { name: string; content: Uint8Array }[]
  /** The calls about chats and threads it took, in order. */
  readonly calls: readonly TestChatCall[]
  /** What it answers one kind of call with from now on. */
  answer(call: TestChatCall['call'], text: string, isError?: boolean): void
  /** What happens to the next call back, whichever it is; those after it are fine again. */
  next(fault: TestPandosFault): void
}

export interface TestPandosOptions {
  grants: readonly string[]
  pluginKey: string
  /** What the caller assertions are checked by. */
  publicKey: string
  audience: string
  accessToken?: TestAccessToken
}

/** What Pandos has for an `oauth2` sign-in when it is asked for its access token; `refused`: the one the provider did not take. */
export type TestAccessToken = (refused?: string) => AccessToken | ChannelUnavailable | Promise<AccessToken | ChannelUnavailable>

/** What a test gets that says nothing of the token. */
export const madeUpToken: TestAccessToken = () => ({ kind: 'token', token: 'made-up-access-token', expiresAt: Date.now() + 60 * 60_000 })

const CALLS = Object.keys(CHAT_PATHS) as ChatCall[]

/** Reads a request to its end, also past what is kept: refused before, a client would see a broken connection instead of the answer. */
async function bodyOf(req: IncomingMessage, most: number): Promise<{ content: Buffer; size: number }> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size <= most) chunks.push(chunk)
  }
  return { content: Buffer.concat(chunks), size }
}

export async function startTestPandos({ grants, pluginKey, publicKey, audience, accessToken }: TestPandosOptions): Promise<TestPandos & { url: string; close(): Promise<void> }> {
  const files: { name: string; content: Uint8Array }[] = []
  const calls: TestChatCall[] = []
  const answers: Record<TestChatCall['call'], { text: string; isError: boolean }> = {
    send: { text: 'Sent.', isError: false }, 'send-file': { text: 'Sent.', isError: false }, 'join-group': { text: 'Joined.', isError: false }, read: { text: 'No messages in the chat.', isError: false },
    find: { text: 'No chat this space holds matches.', isError: false }, link: { text: 'Linked.', isError: false }, 'link-thread': { text: 'Linked.', isError: false },
  }
  const taken = new Set<string>()
  const passes = new FilePasses<VerifiedCaller>()
  const messages = new Map<string, string>()
  let fault: TestPandosFault | null = null
  let ids = 0

  const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)) }
  const refuse = (req: IncomingMessage, res: ServerResponse, { status, code, message }: { status: number; code: string; message: string }) => { req.resume(); json(res, status, { error: { code, message } }) }
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

  const said = (kind: TestChatCall['call']) => ({ status: 200, body: answers[kind] })
  const refusal = ({ status, code, message }: { status: number; code: string; message: string }) => ({ status, body: { error: { code, message } } })
  /** A message or a file under its send id: out it goes once, and nothing else does under the same one. */
  const once = (call: 'send' | 'send-file', sendId: string, message: string, taken: (sent: boolean) => TestChatCall): { status: number; body: unknown } => {
    const before = messages.get(sendId)
    calls.push(taken(before === undefined && !answers[call].isError))
    if (before !== undefined && before !== message) return { status: 200, body: { isError: true, text: DIFFERENT_MESSAGE } }
    if (!answers[call].isError) messages.set(sendId, message)
    return said(call)
  }

  const linkThread = (body: unknown): { status: number; body: unknown } => {
    const parsed = threadLinkSchema.safeParse(body)
    if (!parsed.success) return refusal(invalidInput(parsed.error))
    const { conversation_id: conversationId, thread_id: threadId, cursor, url } = parsed.data
    calls.push({ call: 'link-thread', conversationId, threadId, cursor, url })
    return said('link-thread')
  }

  const chat = (call: ChatCall, body: unknown): { status: number; body: unknown } => {
    const parsed = chatRequestSchemas[call].safeParse(body)
    if (!parsed.success) return refusal(invalidInput(parsed.error))
    if (call === 'read') { calls.push({ call: 'read', ...chatRequestSchemas.read.parse(body) }); return said('read') }
    if (call === 'contacts') { calls.push({ call: 'find', ...chatRequestSchemas.contacts.parse(body) }); return said('find') }
    if (call === 'link') { calls.push({ call: 'link', ...chatRequestSchemas.link.parse(body) }); return said('link') }
    if (call === 'join') { calls.push({ call: 'join-group', ...chatRequestSchemas.join.parse(body) }); return said('join-group') }
    if (call === 'sendFile') {
      const { to, name, mime_type: mimeType, data, caption, send_id: sendId = `made-up-${++ids}` } = chatRequestSchemas.sendFile.parse(body)
      if (isOverChatFile(data)) return refusal(CHAT_FILE_TOO_LARGE)
      const file = { name, mimeType, data: Uint8Array.from(Buffer.from(data, 'base64')) }
      const bytes = createHash('sha256').update(file.data).digest('hex')
      return once('send-file', sendId, JSON.stringify([to, caption, name, mimeType, bytes]), (sent) => ({ call: 'send-file', to, file, caption, sendId, sent }))
    }
    const { to, text, send_id: sendId = `made-up-${++ids}` } = chatRequestSchemas.send.parse(body)
    return once('send', sendId, JSON.stringify([to, text]), (sent) => ({ call: 'send', to, text, sendId, sent }))
  }

  /** The sign-in's token, for the key alone. */
  const token = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const { content } = await bodyOf(req, 1 << 20)
    const asked = accessTokenRequestSchema.safeParse(JSON.parse(content.toString('utf8') || '{}'))
    if (!accessToken || one(req.headers[PLUGIN_KEY_HEADER]) !== pluginKey) return refuse(req, res, NOT_ALLOWED)
    if (!asked.success) return refuse(req, res, invalidInput(asked.error))
    const given = await accessToken(asked.data.refused)
    if (given.kind === 'token') return json(res, 200, { token: given.token, expiresAt: given.expiresAt })
    const { status, ...error } = noToken(given)
    return json(res, status, { error })
  }

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (req.method === 'POST' && url.pathname === ACCESS_TOKEN_PATH) return token(req, res)
    const call = CALLS.find((each) => CHAT_PATHS[each] === url.pathname)
    const grant = call ? 'chats' : url.pathname === THREAD_LINK_PATH ? 'task-replies' : 'session-files'
    if (req.method !== 'POST' || (grant === 'session-files' && url.pathname !== SESSION_FILES_PATH)) return refuse(req, res, { status: 404, code: 'NOT_FOUND', message: 'No such call' })
    const now = fault
    fault = null
    if (now === 'older' && (call === 'sendFile' || call === 'join' || grant === 'task-replies')) return refuse(req, res, { status: 403, code: 'FORBIDDEN', message: 'Cross-origin request refused' })
    const allowed = one(req.headers[PLUGIN_KEY_HEADER]) === pluginKey && grants.includes(grant)
    const further = allowed && grant === 'session-files' ? passes.take(one(req.headers[FILE_PASS_HEADER])) : null
    const caller = allowed ? further?.of ?? verifyCaller(one(req.headers[CALLER_HEADER]), publicKey, audience) : null
    if (!caller || now === 'refused' || now === 'expired') return refuse(req, res, NOT_ALLOWED)
    if ((!further && taken.has(caller.jti)) || now === 'reused') return refuse(req, res, USED_BEFORE)
    taken.add(caller.jti)
    const answer = (status: number, body: unknown) => { if (now === 'lost') res.destroy(); else json(res, status, body) }

    if (grant !== 'session-files') {
      const { content, size } = await bodyOf(req, MAX_CHAT_FILE_BODY_BYTES)
      const isTooLarge = size > MAX_CHAT_FILE_BODY_BYTES
      if (isTooLarge && call === 'sendFile') return refuse(req, res, CHAT_FILE_TOO_LARGE)
      const input: unknown = isTooLarge ? null : JSON.parse(content.toString('utf8') || '{}')
      const { status, body } = call ? chat(call, input) : linkThread(input)
      return answer(status, body)
    }
    const file: FileOfCall<VerifiedCaller> = further ?? { of: caller }
    const asked = url.searchParams.get('name') ?? ''
    const { content, size } = await bodyOf(req, MAX_SESSION_FILE_BYTES)
    // Made with the answer: the time for the next file does not run while this one comes.
    const pass = passes.after(file)
    if (pass) res.setHeader(FILE_PASS_HEADER, pass)
    if (!asked.trim()) return refuse(req, res, NO_FILE_NAME)
    if (size === 0) return refuse(req, res, EMPTY_FILE)
    if (size > MAX_SESSION_FILE_BYTES) return refuse(req, res, FILE_TOO_LARGE)
    const name = sanitizeFileName(asked)
    files.push({ name, content })
    return answer(200, { path: `/made-up/session-files/${files.length}/${name}`, name, size })
  }

  const server = createServer((req, res) => {
    // A request that broke off has nobody to answer.
    handle(req, res).catch(() => res.destroy())
  })
  await new Promise<void>((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done))
  return {
    files, calls,
    answer: (call, text, isError = false) => { answers[call] = { text, isError } },
    next: (what) => { fault = what },
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)) },
  }
}
