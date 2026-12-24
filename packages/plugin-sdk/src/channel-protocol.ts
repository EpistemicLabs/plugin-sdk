import { createHash } from 'crypto'
import { z } from 'zod'
import { accessTokenSchema, tokenTextSchema } from './access-token'
import { CHANNEL_CAPABILITIES } from './channel-capabilities'
import type { ChannelCapability } from './channel-capabilities'
import type { ChatSendOutcome, LinkState } from './chats'
import type { ThreadMessage, ThreadRef } from './threads'
import { cursorSchema as cursor, MAX_CURSOR, providerIdSchema as providerId } from './wire-ids'

/**
 * The protocol between the channel bridge ("host") and the process of one plugin's channel
 * part ("plugin"), one JSON frame per line on pipes of their own, never on stdout: a provider's library may print there.
 * Both sides ask; each numbers its own requests.
 *
 * - The host opens each account under a handle it makes up. A plugin knows its accounts by handle only: no space, task,
 *   session or account id ever reaches it, and it cannot name an account the host did not open for it.
 * - `message.deliver` is answered once the host stored the message, or dropped it on purpose. A plugin whose provider
 *   waits for an acknowledgment gives it only then. Where the provider's library acknowledges before (WhatsApp's), the
 *   plugin holds the message in memory and brings it again until it is answered: one that ends in between loses it.
 *   The host stores each cursor of a conversation once, so a message brought twice is kept once.
 * - `message.send` is asked once per message. Only an answer that says `not_sent` allows another try (readSendOutcome).
 * - A request refused as `invalid_request` or `unknown_method` is refused for good: it is logged and dropped, never
 *   brought again, so it holds up nothing behind it. A line that is too large or no JSON ends the connection.
 * - A field the contract does not have is dropped; an entry of `state.set` never is, the write is refused instead.
 * - A cancelled request is still answered: with its result when it finished before, else with `cancelled`.
 */

export const PROTOCOL_VERSION = 1

/** The largest image that goes along with a message. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
/** Room for one such image in base64 and the text beside it. */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024

/** The most entries one `state.get` asks for and any record holds: reading more would hold up everything else. */
export const MAX_STATE_ENTRIES = 10_000
/** The most one `state.set` takes. More than a read: a write that belongs together cannot be split (a phone's contacts are two entries each). */
export const MAX_STATE_WRITE = 100_000

const LINK_STATES = ['unlinked', 'linking', 'connecting', 'connected', 'logged_out', 'replaced'] as const satisfies readonly LinkState[]

const MAX_NAME = 200
const MAX_TEXT = 200_000
const MAX_MIME_TYPE = 100
const MAX_ORIGINAL = 4_000

const NOTHING = z.object({})
const handle = z.string().min(1).max(100)
const base64 = z.string().refine((text) => text.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(text), 'base64')
const address = z.string().min(1).max(320)
/** A record read whole or not at all: a `__proto__` entry would be left out of it without a word. */
const record = <V extends z.ZodType>(key: z.ZodString, value: V, most = MAX_STATE_ENTRIES) => z
  .custom<Record<string, unknown>>((raw) => typeof raw === 'object' && raw !== null && !Object.hasOwn(raw, '__proto__') && Object.keys(raw).length <= most)
  .pipe(z.record(key, value))
const values = record(z.string().max(64), z.string())

const threadSchema = z.object({ conversationId: providerId, /** null: the conversation has no threads. */ threadId: providerId.nullable() })
const messageSchema = z
  .object({
    thread: threadSchema,
    messageId: providerId,
    cursor,
    /** The message's id where it could not be the cursor as it is: a Pandos of before the protocol kept such a message under it. */
    original: z.string().max(MAX_ORIGINAL).optional(),
    sender: z.object({ kind: z.enum(['self', 'member', 'guest', 'external', 'bot', 'unknown', 'contact']), name: z.string().max(MAX_NAME), address: address.optional() }),
    /** Untrusted text from outside. */
    text: z.string().max(MAX_TEXT),
    /** One, so a message always fits a frame. */
    files: z.array(z.object({ kind: z.literal('image'), mimeType: z.string().max(MAX_MIME_TYPE), data: base64 })).max(1).optional(),
  })
  // The bridge keeps files of chats only: refused here, they are not lost after an answer that says `stored`.
  .refine((message) => !message.files?.length || message.thread.threadId === null, 'files come in conversations without threads')
export type WireMessage = z.infer<typeof messageSchema>
/** Whether the other side would take the message. */
export const isWireMessage = (message: WireMessage): boolean => messageSchema.safeParse(message).success

const linkStatusSchema = z
  .object({
    state: z.enum(LINK_STATES),
    qr: z.string().max(4_000).optional(),
    pairingCode: z.string().max(40).optional(),
    phone: z.string().max(40).optional(),
  })
  .refine(({ state, qr, pairingCode }) => state === 'linking' || (qr === undefined && pairingCode === undefined), 'a code only while linking')

const method = <P extends z.ZodType, R extends z.ZodType>(params: P, result: R) => ({ params, result })

/** What the host asks a plugin. */
const hostMethods = {
  'plugin.hello': method(
    z.object({ protocols: z.array(z.int().positive()).min(1), pandos: z.string().max(100) }),
    z.object({ protocol: z.int().positive(), pluginId: z.string().max(40), version: z.string().max(100), capabilities: z.array(z.enum(CHANNEL_CAPABILITIES)).refine((said) => new Set(said).size === said.length, 'each capability once') }),
  ),
  /**
   * Answered once the account can be used; it connects on its own after. `keeps` false: whatever it brings now is dropped
   * (it is on nowhere, or may hand over nothing), so the plugin writes no message down for later; true when left out.
   */
  'account.open': method(z.object({ account: handle, settings: values, secrets: values, keeps: z.boolean().optional() }), NOTHING),
  'account.close': method(z.object({ account: handle }), NOTHING),
  /**
   * The messages after a cursor, or from the start (null), oldest first, as many as fit a frame. `next`: where to go on,
   * also past messages that are nothing to hand over; null at the end. Read with readThreadPage.
   */
  'thread.read': method(
    z.object({ account: handle, thread: threadSchema, after: cursor.nullable() }),
    z.discriminatedUnion('outcome', [
      z.object({ outcome: z.literal('read'), messages: z.array(messageSchema).max(200), next: cursor.nullable() }),
      z.object({ outcome: z.literal('gone') }),
    ]),
  ),
  /**
   * Whose account it is: the same text for as long as it is the same account, whatever tokens it has, and another one for any
   * other. The host only compares it. A plugin that does not say it answers `unknown_method`: it cannot be told.
   */
  'account.identity': method(z.object({ account: handle }), z.object({ identity: z.string().min(1).max(500) })),
  'message.send': method(
    z.object({ account: handle, to: address, text: z.string().min(1).max(200_000) }),
    z.discriminatedUnion('outcome', [
      z.object({ outcome: z.literal('sent'), thread: threadSchema, messageId: providerId, cursor, address: address.optional() }),
      z.object({ outcome: z.literal('not_sent'), reason: z.enum(['not_on_channel', 'invalid_recipient', 'not_connected', 'logged_out', 'unreachable']), retryable: z.boolean() }),
      z.object({ outcome: z.literal('unknown') }),
    ]),
  ),
  /** The chat of an address; `ask`: also whether the provider knows it. */
  'chat.find': method(
    z.object({ account: handle, to: address, ask: z.boolean() }),
    z.discriminatedUnion('outcome', [
      z.object({ outcome: z.literal('found'), thread: threadSchema, address: address.nullable() }),
      z.object({ outcome: z.literal('not_found') }),
    ]),
  ),
  'link.status': method(z.object({ account: handle }), linkStatusSchema),
  'link.start': method(
    z.object({ account: handle, method: z.enum(['qr', 'code']), phoneNumber: z.string().max(40).regex(/\S/).optional() })
      .refine(({ method: by, phoneNumber }) => by === 'qr' || phoneNumber !== undefined, 'a pairing code needs the phone number'),
    linkStatusSchema,
  ),
  /** Ends the device link itself. Closing an account, an update and a shutdown never do. */
  'link.end': method(z.object({ account: handle }), z.object({ confirmed: z.boolean() })),
  'plugin.shutdown': method(NOTHING, NOTHING),
} as const

/** What a plugin asks the host. */
const pluginMethods = {
  'state.get': method(z.object({ account: handle, keys: z.array(z.string().min(1).max(500)).max(MAX_STATE_ENTRIES) }), z.object({ values: record(z.string(), base64) })),
  /** Writes every entry or none; null deletes. */
  'state.set': method(z.object({ account: handle, entries: record(z.string().min(1).max(500), base64.nullable(), MAX_STATE_WRITE) }), NOTHING),
  'state.clear': method(z.object({ account: handle }), NOTHING),
  /** A connection is open. Answered once what was missed is fetched; no message is handed over before. */
  'account.connected': method(z.object({ account: handle }), NOTHING),
  /** Whether anyone waits for this thread, before anything of a message in it is looked up. */
  'message.wanted': method(z.object({ account: handle, thread: threadSchema }), z.object({ wanted: z.boolean() })),
  /** `stored`: Pandos has it; `discarded`: it was dropped for good, as nobody waits for it, it may not be taken, or it could not be kept. Either way the provider may be told. An error is neither. */
  'message.deliver': method(z.object({ account: handle, message: messageSchema }), z.object({ outcome: z.enum(['stored', 'discarded']) })),
  /**
   * An access token of the account's OAuth sign-in. `refused`: one the provider did not take, so that another is got. The
   * account is all it can name: the address, the scopes and the refresh token stay with the host. `access_revoked`: the user
   * has to sign in again.
   */
  'credential.token': method(z.object({ account: handle, refused: tokenTextSchema.optional() }), accessTokenSchema),
} as const

const METHODS = { ...hostMethods, ...pluginMethods }
type Methods = typeof METHODS
export type MethodName = keyof Methods
export type ParamsOf<M extends MethodName> = z.infer<Methods[M]['params']>
export type ResultOf<M extends MethodName> = z.infer<Methods[M]['result']>

const ERROR_CODES = ['access_revoked', 'unreachable', 'rate_limited', 'bad_answer', 'invalid_request', 'unknown_method', 'unknown_account', 'busy', 'cancelled', 'internal'] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export type RequestFrame = { [M in MethodName]: { v: typeof PROTOCOL_VERSION; type: 'request'; id: string; method: M; params: ParamsOf<M> } }[MethodName]
const frameId = z.string().min(1).max(64)
const requestSchema = z.object({ v: z.literal(PROTOCOL_VERSION), type: z.literal('request'), id: frameId, method: z.string(), params: z.unknown() })
/** A failure carries a code and no text: text from a provider would end in a log. */
const responseSchema = z.discriminatedUnion('ok', [
  z.object({ v: z.literal(PROTOCOL_VERSION), type: z.literal('response'), id: frameId, ok: z.literal(true), result: z.unknown() }),
  z.object({ v: z.literal(PROTOCOL_VERSION), type: z.literal('response'), id: frameId, ok: z.literal(false), error: z.object({ code: z.enum(ERROR_CODES), retryable: z.boolean() }) }),
])
export type ResponseFrame = z.infer<typeof responseSchema>
const cancelSchema = z.object({ v: z.literal(PROTOCOL_VERSION), type: z.literal('cancel'), id: frameId })
export type Frame = RequestFrame | ResponseFrame | z.infer<typeof cancelSchema>

export type Side = 'host' | 'plugin'
export type DecodedFrame =
  | { ok: true; frame: Frame }
  | RefusedFrame
/** `type` and `id`: the request to answer with the refusal, or the answer that cannot be read, when the frame named one. */
export type RefusedFrame = { ok: false; reason: 'too_large' | 'not_json' | 'invalid' | 'unknown_method'; type?: 'request' | 'response'; id?: string }

export function encodeFrame(frame: Frame): string {
  const line = `${JSON.stringify(frame)}\n`
  if (Buffer.byteLength(line) > MAX_FRAME_BYTES) throw new Error('the frame is too large')
  return line
}

/** A line the other side (`from`) wrote, checked in full: a request only for a method that side may ask. */
export function decodeFrame(line: string, from: Side): DecodedFrame {
  if (Buffer.byteLength(line) > MAX_FRAME_BYTES) return { ok: false, reason: 'too_large' }
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return { ok: false, reason: 'not_json' }
  }
  const answer = z.union([responseSchema, cancelSchema]).safeParse(raw)
  if (answer.success) return { ok: true, frame: answer.data }
  const request = requestSchema.safeParse(raw)
  if (!request.success) return { ok: false, reason: 'invalid', ...namedBy(raw) }
  const { id, method: name } = request.data
  const asked = from === 'host' ? hostMethods : pluginMethods
  if (!Object.hasOwn(asked, name)) return { ok: false, reason: 'unknown_method', type: 'request', id }
  const params = METHODS[name as MethodName].params.safeParse(request.data.params)
  if (!params.success) return { ok: false, reason: 'invalid', type: 'request', id }
  // The method and its parameters were checked against each other above.
  return { ok: true, frame: { ...request.data, params: params.data } as RequestFrame }
}

const namedSchema = z.object({ type: z.enum(['request', 'response']), id: frameId })
/** What a frame that cannot be read says it is. */
const namedBy = (raw: unknown): z.infer<typeof namedSchema> | undefined => namedSchema.safeParse(raw).data

/** The answer to a refused request; null when the line named none to answer. */
export function refusalOf({ reason, type, id }: RefusedFrame): ResponseFrame | null {
  if (type !== 'request' || id === undefined) return null
  return { v: PROTOCOL_VERSION, type: 'response', id, ok: false, error: { code: reason === 'unknown_method' ? 'unknown_method' : 'invalid_request', retryable: false } }
}

export type MethodResult<M extends MethodName> = { ok: true; result: ResultOf<M> } | { ok: false; code: ErrorCode; retryable: boolean }

const BAD_ANSWER = { ok: false, code: 'bad_answer', retryable: false } as const

/** The answer to a request of `name`; one of another shape counts as a bad answer. A send has its own (readSendOutcome). */
export function readResult<M extends Exclude<MethodName, 'message.send'>>(name: M, response: ResponseFrame): MethodResult<M> {
  if (!response.ok) return { ok: false, ...response.error }
  const result = METHODS[name].result.safeParse(response.result)
  return result.success ? { ok: true, result: result.data as ResultOf<M> } : BAD_ANSWER
}

/**
 * What became of a message `message.send` was asked for; `null` for no answer: the process ended, or took too long. The
 * request went out, so everything but the plugin's own `not_sent` is unknown, also an error that says to try again.
 */
export function readSendOutcome(response: ResponseFrame | null): ResultOf<'message.send'> {
  const read = response?.ok ? METHODS['message.send'].result.safeParse(response.result) : null
  return read?.success ? read.data : { outcome: 'unknown' }
}

/** The same as a chat account says it. A message whose outcome is unknown is not tried again: it may have arrived. */
export function toChatSendOutcome(sent: ResultOf<'message.send'>): ChatSendOutcome {
  if (sent.outcome === 'sent') return { kind: 'sent', thread: toThreadRef(sent.thread), ts: sent.cursor, address: sent.address ?? '' }
  if (sent.outcome === 'not_sent') return { kind: 'failed', reason: sent.reason, retryable: sent.retryable }
  return { kind: 'failed', reason: 'outcome_unknown', retryable: false }
}

/** Where a thread is read from: after the last message seen, or from the start when none was (`''` in the bridge). */
export const startAfter = (lastSeenTs: string): string | null => (lastSeenTs === '' ? null : cursorOf(lastSeenTs))

/**
 * A page of `thread.read`, for what was asked. One with a message of another thread, out of order, or that leads
 * nowhere further is a bad answer as a whole: nothing of it is handed on.
 */
export function readThreadPage(response: ResponseFrame, { thread, after }: Pick<ParamsOf<'thread.read'>, 'thread' | 'after'>): MethodResult<'thread.read'> {
  const page = readResult('thread.read', response)
  if (!page.ok || page.result.outcome === 'gone') return page
  if (page.result.messages.some((message) => message.thread.conversationId !== thread.conversationId || message.thread.threadId !== thread.threadId)) return BAD_ANSWER
  const cursors = page.result.messages.map((message) => message.cursor)
  const rises = [after ?? '', ...cursors].every((at, n, all) => n === 0 || at > all[n - 1])
  const last = cursors.at(-1)
  const { next } = page.result
  const goesOn = next === null || (next > (after ?? '') && (last === undefined || next >= last))
  return rises && goesOn ? page : BAD_ANSWER
}

/** What the installed package says it is (its manifest). */
export interface ExpectedPlugin {
  pluginId: string
  version: string
  protocols: readonly number[]
  capabilities: readonly ChannelCapability[]
}

/** What in a plugin's hello differs from its installed package, or from the protocols the host `offered`; null when it is the one expected. */
export function helloProblem(expected: ExpectedPlugin, offered: readonly number[], answer: ResultOf<'plugin.hello'>): 'protocol' | 'plugin' | 'version' | 'capabilities' | null {
  if (!offered.includes(answer.protocol) || !expected.protocols.includes(answer.protocol)) return 'protocol'
  if (answer.pluginId !== expected.pluginId) return 'plugin'
  if (answer.version !== expected.version) return 'version'
  const [said, declared] = [new Set(answer.capabilities), new Set(expected.capabilities)]
  return said.size === declared.size && [...declared].every((capability) => said.has(capability)) ? null : 'capabilities'
}

const CUT = '\n[message cut]'
const cutTo = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most - CUT.length)}${CUT}` : text)

/**
 * A `ts` as a cursor. One that can be a cursor stays as it is: today's store holds it, and a message brought again has
 * to be found there. Any other (a sender can choose some of its characters on some channels) keeps its start, so it
 * sorts where it did, and ends in its hash, so no two are written alike.
 */
export function cursorOf(ts: string): string {
  if (cursor.safeParse(ts).success) return ts
  const hash = createHash('sha256').update(ts).digest('hex')
  return `${ts.replace(/[^\x21-\x7e]/g, '!').slice(0, MAX_CURSOR - hash.length - 1)}~${hash}`
}

export const toWireThread = ({ channelId, threadTs }: ThreadRef): WireMessage['thread'] => ({ conversationId: channelId, threadId: threadTs === '' ? null : threadTs })
export const toThreadRef = ({ conversationId, threadId }: WireMessage['thread']): ThreadRef => ({ channelId: conversationId, threadTs: threadId ?? '' })

/**
 * A message of an adapter in this process as it goes over the wire; its `ts` is both its id and its place in the order.
 * What its sender made too long or too large is cut or left out, and the text says so: refused, it would never arrive.
 */
export function toWireMessage(message: ThreadMessage): WireMessage {
  const files = message.files?.filter(({ data }) => data.length <= MAX_IMAGE_BYTES).slice(0, 1)
  const left = (message.files?.length ?? 0) - (files?.length ?? 0)
  const note = left === 0 ? '' : `[${left} image${left === 1 ? '' : 's'} left out]`
  const at = cursorOf(message.ts)
  return {
    thread: toWireThread(message.thread),
    messageId: at,
    cursor: at,
    ...(at !== message.ts && message.ts.length <= MAX_ORIGINAL ? { original: message.ts } : {}),
    sender: { ...message.sender, name: message.sender.name.slice(0, MAX_NAME) },
    text: [cutTo(message.text, note ? MAX_TEXT - note.length - 1 : MAX_TEXT), note].filter(Boolean).join('\n'),
    ...(files?.length ? { files: files.map(({ data, mimeType, ...file }) => ({ ...file, mimeType: mimeType.slice(0, MAX_MIME_TYPE), data: Buffer.from(data).toString('base64') })) } : {}),
  }
}

/** A message from the wire as the bridge stores it: by its cursor, the one id it sorts by and keeps once. */
export function toThreadMessage(message: WireMessage): ThreadMessage {
  return {
    thread: toThreadRef(message.thread),
    ts: message.cursor,
    // Only what the cursor was made of: two messages could else be kept as one.
    ...(message.original !== undefined && cursorOf(message.original) === message.cursor ? { original: message.original } : {}),
    sender: message.sender,
    text: message.text,
    ...(message.files ? { files: message.files.map(({ data, ...file }) => ({ ...file, data: Uint8Array.from(Buffer.from(data, 'base64')) })) } : {}),
  }
}
