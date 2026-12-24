import { PassThrough } from 'stream'
import { describe, it, expect, vi } from 'vitest'
import { ChannelError, FramePeer } from '../src/frame-peer'
import type { FramePeerOptions } from '../src/frame-peer'
import { encodeFrame, MAX_FRAME_BYTES } from '../src/channel-protocol'

const NO_HANDLER: FramePeerOptions['handle'] = async () => { throw new ChannelError('internal', false) }

/** A host and a plugin on two pipes in memory. */
function pair(over: { host?: Partial<FramePeerOptions>; plugin?: Partial<FramePeerOptions> } = {}) {
  const [toPlugin, toHost] = [new PassThrough(), new PassThrough()]
  const closed = { host: vi.fn(), plugin: vi.fn() }
  const host = new FramePeer({ side: 'host', input: toHost, output: toPlugin, handle: NO_HANDLER, onClosed: closed.host, ...over.host })
  const plugin = new FramePeer({ side: 'plugin', input: toPlugin, output: toHost, handle: NO_HANDLER, onClosed: closed.plugin, ...over.plugin })
  return { host, plugin, toPlugin, toHost, closed }
}

describe('FramePeer', () => {
  it('answers requests of both sides at once, each by its own id', async () => {
    const { host, plugin } = pair({
      plugin: { handle: async (request) => { if (request.method === 'account.open') await new Promise((done) => setTimeout(done, 20)); return {} } },
      host: { handle: async (request) => (request.method === 'message.wanted' ? { wanted: request.params.thread.conversationId === 'a' } : {}) },
    })
    const thread = (conversationId: string) => ({ account: 'h', thread: { conversationId, threadId: null } })
    expect(await Promise.all([
      host.ask('account.open', { account: 'h', settings: {}, secrets: {} }),
      host.ask('account.close', { account: 'h' }),
      plugin.ask('message.wanted', thread('a')),
      plugin.ask('message.wanted', thread('b')),
    ])).toEqual([{ ok: true, result: {} }, { ok: true, result: {} }, { ok: true, result: { wanted: true } }, { ok: true, result: { wanted: false } }])
  })

  it('reads frames however the pipe cuts them, also inside a character', async () => {
    const { toPlugin, toHost } = pair({ host: { handle: async (request) => ({ wanted: request.method === 'message.wanted' && request.params.thread.conversationId === 'zoë' }) } })
    const written: Buffer[] = []
    toPlugin.on('data', (data: Buffer) => written.push(data))
    const bytes = Buffer.from(encodeFrame({ v: 1, type: 'request', id: '1', method: 'message.wanted', params: { account: 'h', thread: { conversationId: 'zoë', threadId: null } } }))
    for (const byte of bytes) toHost.write(Buffer.from([byte]))
    await vi.waitFor(() => expect(Buffer.concat(written).toString()).toContain('"wanted":true'))
  })

  it('hands on the code of a failure, and calls an unexpected one internal without its text', async () => {
    const { host } = pair({ plugin: { handle: async (request) => { throw request.method === 'account.close' ? new ChannelError('rate_limited', true) : new Error('token xyz was refused') } } })
    expect(await host.ask('account.close', { account: 'h' })).toEqual({ ok: false, code: 'rate_limited', retryable: true })
    expect(await host.request('link.end', { account: 'h' })).toEqual({ v: 1, type: 'response', id: expect.any(String) as string, ok: false, error: { code: 'internal', retryable: true } })
  })

  it('gives up on a request after its time, tells the other side, and takes no late answer', async () => {
    let aborted = false
    const { host } = pair({ plugin: { handle: (_request, signal) => new Promise((done) => signal.addEventListener('abort', () => { aborted = true; done({}) })) } })
    expect(await host.request('account.close', { account: 'h' }, { timeoutMs: 10 })).toBeNull()
    await vi.waitFor(() => expect(aborted).toBe(true))
  })

  it('gives up on a request once nobody waits for it, and never sends one nobody waited for', async () => {
    const seen: AbortSignal[] = []
    const { host } = pair({ plugin: { handle: (_request, signal) => new Promise((done) => { seen.push(signal); signal.addEventListener('abort', () => done({})) }) } })
    const stopping = new AbortController()
    const asked = host.exchange('account.close', { account: 'h' }, { signal: stopping.signal })
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    stopping.abort()
    expect(await asked).toEqual({ issued: true, response: null })
    await vi.waitFor(() => expect(seen[0]?.aborted).toBe(true))
    expect(await host.exchange('account.close', { account: 'h' }, { signal: stopping.signal })).toEqual({ issued: false, response: null })
    expect(seen).toHaveLength(1)
  })

  it('answers what is open with nothing when the pipe ends, and everything asked after', async () => {
    const { host, toHost, closed } = pair({ plugin: { handle: () => new Promise(() => undefined) } })
    const open = host.request('account.close', { account: 'h' })
    toHost.end()
    expect(await open).toBeNull()
    expect(await host.request('account.close', { account: 'h' })).toBeNull()
    expect(closed.host).toHaveBeenCalledExactlyOnceWith('ended')
  })

  it.each([['text that is no JSON', 'Connected!\n', 'bad_line'], ['a line without an end', 'x'.repeat(MAX_FRAME_BYTES + 1), 'bad_line']])('ends the connection at %s', async (_what, text, reason) => {
    const { toHost, closed } = pair()
    toHost.write(text)
    await vi.waitFor(() => expect(closed.host).toHaveBeenCalledExactlyOnceWith(reason))
  })

  it('refuses a request it cannot take, and goes on', async () => {
    const { host, toPlugin, toHost } = pair({ plugin: { handle: async () => ({}) } })
    const answers: string[] = []
    toHost.on('data', (data: Buffer) => answers.push(data.toString()))
    toPlugin.write(`${JSON.stringify({ v: 1, type: 'request', id: 'x', method: 'account.close', params: {} })}\n`)
    expect(await host.ask('account.close', { account: 'h' })).toMatchObject({ ok: true })
    expect(answers.join('')).toContain('"id":"x","ok":false,"error":{"code":"invalid_request","retryable":false}')
  })

  it('ends a request whose answer cannot be read, instead of waiting for it', async () => {
    const { host, toPlugin, toHost } = pair({ plugin: { handle: () => new Promise(() => undefined) } })
    const asked = new Promise<string>((done) => toPlugin.once('data', (data: Buffer) => done((JSON.parse(data.toString()) as { id: string }).id)))
    const answer = host.ask('account.close', { account: 'h' })
    toHost.write(`${JSON.stringify({ v: 1, type: 'response', id: await asked, ok: false, error: { code: 'made_up', retryable: true } })}\n`)
    expect(await answer).toEqual({ ok: false, code: 'bad_answer', retryable: false })
  })

  it('holds back what the other side could not take at once, so none is refused as busy', async () => {
    let [now, most] = [0, 0]
    const { host } = pair({ plugin: { handle: async () => { most = Math.max(most, ++now); await new Promise((done) => setTimeout(done, 1)); now -= 1; return {} } } })
    const answers = await Promise.all(Array.from({ length: 300 }, () => host.ask('account.close', { account: 'h' })))
    expect(answers.every((answer) => answer.ok)).toBe(true)
    expect(most).toBeGreaterThan(1)
  })

  it('never sends a request whose time ran out while it was held back', async () => {
    const seen: string[] = []
    let open: (() => void) | undefined
    const gate = new Promise<void>((done) => { open = done })
    const { host } = pair({ plugin: { maxOpen: 100, handle: async (request) => { seen.push(request.method); await gate; return {} } } })
    const first = Array.from({ length: 32 }, () => host.ask('account.close', { account: 'h' }))
    expect(await host.request('link.end', { account: 'h' }, { timeoutMs: 10 })).toBeNull()
    open?.()
    await Promise.all(first)
    expect(await host.ask('account.close', { account: 'h' })).toMatchObject({ ok: true })
    expect(seen).not.toContain('link.end')
  })

  it('takes only so many requests at once and calls itself busy for more', async () => {
    let open: (() => void) | undefined
    const gate = new Promise<void>((done) => { open = done })
    const { host } = pair({ plugin: { maxOpen: 2, handle: async () => { await gate; return {} } } })
    const asked = [1, 2, 3].map(() => host.ask('account.close', { account: 'h' }))
    expect(await asked[2]).toEqual({ ok: false, code: 'busy', retryable: true })
    open?.()
    expect(await Promise.all(asked.slice(0, 2))).toEqual([{ ok: true, result: {} }, { ok: true, result: {} }])
  })

  it('answers with a failure when a result does not fit a frame', async () => {
    const { host } = pair({ plugin: { handle: async () => ({ text: 'x'.repeat(MAX_FRAME_BYTES) }) } })
    expect(await host.ask('account.close', { account: 'h' })).toEqual({ ok: false, code: 'internal', retryable: false })
  })

  it('answers a cancelled request at once, and not again when its work ends', async () => {
    let finish: (() => void) | undefined
    const { toPlugin, toHost } = pair({ plugin: { handle: () => new Promise((done) => { finish = () => done({}) }) } })
    const answers: string[] = []
    toHost.on('data', (data: Buffer) => answers.push(data.toString()))
    toPlugin.write(encodeFrame({ v: 1, type: 'request', id: 'x', method: 'account.close', params: { account: 'h' } }))
    toPlugin.write(encodeFrame({ v: 1, type: 'cancel', id: 'x' }))
    await vi.waitFor(() => expect(answers.join('')).toContain('"code":"cancelled"'))
    finish?.()
    await new Promise((done) => setTimeout(done, 10))
    expect(answers.join('').trim().split('\n')).toHaveLength(1)
  })

  it('ends the connection when an id is used for two open requests', async () => {
    const { toPlugin, closed } = pair({ plugin: { handle: () => new Promise(() => undefined) } })
    const request = encodeFrame({ v: 1, type: 'request', id: 'x', method: 'account.close', params: { account: 'h' } })
    toPlugin.write(request + request)
    await vi.waitFor(() => expect(closed.plugin).toHaveBeenCalledExactlyOnceWith('bad_line'))
  })

  it('writes one request after the other to a side that reads slowly, and goes on when it reads again', async () => {
    const [input, output] = [new PassThrough(), new PassThrough()]
    const peer = new FramePeer({ side: 'host', input, output, handle: NO_HANDLER, onClosed: () => undefined })
    const text = 'x'.repeat(MAX_FRAME_BYTES - 1024)
    const asked = Array.from({ length: 6 }, () => peer.exchange('message.send', { account: 'h', to: 'a', text }, { timeoutMs: 50 }))
    expect(output.writableLength + output.readableLength).toBeLessThan(2 * MAX_FRAME_BYTES)
    // More than may wait here: refused at once, and known not to have gone out, as are those whose time ran out here.
    expect(await asked[5]).toMatchObject({ issued: false, response: { ok: false, error: { code: 'busy', retryable: true } } })
    expect((await Promise.all(asked)).map(({ issued }) => issued)).toEqual([true, false, false, false, false, false])
    const written: Buffer[] = []
    const next = peer.exchange('account.close', { account: 'h' }, { timeoutMs: 500 })
    output.on('data', (chunk: Buffer) => written.push(chunk))
    await vi.waitFor(() => expect(Buffer.concat(written).toString()).toContain('account.close'))
    input.write(encodeFrame({ v: 1, type: 'response', id: '7', ok: true, result: {} }))
    expect(await next).toMatchObject({ issued: true, response: { ok: true } })
  })

  it('takes only so many requests to wait, and calls itself busy for more', async () => {
    const { host } = pair({ plugin: { handle: () => new Promise(() => undefined) } })
    const asked = Array.from({ length: 32 + 1_024 + 1 }, (_, n) => host.exchange('account.close', { account: 'h' }, { timeoutMs: n < 32 ? 400 : 50 }))
    expect(await asked.at(-1)).toMatchObject({ issued: false, response: { error: { code: 'busy' } } })
    const answers = await Promise.all(asked)
    expect(answers.filter(({ issued }) => issued)).toHaveLength(32)
  })

  it('takes no answer to a request that still waits here', async () => {
    const [input, output] = [new PassThrough(), new PassThrough()]
    const peer = new FramePeer({ side: 'host', input, output, handle: NO_HANDLER, onClosed: () => undefined })
    const asked = Array.from({ length: 33 }, (_, n) => peer.exchange('account.close', { account: 'h' }, { timeoutMs: n < 32 ? 200 : 50 }))
    input.write(encodeFrame({ v: 1, type: 'response', id: '33', ok: true, result: {} }))
    expect(await asked[32]).toEqual({ issued: false, response: null })
  })

  it('ends when what the other side gave up on never ends, and answers to the last', async () => {
    let hang = true
    const { host, closed } = pair({ plugin: { handle: () => (hang ? new Promise(() => undefined) : Promise.resolve({})) } })
    const batch = (length: number) => Promise.all(Array.from({ length }, () => host.request('account.close', { account: 'h' }, { timeoutMs: 20 })))
    await batch(31)
    hang = false
    expect(await batch(32)).toMatchObject(Array(32).fill({ ok: true }))
    expect(closed.plugin).not.toHaveBeenCalled()
    hang = true
    await batch(1)
    await vi.waitFor(() => expect(closed.plugin).toHaveBeenCalledExactlyOnceWith('hung'))
  })

  it('gives up on a side that asks and reads no answer, instead of filling the memory', async () => {
    const [input, onClosed] = [new PassThrough(), vi.fn()]
    new FramePeer({ side: 'plugin', input, output: new PassThrough(), handle: async () => ({ text: 'x'.repeat(MAX_FRAME_BYTES - 1024) }), onClosed })
    for (let id = 1; id <= 6; id++) input.write(encodeFrame({ v: 1, type: 'request', id: String(id), method: 'account.close', params: { account: 'h' } }))
    await vi.waitFor(() => expect(onClosed).toHaveBeenCalledExactlyOnceWith('stuck'))
  })
})
