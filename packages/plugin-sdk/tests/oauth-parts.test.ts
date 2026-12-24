import { readFileSync } from 'fs'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { startTestChannel, startTestTools } from '../src/testing'

// Both parts of a plugin with an OAuth sign-in, each in its process, with the tokens the test gives them.

const manifest = join(__dirname, 'fixtures/letters/plugin.json')
const running: { stop(): Promise<unknown> }[] = []
afterEach(async () => { await Promise.all(running.splice(0).map((each) => each.stop())) })
const started = <T extends { stop(): Promise<unknown> }>(part: T): T => { running.push(part); return part }

describe('the parts of a plugin with an OAuth sign-in', () => {
  it('start without any value of it', () => {
    expect(readFileSync(manifest, 'utf8')).not.toContain('"secret"')
  })

  it('gives its tools the token Pandos has, and what became of a refused one', async () => {
    const asked: (string | undefined)[] = []
    const tools = started(await startTestTools({ manifest, accessToken: (refused) => { asked.push(refused); return refused ? { kind: 'unavailable', reason: 'access_revoked', retryable: false } : { kind: 'token', token: 'mine', expiresAt: 5 } } }))
    const said = async (input: object) => JSON.parse((await tools.call('token', { ...input })).content[0].text ?? '') as unknown
    expect(await said({})).toEqual({ kind: 'token', token: 'mine', expiresAt: 5 })
    expect(await said({ refused: 'mine' })).toEqual({ kind: 'unavailable', reason: 'access_revoked', retryable: false })
    expect(asked).toEqual([undefined, 'mine'])
  })

  it('keeps the threads its tools link, and several files of one call', async () => {
    const tools = started(await startTestTools({ manifest }))
    expect(JSON.parse((await tools.call('follow', { room: 'r-1' })).content[0].text ?? '')).toEqual({ outcome: 'answered', code: null, text: 'Linked.', isError: false })
    expect(tools.pandos.calls).toEqual([{ call: 'link-thread', conversationId: 'r-1', threadId: 'r-1', cursor: '0001', url: null }])
    const names = Array.from({ length: 25 }, (_, n) => `${n}.txt`)
    expect(JSON.parse((await tools.call('keep', { names })).content[0].text ?? '')).toEqual(names.map(() => 'saved'))
    expect(tools.pandos.files.map(({ name }) => name)).toEqual(names)
  })

  it('gives its channel the token too', async () => {
    const channel = started(await startTestChannel({ manifest, values: {}, accessToken: () => ({ kind: 'token', token: 'for-the-channel', expiresAt: 5 }) }))
    expect(await channel.identity()).toBe('for-the-channel')
    const revoked = started(await startTestChannel({ manifest, values: {}, accessToken: () => ({ kind: 'unavailable', reason: 'access_revoked', retryable: false }) }))
    await expect(revoked.identity()).rejects.toThrow('access_revoked')
  })
})
