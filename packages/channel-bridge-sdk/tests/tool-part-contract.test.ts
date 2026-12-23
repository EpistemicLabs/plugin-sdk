import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { SDK_VERSION } from '../src/contract'
import { sendOutcomeOf, startTestTools, toolPartContract } from '../src/testing'
import type { TestApi } from '../src/testing'

// The contract every built tool server is tried against (testing.ts), on a server that keeps it, and on ones that break a rule each.

const options = { manifest: join(__dirname, 'fixtures/notes-tools/plugin.json'), values: { apiKey: 'placeholder' } }

toolPartContract({ describe, it, expect }, 'field notes', options)

describe('a tool server under test', () => {
  const before = process.env.TZ
  afterEach(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before })

  it('is called with its values and for a session, as Pandos does', async () => {
    const tools = await startTestTools(options)
    const result = await tools.call('post_note', { text: 'Rain' })
    expect(result.content).toEqual([{ type: 'text', text: 'Rain in the garden, for test-task, with placeholder' }])
    expect(sendOutcomeOf(result)).toMatchObject({ kind: 'sent', receipt: { messageId: 'n-1' } })
    await tools.stop()
  })

  it.each(['moves', 'names-events'])('has no answer from one Pandos would have none from: %s', async (flaw) => {
    process.env.TZ = `flaw-${flaw}`
    const tools = await startTestTools(options)
    await expect(tools.call('post_note', { text: 'Rain' })).rejects.toThrow()
    await tools.stop()
  })

  it('fails the contract where it breaks a rule', async () => {
    const failing = async (flaw: string, manifest = options.manifest): Promise<string[]> => {
      process.env.TZ = `flaw-${flaw}`
      const cases: [string, () => Promise<void>][] = []
      const collect = { describe: (_name: string, body: () => void) => body(), it: (name: string, run: () => Promise<void>) => { cases.push([name, run]) }, expect }
      toolPartContract(collect as unknown as TestApi, flaw, { ...options, manifest })
      return (await Promise.all(cases.map(([name, run]) => run().then(() => null, () => name)))).filter((name) => name !== null)
    }
    expect(await failing('no-send-tool')).toEqual([expect.stringContaining('its manifest names')])
    const chats = join(__dirname, 'fixtures/notes-tools/plugin-chats.json')
    expect(await failing('none', chats)).toEqual([])
    expect(await failing('no-chat-tool', chats)).toEqual([expect.stringContaining('its manifest names')])
    expect(await failing('open')).toEqual([expect.stringContaining('nobody but Pandos')])
    expect(await failing('forbids')).toEqual([expect.stringContaining('nobody but Pandos')])
    expect(await failing('fails-at-end')).toEqual([expect.stringContaining('ends with Pandos')])
    expect(await failing('needs-key')).toEqual([expect.stringContaining('without a sign-in')])
    expect(await failing('silent')).toHaveLength(4)
  }, 60_000)
})

it('carries the version a manifest’s sdk range is about', async () => {
  expect((await import('../package.json')).default.version).toBe(SDK_VERSION)
})
