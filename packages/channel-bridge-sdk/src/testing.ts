import { readFileSync } from 'fs'
import type { describe, expect, it } from 'vitest'
import type { ChannelAccount } from './account'
import { manifestTextProblems } from './manifest-texts'
import { memoryAccountState } from './memory-account-state'
import { startTestChannel } from './test-channel'
import { startTestTools } from './test-tools'
import type { TestChannel, TestChannelOptions } from './test-channel'
import type { TestToolsOptions } from './test-tools'
import type { ThreadRef } from './threads'

export { memoryAccountState } from './memory-account-state'
export { sendOutcomeOf } from './send-receipt'
export { startTestTools } from './test-tools'
export type { TestToolResult, TestTools, TestToolsOptions } from './test-tools'
export { startTestChannel } from './test-channel'
export type { TestChannel, TestChannelOptions, TestLink } from './test-channel'

const WAIT_MS = 10_000

/** A channel account under test, and a way to make a mail arrive on it. */
export interface ChannelHarness {
  account: ChannelAccount
  arrive(id: string): void
}

/** The test runner's functions; passed in, so this module loads in a CommonJS build without the runner. */
export interface TestApi {
  describe: typeof describe
  it: typeof it
  expect: typeof expect
}

/** What every channel account must do: run it in the tests of each plugin's channel part. */
export function channelAccountContract(test: TestApi, name: string, make: () => Promise<ChannelHarness>): void {
  const { describe, it, expect } = test
  describe(`ChannelAccount contract: ${name}`, () => {
    it('starts from now, then hands out each new message once', async () => {
      const { account, arrive } = await make()
      const first = await account.sync(null)
      if (first.kind !== 'synced') throw new Error('expected synced')
      expect(first.messages).toEqual([])
      arrive('n-1')
      arrive('n-2')
      const second = await account.sync(first.cursor)
      if (second.kind !== 'synced') throw new Error('expected synced')
      expect(second.messages.map((m) => m.channelMessageId)).toEqual(['n-1', 'n-2'])
      expect(second.messages.every((m) => m.accountId === account.accountId && m.channel === account.channel)).toBe(true)
      const third = await account.sync(second.cursor)
      expect(third).toMatchObject({ kind: 'synced', messages: [] })
    })

    it('sends a message once, however often it is asked with the same key', async () => {
      const { account } = await make()
      const message = { to: 'team@shop.example', threadKey: null, subject: 'Hello', text: 'Hi', idempotencyKey: 'k-1' }
      const first = await account.send(message)
      const second = await account.send(message)
      expect(first.kind).toBe('sent')
      expect(second).toEqual(first)
    })
  })
}

/**
 * What every built tool server must do, tried on the package itself in a process of its own. Run it in the plugin's
 * tests after its build. `values`: a sign-in's, made up.
 */
export function toolPartContract({ describe, it, expect }: TestApi, name: string, options: TestToolsOptions): void {
  describe(`Tool part contract: ${name}`, () => {
    it('has the tools its manifest names', async () => {
      const manifest: unknown = JSON.parse(readFileSync(options.manifest, 'utf8'))
      expect(manifestTextProblems(manifest)).toEqual([])
      const { parts } = manifest as { parts: { mcp: { sendTools?: string[] }; channel?: { chatTools?: Record<string, string> } } }
      const tools = await startTestTools(options)
      try {
        const names = await tools.list()
        expect(names.length).toBeGreaterThan(0)
        const named = [...(parts.mcp.sendTools ?? []), ...Object.values(parts.channel?.chatTools ?? {})]
        expect(named.filter((tool) => !names.includes(tool))).toEqual([])
      } finally {
        await tools.stop()
      }
    }, 60_000)

    it('answers nobody but Pandos, and no call without its caller', async () => {
      const tools = await startTestTools(options)
      try {
        expect(await tools.statusWithout('key')).toBeGreaterThanOrEqual(400)
        // Not 401 or 403: Claude Code would leave the plugin out of every later session.
        expect(await tools.statusWithout('caller')).toBe(409)
      } finally {
        await tools.stop()
      }
    }, 60_000)

    it('starts without a sign-in, as Pandos tries it before it installs a version', async () => {
      const tools = await startTestTools({ ...options, values: {} })
      await tools.stop()
    }, 60_000)

    it('ends with Pandos, by itself', async () => {
      expect(await (await startTestTools(options)).stop()).toEqual({ code: 0, killed: false })
    }, 60_000)
  })
}

/** The provider of a channel under test, as the author's test plays it. */
export interface ChannelPartHarness {
  /** The built package's plugin.json, and a sign-in's values. */
  manifest: string
  values: Record<string, string>
  /** A person writes in the conversation `room` (any name the test uses); resolves with where the channel finds it. */
  write(room: string, text: string): Promise<ThreadRef>
  /** Links the made-up phone, for a channel with a device link (TestChannelOptions). */
  link?: TestChannelOptions['link']
  /** Called after each case. */
  close(): Promise<void>
}

/**
 * What every built channel must do, tried on the package itself in a process of its own. Run it in the plugin's tests
 * after its build; `make` starts a made-up provider, never a real one.
 */
export function channelPartContract(test: TestApi, name: string, make: () => Promise<ChannelPartHarness>): void {
  const { describe, it, expect } = test
  const until = async (what: string, holds: () => boolean): Promise<void> => {
    for (const end = Date.now() + WAIT_MS; !holds();) {
      if (Date.now() > end) throw new Error(`${what}: not within ${WAIT_MS / 1000} seconds`)
      await new Promise((done) => setTimeout(done, 20))
    }
  }
  const tried = (what: string, run: (harness: ChannelPartHarness, start: (more?: Partial<TestChannelOptions>) => Promise<TestChannel>) => Promise<void>): void => {
    it(what, async () => {
      const harness = await make()
      const started: TestChannel[] = []
      try {
        await run(harness, async (more) => {
          const channel = await startTestChannel({ manifest: harness.manifest, values: harness.values, link: harness.link, ...more })
          started.push(channel)
          return channel
        })
      } finally {
        await Promise.all(started.map((channel) => channel.stop()))
        await harness.close()
      }
    }, 60_000)
  }

  describe(`Channel part contract: ${name}`, () => {
    it('describes itself in words Pandos takes', async () => {
      const { manifest, close } = await make()
      try {
        expect(manifestTextProblems(JSON.parse(readFileSync(manifest, 'utf8')))).toEqual([])
      } finally {
        await close()
      }
    }, 60_000)

    tried('hands over a message once, as it was written, where its conversation has it', async ({ write }, start) => {
      const channel = await start()
      const thread = await write('one', 'First line\nSecond line')
      await until('the message', () => channel.messages.length > 0)
      await write('one', 'Another')
      await until('the next message', () => channel.messages.length > 1)
      expect(channel.messages.map(({ text }) => text)).toEqual(['First line\nSecond line', 'Another'])
      expect(channel.messages[0].thread).toEqual(thread)
      expect(channel.messages[1].ts > channel.messages[0].ts).toBe(true)
      expect(channel.messages[0].sender.kind).not.toBe('self')
    })

    tried('ends when it is told to, by itself', async (_harness, start) => {
      expect(await (await start()).stop()).toEqual({ code: 0, killed: false })
    })

    tried('loses no message that could not be stored: it brings it again, or reads it back after a restart', async ({ write }, start) => {
      const state = memoryAccountState()
      const refused: string[] = []
      const first = await start({ state, store: ({ text }) => { refused.push(text); throw new Error('not stored') } })
      const thread = await write('one', 'Keep me')
      await until('the message', () => refused.length > 0)
      await first.stop()
      const again = await start({ state })
      const read = await again.read(thread)
      await until('the message again', () => [...again.messages, ...(read === 'gone' ? [] : read)].some(({ text }) => text === 'Keep me'))
    })

    tried('hands over nothing of a thread no task waits for', async ({ manifest, write }, start) => {
      // In a channel with chats, a person finds such a message in the Inbox: it is not asked about.
      const { parts } = JSON.parse(readFileSync(manifest, 'utf8')) as { parts: { channel: { capabilities: string[] } } }
      if (!parts.channel.capabilities.includes('threads')) return
      const [quiet, wanted] = [await write('quiet', 'Before'), await write('wanted', 'Before')]
      const channel = await start({ wants: ({ channelId, threadTs }) => channelId === wanted.channelId && threadTs === wanted.threadTs })
      expect(quiet).not.toEqual(wanted)
      await write('quiet', 'Not for Pandos')
      await write('wanted', 'For Pandos')
      await until('the message', () => channel.messages.some(({ text }) => text === 'For Pandos'))
      expect(channel.messages.every(({ thread }) => thread.channelId === wanted.channelId && thread.threadTs === wanted.threadTs)).toBe(true)
    })
  })
}
