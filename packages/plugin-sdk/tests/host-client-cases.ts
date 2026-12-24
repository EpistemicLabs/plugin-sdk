import * as http from 'http'
import type { AddressInfo } from 'net'
import { pandosHost } from '../src/host-client'
import type { HostCaller } from '../src/host-client'
import type { TestApi } from '../src/testing'
import type { ChannelUnavailable } from '../src/unavailable'

// What the client of the calls back to Pandos says of each thing that can happen, as one table: run against the made-up
// Pandos of the test kit (host-client.test.ts), and by Pandos against its own routes.

export interface PandosUnderTest {
  url: string
  /** The key of a plugin with every grant and an OAuth sign-in, and of one with neither. */
  keys: { granted: string; bare: string }
  /** Whoever calls, named anew for each request; `expired`: more than a minute ago. */
  caller(expired?: boolean): string
  /** Each file it stored, under the name it gave it. */
  files(): { name: string; content: string }[]
  /** Each message that went out. */
  sent(): { to: string; text: string }[]
  /** Each thread that was linked to the caller's task. */
  links(): { conversationId: string; threadId: string | null; cursor: string; url: string | null }[]
  /** What it has for the sign-in of the granted key from now on, and which token it was told is refused, for each time it was asked. */
  token(next: { token: string; expiresAt: number } | { reason: ChannelUnavailable['reason']; retryable: boolean }): void
  tokensAsked(): (string | null)[]
  close(): Promise<void>
}

type Flaw = 'stalls' | 'redirects' | 'fails' | 'mumbles' | 'cuts'

/** Stands between the client and Pandos, and breaks what comes back. Each way but `cuts` never reaches Pandos. */
async function between(target: string, flaw: Flaw): Promise<{ url: string; seen(): number; heal(): void; close(): Promise<void> }> {
  let seen = 0
  let broken = true
  const server = http.createServer((req, res) => {
    seen += 1
    if (broken && flaw === 'stalls') return
    if (broken && flaw === 'redirects') return void res.writeHead(307, { location: `${target}${req.url ?? ''}` }).end()
    if (broken && flaw === 'fails') return void req.resume().on('end', () => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":{"code":"INTERNAL","message":"it broke"}}'))
    if (broken && flaw === 'mumbles') return void req.resume().on('end', () => res.writeHead(200).end('fine'))
    const on = http.request(`${target}${req.url ?? ''}`, { method: req.method, headers: req.headers }, (answer) => {
      if (broken) return void answer.resume().on('end', () => res.destroy())
      res.writeHead(answer.statusCode ?? 0, answer.headers)
      answer.pipe(res)
    })
    req.pipe(on)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen: () => seen,
    heal: () => { broken = false },
    close: async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)) },
  }
}

const bodyOf = (...chunks: (string | Error)[]) => new ReadableStream<Uint8Array>({
  pull(stream) {
    const next = chunks.shift()
    if (next === undefined) stream.close()
    else if (typeof next === 'string') stream.enqueue(Buffer.from(next))
    else stream.error(next)
  },
})
/** The file, and whether its source was let go. */
function endless(chunkBytes: number, chunks = Infinity) {
  let given = 0
  let gone = false
  const body = new ReadableStream<Uint8Array>({
    pull(stream) {
      if (given++ < chunks) stream.enqueue(new Uint8Array(chunkBytes))
      else stream.close()
    },
    cancel() { gone = true },
  })
  return { body, letGo: () => gone }
}

/** Names as a provider may give them, and what Pandos stores the file under. */
const FILE_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['party \ud83d', 'party \ufffd'],
  ['party \ud83c\udf89.png', 'party \ud83c\udf89.png'],
  ['../../etc/passwd', 'passwd'], ['C:\\Users\\kim\\plan.pdf', 'plan.pdf'],
  ['.env', 'env'], ['..', 'file'], ['notes/', 'file'],
  ['two\nlines\u0000.txt', 'twolines.txt'], ['what? "a|b": <c>*.md', 'what_ _a_b__ _c__.md'], [' plan.txt ', 'plan.txt'],
  [`${'ä'.repeat(200)}.pdf`, `${'ä'.repeat(125)}.pdf`], [`${'x'.repeat(300)}.${'y'.repeat(20)}`, 'x'.repeat(255)],
]

const LATER = 'Pandos cannot be reached from this session now; try again in a minute.'

export function hostClientCases(test: TestApi, name: string, make: () => Promise<PandosUnderTest>): void {
  const { describe, it, expect } = test
  type Host = ReturnType<typeof pandosHost>
  const tried = (what: string, run: (host: Host, as: (expired?: boolean) => HostCaller, pandos: PandosUnderTest) => Promise<void>) => it(what, async () => {
    const pandos = await make()
    try {
      await run(pandosHost({ url: pandos.url, pluginKey: pandos.keys.granted }), (expired) => ({ assertion: pandos.caller(expired), expiresAt: 0 }), pandos)
    } finally {
      await pandos.close()
    }
  }, 30_000)
  const broken = (what: string, flaw: Flaw, run: (host: Host, as: () => HostCaller, pandos: PandosUnderTest, middle: Awaited<ReturnType<typeof between>>) => Promise<void>) => tried(what, async (_host, as, pandos) => {
    const middle = await between(pandos.url, flaw)
    try {
      await run(pandosHost({ url: middle.url, pluginKey: pandos.keys.granted }, { idleMs: 200, timeoutMs: 200 }), as, pandos, middle)
    } finally {
      await middle.close()
    }
  })

  describe(`the calls back to Pandos: ${name}`, () => {
    tried('stores a file for the caller', async (host, as, pandos) => {
      const saved = await host.saveFile(as(), { name: 'a plan & more.txt', body: bodyOf('one ', 'two') })
      expect(saved).toEqual({ outcome: 'saved', path: expect.stringContaining('a plan & more.txt') as string, name: 'a plan & more.txt', size: 7 })
      expect(pandos.files()).toEqual([{ name: 'a plan & more.txt', content: 'one two' }])
    })

    for (const [name, stored] of FILE_NAMES) tried(`stores a file sent as ${JSON.stringify(name.length > 60 ? `${name.slice(0, 20)}…${name.slice(-8)}` : name)} under a name a folder can hold`, async (host, as, pandos) => {
      expect(await host.saveFile(as(), { name, body: bodyOf('x') })).toEqual({ outcome: 'saved', path: expect.stringMatching(/^\//) as string, name: stored, size: 1 })
      expect(pandos.files()).toEqual([{ name: stored, content: 'x' }])
    })

    tried('sends, reads, finds and links', async ({ chats }, as, pandos) => {
      const answered = { outcome: 'answered', code: null, text: expect.any(String) as string, isError: false }
      expect(await chats.send(as(), { to: '+4917012345678', text: 'Hello' })).toEqual(answered)
      expect(await chats.read(as())).toEqual(answered)
      expect(await chats.read(as(), { chat: '+4917012345678', limit: 5 })).toEqual(answered)
      expect(await chats.find(as(), { query: 'Kim' })).toEqual(answered)
      expect(await chats.link(as(), { chat: '+4917012345678' })).toEqual(answered)
      expect(pandos.sent()).toEqual([{ to: '+4917012345678', text: 'Hello' }])
    })

    tried('sends once per send id, and each new message once', async ({ chats }, as, pandos) => {
      for (const sendId of ['id-1', 'id-1', undefined, undefined]) expect(await chats.send(as(), { to: '+49170', text: 'Hello', sendId })).toMatchObject({ outcome: 'answered', isError: false })
      expect(pandos.sent()).toHaveLength(3)
    })

    const refused = async (host: Host, as: () => HostCaller, code: string) => {
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf('x') })).toEqual({ outcome: 'refused', status: 403, code })
      const no = { outcome: 'refused', code, text: expect.stringMatching(/plugin|assertion/) as string, isError: true }
      expect(await host.chats.send(as(), { to: '+49170', text: 'Hello' })).toEqual(no)
      expect(await host.chats.read(as())).toEqual(no)
    }
    tried('is refused without the grant, and with a wrong key', async (_host, as, pandos) => {
      for (const pluginKey of [pandos.keys.bare, 'another-key']) await refused(pandosHost({ url: pandos.url, pluginKey }), as, 'FORBIDDEN')
      expect([pandos.files(), pandos.sent()]).toEqual([[], []])
    })
    tried('is refused for a caller of more than a minute ago', async (host, as, pandos) => {
      await refused(host, () => as(true), 'FORBIDDEN')
      expect([pandos.files(), pandos.sent()]).toEqual([[], []])
    })
    tried('is refused for a caller that served a call before', async (host, as, pandos) => {
      const caller = as()
      expect(await host.chats.read(caller)).toMatchObject({ outcome: 'answered' })
      await refused(host, () => caller, 'REPLAYED')
      expect([pandos.files(), pandos.sent()]).toEqual([[], []])
    })

    tried('stores up to 25 files for one tool call, one after the other and under one caller', async (host, as, pandos) => {
      const caller = as()
      const named = (n: number) => ({ name: `${n}.txt`, body: bodyOf(`file ${n}`) })
      const saved = await Promise.all(Array.from({ length: 26 }, (_, n) => host.saveFile(caller, named(n))))
      expect(saved.slice(0, 25).every(({ outcome }) => outcome === 'saved')).toBe(true)
      expect(saved[25]).toEqual({ outcome: 'refused', status: 403, code: 'REPLAYED' })
      expect(pandos.files()).toEqual(Array.from({ length: 25 }, (_, n) => ({ name: `${n}.txt`, content: `file ${n}` })))
      expect(await host.chats.read(caller)).toMatchObject({ outcome: 'refused', code: 'REPLAYED' })
    })
    tried('goes on with the next file after one Pandos did not take', async (host, as, pandos) => {
      const caller = as()
      expect(await host.saveFile(caller, { name: 'empty.txt', body: bodyOf() })).toMatchObject({ outcome: 'refused', code: 'EMPTY_FILE' })
      expect(await host.saveFile(caller, { name: 'two.txt', body: bodyOf('2') })).toMatchObject({ outcome: 'saved' })
      expect(pandos.files()).toEqual([{ name: 'two.txt', content: '2' }])
    })
    tried('goes on with the next file after one whose body cannot be read', async (host, as, pandos) => {
      const caller = as()
      const taken = bodyOf('x')
      taken.getReader()
      for (const name of ['one.txt', 'three.txt']) {
        await expect(host.saveFile(caller, { name: 'taken.txt', body: taken })).rejects.toThrow()
        expect(await host.saveFile(caller, { name, body: bodyOf('1') })).toMatchObject({ outcome: 'saved' })
      }
      expect(pandos.files().map(({ name }) => name)).toEqual(['one.txt', 'three.txt'])
    })
    tried('stores nothing more for a caller whose answer was made for another process', async (host, as, pandos) => {
      const caller = as()
      expect(await host.saveFile(caller, { name: 'one.txt', body: bodyOf('1') })).toMatchObject({ outcome: 'saved' })
      expect(await pandosHost({ url: pandos.url, pluginKey: pandos.keys.granted }).saveFile(caller, { name: 'two.txt', body: bodyOf('2') })).toMatchObject({ outcome: 'refused', code: 'REPLAYED' })
      expect(pandos.files()).toHaveLength(1)
    })

    const THREAD = { conversationId: 'room/7', threadId: 'n-900', cursor: '0000000917', url: 'https://notes.example.com/room/7' }
    tried('links a thread to the task of the caller', async (host, as, pandos) => {
      expect(await host.threads.link(as(), THREAD)).toEqual({ outcome: 'answered', code: null, text: expect.any(String) as string, isError: false })
      expect(await host.threads.link(as(), { ...THREAD, threadId: null, url: null })).toMatchObject({ outcome: 'answered' })
      expect(pandos.links()).toEqual([THREAD, { ...THREAD, threadId: null, url: null }])
    })
    tried('links no thread without the grant, for an old or a used caller, or one that is no thread', async (host, as, pandos) => {
      const no = (code: string) => ({ outcome: 'refused', code, text: expect.any(String) as string, isError: true })
      expect(await pandosHost({ url: pandos.url, pluginKey: pandos.keys.bare }).threads.link(as(), THREAD)).toEqual(no('FORBIDDEN'))
      expect(await host.threads.link(as(true), THREAD)).toEqual(no('FORBIDDEN'))
      const caller = as()
      expect(await host.chats.read(caller)).toMatchObject({ outcome: 'answered' })
      expect(await host.threads.link(caller, THREAD)).toEqual(no('REPLAYED'))
      for (const wrong of [{ cursor: 'two words' }, { conversationId: '' }, { url: 'http://notes.example.com' }]) expect(await host.threads.link(as(), { ...THREAD, ...wrong })).toEqual(no('INVALID_INPUT'))
      expect(pandos.links()).toEqual([])
    })

    tried('gives the access token of its own sign-in, as often as it is asked', async (host, _as, pandos) => {
      pandos.token({ token: 'first', expiresAt: 1_800_000_000_000 })
      expect(await host.accessToken()).toEqual({ kind: 'token', token: 'first', expiresAt: 1_800_000_000_000 })
      pandos.token({ token: 'second', expiresAt: 1_800_000_000_000 })
      expect(await host.accessToken('first')).toMatchObject({ token: 'second' })
      expect(pandos.tokensAsked()).toEqual([null, 'first'])
    })
    tried('says why there is no access token', async (host, _as, pandos) => {
      for (const [reason, retryable] of [['access_revoked', false], ['unreachable', true], ['rate_limited', true], ['bad_answer', false]] as const) {
        pandos.token({ reason, retryable })
        expect(await host.accessToken()).toEqual({ kind: 'unavailable', reason, retryable })
      }
      for (const pluginKey of [pandos.keys.bare, 'another-key']) expect(await pandosHost({ url: pandos.url, pluginKey }).accessToken()).toEqual({ kind: 'unavailable', reason: 'bad_answer', retryable: false })
    })

    tried('says what of a request does not fit', async (host, as) => {
      expect(await host.chats.send(as(), { to: '+49170', text: 'x'.repeat(4097) })).toMatchObject({ outcome: 'refused', code: 'INVALID_INPUT', isError: true, text: expect.stringContaining('text: ') as string })
      expect(await host.saveFile(as(), { name: ' ', body: bodyOf('x') })).toEqual({ outcome: 'refused', status: 400, code: 'INVALID_INPUT' })
    })
    tried('stores no empty file, and none over 50 MB', async (host, as, pandos) => {
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf() })).toEqual({ outcome: 'refused', status: 400, code: 'EMPTY_FILE' })
      expect(await host.saveFile(as(), { name: 'a.bin', body: endless(1 << 20, 51).body })).toEqual({ outcome: 'refused', status: 413, code: 'FILE_TOO_LARGE' })
      expect(pandos.files()).toEqual([])
    })
    tried('stores nothing of a file that breaks off', async (host, as, pandos) => {
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf('half', new Error('the source broke off')) })).toEqual({ outcome: 'unknown', reason: 'unreachable' })
      expect(pandos.files()).toEqual([])
    })

    const unknown = (reason: string) => ({ outcome: 'unknown', reason })
    const lostSend = { outcome: 'unknown', code: null, isError: true, sendId: expect.stringMatching(/^\S+$/) as string, text: expect.stringMatching(/not known whether the message went out[^]*\nsend_id: \S+$/) as string }
    const lostRead = { outcome: 'unknown', code: null, isError: true, text: LATER }
    broken('gives up on a Pandos that takes nothing', 'stalls', async (host, as) => {
      const { body, letGo } = endless(1 << 20)
      expect(await host.saveFile(as(), { name: 'a.bin', body })).toEqual(unknown('timeout'))
      expect(letGo()).toBe(true)
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf('x') })).toEqual(unknown('timeout'))
      expect(await host.chats.send(as(), { to: '+49170', text: 'Hello' })).toEqual(lostSend)
      expect(await host.chats.link(as(), { chat: '+49170' })).toEqual(lostRead)
    })
    broken('follows no redirect', 'redirects', async (host, as, pandos, middle) => {
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf('x') })).toEqual(unknown('unreachable'))
      expect(await host.chats.send(as(), { to: '+49170', text: 'Hello' })).toEqual(lostSend)
      expect(middle.seen()).toBe(2)
      expect([pandos.files(), pandos.sent()]).toEqual([[], []])
    })
    broken('takes a failure of Pandos for no refusal', 'fails', async (host, as) => {
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf('x') })).toEqual(unknown('failed'))
      expect(await host.chats.send(as(), { to: '+49170', text: 'Hello', sendId: 'mine' })).toEqual({ ...lostSend, sendId: 'mine', text: expect.stringMatching(/\nsend_id: mine$/) as string })
      expect(await host.chats.find(as(), { query: 'Kim' })).toEqual(lostRead)
      expect(await host.accessToken()).toEqual({ kind: 'unavailable', reason: 'unreachable', retryable: true })
    })
    broken('takes an answer it cannot read for none', 'mumbles', async (host, as) => {
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf('x') })).toEqual(unknown('bad_answer'))
      expect(await host.chats.send(as(), { to: '+49170', text: 'Hello' })).toEqual(lostSend)
      expect(await host.chats.read(as())).toEqual(lostRead)
      expect(await host.accessToken()).toEqual({ kind: 'unavailable', reason: 'bad_answer', retryable: false })
    })
    broken('sends a message whose answer was lost once, when it is asked again with the send id', 'cuts', async (host, as, pandos, middle) => {
      const lost = await host.chats.send(as(), { to: '+49170', text: 'Hello' })
      expect(lost).toEqual(lostSend)
      expect(middle.seen()).toBe(1)
      middle.heal()
      expect(lost.text.endsWith(`\nsend_id: ${lost.sendId}`)).toBe(true)
      expect(await host.chats.send(as(), { to: '+49170', text: 'Hello', sendId: lost.sendId })).toMatchObject({ outcome: 'answered' })
      expect(pandos.sent()).toEqual([{ to: '+49170', text: 'Hello' }])
    })
    it('lets the source go and says so when the request cannot be made', async () => {
      for (const [url, assertion] of [['no address', 'x'], ['http://127.0.0.1:9', 'two\nlines']]) {
        const { body, letGo } = endless(1000)
        expect(await pandosHost({ url, pluginKey: 'x' }).saveFile({ assertion, expiresAt: 0 }, { name: 'a \ud83d', body })).toEqual(unknown('unreachable'))
        expect(letGo()).toBe(true)
      }
    })
    it('says so when nothing answers there', async () => {
      const nobody = pandosHost({ url: 'http://127.0.0.1:9', pluginKey: 'x' })
      const { body, letGo } = endless(1000)
      expect(await nobody.saveFile({ assertion: 'x', expiresAt: 0 }, { name: 'a', body })).toEqual(unknown('unreachable'))
      expect(letGo()).toBe(true)
      expect(await nobody.chats.send({ assertion: 'x', expiresAt: 0 }, { to: '+49170', text: 'Hello' })).toEqual(lostSend)
      expect(await nobody.chats.read({ assertion: 'x', expiresAt: 0 })).toEqual(lostRead)
      expect(await nobody.threads.link({ assertion: 'x', expiresAt: 0 }, THREAD)).toEqual(lostRead)
      expect(await nobody.accessToken()).toEqual({ kind: 'unavailable', reason: 'unreachable', retryable: true })
    })
  })
}
