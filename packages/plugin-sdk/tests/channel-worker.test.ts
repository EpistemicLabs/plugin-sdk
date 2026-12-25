import { PassThrough } from 'stream'
import { describe, it, expect, vi } from 'vitest'
import { z } from 'zod'
import { decodeFrame, encodeFrame } from '../src/channel-protocol'
import { ChannelError, FramePeer } from '../src/frame-peer'
import type { FramePeerOptions } from '../src/frame-peer'
import { toWireChange } from '../src/channel-protocol'
import { runChannelWorker } from '../src/channel-worker'
import { memoryAccountState } from '../src/testing'
import type { AdapterContext } from '../src/adapter-context'
import type { ChatAccount, ChatSendOutcome, FileSendOutcome, GroupJoin, OutgoingFile } from '../src/chats'
import type { MessageChange, ThreadAccount, ThreadAdapter, ThreadListener, ThreadMessage, ThreadRead } from '../src/threads'

const INFO = { pluginId: 'field-notes', version: '0.3.0', protocols: [1], capabilities: ['threads' as const] }
const thread = { channelId: 'room/7', threadTs: 'n-900' }
const message = (ts: string, text = 'hello'): ThreadMessage => ({ thread, ts, sender: { kind: 'member', name: 'Kim' }, text })

/** An adapter whose one account the test drives. */
function scripted(over: Partial<ChatAccount> = {}) {
  const seen: { context: AdapterContext | null; config: unknown; listener: ThreadListener | null; stopped: number } = { context: null, config: null, listener: null, stopped: 0 }
  let read: ThreadRead = { kind: 'read', messages: [] }
  const adapter: ThreadAdapter<{ apiKey: string }> = {
    type: 'field-notes',
    configSchema: z.looseObject({ type: z.literal('field-notes'), apiKey: z.string().min(3) }),
    createThreads: (config, context) => {
      seen.context = context
      seen.config = config
      const account: ThreadAccount = {
        channel: 'field-notes', accountId: context.accountId, spaces: context.spaces,
        listen: (listener) => { seen.listener = listener; return { stop: () => { seen.stopped += 1 } } },
        readThread: async () => read,
        ...over,
      }
      return account
    },
  }
  return { adapter, seen, setRead: (next: ThreadRead) => { read = next } }
}

function start(adapter: ThreadAdapter<{ apiKey: string }>, handle: FramePeerOptions['handle'] = async () => ({}), info: Parameters<typeof runChannelWorker>[1] = INFO) {
  const [toPlugin, toHost] = [new PassThrough(), new PassThrough()]
  const ended = vi.fn()
  void runChannelWorker(adapter, info, { input: toPlugin, output: toHost }).then(ended)
  const host = new FramePeer({ side: 'host', input: toHost, output: toPlugin, handle, onClosed: () => undefined })
  const open = (secrets: Record<string, string> = { apiKey: 'placeholder' }) => host.ask('account.open', { account: 'h-1', settings: { region: 'north' }, secrets })
  return { host, open, ended, toPlugin }
}

describe('runChannelWorker', () => {
  it('says who it is, with the newest protocol both speak', async () => {
    const { host } = start(scripted().adapter, undefined, { ...INFO, protocols: [1, 2] })
    expect(await host.ask('plugin.hello', { protocols: [1], pandos: '0.32.0' })).toEqual({ ok: true, result: { protocol: 1, pluginId: 'field-notes', version: '0.3.0', capabilities: ['threads'] } })
    expect(await host.ask('plugin.hello', { protocols: [7], pandos: '0.32.0' })).toMatchObject({ ok: false })
  })

  it('opens an account under the handle it is given, without a space', async () => {
    const { adapter, seen } = scripted()
    const { open, host } = start(adapter)
    expect(await open()).toEqual({ ok: true, result: {} })
    expect(seen.config).toMatchObject({ type: 'field-notes', apiKey: 'placeholder', region: 'north' })
    expect(seen.context).toMatchObject({ accountId: 'h-1', spaces: [], keeps: true })
    expect(await open()).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(await host.ask('account.close', { account: 'h-1' })).toMatchObject({ ok: true })
    expect(seen.stopped).toBe(1)
    expect(await host.ask('account.close', { account: 'h-1' })).toMatchObject({ ok: false, code: 'unknown_account' })
  })

  it('says to its adapter that nothing of the account is kept now', async () => {
    const { adapter, seen } = scripted()
    const { host } = start(adapter)
    await host.ask('account.open', { account: 'h-1', settings: { region: 'north' }, secrets: { apiKey: 'placeholder' }, keeps: false })
    expect(seen.context).toMatchObject({ keeps: false })
  })

  it('says to its adapter what the host accepts, and only what this contract knows', async () => {
    const { adapter, seen } = scripted()
    const { open, host } = start(adapter)
    await open()
    expect(seen.context?.accepts).toEqual([])
    await host.ask('account.open', { account: 'h-2', settings: {}, secrets: { apiKey: 'placeholder' }, accepts: ['holograms', 'groups', 'files'] })
    expect(seen.context?.accepts).toEqual(['files', 'groups'])
  })

  it('refuses values its adapter cannot use, without naming them', async () => {
    const { open } = start(scripted().adapter)
    expect(await open({ apiKey: 'x' })).toEqual({ ok: false, code: 'invalid_request', retryable: false })
  })

  it('asks before it hands over, and hears whether a message is stored', async () => {
    const { adapter, seen } = scripted()
    const asked: string[] = []
    let fail = true
    const { open } = start(adapter, async (request) => {
      asked.push(request.method)
      if (request.method === 'message.wanted') return { wanted: true }
      if (request.method !== 'message.deliver') return {}
      if (fail) throw new Error('disk full')
      return { outcome: 'stored' }
    })
    await open()
    await seen.listener!.onConnected()
    expect(await seen.listener!.wants(thread)).toBe(true)
    await expect(seen.listener!.onMessage(message('0001'))).rejects.toThrow()
    fail = false
    await seen.listener!.onMessage(message('0001'))
    expect(asked).toEqual(['account.connected', 'message.wanted', 'message.deliver', 'message.deliver'])
  })

  it('stops waiting to be caught up when the connection is over, and tells the host so', async () => {
    const { adapter, seen } = scripted()
    const signals: AbortSignal[] = []
    let answer = (): void => undefined
    const { open } = start(adapter, (request, signal) => {
      if (request.method !== 'account.connected') return Promise.resolve({})
      signals.push(signal)
      return new Promise((done) => { answer = () => done({}) })
    })
    await open()
    const over = new AbortController()
    const started = Date.now()
    const first = seen.listener!.onConnected(over.signal)
    first.catch(() => undefined)
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    over.abort()
    await expect(first).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(1000)
    await vi.waitFor(() => expect(signals[0].aborted).toBe(true))
    // The next connection is caught up on its own.
    const second = seen.listener!.onConnected(new AbortController().signal)
    await vi.waitFor(() => expect(signals).toHaveLength(2))
    answer()
    await expect(second).resolves.toBeUndefined()
    // One that is over before it began is not asked for.
    await expect(seen.listener!.onConnected(over.signal)).rejects.toThrow()
    expect(signals).toHaveLength(2)
  })

  it('drops a message the host refuses for good, so those behind it go on', async () => {
    const { adapter, seen } = scripted()
    const { open } = start(adapter)
    await open()
    // An image in a thread: no frame of the contract.
    await expect(seen.listener!.onMessage({ ...message('0001'), files: [{ kind: 'image', mimeType: 'image/png', data: Uint8Array.from([1]) }] })).resolves.toBe('discarded')
  })

  describe('of a message that changed', () => {
    const change: MessageChange = { thread, message: '0001', id: 'c-1', at: 1_764_480_001_000, by: { kind: 'member', name: 'Kim' }, kind: 'edited', text: 'Saturday' }
    const opened = async (accepts: string[], handle?: FramePeerOptions['handle']) => {
      const { adapter, seen } = scripted()
      const { host } = start(adapter, handle)
      await host.ask('account.open', { account: 'h-1', settings: {}, secrets: { apiKey: 'placeholder' }, accepts })
      return seen
    }

    it('tells a host that takes it, and hears what became of it', async () => {
      const got: unknown[] = []
      const seen = await opened(['changes'], async (request) => { got.push([request.method, request.params]); return { outcome: 'stored' } })
      expect(seen.context?.accepts).toEqual(['changes'])
      expect(await seen.listener!.onChange!(change)).toBe('stored')
      expect(got).toEqual([['message.change', { account: 'h-1', change: toWireChange(change) }]])
    })

    it('has nobody to tell at a host of before', async () => {
      expect((await opened(['files', 'groups'])).listener!.onChange).toBeUndefined()
    })

    it('drops one the host refuses for good, and brings one again that it could not take now', async () => {
      const seen = await opened(['changes'], async () => { throw new Error('disk full') })
      await expect(seen.listener!.onChange!({ ...change, kind: 'reaction', emoji: 'x'.repeat(65) })).resolves.toBe('discarded')
      await expect(seen.listener!.onChange!(change)).rejects.toThrow()
    })
  })

  it('keeps its state with the host', async () => {
    const { adapter, seen } = scripted()
    const kept = memoryAccountState()
    const { open } = start(adapter, async (request) => {
      if (request.method === 'state.set') { await kept.set(Object.fromEntries(Object.entries(request.params.entries).map(([key, value]) => [key, value === null ? null : Buffer.from(value, 'base64')]))); return {} }
      if (request.method === 'state.get') return { values: Object.fromEntries(Object.entries(await kept.get(request.params.keys)).map(([key, value]) => [key, Buffer.from(value).toString('base64')])) }
      if (request.method === 'state.clear') await kept.clear()
      return {}
    })
    await open()
    const { state } = seen.context!
    await state.set({ key: Uint8Array.from([1, 2, 255]), gone: null })
    expect(await state.get(['key', 'other'])).toEqual({ key: Uint8Array.from([1, 2, 255]) })
    // One write stays one: a provider's library may bring thousands of keys that only make sense together.
    const many = Object.fromEntries(Array.from({ length: 25_000 }, (_, n) => [`key-${n}`, Uint8Array.from([n % 256])]))
    await state.set(many)
    expect(await state.get(Object.keys(many))).toEqual(many)
    kept.failNextSet()
    await expect(state.set({ key: null })).rejects.toThrow()
    await state.clear()
    expect(await state.get(['key'])).toEqual({})
  })

  it('reads a long thread in pages, each after the last', async () => {
    const { adapter, setRead } = scripted()
    const { open, host } = start(adapter)
    await open()
    setRead({ kind: 'read', messages: Array.from({ length: 450 }, (_, n) => message(String(n).padStart(4, '0'))) })
    const page = await host.ask('thread.read', { account: 'h-1', thread: { conversationId: 'room/7', threadId: 'n-900' }, after: null })
    if (!page.ok || page.result.outcome !== 'read') throw new Error('expected a page')
    expect(page.result.messages).toHaveLength(200)
    expect(page.result.next).toBe('0199')
    setRead({ kind: 'unavailable', reason: 'rate_limited', retryable: true })
    expect(await host.ask('thread.read', { account: 'h-1', thread: { conversationId: 'room/7', threadId: 'n-900' }, after: null })).toEqual({ ok: false, code: 'rate_limited', retryable: true })
    setRead({ kind: 'gone' })
    expect(await host.ask('thread.read', { account: 'h-1', thread: { conversationId: 'room/7', threadId: 'n-900' }, after: null })).toEqual({ ok: true, result: { outcome: 'gone' } })
  })

  it('keeps a page within a frame, and passes over a message no host would take', async () => {
    const { adapter, setRead } = scripted()
    const { open, host } = start(adapter)
    await open()
    const long = 'x'.repeat(190_000)
    const refused = { ...message('0050'), files: [{ kind: 'image' as const, mimeType: 'image/png', data: Uint8Array.from([1]) }] }
    setRead({ kind: 'read', messages: [refused, ...Array.from({ length: 100 }, (_, n) => message(String(n + 100).padStart(4, '0'), long))] })
    const got: string[] = []
    let after: string | null = null
    do {
      const params: { account: string; thread: { conversationId: string; threadId: string }; after: string | null } = { account: 'h-1', thread: { conversationId: 'room/7', threadId: 'n-900' }, after }
      const page: Awaited<ReturnType<typeof host.ask<'thread.read'>>> = await host.ask('thread.read', params)
      if (!page.ok || page.result.outcome !== 'read') throw new Error('expected a page')
      got.push(...page.result.messages.map(({ cursor }) => cursor))
      after = page.result.next
    } while (after !== null)
    expect(got).toEqual(Array.from({ length: 100 }, (_, n) => String(n + 100).padStart(4, '0')))
  })

  it('goes on where an adapter that reads page by page says, also past an empty page', async () => {
    const { adapter, setRead } = scripted()
    const { open, host } = start(adapter)
    await open()
    const read = () => host.ask('thread.read', { account: 'h-1', thread: { conversationId: 'room/7', threadId: 'n-900' }, after: null })
    setRead({ kind: 'read', messages: [message('0001')], next: '0005' })
    expect(await read()).toMatchObject({ result: { messages: [{ cursor: '0001' }], next: '0005' } })
    setRead({ kind: 'read', messages: [], next: '0005' })
    expect(await read()).toMatchObject({ result: { messages: [], next: '0005' } })
  })

  it('tells the adapter when the host gave up on a read', async () => {
    let given: AbortSignal | undefined
    const { open, host } = start(scripted({ readThread: (_thread, _after, signal) => { given = signal; return new Promise(() => undefined) } }).adapter)
    await open()
    expect(await host.request('thread.read', { account: 'h-1', thread: { conversationId: 'room/7', threadId: 'n-900' }, after: null }, { timeoutMs: 10 })).toBeNull()
    await vi.waitFor(() => expect(given?.aborted).toBe(true))
  })

  it('has no account after an open that failed, and opens it when asked again', async () => {
    let broken = true
    const { open, host } = start(scripted({ listen: () => { if (broken) throw new Error('no route'); return { stop: () => undefined } } }).adapter)
    expect(await open()).toMatchObject({ ok: false, code: 'internal' })
    expect(await host.ask('thread.read', { account: 'h-1', thread: { conversationId: 'room/7', threadId: 'n-900' }, after: null })).toMatchObject({ ok: false, code: 'unknown_account' })
    broken = false
    expect(await open()).toEqual({ ok: true, result: {} })
  })

  it('stops every account, also after one whose stop failed', async () => {
    const stopped: string[] = []
    const { adapter } = scripted()
    const { createThreads } = adapter
    adapter.createThreads = (config, context) => ({ ...createThreads(config, context), listen: () => ({ stop: () => { stopped.push(context.accountId); if (context.accountId === 'h-1') throw new Error('socket') } }) })
    const { open, host, ended } = start(adapter)
    await open()
    await host.ask('account.open', { account: 'h-2', settings: {}, secrets: { apiKey: 'placeholder' } })
    expect(await host.ask('plugin.shutdown', {})).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(ended).toHaveBeenCalled())
    expect(stopped).toEqual(['h-1', 'h-2'])
  })

  it('offers no chat method for a channel with threads', async () => {
    const { open, host } = start(scripted().adapter)
    await open()
    expect(await host.ask('link.status', { account: 'h-1' })).toMatchObject({ ok: false, code: 'unknown_method' })
  })

  it('answers a shutdown, stops its accounts and ends; it also ends when the host is gone', async () => {
    const one = scripted()
    const first = start(one.adapter)
    await first.open()
    expect(await first.host.ask('plugin.shutdown', {})).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(first.ended).toHaveBeenCalled())
    expect(one.seen.stopped).toBe(1)
    const two = scripted()
    const second = start(two.adapter)
    await second.open()
    second.toPlugin.end()
    await vi.waitFor(() => expect(second.ended).toHaveBeenCalled())
    expect(two.seen.stopped).toBe(1)
  })
})

describe('a worker for chats', () => {
  const chat = { channelId: '4915550000@chat', threadTs: '' }
  const chats = (outcome: ChatSendOutcome | Error) => scripted({
    keepsUnlinked: true,
    chatOf: (to) => (to === 'nobody' ? null : chat),
    addressOf: () => '+4915550000',
    send: async () => { if (outcome instanceof Error) throw outcome; return outcome },
    lookup: async () => ({ kind: 'not_on_channel' }),
    link: { status: () => ({ state: 'connected', phone: '+4915551111' }), start: async (method) => ({ state: 'linking', ...(method === 'qr' ? { qr: 'code' } : { pairingCode: 'ABCD' }) }), unlink: async () => ({ confirmed: true }) },
  })
  const info = { ...INFO, capabilities: ['chats' as const, 'device-link' as const] }
  const sending = async (outcome: ChatSendOutcome | Error) => {
    const { open, host } = start(chats(outcome).adapter, undefined, info)
    await open()
    return host.request('message.send', { account: 'h-1', to: '+4915550000', text: 'hi' })
  }

  it('keeps the text of a message whose image is too large, and what comes after it', async () => {
    const image = (bytes: number) => ({ kind: 'image' as const, mimeType: 'image/png', data: new Uint8Array(bytes) })
    const big = { ...message('0001', 'look'), thread: chat, files: [image(13 * 1024 * 1024)] }
    const adapter = chats(new Error('unused'))
    adapter.setRead({ kind: 'read', messages: [big, { ...message('0002', 'later'), thread: chat, files: [image(10 * 1024 * 1024)] }, { ...message('0003', ''), thread: chat, files: [image(1), image(2)] }] })
    const delivered: string[] = []
    const { open, host } = start(adapter.adapter, async (request) => { if (request.method === 'message.deliver') delivered.push(request.params.message.text); return { outcome: 'stored' } }, info)
    await open()
    const page = await host.ask('thread.read', { account: 'h-1', thread: { conversationId: chat.channelId, threadId: null }, after: null })
    if (!page.ok || page.result.outcome !== 'read') throw new Error('expected a page')
    expect(page.result.messages.map(({ text, files }) => [text, files?.length ?? 0])).toEqual([['look\n[1 image left out]', 0], ['later', 1], ['[1 image left out]', 1]])
    await adapter.seen.listener!.onMessage(big)
    expect(delivered).toEqual(['look\n[1 image left out]'])
  })

  it.each<[string, ChatSendOutcome | Error, object]>([
    ['a message that went out', { kind: 'sent', thread: chat, ts: '1.A', address: '' }, { outcome: 'sent', thread: { conversationId: chat.channelId, threadId: null }, messageId: '1.A', cursor: '1.A' }],
    ['one that did not', { kind: 'failed', reason: 'not_connected', retryable: true }, { outcome: 'not_sent', reason: 'not_connected', retryable: true }],
    ['one nobody knows of', { kind: 'failed', reason: 'outcome_unknown', retryable: false }, { outcome: 'unknown' }],
    ['a send that threw', new Error('socket closed'), { outcome: 'unknown' }],
  ])('says what became of %s', async (_what, outcome, result) => {
    expect(await sending(outcome)).toMatchObject({ ok: true, result })
  })

  const file = { name: 'plan.pdf', mimeType: 'application/pdf' }
  const withFiles = async (sendFile: ChatAccount['sendFile']) => {
    const { adapter } = chats(new Error('unused'))
    const { createThreads } = adapter
    adapter.createThreads = (config, context) => ({ ...createThreads(config, context), ...(sendFile ? { sendFile } : {}) })
    const { open, host } = start(adapter, undefined, info)
    await open()
    return host.request('message.sendFile', { account: 'h-1', to: '+4915550000', caption: 'the plan', file: { ...file, data: 'AQID' } })
  }

  it('hands a file to the adapter as bytes, with its name and caption', async () => {
    const got: [string, OutgoingFile, string][] = []
    expect(await withFiles(async (...asked) => { got.push(asked); return { kind: 'sent', thread: chat, ts: '1.A', address: '+4915550000' } })).toMatchObject({ ok: true, result: { outcome: 'sent', messageId: '1.A', address: '+4915550000' } })
    expect(got).toEqual([['+4915550000', { ...file, data: Uint8Array.from([1, 2, 3]) }, 'the plan']])
  })

  it.each<[string, FileSendOutcome | Error, object]>([
    ['a file the channel does not send', { kind: 'failed', reason: 'file_not_allowed', retryable: false }, { outcome: 'not_sent', reason: 'file_not_allowed', retryable: false }],
    ['one nobody knows of', { kind: 'failed', reason: 'outcome_unknown', retryable: false }, { outcome: 'unknown' }],
    ['one whose send threw', new Error('socket closed'), { outcome: 'unknown' }],
  ])('says what became of %s', async (_what, outcome, result) => {
    expect(await withFiles(async () => { if (outcome instanceof Error) throw outcome; return outcome })).toMatchObject({ ok: true, result })
  })

  it('knows neither files nor groups when its adapter has none', async () => {
    expect(await withFiles(undefined)).toMatchObject({ ok: false, error: { code: 'unknown_method' } })
    const { open, host } = start(chats(new Error('unused')).adapter, undefined, info)
    await open()
    expect(await host.ask('group.join', { account: 'h-1', invite: 'https://chat.example/AbC' })).toMatchObject({ ok: false, code: 'unknown_method' })
  })

  it.each<[string, GroupJoin, object]>([
    ['joined', { kind: 'joined', thread: { channelId: '1203@group', threadTs: '' }, name: 'g'.repeat(300), size: 12, already: false }, { kind: 'joined', thread: { conversationId: '1203@group', threadId: null }, name: 'g'.repeat(200), size: 12, already: false }],
    ['waiting', { kind: 'waiting', name: 'g'.repeat(300) }, { kind: 'waiting', name: 'g'.repeat(200) }],
    ['refused', { kind: 'failed', reason: 'invalid_invite', retryable: false }, { kind: 'failed', reason: 'invalid_invite', retryable: false }],
  ])('says what came of joining a group: %s', async (_what, join, result) => {
    const { adapter } = chats(new Error('unused'))
    const { createThreads } = adapter
    const invites: string[] = []
    adapter.createThreads = (config, context) => ({ ...createThreads(config, context), joinGroup: async (invite: string) => { invites.push(invite); return join } })
    const { open, host } = start(adapter, undefined, info)
    await open()
    expect(await host.ask('group.join', { account: 'h-1', invite: 'https://chat.example/AbC' })).toEqual({ ok: true, result })
    expect(invites).toEqual(['https://chat.example/AbC'])
  })

  it('says that a chat is a group', async () => {
    const { adapter } = scripted({ keepsUnlinked: true, chatOf: () => ({ channelId: '1203@group', threadTs: '', group: true }), addressOf: () => null })
    const { open, host } = start(adapter, undefined, info)
    await open()
    expect(await host.ask('chat.find', { account: 'h-1', to: '1203@group', ask: false })).toEqual({ ok: true, result: { outcome: 'found', thread: { conversationId: '1203@group', threadId: null }, address: null, group: true } })
  })

  it('finds a chat with and without asking the provider, and links the device', async () => {
    const { open, host } = start(chats(new Error('unused')).adapter, undefined, info)
    await open()
    expect(await host.ask('chat.find', { account: 'h-1', to: '+4915550000', ask: false })).toEqual({ ok: true, result: { outcome: 'found', thread: { conversationId: chat.channelId, threadId: null }, address: '+4915550000' } })
    expect(await host.ask('chat.find', { account: 'h-1', to: 'nobody', ask: false })).toEqual({ ok: true, result: { outcome: 'not_found' } })
    expect(await host.ask('chat.find', { account: 'h-1', to: '+4915550000', ask: true })).toEqual({ ok: true, result: { outcome: 'not_found' } })
    expect(await host.ask('link.status', { account: 'h-1' })).toEqual({ ok: true, result: { state: 'connected', phone: '+4915551111' } })
    expect(await host.ask('link.start', { account: 'h-1', method: 'code', phoneNumber: '+4915551111' })).toEqual({ ok: true, result: { state: 'linking', pairingCode: 'ABCD' } })
    expect(await host.ask('link.end', { account: 'h-1' })).toEqual({ ok: true, result: { confirmed: true } })
  })
})

describe('whose account it is', () => {
  const ask = async (over: Partial<ThreadAccount>) => {
    const { host, open } = start(scripted(over).adapter)
    await open()
    return host.ask('account.identity', { account: 'h-1' })
  }

  it('is told as the adapter says it', async () => {
    expect(await ask({ identity: async () => ({ kind: 'known', identity: 'north/kim' }) })).toEqual({ ok: true, result: { identity: 'north/kim' } })
  })

  it('cannot be told of an adapter that does not say it', async () => {
    expect(await ask({})).toEqual({ ok: false, code: 'unknown_method', retryable: false })
  })

  it.each([['rate_limited', true], ['access_revoked', false]] as const)('cannot be told now: %s', async (reason, retryable) => {
    expect(await ask({ identity: async () => ({ kind: 'unavailable', reason, retryable }) })).toEqual({ ok: false, code: reason, retryable })
  })

  it.each([['empty', ''], ['too long', 'x'.repeat(501)]])('is no answer when it is %s', async (_what, identity) => {
    expect(await ask({ identity: async () => ({ kind: 'known', identity }) })).toEqual({ ok: false, code: 'bad_answer', retryable: false })
  })

  it('is asked of an account that is open only, and by Pandos only', async () => {
    const { host } = start(scripted({ identity: async () => ({ kind: 'known', identity: 'north/kim' }) }).adapter)
    expect(await host.ask('account.identity', { account: 'h-1' })).toMatchObject({ ok: false, code: 'unknown_account' })
    expect(decodeFrame(encodeFrame({ v: 1, type: 'request', id: '1', method: 'account.identity', params: { account: 'h-1' } }), 'plugin')).toMatchObject({ ok: false, reason: 'unknown_method' })
  })
})

describe('the access token of an OAuth sign-in', () => {
  const asking = async (handle: FramePeerOptions['handle']) => {
    const { adapter, seen } = scripted()
    const { open } = start(adapter, handle)
    await open()
    return (refused?: string) => seen.context!.accessToken!(refused)
  }

  it('is asked of Pandos for the account and no other, each time', async () => {
    const asked: unknown[] = []
    const token = await asking(async ({ method, params }) => { asked.push([method, params]); return { token: `t-${asked.length}`, expiresAt: 1_800_000_000_000 } })
    expect(await token()).toEqual({ kind: 'token', token: 't-1', expiresAt: 1_800_000_000_000 })
    expect(await token('t-1')).toEqual({ kind: 'token', token: 't-2', expiresAt: 1_800_000_000_000 })
    expect(asked).toEqual([['credential.token', { account: 'h-1' }], ['credential.token', { account: 'h-1', refused: 't-1' }]])
  })

  it.each([
    ['access_revoked', false, 'access_revoked', false], ['unreachable', true, 'unreachable', true], ['rate_limited', true, 'rate_limited', true],
    ['busy', true, 'unreachable', true], ['unknown_method', false, 'bad_answer', false], ['unknown_account', false, 'bad_answer', false],
  ] as const)('says why there is none: %s', async (code, retryable, reason, again) => {
    const token = await asking(async () => { throw new ChannelError(code, retryable) })
    expect(await token()).toEqual({ kind: 'unavailable', reason, retryable: again })
  })

  it.each([{ token: '' , expiresAt: 1 }, { token: 'two\nlines', expiresAt: 1 }, { token: 'x' }, {}])('is none when the answer is no token', async (answer) => {
    const token = await asking(async () => answer)
    expect(await token()).toEqual({ kind: 'unavailable', reason: 'bad_answer', retryable: false })
  })
})
