import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { channelPartContract, sendOutcomeOf, startTestTools, toolPartContract, type TestTools } from '@engramprotocol/channel-bridge-sdk/testing'
import { startFakeService } from './fake-service'

// The built package, each part in a process of its own as Pandos runs it, against a made-up service.
const manifest = 'package/plugin.json'

toolPartContract({ describe, it, expect }, 'Field Notes', { manifest, values: { apiKey: 'made-up-key', service: 'http://127.0.0.1:9' } })

channelPartContract({ describe, it, expect }, 'Field Notes', async () => {
  const service = await startFakeService()
  const threads = new Map<string, string>()
  return {
    manifest,
    values: service.values,
    write: async (room, text) => {
      const note = service.write(room, text, threads.get(room) ?? null)
      threads.set(room, note.thread)
      return { channelId: room, threadTs: note.thread }
    },
    close: service.close,
  }
})

describe('the tools', () => {
  let service: Awaited<ReturnType<typeof startFakeService>>
  let tools: TestTools
  beforeAll(async () => {
    service = await startFakeService()
    tools = await startTestTools({ manifest, values: service.values })
  })
  afterAll(async () => {
    await tools.stop()
    await service.close()
  })

  it('post_note says which note it posted, so replies find the task', async () => {
    const outcome = sendOutcomeOf(await tools.call('post_note', { room: 'garden', text: 'Is the gate open?' }))
    const note = service.notes.at(-1)
    expect(note).toMatchObject({ room: 'garden', text: 'Is the gate open?', own: true })
    expect(outcome).toEqual({ kind: 'sent', receipt: { version: 1, outcome: 'sent', conversationId: 'garden', threadId: note?.thread, messageId: note?.id, cursor: note?.id, url: null } })
  })

  it('post_note says nothing went out only when it is sure', async () => {
    expect(sendOutcomeOf(await tools.call('post_note', { room: 'closed', text: 'Hello' }))).toEqual({ kind: 'not_sent' })
    expect(sendOutcomeOf(await tools.call('post_note', { room: 'garden' }))).toEqual({ kind: 'not_sent' })
    for (const room of ['breaks', 'moved', 'slow']) {
      const before = service.notes.length
      expect(sendOutcomeOf(await tools.call('post_note', { room, text: 'Hello' }))).toEqual({ kind: 'unknown' })
      expect(service.notes.length - before).toBe(1)
    }
  })

  it('read_thread reads a thread', async () => {
    const { thread } = service.write('shed', 'The key is under the pot')
    expect((await tools.call('read_thread', { room: 'shed', thread })).content[0]?.text).toBe('[{"author":"Kim","text":"The key is under the pot"}]')
  })
})
