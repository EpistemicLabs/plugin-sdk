import { expect, it } from 'vitest'
import { compareCores, isVersion } from '../src/versions'
import { NO_VERSIONS, PRE_RELEASES, VERSIONS } from './manifest-cases'

it('knows a version, and orders two by their numbers', () => {
  for (const version of [...VERSIONS, ...PRE_RELEASES]) expect(isVersion(version), version).toBe(true)
  for (const text of NO_VERSIONS) expect(isVersion(text), JSON.stringify(text)).toBe(false)
  for (const [at, a] of VERSIONS.entries()) for (const [other, b] of VERSIONS.entries()) expect(compareCores(a, b), `${a} ${b}`).toBe(Math.sign(at - other))
  for (const pre of PRE_RELEASES) expect(compareCores(pre, '1.2.0')).toBe(0)
})
