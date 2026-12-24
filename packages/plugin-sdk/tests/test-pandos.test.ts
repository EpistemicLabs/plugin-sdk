import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startTestTools } from '../src/testing'
import type { TestTools } from '../src/testing'

// A tool server that calls Pandos back, against the made-up Pandos startTestTools gives it.

const manifest = join(__dirname, 'fixtures/notes-host/plugin.json')
let tools: TestTools
const text = async (tool: string, input: Record<string, unknown>) => {
  const { content, isError } = await tools.call(tool, input)
  return [content[0]?.text, isError ?? false]
}

describe('the Pandos a tool server calls back', () => {
  beforeEach(async () => { tools = await startTestTools({ manifest, values: { apiKey: 'placeholder' } }) })
  afterEach(async () => { await tools.stop() })

  it('keeps the files and the calls it got, each from the caller of its own tool call', async () => {
    expect(JSON.parse(String((await text('save', { name: 'note.txt', text: 'Rain' }))[0]))).toMatchObject({ outcome: 'saved', name: 'note.txt', size: 4 })
    expect(await text('write', { to: '+49170', text: 'Hello' })).toEqual(['Sent.', false])
    await text('read', {})
    await text('find', { query: 'Kim' })
    await text('link', { chat: 'c-1' })
    expect(tools.pandos.files.map(({ name, content }) => [name, Buffer.from(content).toString()])).toEqual([['note.txt', 'Rain']])
    expect(tools.pandos.calls).toEqual([
      { call: 'send', to: '+49170', text: 'Hello', sendId: expect.any(String) as string, sent: true },
      { call: 'read', chat: null, limit: 30 }, { call: 'find', query: 'Kim' }, { call: 'link', chat: 'c-1' },
    ])
  })

  it('takes a file for a chat and an invitation, and plays a Pandos from before them', async () => {
    const file = { name: 'plan.txt', mimeType: 'text/plain', data: Buffer.from('Rain').toString('base64') }
    expect(await text('sendFile', { to: '+49170', file, caption: 'as agreed' })).toEqual(['Sent.', false])
    expect(await text('join', { invite: 'https://chat.example/AbC' })).toEqual(['Joined.', false])
    const taken = [
      { call: 'send-file', to: '+49170', file: { name: 'plan.txt', mimeType: 'text/plain', data: Uint8Array.from(Buffer.from('Rain')) }, caption: 'as agreed', sendId: expect.any(String) as string, sent: true },
      { call: 'join-group', invite: 'https://chat.example/AbC' },
    ]
    expect(tools.pandos.calls).toEqual(taken)
    for (const [tool, input] of [['sendFile', { to: '+49170', file }], ['join', { invite: 'x' }]] as const) {
      tools.pandos.next('older')
      expect(await text(tool, input)).toEqual([expect.stringContaining('This Pandos cannot'), true])
    }
    expect(tools.pandos.calls).toEqual(taken)
    // It knows the calls there were before.
    tools.pandos.next('older')
    expect(await text('read', {})).toEqual(['No messages in the chat.', false])
  })

  it('answers what the test tells it to', async () => {
    tools.pandos.answer('read', 'Kim: Is it raining?')
    tools.pandos.answer('send', 'That number is not there.', true)
    expect(await text('read', {})).toEqual(['Kim: Is it raining?', false])
    expect(await text('write', { to: '+49170', text: 'Hello' })).toEqual(['That number is not there.', true])
    expect(tools.pandos.calls.at(-1)).toMatchObject({ sent: false })
  })

  it('refuses the next call, or loses its answer, when the test says so', async () => {
    for (const [fault, said] of [['refused', 'missing, wrong or run out'], ['expired', 'missing, wrong or run out'], ['reused', 'used already']] as const) {
      tools.pandos.next(fault)
      expect(await text('write', { to: '+49170', text: 'Hello' })).toEqual([expect.stringContaining(said), true])
      tools.pandos.next(fault)
      expect((await text('save', { name: 'a', text: 'x' }))[0]).toContain('"status":403')
    }
    expect([tools.pandos.calls, tools.pandos.files]).toEqual([[], []])
    tools.pandos.next('lost')
    const [lost] = await text('write', { to: '+49170', text: 'Hello' })
    const sendId = /send_id: (\S+)$/.exec(String(lost))?.[1]
    expect(await text('write', { to: '+49170', text: 'Hello', sendId })).toEqual(['Sent.', false])
    expect(tools.pandos.calls.map((call) => call.call === 'send' && call.sent)).toEqual([true, false])
    // Under the same id, another message is not sent.
    expect(await text('write', { to: '+49170', text: 'Another', sendId })).toEqual([expect.stringContaining('different message'), true])
  })

  it('takes a caller once, as Pandos does', async () => {
    expect(await text('keep', { chat: 'c-1' })).toEqual(['Linked.', false])
    expect(await text('keep', { chat: 'c-1' })).toEqual([expect.stringContaining('used already'), true])
  })
})

it('is not there for a plugin without the grants', async () => {
  tools = await startTestTools({ manifest: join(__dirname, 'fixtures/notes-host/plugin-bare.json'), values: { apiKey: 'placeholder' } })
  expect(await text('find', { query: 'Kim' })).toEqual(['no way back', true])
  await tools.stop()
})
