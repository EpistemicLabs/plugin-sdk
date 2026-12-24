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
  /** Each file that went out to a chat, `content` in base64. */
  sentFiles(): { to: string; name: string; mimeType: string; content: string; caption: string }[]
  /** The invitations of the groups it was asked to join. */
  joined(): string[]
  close(): Promise<void>
}

type Flaw = 'stalls' | 'redirects' | 'fails' | 'mumbles' | 'cuts' | 'older' | 'knows no route'

/** Stands between the client and Pandos, and breaks what comes back. Each way but `cuts` never reaches Pandos. `older`: as a Pandos from before a call refuses it. */
async function between(target: string, flaw: Flaw): Promise<{ url: string; seen(): number; heal(): void; close(): Promise<void> }> {
  let seen = 0
  let broken = true
  const server = http.createServer((req, res) => {
    seen += 1
    if (broken && flaw === 'stalls') return
    if (broken && flaw === 'redirects') return void res.writeHead(307, { location: `${target}${req.url ?? ''}` }).end()
    if (broken && flaw === 'fails') return void req.resume().on('end', () => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":{"code":"INTERNAL","message":"it broke"}}'))
    if (broken && flaw === 'mumbles') return void req.resume().on('end', () => res.writeHead(200).end('fine'))
    if (broken && flaw === 'older') return void req.resume().on('end', () => res.writeHead(403, { 'content-type': 'application/json' }).end('{"error":{"code":"FORBIDDEN","message":"Cross-origin request refused"}}'))
    if (broken && flaw === 'knows no route') return void req.resume().on('end', () => res.writeHead(404).end('none'))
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

const PLAN = { name: 'plan.pdf', mimeType: 'application/pdf', data: Uint8Array.from([37, 80, 68, 70]) }
const INVITE = 'https://chat.example/AbC'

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

    tried('sends a file to a chat, and joins a group', async ({ chats }, as, pandos) => {
      const answered = { outcome: 'answered', code: null, text: expect.any(String) as string, isError: false }
      expect(await chats.sendFile(as(), { to: '+49170', file: PLAN, caption: 'the plan' })).toEqual(answered)
      expect(await chats.sendFile(as(), { to: '+49170', file: PLAN })).toEqual(answered)
      expect(await chats.joinGroup(as(), { invite: INVITE })).toEqual(answered)
      const sent = { to: '+49170', name: 'plan.pdf', mimeType: 'application/pdf', content: 'JVBERg==' }
      expect(pandos.sentFiles()).toEqual([{ ...sent, caption: 'the plan' }, { ...sent, caption: '' }])
      expect(pandos.joined()).toEqual([INVITE])
    })

    tried('sends a file once per send id, and each new one once', async ({ chats }, as, pandos) => {
      for (const sendId of ['id-1', 'id-1', undefined, undefined]) expect(await chats.sendFile(as(), { to: '+49170', file: PLAN, sendId })).toMatchObject({ outcome: 'answered', isError: false })
      expect(pandos.sentFiles()).toHaveLength(3)
    })

    const refused = async (host: Host, as: () => HostCaller, code: string) => {
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf('x') })).toEqual({ outcome: 'refused', status: 403, code })
      const no = { outcome: 'refused', code, text: expect.stringMatching(/plugin|assertion/) as string, isError: true }
      expect(await host.chats.send(as(), { to: '+49170', text: 'Hello' })).toEqual(no)
      expect(await host.chats.sendFile(as(), { to: '+49170', file: PLAN })).toEqual(no)
      expect(await host.chats.joinGroup(as(), { invite: INVITE })).toEqual(no)
      expect(await host.chats.read(as())).toEqual(no)
    }
    tried('is refused without the grant, and with a wrong key', async (_host, as, pandos) => {
      for (const pluginKey of [pandos.keys.bare, 'another-key']) await refused(pandosHost({ url: pandos.url, pluginKey }), as, 'FORBIDDEN')
      expect([pandos.files(), pandos.sent(), pandos.sentFiles(), pandos.joined()]).toEqual([[], [], [], []])
    })
    tried('is refused for a caller of more than a minute ago', async (host, as, pandos) => {
      await refused(host, () => as(true), 'FORBIDDEN')
      expect([pandos.files(), pandos.sent(), pandos.sentFiles(), pandos.joined()]).toEqual([[], [], [], []])
    })
    tried('is refused for a caller that served a call before', async (host, as, pandos) => {
      const caller = as()
      expect(await host.chats.read(caller)).toMatchObject({ outcome: 'answered' })
      await refused(host, () => caller, 'REPLAYED')
      expect([pandos.files(), pandos.sent(), pandos.sentFiles(), pandos.joined()]).toEqual([[], [], [], []])
    })

    tried('says what of a request does not fit', async (host, as) => {
      expect(await host.chats.send(as(), { to: '+49170', text: 'x'.repeat(4097) })).toMatchObject({ outcome: 'refused', code: 'INVALID_INPUT', isError: true, text: expect.stringContaining('text: ') as string })
      expect(await host.saveFile(as(), { name: ' ', body: bodyOf('x') })).toEqual({ outcome: 'refused', status: 400, code: 'INVALID_INPUT' })
      expect(await host.chats.sendFile(as(), { to: '+49170', file: { ...PLAN, name: '' } })).toMatchObject({ outcome: 'refused', code: 'INVALID_INPUT', text: expect.stringContaining('name: ') as string })
      expect(await host.chats.sendFile(as(), { to: '+49170', file: { ...PLAN, data: new Uint8Array() } })).toMatchObject({ outcome: 'refused', code: 'INVALID_INPUT', text: expect.stringContaining('data: ') as string })
      expect(await host.chats.joinGroup(as(), { invite: '' })).toMatchObject({ outcome: 'refused', code: 'INVALID_INPUT', text: expect.stringContaining('invite: ') as string })
    })
    tried('sends a file of 10 MB to a chat, and none over it', async (host, as, pandos) => {
      const most = 10 * 1024 * 1024
      expect(await host.chats.sendFile(as(), { to: '+49170', file: { ...PLAN, data: new Uint8Array(most) } })).toMatchObject({ outcome: 'answered', isError: false })
      for (const size of [most + 1, 2 * most]) expect(await host.chats.sendFile(as(), { to: '+49170', file: { ...PLAN, data: new Uint8Array(size) } })).toEqual({ outcome: 'refused', code: 'FILE_TOO_LARGE', text: 'A file in a chat can be at most 10 MB.', isError: true })
      expect(pandos.sentFiles()).toHaveLength(1)
      // Any other call that large is one that does not fit.
      expect(await host.chats.joinGroup(as(), { invite: 'x'.repeat(2 * most) })).toMatchObject({ outcome: 'refused', code: 'INVALID_INPUT', isError: true })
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
    const lostFile = { ...lostSend, text: expect.stringMatching(/not known whether the file went out[^]*same file[^]*\nsend_id: \S+$/) as string }
    const lostJoin = { outcome: 'unknown', code: null, isError: true, text: expect.stringMatching(/not known whether the group was joined.*again with the same invitation/) as string }
    const lostRead = { outcome: 'unknown', code: null, isError: true, text: LATER }
    broken('gives up on a Pandos that takes nothing', 'stalls', async (host, as) => {
      const { body, letGo } = endless(1 << 20)
      expect(await host.saveFile(as(), { name: 'a.bin', body })).toEqual(unknown('timeout'))
      expect(letGo()).toBe(true)
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf('x') })).toEqual(unknown('timeout'))
      expect(await host.chats.send(as(), { to: '+49170', text: 'Hello' })).toEqual(lostSend)
      expect(await host.chats.sendFile(as(), { to: '+49170', file: PLAN })).toEqual(lostFile)
      expect(await host.chats.joinGroup(as(), { invite: INVITE })).toEqual(lostJoin)
      expect(await host.chats.link(as(), { chat: '+49170' })).toEqual(lostRead)
    })
    broken('follows no redirect', 'redirects', async (host, as, pandos, middle) => {
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf('x') })).toEqual(unknown('unreachable'))
      expect(await host.chats.send(as(), { to: '+49170', text: 'Hello' })).toEqual(lostSend)
      expect(await host.chats.sendFile(as(), { to: '+49170', file: PLAN })).toEqual(lostFile)
      expect(await host.chats.joinGroup(as(), { invite: INVITE })).toEqual(lostJoin)
      expect(middle.seen()).toBe(4)
      expect([pandos.files(), pandos.sent(), pandos.sentFiles(), pandos.joined()]).toEqual([[], [], [], []])
    })
    broken('takes a failure of Pandos for no refusal', 'fails', async (host, as) => {
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf('x') })).toEqual(unknown('failed'))
      expect(await host.chats.send(as(), { to: '+49170', text: 'Hello', sendId: 'mine' })).toEqual({ ...lostSend, sendId: 'mine', text: expect.stringMatching(/\nsend_id: mine$/) as string })
      expect(await host.chats.sendFile(as(), { to: '+49170', file: PLAN, sendId: 'mine' })).toEqual({ ...lostFile, sendId: 'mine', text: expect.stringMatching(/\nsend_id: mine$/) as string })
      expect(await host.chats.joinGroup(as(), { invite: INVITE })).toEqual(lostJoin)
      expect(await host.chats.find(as(), { query: 'Kim' })).toEqual(lostRead)
    })
    for (const flaw of ['older', 'knows no route'] as const) broken(`says of a Pandos from before files and groups that it cannot do them yet (${flaw})`, flaw, async (host, as) => {
      for (const answer of [await host.chats.sendFile(as(), { to: '+49170', file: PLAN }), await host.chats.joinGroup(as(), { invite: INVITE })]) {
        expect(answer).toEqual({ outcome: 'refused', code: 'NOT_SUPPORTED', isError: true, text: expect.stringMatching(/^This Pandos cannot .* yet: nothing .*trying again does not help/) as string })
      }
    })
    broken('leaves any other call of such a Pandos in its words', 'older', async (host, as) => {
      expect(await host.chats.read(as())).toEqual({ outcome: 'refused', code: 'FORBIDDEN', isError: true, text: 'Cross-origin request refused' })
    })
    broken('takes an answer it cannot read for none', 'mumbles', async (host, as) => {
      expect(await host.saveFile(as(), { name: 'a.txt', body: bodyOf('x') })).toEqual(unknown('bad_answer'))
      expect(await host.chats.send(as(), { to: '+49170', text: 'Hello' })).toEqual(lostSend)
      expect(await host.chats.sendFile(as(), { to: '+49170', file: PLAN })).toEqual(lostFile)
      expect(await host.chats.joinGroup(as(), { invite: INVITE })).toEqual(lostJoin)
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
    broken('does the same with a file, and joins a group once that is asked for again', 'cuts', async (host, as, pandos, middle) => {
      const lost = await host.chats.sendFile(as(), { to: '+49170', file: PLAN })
      expect(lost).toEqual(lostFile)
      expect(await host.chats.joinGroup(as(), { invite: INVITE })).toEqual(lostJoin)
      middle.heal()
      expect(lost.text.endsWith(`\nsend_id: ${lost.sendId}`)).toBe(true)
      expect(await host.chats.sendFile(as(), { to: '+49170', file: PLAN, sendId: lost.sendId })).toMatchObject({ outcome: 'answered', isError: false })
      expect(await host.chats.sendFile(as(), { to: '+49170', file: { ...PLAN, name: 'other.pdf' }, sendId: lost.sendId })).toMatchObject({ outcome: 'answered' })
      expect(pandos.sentFiles()).toHaveLength(1)
      expect(await host.chats.joinGroup(as(), { invite: INVITE })).toMatchObject({ outcome: 'answered', isError: false })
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
