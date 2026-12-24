import * as http from 'http'
import type { AddressInfo } from 'net'
import { pandosHost } from '../src/host-client'
import type { HostCaller } from '../src/host-client'
import type { TestApi } from '../src/testing'

// What the client of the calls back to Pandos says of each thing that can happen, as one table: run against the made-up
// Pandos of the test kit (host-client.test.ts), and by Pandos against its own routes.

export interface PandosUnderTest {
  url: string
  /** The key of a plugin with both grants, and of one with none. */
  keys: { granted: string; bare: string }
  /** Whoever calls, named anew for each request; `expired`: more than a minute ago. */
  caller(expired?: boolean): string
  /** Each file it stored, under the name it gave it. */
  files(): { name: string; content: string }[]
  /** Each message that went out. */
  sent(): { to: string; text: string }[]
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
    })
    broken('takes an answer it cannot read for none', 'mumbles', async (host, as) => {
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf('x') })).toEqual(unknown('bad_answer'))
      expect(await host.chats.send(as(), { to: '+49170', text: 'Hello' })).toEqual(lostSend)
      expect(await host.chats.read(as())).toEqual(lostRead)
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
    })
  })
}
