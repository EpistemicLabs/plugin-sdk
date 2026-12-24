import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { manifestProblems } from '../src/plugin-manifest'
import { readManifestV2, runsPerSignIn } from '../src/contract-manifest'
import { TEXT_LIMITS } from '../src/manifest-texts'
import { channelPartContract, toolPartContract } from '../src/testing'
import type { TestApi } from '../src/testing'
import { changed, MANIFESTS, PHONE, rawManifest, REFUSED, TAKEN, withSdk } from './manifest-cases'

const work = mkdtempSync(join(tmpdir(), 'manifest-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))
let files = 0

/** What a part's contract says of a manifest, before it starts anything; null when it finds nothing. */
async function contractSays(part: 'tools' | 'channel', manifest: unknown): Promise<string | null> {
  const file = join(work, `${++files}.json`)
  writeFileSync(file, JSON.stringify(manifest))
  const cases: (() => Promise<void>)[] = []
  const collect = { describe: (_name: string, body: () => void) => body(), it: (_name: string, run: () => Promise<void>) => { cases.push(run) }, expect } as unknown as TestApi
  if (part === 'tools') toolPartContract(collect, 'x', { manifest: file })
  else channelPartContract(collect, 'x', async () => ({ manifest: file, values: {}, write: async () => ({ channelId: 'x', threadTs: '' }), close: async () => undefined }))
  return cases[0]().then(() => null, (error: { actual?: unknown }) => JSON.stringify(error.actual))
}

describe('the check of a plugin.json', () => {
  it.each(TAKEN)('takes %s', async (_what, manifest) => {
    expect(manifestProblems(manifest)).toEqual([])
    expect(readManifestV2(manifest).ok).toBe(true)
    for (const part of ['tools', 'channel'] as const) expect(await contractSays(part, manifest)).toBeNull()
  })

  it.each(REFUSED)('refuses %s', async (_what, manifest, word) => {
    const problems = manifestProblems(manifest)
    expect(problems.join('; ')).toContain(word)
    expect(readManifestV2(manifest)).toEqual({ ok: false, reason: problems.join('; ') })
    for (const part of ['tools', 'channel'] as const) expect(await contractSays(part, manifest)).toContain(word)
  })

  it('names the field each problem is about, and every problem', () => {
    const problems = manifestProblems({ ...changed('field-notes', 'grants', []), secrets: { apiKey: { label: 'API key' }, spare: { label: 'Spare' } } })
    expect(problems).toEqual(['grants: a channel needs task-replies', 'secrets.spare: no part uses it'])
  })

  it('says once what to do about a missing SDK range', () => {
    const missing = ['engines.sdk: a plugin with a channel needs engines.sdk; use min 1.2.0, below 2.0.0']
    expect(manifestProblems(changed('field-notes', 'engines.sdk', undefined))).toEqual(missing)
    const { sdk: _, ...engines } = changed('whatsapp', 'auth.phone', PHONE).engines as Record<string, unknown>
    expect(manifestProblems({ ...changed('whatsapp', 'auth.phone', PHONE), engines })).toEqual(missing)
  })

  it('runs a tool server once per sign-in when it gets something of one, a value or its access', () => {
    const of = (name: (typeof MANIFESTS)[number]) => {
      const read = readManifestV2(rawManifest(name))
      return read.ok && runsPerSignIn(read.manifest)
    }
    expect(Object.fromEntries(MANIFESTS.map((name) => [name, of(name)]))).toEqual({ slack: true, whatsapp: false, 'field-notes': true, 'unit-converter': false, letters: true })
  })

  it('says of send tools beside chats only that the chats grant sends', () => {
    expect(manifestProblems(changed('whatsapp', 'parts.mcp.sendTools', ['post']))).toEqual(['parts.mcp.sendTools: a channel with chats sends through the chats grant, which links the chat itself'])
  })

  it.each([
    ['a value of Pandos', changed('field-notes', 'settings.expiresAt', { type: 'text', label: 'Until' }), 'settings.expiresAt'],
    ['a secret', changed('field-notes', 'settings.apiKey', { type: 'text', label: 'Key' }), 'settings.apiKey'],
    ['something every object has, as a setting', changed('field-notes', 'settings.constructor', { type: 'text', label: 'x' }), 'settings.constructor'],
    ['something every object has, as a server', changed('unit-converter', 'parts.mcp.serverName', 'constructor'), 'parts.mcp.serverName'],
    ['something every object has, as a plugin', changed('unit-converter', 'id', 'constructor'), 'id'],
    ['a variable of Pandos', changed('unit-converter', 'parts.mcp.env', { EML_PLUGIN_KEY: 'x' }), 'parts.mcp.env.EML_PLUGIN_KEY'],
  ])('asks for another name where one is taken: %s', (_what, manifest, field) => {
    expect(manifestProblems(manifest)).toEqual([expect.stringMatching(new RegExp(`^${field.replaceAll('.', '\\.')}: choose another name`))])
  })

  it('counts a text up to the limit of each', () => {
    const phone = (key: string, length: number) => manifestProblems(withSdk(changed('whatsapp', 'auth.phone', { ...PHONE, [key]: 'x'.repeat(length) })))
    for (const [key, limit] of Object.entries({ devices: TEXT_LIMITS.place, scan: TEXT_LIMITS.place, enterCode: TEXT_LIMITS.place, notice: TEXT_LIMITS.notice })) {
      expect(phone(key, limit)).toEqual([])
      expect(phone(key, limit + 1)).toHaveLength(1)
    }
    const description = (length: number) => manifestProblems(withSdk(changed('field-notes', 'parts.channel.description', 'x'.repeat(length))))
    expect(description(TEXT_LIMITS.description)).toEqual([])
    expect(description(TEXT_LIMITS.description + 1)).toHaveLength(1)
  })
})
