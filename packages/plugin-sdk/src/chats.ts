import type { ChannelUnavailable } from './unavailable'
import type { ThreadAccount, ThreadRef } from './threads'

/**
 * Why a chat message could not be sent. `outcome_unknown`: the channel failed after the text went out to it, so it may
 * have arrived; sending it again could send it twice.
 */
export type ChatSendFailure = 'not_on_channel' | 'invalid_recipient' | 'not_connected' | 'logged_out' | 'unreachable' | 'outcome_unknown'

/** The same of a file. `file_not_allowed`: the channel does not send one of this type, name or size; `not_supported`: it sends no files. */
export type FileSendFailure = ChatSendFailure | 'file_not_allowed' | 'not_supported'

/** The largest file that goes along with a message, or out with one. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024

/** A file to send. The name is what the recipient sees. */
export interface OutgoingFile {
  name: string
  mimeType: string
  data: Uint8Array
}

/** Why a group was not joined. `invalid_invite`: it is no invitation, or was taken back. Asking twice joins once, so one that may pass can be tried again. */
export type GroupJoinFailure = 'invalid_invite' | 'not_connected' | 'logged_out' | 'unreachable' | 'not_supported'

/**
 * `already`: the account was in the group before. `waiting`: an admin of the group has to let it in first; ask again
 * then. `size`: how many people are in it, when the channel says.
 */
export type GroupJoin =
  | { kind: 'joined'; thread: ThreadRef; name: string; size?: number; already: boolean }
  | { kind: 'waiting'; name: string; size?: number }
  | { kind: 'failed'; reason: GroupJoinFailure; retryable: boolean }

/** A chat; `group`: with several people. The task that joined it reads its messages when it wants, and writes in it by a tool call of its own. */
export type ChatRef = ThreadRef & { group?: true }

/** `thread`: the chat it went to; `ts`: the sent message's id; `address`: the recipient's number (E.164), `''` for a group. */
type Sent = { kind: 'sent'; thread: ThreadRef; ts: string; address: string }
export type ChatSendOutcome = Sent | { kind: 'failed'; reason: ChatSendFailure; retryable: boolean }
export type FileSendOutcome = Sent | { kind: 'failed'; reason: FileSendFailure; retryable: boolean }

/** Whether a number can be written to on the channel, and as which chat. */
export type ChatLookup =
  | { kind: 'found'; thread: ThreadRef; address: string }
  | { kind: 'not_on_channel' }
  | ChannelUnavailable

/**
 * unlinked    no device link: nothing is received or sent
 * linking     a link attempt waits for the phone (a QR code or a pairing code to enter)
 * connecting  linked, the connection is being opened
 * connected   linked and connected
 * logged_out  the phone ended the link; it starts again from unlinked
 * replaced    another program took the link over; the account stopped
 */
export type LinkState = 'unlinked' | 'linking' | 'connecting' | 'connected' | 'logged_out' | 'replaced'

/** `qr` and `pairingCode` only while linking; `phone` (E.164) once linked. */
export interface LinkStatus {
  state: LinkState
  qr?: string
  pairingCode?: string
  phone?: string
}

export type LinkMethod = 'qr' | 'code'

/** Linking the account as a device of the user's phone. */
export interface ChatLink {
  status(): LinkStatus | Promise<LinkStatus>
  /** Starts a link attempt: a QR code to scan, or a pairing code for the phone number given. */
  start(method: LinkMethod, phoneNumber?: string): Promise<LinkStatus>
  /** Deletes the account's keys and ends the link; `confirmed` false: the phone may still list the device, nobody could tell the provider. */
  unlink(): Promise<{ confirmed: boolean }>
}

/**
 * One account on a chat channel without threads (WhatsApp): each chat is one thread (`threadTs` is `''`). It keeps
 * the messages of chats no task holds (`keepsUnlinked`), so a person can take them on; it sends itself.
 */
export interface ChatAccount extends ThreadAccount {
  readonly keepsUnlinked: true
  /** The chat of a number (E.164 or digits) or a chat id, without asking the provider; null for neither, and for a group nobody joined through joinGroup. */
  chatOf(to: string): ChatRef | null | Promise<ChatRef | null>
  /** The number (E.164) a chat is with, when the chat id names it. */
  addressOf(thread: ThreadRef): string | null | Promise<string | null>
  /** Sends the text. Asked twice, it sends twice: the bridge keeps a send's outcome by its idempotency key. */
  send(to: string, text: string): Promise<ChatSendOutcome>
  /** Sends a file with a caption (`''`: none) as `send` does a text. Left out by a channel that sends none. */
  sendFile?(to: string, file: OutgoingFile, caption: string): Promise<FileSendOutcome>
  /** Joins the group of an invitation, or finds that the account is in it. From then on its messages are handed over. Left out by a channel without groups. */
  joinGroup?(invite: string): Promise<GroupJoin>
  /** Asks the channel whether the number is on it. */
  lookup(number: string): Promise<ChatLookup>
  readonly link: ChatLink
}

export function isChatAccount(account: ThreadAccount): account is ChatAccount {
  return 'keepsUnlinked' in account && account.keepsUnlinked === true
}
