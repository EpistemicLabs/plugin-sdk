import { afterEach, describe, expect, it, vi } from 'vitest'
import { callerOf, pandosHost } from '../src/host-client'
import { startTestPandos } from '../src/test-pandos'
import type { AccessToken } from '../src/access-token'
import type { ChannelUnavailable } from '../src/unavailable'
import { hostClientCases } from './host-client-cases'
import type { PandosUnderTest } from './host-client-cases'
import { testCaller } from './test-caller'

hostClientCases({ describe, it, expect }, 'the Pandos of the test kit', async () => {
  const { publicKey, mint } = testCaller('notes')
  const asked: (string | null)[] = []
  let next: AccessToken | ChannelUnavailable = { kind: 'token', token: 'made-up', expiresAt: 0 }
  const pandos = await startTestPandos({
    grants: ['chats', 'session-files', 'task-replies'], pluginKey: 'a-key', publicKey, audience: 'notes',
    accessToken: (refused) => { asked.push(refused ?? null); return next },
  })
  return {
    url: pandos.url, keys: { granted: 'a-key', bare: 'b-key' }, caller: mint,
    files: () => pandos.files.map(({ name, content }) => ({ name, content: Buffer.from(content).toString() })),
    sent: () => pandos.calls.flatMap((call) => (call.call === 'send' && call.sent ? [{ to: call.to, text: call.text }] : [])),
    links: () => pandos.calls.flatMap(({ call, ...link }) => (call === 'link-thread' ? [link as ReturnType<PandosUnderTest['links']>[number]] : [])),
    token: (given) => { next = 'token' in given ? { kind: 'token', ...given } : { kind: 'unavailable', ...given } },
    tokensAsked: () => asked,
    close: pandos.close,
  }
})

describe('the time between two files of one tool call', () => {
  afterEach(() => { vi.useRealTimers() })
  it('counts from the answer to the one before, however long that one took', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { publicKey, mint } = testCaller('notes')
    const pandos = await startTestPandos({ grants: ['session-files'], pluginKey: 'a-key', publicKey, audience: 'notes' })
    try {
      const host = pandosHost({ url: pandos.url, pluginKey: 'a-key' })
      const caller = { assertion: mint(), expiresAt: 0 }
      const slow = new ReadableStream<Uint8Array>({
        async pull(stream) {
          stream.enqueue(Buffer.from('x'))
          // Pandos has begun to read the file by then.
          await new Promise((done) => setTimeout(done, 200))
          vi.setSystemTime(Date.now() + 3 * 60_000)
          stream.close()
        },
      }, { highWaterMark: 0 })
      expect(await host.saveFile(caller, { name: 'slow.txt', body: slow })).toMatchObject({ outcome: 'saved' })
      expect(await host.saveFile(caller, { name: 'next.txt', body: new Blob(['y']).stream() })).toMatchObject({ outcome: 'saved' })
    } finally {
      await pandos.close()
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
