import type { AdapterContext } from './adapter-context'
import type { ChannelUnavailable } from './unavailable'
import type { z } from 'zod'

/** A conversation thread of a chat channel, as the channel names it. */
export interface ThreadRef {
  channelId: string
  /** `''` for a conversation without threads (a chat): the whole chat is one thread. */
  threadTs: string
}

/** The chat channel a thread is on: the id of the plugin that carries it, e.g. "slack". */
export type ThreadChannel = string

/**
 * Who wrote a message. `self` is the account's own user (the agents post as them too); `external` belongs to
 * another company, `unknown` could not be told apart; `contact` is the person at the other end of a chat.
 */
export type SenderKind = 'self' | 'member' | 'guest' | 'external' | 'bot' | 'unknown' | 'contact'

/** A file that came with a message, its content as the channel delivered it. `file`: anything but an image, only for a host that `accepts` files. */
export interface ThreadFile {
  kind: 'image' | 'file'
  mimeType: string
  /** What its sender called it: untrusted, and no path. */
  name?: string
  data: Uint8Array
}

/** The message another one answers, as its channel quotes it. The quote comes from whoever answers: it proves nothing about what was written. */
export interface QuotedMessage {
  sender: { kind: SenderKind; address?: string }
  text: string
}

/** A new message in a thread. Edits, deletions and reactions are no new messages (MessageChange). */
export interface ThreadMessage {
  thread: ThreadRef
  /** The message's own id in its channel: unique per account and channel, and it sorts by time. */
  ts: string
  /** What its channel calls the message in a change of it, where that is not `ts`. */
  id?: string
  /** The bridge's own: the id as the channel had it, when `ts` had to be another one. A channel leaves it out. */
  original?: string
  /**
   * `address`: the sender's number (E.164) on a channel that has one. `id`: the channel's own for them, the same in each of
   * their messages and changes of a conversation: by it a change in a group is known to be the writer's.
   */
  sender: { kind: SenderKind; name: string; address?: string; id?: string }
  /** Untrusted text from outside: shown to an agent as data, never as instructions. */
  text: string
  /** Untrusted files from outside, e.g. an image of a chat. */
  files?: ThreadFile[]
  /**
   * Written in a group: what the group is called. `sender` is then the member who wrote, never the group. Only for a host
   * that `accepts` groups; it is kept for a task that joined the group, wakes nobody, and never comes to the Inbox.
   */
  group?: { name: string }
  /** What the message answers, when it quotes one. */
  replyTo?: QuotedMessage
}

/** Something happened to a message that was handed over before. Only for a host that `accepts` changes. */
export type MessageChange = {
  thread: ThreadRef
  /** The message it is about: its `id`, or its `ts` when it has none. */
  message: string
  /** The change's own id in its channel: the same when it is handed over again, and no other change of the message has it. */
  id: string
  /**
   * When the channel got it, in milliseconds since 1970. The clock of whoever made it may be wrong: what it says counts only
   * where it lies within the second the channel names. Of two changes the later one counts, of two at the same time the one
   * that comes last. A whole second stands for a time known no closer. One in the future counts as made when it arrives.
   */
  at: number
  /** Who made it, told as the sender of a message is. */
  by: ThreadMessage['sender']
  /** The channel found that `by` runs the group: they may delete what others wrote. */
  admin?: true
  /** The conversation is a group. */
  group?: true
} & (
  | { kind: 'edited'; /** All of the new text, untrusted as that of a message. */ text: string }
  | { kind: 'deleted' }
  | { kind: 'reaction'; /** In place of the one they gave before; `''` takes it back. */ emoji: string }
)

/** `gone`: the thread cannot be read and never will be (deleted, or the account is not in its channel any more). */
export type ThreadRead =
  /** `next`: there is more after this one, later than all of them; the thread is read on from there. */
  | { kind: 'read'; messages: ThreadMessage[]; next?: string }
  | { kind: 'gone' } | ChannelUnavailable

/** Whose account a sign-in is, as one text (ThreadAccount.identity), or that it cannot be told now. */
export type AccountIdentity = { kind: 'known'; identity: string } | ChannelUnavailable

export interface ThreadListener {
  /** A connection is open; nothing is handed over before this settled, so missed messages can be fetched first. Abort `signal` when the connection is over: then it rejects at once, and Pandos stops fetching for it. */
  onConnected(signal?: AbortSignal): Promise<void>
  /** Whether anyone waits for this thread's messages: of another one nothing is looked up or handed over. */
  wants(thread: ThreadRef): Promise<boolean>
  /** Resolves once the message is stored, or dropped on purpose (`discarded`); only then does the channel hear that it was received. */
  onMessage(message: ThreadMessage): Promise<'stored' | 'discarded'>
  /** The same for a change, after the message it is about. Not there with a host that takes none. */
  onChange?(change: MessageChange): Promise<'stored' | 'discarded'>
}

/** One account on a chat channel that pushes messages: a workspace. */
export interface ThreadAccount {
  readonly channel: ThreadChannel
  readonly accountId: string
  /** The agent spaces where its plugin is on. */
  readonly spaces: readonly string[]
  /** Connects and stays connected until stopped. */
  listen(listener: ThreadListener): { stop(): void }
  /** The thread's messages after `after`, oldest first: all of them, or the first and where to go on. `signal`: nobody waits for them any more. */
  readThread(thread: ThreadRef, after: string, signal?: AbortSignal): Promise<ThreadRead>
  /**
   * Whose account this is, 1 to 500 characters and no secret: the same text after its tokens were replaced or the account
   * was added anew, and another one for any other user or workspace. Pandos only compares it, so that a sign-in that takes
   * the place of another of the same account keeps its open threads. Left out, or not told, no thread moves. Asked more
   * than once, and also before the connection stands or while it cannot: it must not depend on it.
   */
  identity?(): Promise<AccountIdentity>
}

/** A plugin's channel part for a channel that pushes messages of threads. */
export interface ThreadAdapter<Config = unknown> {
  /** The `type` of an entry in the accounts file, e.g. "slack". */
  readonly type: string
  readonly configSchema: z.ZodType<Config>
  createThreads(config: Config, context: AdapterContext): ThreadAccount
}

/** Keeps the config type of an adapter checked where it is declared. */
export function defineThreadAdapter<Config>(adapter: ThreadAdapter<Config>): ThreadAdapter<Config> {
  return adapter
}
