import { spawn } from 'child_process'
import { dirname, join, resolve } from 'path'
import { readFileSync } from 'fs'
import type { Duplex } from 'stream'
import { helloProblem, PROTOCOL_VERSION, readFileSendOutcome, readGroupJoin, readSendOutcome, readThreadPage, startAfter, toChatSendOutcome, toMessageChange, toThreadMessage, toThreadRef, toWireThread } from './channel-protocol'
import type { ChannelCapability } from './channel-capabilities'
import type { RequestFrame, WireMessage } from './channel-protocol'
import { ChannelError, FramePeer, resultOf } from './frame-peer'
import { madeUpToken } from './test-pandos'
import type { TestAccessToken } from './test-pandos'
import type { ChatSendOutcome, FileSendOutcome, GroupJoin, LinkMethod, LinkStatus, OutgoingFile } from './chats'
import { memoryAccountState } from './memory-account-state'
import type { AccountState } from './account-state'
import { HOST_FEATURES } from './adapter-context'
import type { HostFeature } from './adapter-context'
import type { MessageChange, ThreadMessage, ThreadRef } from './threads'
import { workerEnv } from './worker-env'

/** The device link of the sign-in, as Pandos asks for it when the user links a phone. */
export interface TestLink {
  status(): Promise<LinkStatus>
  start(method: LinkMethod, phoneNumber?: string): Promise<LinkStatus>
  /** Ends the link itself; stopping the channel never does. */
  end(): Promise<{ confirmed: boolean }>
}

export interface TestChannelOptions {
  /** The built package's plugin.json; the channel starts from the script it names. */
  manifest: string
  /** The sign-in's values: the settings, and the secrets the manifest lets the channel have. */
  values: Record<string, string>
  /** The access tokens of an `oauth2` sign-in; a made-up one, unless told otherwise. */
  accessToken?: TestAccessToken
  /** What the account kept; hand over the same one to start it again as Pandos does. */
  state?: AccountState
  /** Whether a task waits for a conversation's messages; every one, unless told otherwise. */
  wants?: (thread: ThreadRef) => boolean
  /** Stores a message; the channel is told once it settled. One it throws or rejects for was not stored. */
  store?: (message: ThreadMessage) => void | Promise<void>
  /** What the host takes beside texts and images; everything there is, unless told otherwise. `[]`: as a Pandos of before, which refuses a file and takes a group for a direct chat. */
  accepts?: readonly HostFeature[]
  /**
   * For a channel with a device link, which connects only once a phone is linked: called when the sign-in is open and
   * before the channel is waited for, also when `state` holds a link of an earlier start: then there is nothing to do.
   */
  link?: (link: TestLink) => Promise<void>
}

/** A built channel in a process of its own, as Pandos runs it, with one sign-in opened. */
export interface TestChannel {
  /** The messages it handed over and that were stored, in order. */
  readonly messages: readonly ThreadMessage[]
  /** The changes of messages it handed over, in order. */
  readonly changes: readonly MessageChange[]
  /** What it was asked about: the conversations `wants` heard of. */
  readonly asked: readonly ThreadRef[]
  /** A conversation read back after a cursor (`''`: from its start), page by page as Pandos reads it. */
  read(thread: ThreadRef, after?: string): Promise<ThreadMessage[] | 'gone'>
  /** Whose account the channel says it is (ThreadAccount.identity); null for a channel that does not say it. Rejects when it cannot tell now, or answers something Pandos does not take. */
  identity(): Promise<string | null>
  readonly link: TestLink
  /** What Pandos asks of a channel with chats, and what the channel says came of it. */
  readonly chats: {
    /**
     * Has the channel send, and says what Pandos understands of its answer: what the account's `send` gave back. An account
     * that throws, or answers with something else, counts as `failed` with `outcome_unknown`.
     */
    send(to: string, text: string): Promise<ChatSendOutcome>
    /** The same with a file, and what the account's `sendFile` gave back; `not_supported` without one. */
    sendFile(to: string, file: OutgoingFile, caption?: string): Promise<FileSendOutcome>
    /** Has it join the group of an invitation; `not_supported` for an account without `joinGroup`. */
    joinGroup(invite: string): Promise<GroupJoin>
    /** The chat of an address or a chat id, null for none; `group`: one with several people. */
    find(to: string): Promise<{ thread: ThreadRef; address: string | null; group?: true } | null>
  }
  /** Ends it as Pandos does, and says how it ended. */
  stop(): Promise<{ code: number | null; killed: boolean }>
}

interface ManifestParts {
  id: string
  version: string
  auth?: { method: string }
  settings?: Record<string, unknown>
  parts: { channel?: { entry: string; protocols: number[]; capabilities: ChannelCapability[]; secrets?: string[] } }
}

const STEP_MS = 10_000
/** How long reading a whole conversation may take, however many pages it has. */
const READ_MS = 60_000

/** Starts a built package's channel, opens a sign-in and has it linked if it needs that; settles once the channel says it is connected. */
export async function startTestChannel(options: TestChannelOptions): Promise<TestChannel> {
  const { values, accessToken = madeUpToken, state = memoryAccountState(), wants = () => true, store = () => undefined, accepts = HOST_FEATURES } = options
  const { id, version, auth, settings = {}, parts: { channel } } = JSON.parse(readFileSync(options.manifest, 'utf8')) as ManifestParts
  if (!channel) throw new Error('the manifest has no channel')
  const root = dirname(resolve(options.manifest))
  const child = spawn(process.execPath, [join(root, channel.entry)], { cwd: root, env: workerEnv(process.env), stdio: ['ignore', 'inherit', 'inherit', 'pipe'] })
  const ended = new Promise<{ code: number | null; killed: boolean }>((done) => child.once('exit', (code, signal) => done({ code, killed: signal !== null })))
  const messages: ThreadMessage[] = []
  const changes: MessageChange[] = []
  const asked: ThreadRef[] = []
  const account = 'test-account'
  let connected: () => void
  const connection = new Promise<void>((done) => { connected = done })

  /** As a Pandos of before: a file that is no image does not fit, and it does not know what a group is, so that is a chat like any other. */
  const isRefused = ({ files = [] }: WireMessage) => !accepts.includes('files') && files.some(({ kind }) => kind !== 'image')
  const taken = ({ group, ...message }: WireMessage) => toThreadMessage({ ...message, ...(group && accepts.includes('groups') ? { group } : {}) })

  const handle = async (request: RequestFrame): Promise<unknown> => {
    // As Pandos: a channel reaches the accounts opened for it and no other.
    if ('account' in request.params && request.params.account !== account) throw new ChannelError('unknown_account', false)
    switch (request.method) {
      case 'state.get':
        return { values: Object.fromEntries(Object.entries(await state.get(request.params.keys)).map(([key, value]) => [key, Buffer.from(value).toString('base64')])) }
      case 'state.set':
        await state.set(Object.fromEntries(Object.entries(request.params.entries).map(([key, value]) => [key, value === null ? null : Uint8Array.from(Buffer.from(value, 'base64'))])))
        return {}
      case 'state.clear':
        await state.clear()
        return {}
      case 'account.connected':
        connected()
        return {}
      case 'message.wanted': {
        const { conversationId, threadId } = request.params.thread
        const thread = { channelId: conversationId, threadTs: threadId ?? '' }
        asked.push(thread)
        return { wanted: wants(thread) }
      }
      case 'message.deliver': {
        if (isRefused(request.params.message)) throw new ChannelError('invalid_request', false)
        const message = taken(request.params.message)
        try {
          await store(message)
        } catch {
          throw new ChannelError('busy', true)
        }
        messages.push(message)
        return { outcome: 'stored' }
      }
      case 'message.change':
        if (!accepts.includes('changes')) throw new ChannelError('unknown_method', false)
        changes.push(toMessageChange(request.params.change))
        return { outcome: 'stored' }
      case 'credential.token': {
        // Only an OAuth sign-in has one.
        if (auth?.method !== 'oauth2') throw new ChannelError('unknown_method', false)
        const given = await accessToken(request.params.refused)
        if (given.kind === 'unavailable') throw new ChannelError(given.reason, given.retryable)
        return { token: given.token, expiresAt: given.expiresAt }
      }
      default:
        throw new ChannelError('unknown_method', false)
    }
  }

  const pipe = child.stdio[3] as Duplex
  const host = new FramePeer({ side: 'host', input: pipe, output: pipe, handle, onClosed: () => undefined })
  const named = (names: readonly string[]) => Object.fromEntries(Object.entries(values).filter(([name]) => names.includes(name)))
  /** Ends the process when a step fails, so a failed test leaves none. */
  const step = async <T>(what: string, work: Promise<T>): Promise<T> => {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error(`${what}: not within ${STEP_MS / 1000} seconds`)), STEP_MS) })
    const gone = ended.then(({ code }): never => { throw new Error(`${what}: the channel ended (${code ?? 'by a signal'})`) })
    try {
      return await Promise.race([work, late, gone])
    } catch (error) {
      child.kill('SIGKILL')
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  const hello = await step('plugin.hello', host.ask('plugin.hello', { protocols: [PROTOCOL_VERSION], pandos: '0.0.0-test' }))
  const problem = hello.ok ? helloProblem({ pluginId: id, version, ...channel }, [PROTOCOL_VERSION], hello.result) : hello.code
  const opened = problem === null ? await step('account.open', host.ask('account.open', { account, settings: named(Object.keys(settings)), secrets: named(channel.secrets ?? []), accepts: [...accepts] })) : null
  if (!opened?.ok) {
    child.kill('SIGKILL')
    throw new Error(problem === null ? 'the channel did not open the sign-in: it refused its values' : `what the channel says of itself is not what the manifest says: ${problem}`)
  }
  const link: TestLink = {
    status: async () => resultOf(await step('link.status', host.ask('link.status', { account }))),
    start: async (method, phoneNumber) => resultOf(await step('link.start', host.ask('link.start', { account, method, ...(phoneNumber === undefined ? {} : { phoneNumber }) }))),
    end: async () => resultOf(await step('link.end', host.ask('link.end', { account }))),
  }
  const chats: TestChannel['chats'] = {
    send: async (to, text) => toChatSendOutcome(readSendOutcome(await step('message.send', host.request('message.send', { account, to, text })))),
    sendFile: async (to, { data, ...file }, caption = '') => toChatSendOutcome(readFileSendOutcome(await step('message.sendFile', host.request('message.sendFile', { account, to, caption, file: { ...file, data: Buffer.from(data).toString('base64') } })))),
    joinGroup: async (invite) => readGroupJoin(await step('group.join', host.request('group.join', { account, invite }))),
    async find(to) {
      const found = resultOf(await step('chat.find', host.ask('chat.find', { account, to, ask: false })))
      return found.outcome === 'found' ? { thread: toThreadRef(found.thread), address: found.address, ...(found.group ? { group: true } : {}) } : null
    },
  }
  if (options.link) await options.link(link).catch((error: unknown) => { child.kill('SIGKILL'); throw error })
  await step('account.connected', connection)

  return {
    messages, changes, asked, link, chats,
    async read(thread, from = '') {
      const found: ThreadMessage[] = []
      let after = startAfter(from)
      // Each page leads further than the one before (readThreadPage), so only one that never ends takes this long.
      for (const end = Date.now() + READ_MS; Date.now() < end;) {
        const question = { thread: toWireThread(thread), after }
        const response = await step('thread.read', host.request('thread.read', { account, ...question }))
        const answer = response && readThreadPage(response, question)
        if (!answer?.ok) throw new Error(`the conversation could not be read: ${answer?.code ?? 'no answer'}`)
        if (answer.result.outcome === 'gone') return 'gone'
        if (answer.result.messages.some(isRefused)) throw new Error('the conversation could not be read: bad_answer')
        found.push(...answer.result.messages.map(taken))
        after = answer.result.next
        if (after === null) return found
      }
      throw new Error(`the conversation has no end within ${READ_MS / 1000} seconds`)
    },
    async identity() {
      const answer = await step('account.identity', host.ask('account.identity', { account }))
      return !answer.ok && answer.code === 'unknown_method' ? null : resultOf(answer).identity
    },
    async stop() {
      await host.request('plugin.shutdown', {}, { timeoutMs: STEP_MS })
      const kill = setTimeout(() => child.kill('SIGKILL'), STEP_MS)
      return ended.finally(() => clearTimeout(kill))
    },
  }
}
