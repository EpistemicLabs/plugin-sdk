import { Socket } from 'net'
import type { Readable, Writable } from 'stream'
import type { AccessToken } from './access-token'
import type { AccountState } from './account-state'
import { cursorOf, isWireMessage, MAX_FRAME_BYTES, MAX_NAME, MAX_STATE_ENTRIES, PROTOCOL_VERSION, toThreadRef, toWireChange, toWireMessage, toWireThread } from './channel-protocol'
import type { ExpectedPlugin, MethodName, MethodResult, ParamsOf, RequestFrame, ResultOf, WireMessage } from './channel-protocol'
import { isChatAccount } from './chats'
import type { ChatAccount, FileSendOutcome, GroupJoin } from './chats'
import { HOST_FEATURES } from './adapter-context'
import type { HostFeature } from './adapter-context'
import { ChannelError, FramePeer, resultOf } from './frame-peer'
import type { ThreadAccount, ThreadAdapter, ThreadListener, ThreadRead, ThreadRef } from './threads'
import { unavailableOf } from './unavailable'
import type { ChannelUnavailable } from './unavailable'

/** What missed messages may take to fetch before a connection hands over new ones. */
const CATCH_UP_TIMEOUT_MS = 10 * 60_000
const PAGE_MESSAGES = 200
/** Leaves room for the frame around a page. */
const PAGE_BYTES = MAX_FRAME_BYTES - 64 * 1024

const base64 = (value: Uint8Array): string => Buffer.from(value).toString('base64')

/** The account's state, kept by the host. */
function hostState(host: FramePeer, account: string): AccountState {
  return {
    async get(keys) {
      const found: Record<string, Uint8Array> = {}
      for (let from = 0; from < keys.length; from += MAX_STATE_ENTRIES) {
        const { values } = resultOf(await host.ask('state.get', { account, keys: keys.slice(from, from + MAX_STATE_ENTRIES) }))
        for (const [key, value] of Object.entries(values)) found[key] = Uint8Array.from(Buffer.from(value, 'base64'))
      }
      return found
    },
    async set(entries) {
      resultOf(await host.ask('state.set', { account, entries: Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, value === null ? null : base64(value)])) }))
    },
    async clear() {
      resultOf(await host.ask('state.clear', { account }))
    },
  }
}

async function tokenOf(host: FramePeer, account: string, refused?: string): Promise<AccessToken | ChannelUnavailable> {
  const answer = await host.ask('credential.token', { account, ...(refused === undefined ? {} : { refused }) })
  return answer.ok ? { kind: 'token', ...answer.result } : unavailableOf(answer)
}

function listenerOf(host: FramePeer, account: string, log: (line: string) => void, accepts: readonly HostFeature[]): ThreadListener {
  /** Refused for good, it is dropped: brought again it would hold up every one behind it. */
  const outcomeOf = (what: string, answer: MethodResult<'message.deliver' | 'message.change'>) => {
    if (!answer.ok && (answer.code === 'invalid_request' || answer.code === 'unknown_method')) {
      log(`a ${what} was refused (${answer.code}) and dropped`)
      return 'discarded'
    }
    return resultOf(answer).outcome
  }
  return {
    async onConnected(signal) {
      resultOf(await host.ask('account.connected', { account }, { timeoutMs: CATCH_UP_TIMEOUT_MS, signal }))
    },
    async wants(thread) {
      return resultOf(await host.ask('message.wanted', { account, thread: toWireThread(thread) })).wanted
    },
    async onMessage(message) {
      return outcomeOf('message', await host.ask('message.deliver', { account, message: toWireMessage(message) }))
    },
    ...(accepts.includes('changes') ? { onChange: async (change) => outcomeOf('change', await host.ask('message.change', { account, change: toWireChange(change) })) } : {}),
  }
}

/** What an adapter read after a cursor as one page: as many messages as fit, and where to go on. */
function pageOf({ messages, next }: Extract<ThreadRead, { kind: 'read' }>, after: string | null): ResultOf<'thread.read'> {
  const byCursor = new Map(messages.map(toWireMessage).map((message) => [message.cursor, message]))
  const left = [...byCursor.values()].filter(({ cursor }) => after === null || cursor > after).sort((a, b) => (a.cursor < b.cursor ? -1 : 1))
  const page: WireMessage[] = []
  let bytes = 0
  let passed = 0
  for (const message of left) {
    // One the host would refuse is passed over, or no page with it could ever be read.
    if (isWireMessage(message)) {
      bytes += Buffer.byteLength(JSON.stringify(message)) + 1
      if (page.length === PAGE_MESSAGES || (page.length > 0 && bytes > PAGE_BYTES)) break
      page.push(message)
    }
    passed += 1
  }
  return { outcome: 'read', messages: page, next: passed < left.length ? left[passed - 1].cursor : next === undefined ? null : cursorOf(next) }
}

/** What became of a file, or of a text, which fails for fewer reasons. */
function sentAs(outcome: FileSendOutcome): ResultOf<'message.sendFile'> {
  if (outcome.kind === 'sent') {
    const at = cursorOf(outcome.ts)
    return { outcome: 'sent', thread: toWireThread(outcome.thread), messageId: at, cursor: at, ...(outcome.address ? { address: outcome.address } : {}) }
  }
  const { reason, retryable } = outcome
  return reason === 'outcome_unknown' ? { outcome: 'unknown' } : { outcome: 'not_sent', reason, retryable }
}

function joinedAs(join: GroupJoin): ResultOf<'group.join'> {
  if (join.kind === 'failed') return join
  const name = join.name.slice(0, MAX_NAME)
  return join.kind === 'joined' ? { ...join, name, thread: toWireThread(join.thread) } : { ...join, name }
}

/** Answers what only a chat account can. */
async function answerChat(account: ChatAccount, request: RequestFrame): Promise<unknown> {
  switch (request.method) {
    case 'message.send':
      // The text may have gone out before the adapter failed.
      return account.send(request.params.to, request.params.text).then(sentAs, () => ({ outcome: 'unknown' }))
    case 'message.sendFile': {
      if (!account.sendFile) throw new ChannelError('unknown_method', false)
      const { to, caption, file } = request.params
      return account.sendFile(to, { ...file, data: Uint8Array.from(Buffer.from(file.data, 'base64')) }, caption).then(sentAs, () => ({ outcome: 'unknown' }))
    }
    case 'group.join':
      if (!account.joinGroup) throw new ChannelError('unknown_method', false)
      return joinedAs(await account.joinGroup(request.params.invite))
    case 'chat.find': {
      const { to, ask } = request.params
      if (!ask) {
        const thread = await account.chatOf(to)
        return thread ? { outcome: 'found', thread: toWireThread(thread), address: (await account.addressOf(thread)) || null, ...(thread.group ? { group: true } : {}) } : { outcome: 'not_found' }
      }
      const found = await account.lookup(to)
      if (found.kind === 'unavailable') throw new ChannelError(found.reason, found.retryable)
      return found.kind === 'found' ? { outcome: 'found', thread: toWireThread(found.thread), address: found.address || null } : { outcome: 'not_found' }
    }
    case 'link.status':
      return account.link.status()
    case 'link.start':
      return account.link.start(request.params.method, request.params.phoneNumber)
    case 'link.end':
      return account.link.unlink()
    default:
      throw new ChannelError('unknown_method', false)
  }
}

export interface WorkerPipes {
  input: Readable
  output: Writable
  /** Where the worker writes what went wrong; it holds no message, name or secret. */
  log?: (line: string) => void
}

/**
 * Serves a plugin's channel part to the bridge over a pair of pipes, and resolves once the connection is over and every
 * account stopped. The adapter is the one it would be inside the bridge; its account id is the handle the host made up,
 * and it is told no space.
 */
export function runChannelWorker<Config>(adapter: ThreadAdapter<Config>, self: ExpectedPlugin, { input, output, log = () => undefined }: WorkerPipes): Promise<void> {
  const accounts = new Map<string, { account: ThreadAccount; stop: () => void }>()
  const close = (handle: string): void => {
    const open = accounts.get(handle)
    accounts.delete(handle)
    try {
      open?.stop()
    } catch {
      log('an account failed to stop')
    }
  }

  const hello = ({ protocols }: ParamsOf<'plugin.hello'>): ResultOf<'plugin.hello'> => {
    if (![protocols, self.protocols].every((spoken) => spoken.includes(PROTOCOL_VERSION))) throw new ChannelError('invalid_request', false)
    return { protocol: PROTOCOL_VERSION, pluginId: self.pluginId, version: self.version, capabilities: [...self.capabilities] }
  }

  const open = ({ account: handle, settings, secrets, keeps = true, accepts = [] }: ParamsOf<'account.open'>): void => {
    const config = adapter.configSchema.safeParse({ ...settings, ...secrets, type: adapter.type, accountId: handle, spaces: [] })
    if (!config.success || accounts.has(handle)) throw new ChannelError('invalid_request', false)
    const taken = HOST_FEATURES.filter((feature) => accepts.includes(feature))
    const account = adapter.createThreads(config.data, { accountId: handle, spaces: [], state: hostState(host, handle), keeps, accepts: taken, accessToken: (refused) => tokenOf(host, handle, refused) })
    accounts.set(handle, { account, stop: () => undefined })
    try {
      const listening = account.listen(listenerOf(host, handle, log, taken))
      accounts.set(handle, { account, stop: () => listening.stop() })
    } catch (error) {
      accounts.delete(handle)
      throw error
    }
  }

  const handle = async (request: RequestFrame, signal: AbortSignal): Promise<unknown> => {
    if (request.method === 'plugin.hello') return hello(request.params)
    if (request.method === 'plugin.shutdown') {
      for (const opened of [...accounts.keys()]) close(opened)
      // After the answer went out.
      setImmediate(() => host.close())
      return {}
    }
    if (request.method === 'account.open') {
      open(request.params)
      return {}
    }
    const account = accounts.get(request.params.account)?.account
    if (!account) throw new ChannelError('unknown_account', false)
    if (request.method === 'account.close') {
      close(request.params.account)
      return {}
    }
    if (request.method === 'thread.read') {
      const { thread, after } = request.params
      const read = await account.readThread(toThreadRef(thread), after ?? '', signal)
      if (read.kind === 'unavailable') throw new ChannelError(read.reason, read.retryable)
      return read.kind === 'gone' ? { outcome: 'gone' } : pageOf(read, after)
    }
    if (request.method === 'account.identity' && account.identity) {
      const known = await account.identity()
      if (known.kind === 'unavailable') throw new ChannelError(known.reason, known.retryable)
      return { identity: known.identity }
    }
    if (!isChatAccount(account)) throw new ChannelError('unknown_method', false)
    return answerChat(account, request)
  }

  let host: FramePeer
  return new Promise((resolve) => {
    host = new FramePeer({
      side: 'plugin', input, output, handle,
      onRefused: ({ reason }) => log(`a frame was refused (${reason})`),
      onClosed: () => {
        for (const opened of [...accounts.keys()]) close(opened)
        resolve()
      },
    })
  })
}

/** The descriptor of the pipe the host opens for the protocol. stdout and stderr stay free for libraries. */
const PROTOCOL_FD = 3
/** What the last answer may take to go out before the process ends without it. */
const FLUSH_MS = 1_000

/** The whole of a channel plugin's entry script: serves the adapter to Pandos until the connection ends, then ends the process. */
export async function runChannelPlugin<Config>(adapter: ThreadAdapter<Config>, self: ExpectedPlugin): Promise<void> {
  const pipe = new Socket({ fd: PROTOCOL_FD, readable: true, writable: true })
  await runChannelWorker(adapter, self, { input: pipe, output: pipe, log: (line) => process.stderr.write(`${line}\n`) })
  if (!pipe.writableFinished && !pipe.destroyed) await Promise.race([new Promise((done) => pipe.once('finish', done)), new Promise((done) => setTimeout(done, FLUSH_MS))])
  process.exit(0)
}
