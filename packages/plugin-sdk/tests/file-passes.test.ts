import { describe, expect, it } from 'vitest'
import { FilePasses } from '../src/file-passes'

// What lets one tool call store more than one file: each pass is taken once and gives the next.

const NOW = 1_800_000_000_000

describe('the passes for the further files of a tool call', () => {
  it('are taken once each, 24 after the first file', () => {
    const passes = new FilePasses<string>()
    let next = passes.after({ of: 'kim' }, NOW)
    const seen = new Set<string>()
    let files = 1
    while (next !== null) {
      expect(seen.has(next)).toBe(false)
      seen.add(next)
      const taken = passes.take(next, NOW)
      expect(passes.take(next, NOW)).toBeNull()
      expect(taken?.of).toBe('kim')
      files += 1
      next = passes.after(taken!, NOW)
    }
    expect(files).toBe(25)
  })

  it('cannot be made up', () => {
    const passes = new FilePasses<string>()
    passes.after({ of: 'kim' }, NOW)
    for (const made of [undefined, '', 'x', '0'.repeat(43)]) expect(passes.take(made, NOW)).toBeNull()
  })

  it('run out two minutes after the file before, and none is kept then', () => {
    const passes = new FilePasses<string>()
    const [early, late] = [passes.after({ of: 'kim' }, NOW)!, passes.after({ of: 'kim' }, NOW)!]
    expect(passes.take(early, NOW + 119_000)).not.toBeNull()
    expect(passes.take(late, NOW + 120_000)).toBeNull()
    passes.after({ of: 'ada' }, NOW + 120_000)
    expect(passes.size).toBe(1)
  })
})
