import { readFileSync } from 'fs'
import type { describe, expect, it } from 'vitest'
import { memoryAccountState } from './memory-account-state'
import { manifestProblems } from './plugin-manifest'
import { startTestChannel } from './test-channel'
import { startTestTools } from './test-tools'
import type { TestChannel, TestChannelOptions } from './test-channel'
import type { TestToolsOptions } from './test-tools'
import type { ThreadRef } from './threads'

const WAIT_MS = 10_000

/** The test runner's functions; passed in, so this module loads in a CommonJS build without the runner. */
export interface TestApi {
  describe: typeof describe
  it: typeof it
  expect: typeof expect
}

/**
 * What every built tool server must do, tried on the package itself in a process of its own. Run it in the plugin's
 * tests after its build. `values`: a sign-in's, made up.
 */
export function toolPartContract({ describe, it, expect }: TestApi, name: string, options: TestToolsOptions): void {
  describe(`Tool part contract: ${name}`, () => {
    it('has a plugin.json Pandos takes', async () => {
      expect(manifestProblems(JSON.parse(readFileSync(options.manifest, 'utf8')))).toEqual([])
    })

    it('has the tools its manifest names', async () => {
      const { parts } = JSON.parse(readFileSync(options.manifest, 'utf8')) as { parts: { mcp: { sendTools?: string[] }; channel?: { chatTools?: Record<string, string> } } }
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
  /** The access tokens of an `oauth2` sign-in (TestChannelOptions). */
  accessToken?: TestChannelOptions['accessToken']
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
          const channel = await startTestChannel({ manifest: harness.manifest, values: harness.values, accessToken: harness.accessToken, link: harness.link, ...more })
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
    it('has a plugin.json Pandos takes', async () => {
      const { manifest, close } = await make()
      try {
        expect(manifestProblems(JSON.parse(readFileSync(manifest, 'utf8')))).toEqual([])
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

    tried('says after a restart that it is the same account, when it says whose account it is', async (_harness, start) => {
      const first = await start()
      const identity = await first.identity()
      await first.stop()
      expect(await (await start()).identity()).toBe(identity)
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
