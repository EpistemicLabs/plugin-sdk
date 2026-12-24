import { describe, expect, it, vi } from 'vitest'
import { callerOf, pandosHost } from '../src/host-client'
import { startTestPandos } from '../src/test-pandos'
import { hostClientCases } from './host-client-cases'
import { testCaller } from './test-caller'

hostClientCases({ describe, it, expect }, 'the Pandos of the test kit', async () => {
  const { publicKey, mint } = testCaller('notes')
  const pandos = await startTestPandos({ grants: ['chats', 'session-files'], pluginKey: 'a-key', publicKey, audience: 'notes' })
  return {
    url: pandos.url, keys: { granted: 'a-key', bare: 'b-key' }, caller: mint,
    files: () => pandos.files.map(({ name, content }) => ({ name, content: Buffer.from(content).toString() })),
    sent: () => pandos.calls.flatMap((call) => (call.call === 'send' && call.sent ? [{ to: call.to, text: call.text }] : [])),
    sentFiles: () => pandos.calls.flatMap((call) => (call.call === 'send-file' && call.sent ? [{ to: call.to, name: call.file.name, mimeType: call.file.mimeType, content: Buffer.from(call.file.data).toString('base64'), caption: call.caption }] : [])),
    joined: () => pandos.calls.flatMap((call) => (call.call === 'join-group' ? [call.invite] : [])),
    close: pandos.close,
  }
})

describe('how long Pandos gets to answer', () => {
  it('is longer for a file and a group: it waits for them itself', async () => {
    const waits = vi.spyOn(AbortSignal, 'timeout')
    try {
      const { chats } = pandosHost({ url: 'http://127.0.0.1:9', pluginKey: 'x' })
      const caller = { assertion: 'x', expiresAt: 0 }
      await chats.sendFile(caller, { to: '+49170', file: { name: 'a.txt', mimeType: 'text/plain', data: Uint8Array.from([65]) } })
      await chats.joinGroup(caller, { invite: 'x' })
      await chats.send(caller, { to: '+49170', text: 'Hi' })
      await chats.read(caller)
      expect(waits.mock.calls).toEqual([[110_000], [80_000], [60_000], [60_000]])
    } finally {
      waits.mockRestore()
    }
  })
})

describe('the caller of a tool call', () => {
  const { mint } = testCaller('notes')
  const of = (header: string | string[] | undefined) => callerOf({ requestInfo: { headers: { 'x-eml-caller': header } } })

  it('is the one the request names, with when it runs out', () => {
    const assertion = mint(false, { exp: 1_800_000_000 })
    expect(of(assertion)).toEqual({ assertion, expiresAt: 1_800_000_000_000 })
    expect(of([assertion, 'another'])).toEqual({ assertion, expiresAt: 1_800_000_000_000 })
  })

  it('is nobody when the request names none', () => {
    for (const header of [undefined, '', 'x', 'a.b.c', `a.${Buffer.from('{}').toString('base64url')}.c`, `a.${Buffer.from('null').toString('base64url')}.c`]) expect(of(header)).toBeNull()
    expect(callerOf({})).toBeNull()
  })
})
