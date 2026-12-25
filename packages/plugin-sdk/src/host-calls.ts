import { z } from 'zod'
import { tokenTextSchema } from './access-token'
import { MAX_FILE_BYTES } from './chats'
import { linkSchema } from './send-receipt'
import type { ChannelUnavailable } from './unavailable'
import { cursorSchema, providerIdSchema } from './wire-ids'

/**
 * The calls a plugin's tool server makes back to Pandos: what the client sends (host-client.ts), what the made-up Pandos of
 * the test kit takes (test-pandos.ts), and what Pandos's own routes read. Each needs the grant it is listed under.
 */

/** Grant `chats`: POST with a JSON body, answered with chatAnswerSchema. */
export const CHAT_PATHS = {
  send: '/api/v1/chats/send',
  sendFile: '/api/v1/chats/send-file',
  join: '/api/v1/chats/join',
  read: '/api/v1/chats/read',
  contacts: '/api/v1/chats/contacts',
  link: '/api/v1/chats/link',
} as const
export type ChatCall = keyof typeof CHAT_PATHS

/** The most a call with a file for a chat holds: one of MAX_FILE_BYTES in base64, and what goes with it. */
export const MAX_CHAT_FILE_BODY_BYTES = 15_000_000
/** Whether a file for a chat, in base64, is larger than one can be. */
export const isOverChatFile = (data: string): boolean => Buffer.byteLength(data, 'base64') > MAX_FILE_BYTES

/** Grant `session-files`: POST `?name=<file name>` with the raw file as its body, answered with storedFileSchema. */
export const SESSION_FILES_PATH = '/api/v1/session-files'
/** The answer to a file: the pass for the next one of the same tool call (file-passes.ts). That one carries it in place of the assertion. */
export const FILE_PASS_HEADER = 'x-eml-file-pass'
/** The largest file Pandos stores. */
export const MAX_SESSION_FILE_BYTES = 50 * 1024 * 1024

// What most file systems take for one name.
const MAX_NAME_BYTES = 255
// Longer than this after its last dot, it is no extension worth keeping.
const MAX_EXTENSION = 16
// Control characters, line breaks among them: a name stays on its line.
const CONTROL = /[\u0000-\u001f\u007f]/g
// What a Windows file name cannot hold.
const RESERVED = /[<>:"|?*]/g

/** The original name as it is stored: its last path part, one line, not hidden, within the length a file system takes. */
export function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? ''
  const clean = base.replace(CONTROL, '').replace(RESERVED, '_').trim().replace(/^\.+/, '').trim()
  if (!clean) return 'file'
  return fitBytes(clean)
}

function fitBytes(name: string): string {
  if (Buffer.byteLength(name) <= MAX_NAME_BYTES) return name
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && name.length - dot <= MAX_EXTENSION ? name.slice(dot) : ''
  const room = MAX_NAME_BYTES - Buffer.byteLength(extension)
  let stem = ''
  for (const char of name.slice(0, name.length - extension.length)) {
    if (Buffer.byteLength(stem + char) > room) break
    stem += char
  }
  return stem + extension
}

/** The header a plugin's process sends its plugin key in. The caller's assertion goes beside it (CALLER_HEADER). */
export const PLUGIN_KEY_HEADER = 'x-eml-plugin-key'

const chat = z.string().min(1).max(200)
const sendId = z.string().min(1).max(200).optional()
export const chatRequestSchemas = {
  /** `send_id` is opaque: kept exactly as given. */
  send: z.object({ to: chat, text: z.string().min(1).max(4096), send_id: sendId }),
  /** `data` in base64. */
  sendFile: z.object({ to: chat, name: z.string().min(1).max(200), mime_type: z.string().min(1).max(100), data: z.base64().min(1), caption: z.string().max(4096).default(''), send_id: sendId }),
  join: z.object({ invite: z.string().min(1).max(500) }),
  read: z.object({ chat: chat.nullish().transform((value) => value ?? null), limit: z.number().int().min(1).max(200).default(30) }),
  contacts: z.object({ query: z.string().min(1).max(200) }),
  link: z.object({ chat }),
} as const

/** Grant `task-replies`: POST with a JSON body (threadLinkSchema), answered with chatAnswerSchema. */
export const THREAD_LINK_PATH = '/api/v1/threads/link'
/** A thread that is there already, named as a send receipt names it. Replies count from `cursor`. */
export const threadLinkSchema = z.object({ conversation_id: providerIdSchema, thread_id: providerIdSchema.nullable(), cursor: cursorSchema, url: linkSchema.nullable() })

/**
 * No grant and no caller: POST with a JSON body, answered with accessTokenSchema. The plugin key says which sign-in: that of
 * the process it was made for, and of no other.
 */
export const ACCESS_TOKEN_PATH = '/api/v1/plugin-credentials/token'
/** `refused`: a token the provider did not take. */
export const accessTokenRequestSchema = z.object({ refused: tokenTextSchema.optional() })
const NO_TOKEN = {
  access_revoked: { status: 409, code: 'ACCESS_REVOKED', message: 'The sign-in is no longer valid: the user signs in again in Settings › Plugins.' },
  unreachable: { status: 503, code: 'UNREACHABLE', message: 'The provider cannot be reached now.' },
  rate_limited: { status: 429, code: 'RATE_LIMITED', message: 'The provider takes no more requests now.' },
  bad_answer: { status: 424, code: 'BAD_ANSWER', message: 'The provider gave no token.' },
} as const satisfies Record<ChannelUnavailable['reason'], Refusal>
/** Why there is no access token, as the answer to its path; read back by `unavailableFrom`. */
export const noToken = ({ reason, retryable }: Pick<ChannelUnavailable, 'reason' | 'retryable'>): Refusal & { retryable: boolean } => ({ ...NO_TOKEN[reason], retryable })
const noTokenSchema = z.object({ error: z.object({ code: z.enum(['ACCESS_REVOKED', 'UNREACHABLE', 'RATE_LIMITED', 'BAD_ANSWER']), retryable: z.boolean() }) })
export function unavailableFrom(body: unknown): ChannelUnavailable | null {
  const read = noTokenSchema.safeParse(body)
  return read.success ? { kind: 'unavailable', reason: read.data.error.code.toLowerCase() as ChannelUnavailable['reason'], retryable: read.data.error.retryable } : null
}

export const chatAnswerSchema = z.object({ text: z.string(), isError: z.boolean() })
/** What the agent is told when a send id comes with another message than before. */
export const DIFFERENT_MESSAGE = 'This send_id belongs to a different message: nothing was sent. Send the new message without send_id.'
export const storedFileSchema = z.object({ path: z.string().min(1), name: z.string().min(1), size: z.number().int().nonnegative() })

/** Why a call was refused, as `{ error: { code, message } }` beside a status of 400 or more. */
export type HostCallCode = 'FORBIDDEN' | 'REPLAYED' | 'UNKNOWN_SESSION' | 'INVALID_INPUT' | 'EMPTY_FILE' | 'FILE_TOO_LARGE' | 'ACCESS_REVOKED' | 'UNREACHABLE' | 'RATE_LIMITED' | 'BAD_ANSWER'
export const hostErrorSchema = z.object({ error: z.object({ code: z.string().optional(), message: z.string().optional() }) })

interface Refusal { status: number; code: HostCallCode; message: string }
/** 403: the plugin key, its grant or the caller assertion. */
export const NOT_ALLOWED = { status: 403, code: 'FORBIDDEN', message: 'The plugin key or the caller assertion is missing, wrong or run out' } as const satisfies Refusal
/** 403: an assertion serves one call. */
export const USED_BEFORE = { status: 403, code: 'REPLAYED', message: 'This caller assertion was used already: each one serves one call' } as const satisfies Refusal
export const NO_FILE_NAME = { status: 400, code: 'INVALID_INPUT', message: 'The file needs a name.' } as const satisfies Refusal
export const EMPTY_FILE = { status: 400, code: 'EMPTY_FILE', message: 'The file is empty.' } as const satisfies Refusal
export const FILE_TOO_LARGE = { status: 413, code: 'FILE_TOO_LARGE', message: 'A file can be at most 50 MB.' } as const satisfies Refusal
export const CHAT_FILE_TOO_LARGE = { status: 413, code: 'FILE_TOO_LARGE', message: 'A file in a chat can be at most 10 MB.' } as const satisfies Refusal

/** 400: what of a call's body does not fit. */
export const invalidInput = (error: z.ZodError): Refusal => ({ status: 400, code: 'INVALID_INPUT', message: error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join('; ') })
