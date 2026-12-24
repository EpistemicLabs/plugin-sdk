import * as http from 'http'
import type { AddressInfo } from 'net'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostFeature } from '../src/index'
import { channelPartContract, memoryAccountState, startTestChannel } from '../src/testing'
import type { ChannelPartHarness, TestApi, TestLink } from '../src/testing'

// The contract every built channel is tried against (testing.ts), on a channel that keeps it, and on ones that break a rule each.

const manifest = join(__dirname, 'fixtures/notes-channel/plugin.json')

async function notesService(): Promise<ChannelPartHarness> {
  const notes: { room: string; at: string; text: string }[] = []
  const server = http.createServer((_req, res) => res.end(JSON.stringify(notes)))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return {
    manifest,
    values: { service: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: 'placeholder' },
    write: async (room, text) => {
      notes.push({ room, at: String(notes.length + 1).padStart(4, '0'), text })
      return { channelId: room, threadTs: 'first' }
    },
    close: async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)) },
  }
}

channelPartContract({ describe, it, expect }, 'field notes', notesService)

describe('a channel with a device link', () => {
  const chat = join(__dirname, 'fixtures/notes-chat/plugin.json')
  const garden = { channelId: 'garden@group', threadTs: '' }
  const pair = async (link: TestLink) => {
    await vi.waitFor(async () => expect((await link.status()).state).toBe('unlinked'))
    expect(await link.start('code', '+491701234567')).toEqual({ state: 'linking', pairingCode: 'MADE-UP' })
  }

  it('is linked before it is waited for, stays linked over a restart, and is unlinked only when told to', async () => {
    const state = memoryAccountState()
    const first = await startTestChannel({ manifest: chat, values: {}, state, link: pair })
    expect(await first.link.status()).toEqual({ state: 'connected', phone: '+491701234567' })
    expect(await first.stop()).toEqual({ code: 0, killed: false })
    const seen: string[] = []
    const again = await startTestChannel({ manifest: chat, values: {}, state, link: async (link) => { seen.push((await link.status()).state) } })
    expect(seen).not.toContain('unlinked')
    await again.link.end()
    expect((await again.link.status()).state).toBe('unlinked')
    await again.stop()
    expect(await state.get(['phone'])).toEqual({})
  }, 60_000)

  it('sends and finds as Pandos asks it to', async () => {
    const channel = await startTestChannel({ manifest: chat, values: {}, link: pair })
    const garden = { channelId: '+4917000001', threadTs: '' }
    expect(await channel.chats.send('+4917000001', 'Hello')).toEqual({ kind: 'sent', thread: garden, ts: expect.stringMatching(/./) as string, address: '+4917000001' })
    expect(await channel.chats.send('nowhere', 'Hello')).toEqual({ kind: 'failed', reason: 'invalid_recipient', retryable: false })
    expect(await channel.chats.send('+4917000002', 'breaks')).toEqual({ kind: 'failed', reason: 'outcome_unknown', retryable: false })
    expect(await channel.chats.find('+4917000001')).toEqual({ thread: garden, address: '+4917000001' })
    expect(await channel.chats.find('nowhere')).toBeNull()
    await channel.stop()
  })

  it('hands over what changed in a message, to a host of today', async () => {
    const channel = await startTestChannel({ manifest: chat, values: {}, link: pair })
    await channel.chats.send('change', 'Saturday')
    await vi.waitFor(() => expect(channel.changes).toHaveLength(1))
    expect(channel.changes[0]).toMatchObject({ message: 'A', id: 'C1', kind: 'edited', text: 'Saturday' })
    await channel.stop()
    const before = await startTestChannel({ manifest: chat, values: {}, link: pair, accepts: ['files', 'groups'] })
    await before.chats.send('change', 'Saturday')
    expect(before.changes).toEqual([])
    await before.stop()
  }, 60_000)

  it('is asked for chats, files and groups as Pandos asks, by a host of today and of before', async () => {
    const group = { channelId: 'garden@group', threadTs: '' }
    const channel = await startTestChannel({ manifest: chat, values: {}, link: pair })
    expect(await channel.chats.sendFile('garden@group', { name: 'a.txt', mimeType: 'text/plain', data: Uint8Array.from([1, 2]) }, 'look')).toEqual({ kind: 'sent', thread: group, ts: 'a.txt/2/look', address: '' })
    expect(await channel.chats.sendFile('garden@group', { name: 'a.exe', mimeType: 'application/x-msdownload', data: Uint8Array.from([1]) })).toEqual({ kind: 'failed', reason: 'file_not_allowed', retryable: false })
    expect(await channel.chats.joinGroup('AbC')).toEqual({ kind: 'joined', thread: group, name: 'Garden', size: 3, already: false })
    expect(await channel.chats.find('garden@group')).toEqual({ thread: group, address: null, group: true })
    expect(await channel.chats.find('nobody')).toBeNull()
    await channel.stop()
    const before = await startTestChannel({ manifest: chat, values: {}, link: pair, accepts: [] })
    expect(await before.chats.joinGroup('AbC')).toMatchObject({ kind: 'failed', reason: 'not_supported' })
    await before.stop()
  }, 60_000)

  it('is refused a file that is no image by a host without files, as by a Pandos of before', async () => {
    const written = async (accepts?: HostFeature[]) => {
      const channel = await startTestChannel({ manifest: chat, values: {}, link: pair, ...(accepts ? { accepts } : {}) })
      for (const text of ['a.pdf', 'a.png']) await channel.chats.send(garden.channelId, text)
      const read = await channel.read(garden).catch((error: Error) => error.message)
      await channel.stop()
      return [channel.messages, read].map((all) => (typeof all === 'string' || all === 'gone' ? all : all.map(({ text, files }) => [text, files?.[0]?.kind])))
    }
    const all = [['a.pdf', 'file'], ['a.png', 'image']]
    expect(await written()).toEqual([all, all])
    expect(await written(['groups', 'changes'])).toEqual([[['a.png', 'image']], 'the conversation could not be read: bad_answer'])
  }, 60_000)

  it('has the message of a group taken for one of a direct chat by a host without groups, as by a Pandos of before', async () => {
    const written = async (accepts?: HostFeature[]) => {
      const channel = await startTestChannel({ manifest: chat, values: {}, link: pair, ...(accepts ? { accepts } : {}) })
      await channel.chats.send(garden.channelId, 'Hello')
      const read = await channel.read(garden)
      await channel.stop()
      return [...channel.messages, ...read]
    }
    const message = { thread: garden, ts: '0001', sender: { kind: 'contact', name: 'Kim' }, text: 'Hello' }
    expect(await written()).toEqual([{ ...message, group: { name: 'Garden' } }, { ...message, group: { name: 'Garden' } }])
    expect(await written(['files', 'changes'])).toEqual([message, message])
  }, 60_000)

  it('ends when its link cannot be made', async () => {
    await expect(startTestChannel({ manifest: chat, values: {}, link: async () => { throw new Error('no phone') } })).rejects.toThrow('no phone')
  })
})

describe('channelPartContract on a channel that breaks a rule', () => {
  const before = process.env.TZ
  afterEach(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before })

  /** The cases that fail, by what they say. */
  const failing = async (flaw: string): Promise<string[]> => {
    // One of the few variables a channel's process gets.
    process.env.TZ = `flaw-${flaw}`
    const cases: [string, () => Promise<void>][] = []
    const collect = { describe: (_name: string, body: () => void) => body(), it: (name: string, run: () => Promise<void>) => { cases.push([name, run]) }, expect }
    channelPartContract(collect as unknown as TestApi, flaw, notesService)
    const results = await Promise.all(cases.map(([name, run]) => run().then(() => null, () => name)))
    return results.filter((name) => name !== null)
  }

  it('finds a changed text, a message handed over unasked, and one that is lost', async () => {
    expect(await failing('trims')).toEqual([expect.stringContaining('as it was written')])
    expect(await failing('asks-nobody')).toEqual([expect.stringContaining('no task waits for')])
    expect(await failing('loses')).toEqual([expect.stringContaining('loses no message')])
  }, 60_000)

  it('finds one that says another account after a restart, or something that is no identity', async () => {
    expect(await failing('another-identity')).toEqual([expect.stringContaining('whose account')])
    expect(await failing('empty-identity')).toEqual([expect.stringContaining('whose account')])
  }, 60_000)

  it('asks nothing of a channel that does not say whose account it is', async () => {
    expect(await failing('no-identity')).toEqual([])
  }, 60_000)

  it('gives a test what the channel says of whose account it is, null for a channel that does not say it', async () => {
    const { values, close } = await notesService()
    delete process.env.TZ
    const says = await startTestChannel({ manifest, values })
    expect(await says.identity()).toBe('kim at notes')
    await says.stop()
    process.env.TZ = 'flaw-no-identity'
    const silent = await startTestChannel({ manifest, values })
    expect(await silent.identity()).toBeNull()
    await silent.stop()
    process.env.TZ = 'flaw-empty-identity'
    const wrong = await startTestChannel({ manifest, values })
    await expect(wrong.identity()).rejects.toThrow('bad_answer')
    await wrong.stop()
    await close()
  }, 60_000)

  it('reads a conversation of many pages to its end', async () => {
    const { values, write, close } = await notesService()
    process.env.TZ = 'flaw-small-pages'
    for (let n = 0; n < 150; n++) await write('one', `Note ${n}`)
    const channel = await startTestChannel({ manifest, values })
    const read = await channel.read({ channelId: 'one', threadTs: 'first' })
    expect(read).toHaveLength(150)
    await channel.stop()
    await close()
  }, 60_000)

  it('counts a message as received only once it is stored, and gets one again that was not', async () => {
    const { values, write, close } = await notesService()
    delete process.env.TZ
    const settle: ((stored: boolean) => void)[] = []
    const store = () => new Promise<void>((done, fail) => settle.push((stored) => (stored ? done() : fail(new Error('not stored')))))
    const channel = await startTestChannel({ manifest, values, store })
    await write('one', 'Keep me')
    await vi.waitFor(() => expect(settle).toHaveLength(1))
    expect(channel.messages).toEqual([])
    settle[0](false)
    await vi.waitFor(() => expect(settle).toHaveLength(2))
    expect(channel.messages).toEqual([])
    settle[1](true)
    await vi.waitFor(() => expect(channel.messages.map(({ text }) => text)).toEqual(['Keep me']))
    await channel.stop()
    await close()
  }, 60_000)

  it('refuses what a channel asks for another account, as Pandos does', async () => {
    const { values, write, close } = await notesService()
    process.env.TZ = 'flaw-other-account'
    const state = memoryAccountState()
    await state.set({ kept: Buffer.from('mine') })
    const channel = await startTestChannel({ manifest, values, state })
    await write('one', 'Hello')
    await vi.waitFor(() => expect(channel.messages).toHaveLength(1))
    expect(Object.keys(await state.get(['kept']))).toEqual(['kept'])
    await channel.stop()
    await close()
  }, 60_000)

  it('starts no channel that says it is another version, or refuses its values', async () => {
    const { values, close } = await notesService()
    await expect(startTestChannel({ manifest, values: {} })).rejects.toThrow('did not open the sign-in')
    process.env.TZ = 'flaw-version'
    await expect(startTestChannel({ manifest, values })).rejects.toThrow('not what the manifest says: version')
    await close()
  })
})
