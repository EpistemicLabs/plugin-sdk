import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { manifestProblems } from '@pandos.ai/plugin-sdk/manifest'
import { channelPartContract, startTestChannel, startTestTools, toolPartContract, type TestTools } from '@pandos.ai/plugin-sdk/testing'
import { HotlineService } from '../src/service'
import { startFakeService } from './fake-service'

// The built package, each part in a process of its own as Pandos runs it, against a made-up service and a made-up Pandos.
const manifest = 'package/plugin.json'

toolPartContract({ describe, it, expect }, 'Hotline', { manifest, values: { apiKey: 'made-up-key', service: 'http://127.0.0.1:9' } })

channelPartContract({ describe, it, expect }, 'Hotline', async () => {
  const service = await startFakeService()
  return {
    manifest, values: service.values, close: service.close,
    write: async (person, text) => { service.write(person, text); return { channelId: person, threadTs: '' } },
  }
})

it('has a plugin.json Pandos takes', () => {
  expect(manifestProblems(JSON.parse(readFileSync(manifest, 'utf8')))).toEqual([])
})

describe('the tools', () => {
  let service: Awaited<ReturnType<typeof startFakeService>>
  let tools: TestTools
  beforeEach(async () => {
    service = await startFakeService()
    tools = await startTestTools({ manifest, values: service.values })
  })
  afterEach(async () => { await tools.stop(); await service.close() })
  const ask = async (tool: string, input: Record<string, unknown>) => {
    const { content, isError = false } = await tools.call(tool, input)
    return { text: content[0]?.text ?? '', isError }
  }

  it('have Pandos send, read, find and link', async () => {
    tools.pandos.answer('read', 'kim: Is anyone there?')
    expect(await ask('write_to', { person: 'kim', text: 'Hello' })).toEqual({ text: 'Sent.', isError: false })
    expect(await ask('read_chat', {})).toEqual({ text: 'kim: Is anyone there?', isError: false })
    await ask('find_person', { query: 'ki' })
    await ask('take_chat', { person: 'kim' })
    expect(tools.pandos.calls).toMatchObject([{ call: 'send', to: 'kim', text: 'Hello', sent: true }, { call: 'read', chat: null }, { call: 'find', query: 'ki' }, { call: 'link', chat: 'kim' }])
  })

  it('send a message whose answer got lost only once', async () => {
    tools.pandos.next('lost')
    const { text, isError } = await ask('write_to', { person: 'kim', text: 'Hello' })
    expect(isError).toBe(true)
    await ask('write_to', { person: 'kim', text: 'Hello', send_id: /send_id: (\S+)/.exec(text)?.[1] })
    expect(tools.pandos.calls.map((call) => call.call === 'send' && call.sent)).toEqual([true, false])
  })

  it('save a file for the session that asks', async () => {
    service.files.set('f-1', { name: 'plan ü.txt', content: 'Meet at ten' })
    expect(await ask('save_file', { file: 'f-1' })).toEqual({ text: expect.stringContaining('Saved plan ü.txt (11 bytes): ') as string, isError: false })
    expect(tools.pandos.files.map(({ name, content }) => [name, Buffer.from(content).toString()])).toEqual([['plan ü.txt', 'Meet at ten']])
  })

  it('say when a file was not saved', async () => {
    service.files.set('empty', { name: 'a.txt', content: '' }).set('f-1', { name: 'b.txt', content: 'x' })
    expect(await ask('save_file', { file: 'none' })).toEqual({ text: 'Hotline has no such file.', isError: true })
    expect(await ask('save_file', { file: 'empty' })).toEqual({ text: 'The file is empty.', isError: true })
    for (const [fault, said] of [['refused', 'did not take'], ['lost', 'not known']] as const) {
      tools.pandos.next(fault)
      expect(await ask('save_file', { file: 'f-1' })).toEqual({ text: expect.stringContaining(said) as string, isError: true })
    }
  })
})

it('gives up on a file the service stops sending', async () => {
  const service = await startFakeService()
  const { apiKey, service: address } = service.values
  service.files.set('stuck', { name: 'a.txt', content: 'half' })
  const { body } = await new HotlineService(address, apiKey, 200).file('stuck')
  await expect(new Response(body).text()).rejects.toThrow()
  await service.close()
})

describe('the channel', () => {
  it('sends for Pandos, and says what became of the message', async () => {
    const service = await startFakeService()
    const channel = await startTestChannel({ manifest, values: service.values })
    expect(await channel.chats.send('kim', 'Hello')).toMatchObject({ kind: 'sent', thread: { channelId: 'kim', threadTs: '' }, address: 'kim' })
    expect(await channel.chats.send('nobody', 'Hello')).toMatchObject({ kind: 'failed', reason: 'not_on_channel' })
    expect(await channel.chats.send('broken', 'Hello')).toMatchObject({ kind: 'failed', reason: 'outcome_unknown' })
    expect(await channel.chats.find('kim')).toEqual({ thread: { channelId: 'kim', threadTs: '' }, address: 'kim' })
    expect(await channel.chats.find('+49 170')).toBeNull()
    await channel.stop()
    await service.close()
  })
})
