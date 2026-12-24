import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { manifestProblems } from '../src/plugin-manifest'
import { readManifestV2 } from '../src/contract-manifest'
import { TEXT_LIMITS } from '../src/manifest-texts'
import { channelPartContract, toolPartContract } from '../src/testing'
import type { TestApi } from '../src/testing'
import { changed, PHONE, REFUSED, TAKEN, withSdk } from './manifest-cases'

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
    expect(await contractSays('channel', manifest)).toBeNull()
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
