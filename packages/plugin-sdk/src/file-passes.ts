import { randomBytes } from 'node:crypto'

/** The most files one tool call stores. */
export const MAX_FILES_PER_CALL = 25
/** How long the next file may take to come after the answer to the one before. */
const PASS_MS = 2 * 60_000

/** A file that was asked to be stored: whose call it is, and which file of it. */
export interface FileOfCall<Of> {
  of: Of
  /** 1 when left out. */
  nth?: number
}

/**
 * A caller assertion serves one call back, and a tool call may have several files to store. So the answer to each file holds
 * a pass for the next one of the same call: as single-use as the assertion, soon run out, and none after the last one a call
 * may store. Pandos keeps them in memory; a pass that is lost with its answer ends the row.
 */
export class FilePasses<Of> {
  private readonly passes = new Map<string, Required<FileOfCall<Of>> & { until: number }>()

  get size(): number {
    return this.passes.size
  }

  /** The pass for the file after this one, or null after the last. Made with the answer, since its time runs from here. */
  after({ of, nth = 1 }: FileOfCall<Of>, now: number = Date.now()): string | null {
    for (const [pass, { until }] of this.passes) if (until <= now) this.passes.delete(pass)
    if (nth >= MAX_FILES_PER_CALL) return null
    const pass = randomBytes(32).toString('base64url')
    this.passes.set(pass, { of, nth: nth + 1, until: now + PASS_MS })
    return pass
  }

  /** The file a pass is for, once. */
  take(pass: string | undefined, now: number = Date.now()): FileOfCall<Of> | null {
    const held = pass === undefined ? undefined : this.passes.get(pass)
    if (pass === undefined || !held) return null
    this.passes.delete(pass)
    return held.until > now ? { of: held.of, nth: held.nth } : null
  }
}
