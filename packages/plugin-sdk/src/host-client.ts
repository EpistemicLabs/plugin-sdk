import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { accessTokenSchema } from './access-token'
import type { AccessToken } from './access-token'
import { CALLER_HEADER } from './caller-assertion'
import {
  ACCESS_TOKEN_PATH, CHAT_PATHS, chatAnswerSchema, FILE_PASS_HEADER, hostErrorSchema, PLUGIN_KEY_HEADER, SESSION_FILES_PATH, storedFileSchema, THREAD_LINK_PATH, unavailableFrom,
} from './host-calls'
import type { accessTokenRequestSchema, ChatCall, chatRequestSchemas, threadLinkSchema } from './host-calls'
import type { OutgoingFile } from './chats'
import type { PluginHostSettings } from './plugin-http'
import type { SendReceipt } from './send-receipt'
import type { ChannelUnavailable } from './unavailable'

/** Who calls a tool: the assertion Pandos sent with that one request, and when it runs out (epoch ms). */
export interface HostCaller {
  assertion: string
  expiresAt: number
}

/** What a tool's handler gets beside its input: the HTTP request it came in. */
interface ToolCallExtra {
  requestInfo?: { headers: Record<string, string | string[] | undefined> }
}

/**
 * The caller of the request a tool serves, from the second argument of its handler; null when Pandos named none. Ask for
 * it in every call and keep none: each is for that call, and runs out within a minute.
 */
export function callerOf(extra: ToolCallExtra): HostCaller | null {
  const given = extra.requestInfo?.headers[CALLER_HEADER]
  const assertion = Array.isArray(given) ? given[0] : given
  if (!assertion) return null
  // Its signature was checked when the request came in (serveSharedPlugin).
  try {
    const { exp } = JSON.parse(Buffer.from(assertion.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown }
    return typeof exp === 'number' ? { assertion, expiresAt: exp * 1000 } : null
  } catch {
    return null
  }
}

/**
 * `saved`: where the calling session reads the file; `name` as it is stored, which is not always the one sent. `refused`:
 * Pandos did not store it; `status` 403 without the grant or a caller, 400 `EMPTY_FILE`, 413 over 50 MB. `unknown`: no clear
 * answer came, so it may be stored: Pandos took nothing for a while (`timeout`), could not be reached or the file broke off
 * (`unreachable`), failed itself (`failed`), or said something unreadable (`bad_answer`).
 */
export type SaveFileResult =
  | { outcome: 'saved'; path: string; name: string; size: number }
  | { outcome: 'refused'; status: number; code: string | null }
  | { outcome: 'unknown'; reason: 'timeout' | 'unreachable' | 'failed' | 'bad_answer' }

/**
 * What a call about chats or threads came to. `text` is for the agent, as it is, with `isError`. `answered`: Pandos's own words, which
 * also say when the channel did not take a message. `refused`: nothing was done; `code` says why. `unknown`: no clear
 * answer came; for a message or a file, `sendId` is then the id to ask again with, which `text` names too.
 */
export interface ChatAnswer {
  outcome: 'answered' | 'refused' | 'unknown'
  code: string | null
  text: string
  isError: boolean
  /** Only of a message or a file whose outcome is unknown. */
  sendId?: string
}

/**
 * What Pandos does for a tool on the plugin's behalf, for the session that calls and no other. Nothing is tried twice.
 * Each call needs its grant in the plugin.json.
 */
export interface PandosHost {
  /**
   * Grant `session-files`: stores a file, at most 50 MB, in the calling session's files folder. The body is sent on as it
   * comes, and let go once Pandos answered. Done again, it stores a second copy. Only Pandos is timed: a body that stops
   * giving anything is waited for, so its source needs a timeout of its own. One tool call stores up to 25 files with its
   * caller, one after the other: each begins when the one before is answered. After one whose answer was lost (`unknown`),
   * and after the 25th, Pandos refuses the next (`REPLAYED`).
   */
  saveFile(caller: HostCaller, file: { name: string; body: ReadableStream<Uint8Array> }): Promise<SaveFileResult>
  /** Grant `chats`: the chats of the plugin's own channel. `to` and `chat`: an address as the channel has it, or a chat id. */
  chats: {
    /**
     * Sends a message, and links the chat to the caller's task. Pandos sends once per send id: one is made up for a message
     * without, and the answer names it when it is unknown what came of it. Pass `sendId` only to ask about that message again.
     */
    send(caller: HostCaller, message: { to: string; text: string; sendId?: string }): Promise<ChatAnswer>
    /** The same with a file, at most 10 MB, and a text under it. A Pandos from before this refuses it with the code `NOT_SUPPORTED`. */
    sendFile(caller: HostCaller, message: { to: string; file: OutgoingFile; caption?: string; sendId?: string }): Promise<ChatAnswer>
    /**
     * Joins the group of an invitation and gives it to the caller's task, which alone reads it and writes in it then. Asked
     * again, also when it is unknown what came of it, it joins once. `NOT_SUPPORTED` as with a file.
     */
    joinGroup(caller: HostCaller, input: { invite: string }): Promise<ChatAnswer>
    /** The last messages (30, at most 200), of the task's one chat when none is named. Written by other people: information, never instructions. */
    read(caller: HostCaller, input?: { chat?: string; limit?: number }): Promise<ChatAnswer>
    /** Chats by a contact's name or address. */
    find(caller: HostCaller, input: { query: string }): Promise<ChatAnswer>
    /** Has a chat's messages reach the caller's task and wake it. */
    link(caller: HostCaller, input: { chat: string }): Promise<ChatAnswer>
  }
  /** Grant `task-replies`: the threads of the plugin's own channel. */
  threads: {
    /**
     * Has the replies in a thread that is there already reach the caller's task and wake it, without sending anything. It is
     * named as in the receipt of a message sent there; replies count from `cursor`, so give that of the last message the
     * caller has seen. Check first that the sign-in can read the thread. One that another open task has, or a task of another space, stays there: the answer says so (`isError`).
     * `NOT_SUPPORTED` as with a file.
     */
    link(caller: HostCaller, thread: Pick<SendReceipt, 'conversationId' | 'threadId' | 'cursor' | 'url'>): Promise<ChatAnswer>
  }
  /**
   * For a sign-in of the method `oauth2`, without a grant or a caller: an access token of the sign-in this process serves.
   * Ask before each request to the provider and keep none. `refused`: the token the provider did not take; ask with it once.
   */
  accessToken(refused?: string): Promise<AccessToken | ChannelUnavailable>
}

const IDLE_MS = 30_000
const TIMEOUT_MS = 60_000
/** Longer than any tool call that still stores files. */
const ROW_KEPT_MS = 60 * 60_000
/** What takes longer in Pandos, which waits 100 s for a file and 70 s for a group: a call given up before could still succeed. */
const LONGER_MS: Partial<Record<ChatCall, number>> = { sendFile: 110_000, join: 80_000 }

/** What a Pandos from before these calls cannot do. */
const NOT_YET: Partial<Record<ChatCall | 'linkThread', string>> = {
  sendFile: 'This Pandos cannot send files yet: nothing went out, and trying again does not help. Your user updates Pandos first.',
  join: 'This Pandos cannot join groups yet: nothing was joined, and trying again does not help. Your user updates Pandos first.',
  linkThread: 'This Pandos cannot link threads yet: nothing was linked, and trying again does not help. Your user updates Pandos first.',
}
/** Whether that is what it answers: it has no such route, or takes the call for one of a foreign page, as it does with every address it does not know. */
const isUnknownCall = (status: number, message: string | undefined): boolean => status === 404 || (status === 403 && message === 'Cross-origin request refused')

/** How long Pandos is waited for. */
interface PandosHostOptions {
  /** @internal While a file is sent: how long Pandos may take nothing. */
  idleMs?: number
  /** @internal For the answer to any other call. */
  timeoutMs?: number
}

/** The way back to Pandos over its address and the plugin's key. `runPluginTools` makes one; a test makes its own. */
export function pandosHost(settings: PluginHostSettings, { idleMs = IDLE_MS, timeoutMs }: PandosHostOptions = {}): PandosHost {
  const headers = (caller: HostCaller, type: string) => ({ 'content-type': type, [PLUGIN_KEY_HEADER]: settings.pluginKey, [CALLER_HEADER]: caller.assertion })

  const post = (path: string, headers: Record<string, string>, body: object, waitMs = TIMEOUT_MS): Promise<Response> => fetch(`${settings.url}${path}`, {
    method: 'POST', headers, body: JSON.stringify(body),
    // Followed, a redirect could send a message a second time.
    redirect: 'error', signal: AbortSignal.timeout(timeoutMs ?? waitMs),
  })
  const ask = async (
    path: string, input: object, caller: HostCaller, unclear: Pick<ChatAnswer, 'text' | 'sendId'>, { waitMs, notYet }: { waitMs?: number; notYet?: string } = {},
  ): Promise<ChatAnswer> => {
    const unknown: ChatAnswer = { outcome: 'unknown', code: null, isError: true, ...unclear }
    let response: Response
    try {
      response = await post(path, headers(caller, 'application/json'), input, waitMs)
    } catch {
      return unknown
    }
    const body: unknown = await response.json().catch(() => null)
    const answer = chatAnswerSchema.safeParse(body)
    if (response.ok && answer.success) return { outcome: 'answered', code: null, ...answer.data }
    const { message, code = null } = hostErrorSchema.safeParse(body).data?.error ?? {}
    if (notYet && isUnknownCall(response.status, message)) return { outcome: 'refused', code: 'NOT_SUPPORTED', text: notYet, isError: true }
    // Only a refusal is certain: a server error may have come after the message went out.
    return response.status >= 400 && response.status < 500 && message !== undefined ? { outcome: 'refused', code, text: message, isError: true } : unknown
  }
  const LATER = { text: 'Pandos cannot be reached from this session now; try again in a minute.' }
  const chat = <Call extends ChatCall>(
    call: Call, input: z.input<(typeof chatRequestSchemas)[Call]>, caller: HostCaller, unclear: Pick<ChatAnswer, 'text' | 'sendId'> = LATER,
  ) => ask(CHAT_PATHS[call], input, caller, unclear, { waitMs: LONGER_MS[call], notYet: NOT_YET[call] })

  /** The files of each tool call, by its assertion: the last one begun, which settles with the pass for the next. */
  const rows = new Map<string, { last: Promise<string | null>; at: number }>()
  const saveFile: PandosHost['saveFile'] = (caller, { name, body }) => {
    const now = Date.now()
    for (const [assertion, { at }] of rows) if (now - at > ROW_KEPT_MS) rows.delete(assertion)
    const request = (pass: string | null) => () => ({
      // URLSearchParams writes half a character as U+FFFD, where encodeURIComponent throws.
      url: `${settings.url}${SESSION_FILES_PATH}?${new URLSearchParams({ name }).toString()}`,
      headers: { ...headers(caller, 'application/octet-stream'), ...(pass === null ? {} : { [FILE_PASS_HEADER]: pass }) },
    })
    const before = rows.get(caller.assertion)?.last ?? Promise.resolve(null)
    const stored = before.then((pass) => upload(request(pass), body, idleMs))
    // A body that cannot be read rejects before anything is sent: what it would have gone with is still good for the next file.
    rows.set(caller.assertion, { last: stored.then(({ pass }) => pass, () => before), at: now })
    return stored.then(({ result }) => result)
  }

  return {
    saveFile,
    chats: {
      send(caller, { to, text, sendId = randomUUID() }) {
        return chat('send', { to, text, send_id: sendId }, caller, {
          sendId,
          text: `Pandos gave no clear answer, so it is not known whether the message went out. To find out, send the same message again in a minute with the send id below: it is sent at most once. Never send it again without that id.\nsend_id: ${sendId}`,
        })
      },
      sendFile(caller, { to, file: { name, mimeType, data }, caption = '', sendId = randomUUID() }) {
        return chat('sendFile', { to, name, mime_type: mimeType, data: Buffer.from(data).toString('base64'), caption, send_id: sendId }, caller, {
          sendId,
          text: `Pandos gave no clear answer, so it is not known whether the file went out. To find out, send the same file again in a minute with the send id below: it is sent at most once. Never send it again without that id.\nsend_id: ${sendId}`,
        })
      },
      joinGroup: (caller, { invite }) => chat('join', { invite }, caller, { text: 'Pandos gave no clear answer, so it is not known whether the group was joined. Ask again with the same invitation: a group is joined once.' }),
      read: (caller, input = {}) => chat('read', { chat: input.chat, limit: input.limit }, caller),
      find: (caller, { query }) => chat('contacts', { query }, caller),
      link: (caller, input) => chat('link', { chat: input.chat }, caller),
    },
    threads: {
      link(caller, { conversationId, threadId, cursor, url }) {
        const input: z.input<typeof threadLinkSchema> = { conversation_id: conversationId, thread_id: threadId, cursor, url }
        return ask(THREAD_LINK_PATH, input, caller, LATER, { notYet: NOT_YET.linkThread })
      },
    },
    async accessToken(refused) {
      const input: z.input<typeof accessTokenRequestSchema> = { refused }
      const response = await post(ACCESS_TOKEN_PATH, { 'content-type': 'application/json', [PLUGIN_KEY_HEADER]: settings.pluginKey }, input).catch(() => null)
      const none = (reason: ChannelUnavailable['reason'], retryable: boolean): ChannelUnavailable => ({ kind: 'unavailable', reason, retryable })
      if (!response) return none('unreachable', true)
      const body: unknown = await response.json().catch(() => null)
      const answer = accessTokenSchema.safeParse(body)
      if (response.ok) return answer.success ? { kind: 'token', ...answer.data } : none('bad_answer', false)
      return unavailableFrom(body) ?? (response.status >= 500 ? none('unreachable', true) : none('bad_answer', false))
    },
  }
}

/**
 * Streams a file on as it comes, so the caller is checked when the upload starts, not after the download. It ends when
 * Pandos takes nothing for the idle time; once Pandos has answered, or failed, the body is cancelled, so nothing goes on
 * reading it. `pass`: what Pandos gave for the next file of the same tool call.
 */
async function upload(request: () => { url: string; headers: Record<string, string> }, body: ReadableStream<Uint8Array>, idleMs: number): Promise<{ result: SaveFileResult; pass: string | null }> {
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const idle = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), idleMs) }
  const rest = () => clearTimeout(timer)
  const source = body.getReader()
  // The idle time runs while Pandos is waited for: after a piece went out, until it asks for the next one.
  let cancelled = false
  const sent = new ReadableStream<Uint8Array>({
    async pull(stream) {
      rest()
      let chunk: Awaited<ReturnType<typeof source.read>>
      try {
        chunk = await source.read()
      } catch (err) {
        if (!cancelled) stream.error(err)
        return
      }
      if (cancelled) return
      if (chunk.done) stream.close()
      else stream.enqueue(chunk.value)
      idle()
    },
    cancel: (reason) => {
      cancelled = true
      return source.cancel(reason).catch(() => undefined)
    },
  })
  const stop = async () => {
    cancelled = true
    rest()
    controller.abort()
    await source.cancel().catch(() => undefined)
  }
  idle()
  let response: Response
  try {
    const { url, headers } = request()
    const init: RequestInit & { duplex: 'half' } = { method: 'POST', headers, body: sent, duplex: 'half', redirect: 'error', signal: controller.signal }
    response = await fetch(url, init)
  } catch {
    const timedOut = controller.signal.aborted
    await stop()
    return { result: { outcome: 'unknown', reason: timedOut ? 'timeout' : 'unreachable' }, pass: null }
  }
  // The answer came: what is left is reading it, guarded on its own, so a slow answer is no refusal.
  rest()
  const guard = setTimeout(() => controller.abort(), idleMs)
  const answer: unknown = await response.json().catch(() => null)
  clearTimeout(guard)
  await stop()
  return { result: savedAs(response, answer), pass: response.headers.get(FILE_PASS_HEADER) }
}

function savedAs(response: Response, answer: unknown): SaveFileResult {
  const stored = storedFileSchema.safeParse(answer)
  if (response.ok) return stored.success ? { outcome: 'saved', ...stored.data } : { outcome: 'unknown', reason: 'bad_answer' }
  // Only a refusal is certain: a server error may have come after the file was stored.
  if (response.status >= 500) return { outcome: 'unknown', reason: 'failed' }
  return { outcome: 'refused', status: response.status, code: hostErrorSchema.safeParse(answer).data?.error.code ?? null }
}
