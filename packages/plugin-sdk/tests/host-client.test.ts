import { describe, expect, it } from 'vitest'
import { callerOf } from '../src/host-client'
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
