import { describe, it, expect } from 'vitest'
import { decodeFrame, encodeFrame, helloProblem, MAX_FRAME_BYTES, MAX_STATE_WRITE, readResult, readSendOutcome, readThreadPage, refusalOf, startAfter, toThreadMessage, toWireMessage } from '../src/channel-protocol'
import type { Frame, WireMessage } from '../src/channel-protocol'
import type { ThreadMessage } from '../src/threads'

const message: WireMessage = {
  thread: { conversationId: 'room/7', threadId: 'n-900' }, messageId: 'n-917', cursor: '0000000917',
  sender: { kind: 'member', name: 'Kim' }, text: 'Friday works',
}
const chatMessage: WireMessage = { ...message, thread: { conversationId: 'room/7', threadId: null } }
const deliver: Frame = { v: 1, type: 'request', id: 'p-1', method: 'message.deliver', params: { account: 'h-1', message } }
const open: Frame = { v: 1, type: 'request', id: 'h-1', method: 'account.open', params: { account: 'h-1', settings: { region: 'north' }, secrets: { apiKey: 'placeholder' } } }
const image = { kind: 'image' as const, mimeType: 'image/png', data: 'AAAA' }
const wire = (value: unknown) => JSON.stringify(value)

describe('frames', () => {
  it('come back as they were sent, one per line', () => {
    const line = encodeFrame(deliver)
    expect(line.endsWith('\n')).toBe(true)
    expect(line.slice(0, -1)).not.toContain('\n')
    expect(decodeFrame(line, 'plugin')).toEqual({ ok: true, frame: deliver })
    expect(decodeFrame(encodeFrame(open), 'host')).toEqual({ ok: true, frame: open })
  })

  it('carries an image of the size the bridge takes today', () => {
    const data = Buffer.alloc(10 * 1024 * 1024, 7).toString('base64')
    const frame: Frame = { ...deliver, params: { account: 'h-1', message: { ...chatMessage, files: [{ kind: 'image', mimeType: 'image/png', data }] } } }
    expect(decodeFrame(encodeFrame(frame), 'plugin')).toMatchObject({ ok: true })
  })

  it('refuses a frame over the limit, on both ends', () => {
    const text = 'x'.repeat(MAX_FRAME_BYTES + 1)
    expect(() => encodeFrame({ v: 1, type: 'response', id: 'x', ok: true, result: { text } })).toThrow('too large')
    expect(decodeFrame(text, 'plugin')).toEqual({ ok: false, reason: 'too_large' })
  })

  it.each([
    ['text that is no JSON', 'Closing session', 'not_json'],
    ['another protocol version', wire({ ...deliver, v: 2 }), 'invalid'],
    ['parameters of another shape', wire({ ...deliver, params: { account: 'h-1' } }), 'invalid'],
    ['a cursor outside ASCII', wire({ ...deliver, params: { account: 'h-1', message: { ...message, cursor: 'ü' } } }), 'invalid'],
    ['bytes that are no base64', wire({ ...deliver, params: { account: 'h-1', message: { ...chatMessage, files: [{ kind: 'image', mimeType: 'image/png', data: '<svg>' }] } } }), 'invalid'],
    ['an image in a thread, which the bridge would drop', wire({ ...deliver, params: { account: 'h-1', message: { ...message, files: [image] } } }), 'invalid'],
    ['two images, which may not fit a frame', wire({ ...deliver, params: { account: 'h-1', message: { ...chatMessage, files: [image, image] } } }), 'invalid'],
    ['state with an entry that would be lost', `{"v":1,"type":"request","id":"p-1","method":"state.set","params":{"account":"h-1","entries":{"__proto__":"AAAA","key":"AAAA"}}}`, 'invalid'],
    ['more state than one write takes', wire({ ...deliver, method: 'state.set', params: { account: 'h-1', entries: Object.fromEntries(Array.from({ length: MAX_STATE_WRITE + 1 }, (_, n) => [`k${n}`, null])) } }), 'invalid'],
    ['an unknown method', wire({ ...deliver, method: 'space.list', params: {} }), 'unknown_method'],
    ['a prototype key as a method', wire({ ...deliver, method: 'constructor', params: {} }), 'unknown_method'],
  ])('refuses %s', (_what, line, reason) => {
    expect(decodeFrame(line, 'plugin')).toMatchObject({ ok: false, reason })
  })

  it.each([
    ['of the frame', { ...deliver, space: 'space-a' }],
    ['of a message, such as a task', { ...deliver, params: { account: 'h-1', message: { ...message, taskId: 'task-1' } } }],
  ])('drops a field the contract does not have: %s', (_what, frame) => {
    expect(decodeFrame(wire(frame), 'plugin')).toEqual({ ok: true, frame: deliver })
  })

  it('names what a refused frame was, so what waits for it can end', () => {
    expect(decodeFrame(wire({ ...deliver, v: 2 }), 'plugin')).toEqual({ ok: false, reason: 'invalid', type: 'request', id: 'p-1' })
    expect(decodeFrame(wire({ v: 1, type: 'response', id: 'h-3', ok: false, error: { code: 'new_code', retryable: true } }), 'plugin')).toEqual({ ok: false, reason: 'invalid', type: 'response', id: 'h-3' })
    expect(decodeFrame(wire({ v: 1, type: 'request', id: { a: 1 } }), 'plugin')).toEqual({ ok: false, reason: 'invalid' })
  })

  it.each([
    [wire({ ...deliver, method: 'space.list' }), 'unknown_method'],
    [wire({ ...deliver, params: {} }), 'invalid_request'],
  ])('answers a refused request once and for all', (line, code) => {
    const refused = decodeFrame(line, 'plugin')
    if (refused.ok) throw new Error('expected a refusal')
    const answer = refusalOf(refused)
    expect(answer).toEqual({ v: 1, type: 'response', id: 'p-1', ok: false, error: { code, retryable: false } })
    expect(decodeFrame(encodeFrame(answer!), 'host')).toMatchObject({ ok: true })
  })

  it.each(['no json', wire({ v: 1, type: 'response', id: 'h-3', ok: 'maybe' }), 'x'.repeat(MAX_FRAME_BYTES + 1)])('answers nothing to what is no request', (line) => {
    const refused = decodeFrame(line, 'plugin')
    if (refused.ok) throw new Error('expected a refusal')
    expect(refusalOf(refused)).toBeNull()
  })

  it('names the request a refusal answers, when it can', () => {
    expect(decodeFrame(wire({ ...deliver, method: 'space.list', params: {} }), 'plugin')).toEqual({ ok: false, reason: 'unknown_method', type: 'request', id: 'p-1' })
  })

  it('lets each side ask only what is its own to ask', () => {
    expect(decodeFrame(encodeFrame(open), 'plugin')).toMatchObject({ ok: false, reason: 'unknown_method' })
    expect(decodeFrame(encodeFrame(deliver), 'host')).toMatchObject({ ok: false, reason: 'unknown_method' })
  })

  it('lets a plugin ask for the access token of an account, and name no other sign-in, address or scope', () => {
    const ask = { v: 1, type: 'request', id: 'p-2', method: 'credential.token', params: { account: 'h-1' } }
    expect(decodeFrame(wire(ask), 'plugin')).toEqual({ ok: true, frame: ask })
    expect(decodeFrame(wire({ ...ask, params: { account: 'h-1', refused: 'a-token', signIn: 'other', tokenUrl: 'https://other.example', scope: 'all' } }), 'plugin')).toEqual({ ok: true, frame: { ...ask, params: { account: 'h-1', refused: 'a-token' } } })
    expect(decodeFrame(wire(ask), 'host')).toMatchObject({ ok: false, reason: 'unknown_method' })
    for (const params of [{}, { account: 'h-1', refused: '' }, { account: 'h-1', refused: 'two\nlines' }]) expect(decodeFrame(wire({ ...ask, params }), 'plugin')).toMatchObject({ ok: false, reason: 'invalid' })
  })

  it('takes a cancel from either side', () => {
    const cancel: Frame = { v: 1, type: 'cancel', id: 'h-9' }
    expect(decodeFrame(encodeFrame(cancel), 'host')).toEqual({ ok: true, frame: cancel })
    expect(decodeFrame(encodeFrame(cancel), 'plugin')).toEqual({ ok: true, frame: cancel })
  })
})

describe('readResult', () => {
  const response = (result: unknown) => ({ v: 1 as const, type: 'response' as const, id: 'x', ok: true as const, result })

  it('reads an answer by the method it answers', () => {
    expect(readResult('message.deliver', response({ outcome: 'stored' }))).toEqual({ ok: true, result: { outcome: 'stored' } })
    expect(readResult('message.deliver', response({ outcome: 'later' }))).toEqual({ ok: false, code: 'bad_answer', retryable: false })
  })

  it('hands on a failure with its code', () => {
    expect(readResult('thread.read', { v: 1, type: 'response', id: 'x', ok: false, error: { code: 'rate_limited', retryable: true } })).toEqual({ ok: false, code: 'rate_limited', retryable: true })
  })

  it.each([
    ['a QR code when connected', { state: 'connected', qr: 'x' }],
    ['a pairing code after a logout', { state: 'logged_out', pairingCode: 'ABCD-1234' }],
  ])('refuses a link status with %s', (_what, status) => {
    expect(readResult('link.start', response(status))).toMatchObject({ ok: false, code: 'bad_answer' })
  })

  it('takes a QR code while linking', () => {
    expect(readResult('link.start', response({ state: 'linking', qr: 'x' }))).toMatchObject({ ok: true })
  })
})

describe('link.start', () => {
  const start = (params: object) => decodeFrame(wire({ v: 1, type: 'request', id: 'h-1', method: 'link.start', params: { account: 'h-1', ...params } }), 'host')

  it('asks for a pairing code only with the phone it is for', () => {
    expect(start({ method: 'code' })).toMatchObject({ ok: false, reason: 'invalid' })
    expect(start({ method: 'code', phoneNumber: ' \t' })).toMatchObject({ ok: false, reason: 'invalid' })
    expect(start({ method: 'code', phoneNumber: '+4915550000' })).toMatchObject({ ok: true })
    expect(start({ method: 'qr' })).toMatchObject({ ok: true })
  })
})

describe('readSendOutcome', () => {
  const answered = (result: unknown) => ({ v: 1 as const, type: 'response' as const, id: 'x', ok: true as const, result })
  const sent = { outcome: 'sent', thread: message.thread, messageId: 'n-1', cursor: '0001' }

  it('hands on what the plugin says for sure', () => {
    expect(readSendOutcome(answered(sent))).toEqual(sent)
    expect(readSendOutcome(answered({ outcome: 'not_sent', reason: 'not_connected', retryable: true }))).toEqual({ outcome: 'not_sent', reason: 'not_connected', retryable: true })
  })

  it.each([
    ['an answer that cannot be read', answered({ ...sent, cursor: 'a b' })],
    ['no answer: the process ended or took too long', null],
    ...(['internal', 'unreachable', 'cancelled', 'busy', 'rate_limited', 'unknown_account'] as const).map((code): [string, Parameters<typeof readSendOutcome>[0]] => [`the retryable error ${code}`, { v: 1, type: 'response', id: 'x', ok: false, error: { code, retryable: true } }]),
  ])('counts %s as unknown, which is never sent again', (_what, response) => {
    expect(readSendOutcome(response)).toEqual({ outcome: 'unknown' })
  })
})

describe('readThreadPage', () => {
  const page = (cursors: string[], next: string | null) => ({ v: 1 as const, type: 'response' as const, id: 'x', ok: true as const, result: { outcome: 'read', messages: cursors.map((cursor) => ({ ...message, cursor })), next } })
  const after = (cursor: string | null) => ({ thread: message.thread, after: cursor })

  it('reads a chat linked before its first message from the start', () => {
    expect(startAfter('')).toBeNull()
    expect(startAfter('0005')).toBe('0005')
    const ask = decodeFrame(encodeFrame({ v: 1, type: 'request', id: 'h-1', method: 'thread.read', params: { account: 'h-1', thread: chatMessage.thread, after: startAfter('') } }), 'host')
    expect(ask).toMatchObject({ ok: true })
    expect(readThreadPage(page(['0001', '0002'], null), after(null))).toMatchObject({ ok: true })
  })

  it('goes on after a page that holds nothing to show', () => {
    expect(readThreadPage(page([], '0009'), after('0005'))).toMatchObject({ ok: true, result: { next: '0009' } })
  })

  it.each([
    ['a next page that starts where this one did', [], '0005'],
    ['a next page before its last message', ['0006', '0008'], '0007'],
    ['a message from before', ['0004'], null],
    ['messages out of order', ['0008', '0006'], null],
    ['a message twice', ['0006', '0006'], null],
  ])('refuses %s: it would be asked for without end, or skip some', (_what, cursors, next) => {
    expect(readThreadPage(page(cursors, next), after('0005'))).toEqual({ ok: false, code: 'bad_answer', retryable: false })
  })

  it('hands on a failure and a thread that is gone', () => {
    expect(readThreadPage({ v: 1, type: 'response', id: 'x', ok: false, error: { code: 'rate_limited', retryable: true } }, after(null))).toEqual({ ok: false, code: 'rate_limited', retryable: true })
    expect(readThreadPage({ v: 1, type: 'response', id: 'x', ok: true, result: { outcome: 'gone' } }, after(null))).toEqual({ ok: true, result: { outcome: 'gone' } })
  })

  it.each([
    ['another conversation', { conversationId: 'room/8', threadId: 'n-900' }],
    ['another thread', { conversationId: 'room/7', threadId: 'n-901' }],
    ['the conversation without its thread', { conversationId: 'room/7', threadId: null }],
  ])('refuses a page with a message of %s', (_what, thread) => {
    expect(readThreadPage(page(['0006', '0007'], null), { thread, after: null })).toEqual({ ok: false, code: 'bad_answer', retryable: false })
  })
})

describe('helloProblem', () => {
  const expected = { pluginId: 'field-notes', version: '0.3.0', protocols: [1, 2], capabilities: ['threads' as const] }
  const answer = { protocol: 1, pluginId: 'field-notes', version: '0.3.0', capabilities: ['threads' as const] }

  it('finds none in the answer of the installed plugin', () => {
    expect(helloProblem(expected, [1], answer)).toBeNull()
  })

  it('refuses a protocol the host did not offer, though the plugin speaks it', () => {
    expect(helloProblem(expected, [1], { ...answer, protocol: 2 })).toBe('protocol')
  })

  it('refuses a capability said twice in place of a missing one', () => {
    const two = { ...expected, capabilities: ['chats' as const, 'device-link' as const] }
    expect(helloProblem(two, [1], { ...answer, capabilities: ['chats', 'chats'] })).toBe('capabilities')
    expect(readResult('plugin.hello', { v: 1, type: 'response', id: 'x', ok: true, result: { ...answer, capabilities: ['threads', 'threads'] } })).toMatchObject({ ok: false })
  })

  it.each([
    [{ protocol: 3 }, 'protocol'],
    [{ pluginId: 'slack' }, 'plugin'],
    [{ version: '0.4.0' }, 'version'],
    [{ capabilities: ['threads' as const, 'device-link' as const] }, 'capabilities'],
    [{ capabilities: [] }, 'capabilities'],
  ])('refuses %j', (over, problem) => {
    expect(helloProblem(expected, [1], { ...answer, ...over })).toBe(problem)
  })
})

describe('messages of today’s adapters', () => {
  it.each<[string, ThreadMessage]>([
    ['Slack', { thread: { channelId: 'C1', threadTs: '1764480000.000100' }, ts: '1764480001.000100', sender: { kind: 'member', name: 'Kim' }, text: 'Friday' }],
    ['WhatsApp', { thread: { channelId: '4915550000@s.whatsapp.net', threadTs: '' }, ts: '1764480001.ABC', sender: { kind: 'contact', name: 'Kim', address: '+4915550000' }, text: '', files: [{ kind: 'image', mimeType: 'image/png', data: Uint8Array.from([1, 2, 255]) }] }],
  ])('go over the wire and back unchanged: %s', (_what, original) => {
    const frame = decodeFrame(encodeFrame({ v: 1, type: 'request', id: '1', method: 'message.deliver', params: { account: 'h', message: toWireMessage(original) } }), 'plugin')
    if (!frame.ok || frame.frame.type !== 'request' || frame.frame.method !== 'message.deliver') throw new Error('expected a delivery')
    expect(toThreadMessage(frame.frame.params.message)).toEqual(original)
  })

  const overTheWire = (original: ThreadMessage) => {
    const read = decodeFrame(encodeFrame({ v: 1, type: 'request', id: '1', method: 'message.deliver', params: { account: 'h', message: toWireMessage(original) } }), 'plugin')
    if (!read.ok || read.frame.type !== 'request' || read.frame.method !== 'message.deliver') throw new Error('refused')
    return toThreadMessage(read.frame.params.message)
  }
  const chat = { channelId: '4915550000@s.whatsapp.net', threadTs: '' }

  // The sender chooses these: a refused message would hold up every later one of the account.
  it('cuts what a sender made too long, and says so in the text', () => {
    const hostile = overTheWire({ thread: chat, ts: '1.A', sender: { kind: 'contact', name: 'n'.repeat(500) }, text: 'x'.repeat(300_000), files: [{ kind: 'image', mimeType: 'm'.repeat(500), data: Uint8Array.from([1]) }] })
    expect(hostile.sender.name).toHaveLength(200)
    expect(hostile.text.length).toBeLessThanOrEqual(200_000)
    expect(hostile.text.endsWith('[message cut]')).toBe(true)
    expect(hostile.files?.[0].mimeType).toHaveLength(100)
  })

  it('writes an id with other characters as the same cursor each time, and two ids as two', () => {
    const cursorOf = (ts: string) => overTheWire({ thread: chat, ts, sender: { kind: 'contact', name: 'Kim' }, text: '' }).ts
    const ids = ['1.a b', '1.a%20b', '1.ä', '1.a\nb', `1.${'z'.repeat(400)}`, `1.${'z'.repeat(401)}`]
    expect(ids.map(cursorOf)).toEqual(ids.map(cursorOf))
    expect(new Set(ids.map(cursorOf)).size).toBe(ids.length)
    // What today's store holds already stays the same, also where it looks like an id written in codes.
    for (const kept of ['1764480001.ABC', '1764480001.A%20B', '1764480000.000100']) expect(cursorOf(kept)).toBe(kept)
    // Reading goes on from a stored id under the cursor its message has.
    for (const ts of ids) expect(startAfter(ts)).toBe(cursorOf(ts))
  })

  it('stores a message of another provider under its cursor, which sorts, not its id, which may not', () => {
    expect(toThreadMessage(message)).toMatchObject({ thread: { channelId: 'room/7', threadTs: 'n-900' }, ts: '0000000917' })
  })
})
