/** Versions as a plugin.json names them. Pandos orders its own releases by the same pattern (its app-version.ts). */

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export const isVersion = (text: string): boolean => VERSION.test(text)

/** The version without its pre-release: 1.2.3 of 1.2.3-beta.1. */
export const coreOf = (version: string): string => version.split('-')[0]

/** Orders two versions by their numbers alone; a pre-release counts as its release. */
export function compareCores(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => coreOf(version).split('.').map(Number))
  const at = left.findIndex((number, index) => number !== right[index])
  return at < 0 ? 0 : left[at] < right[at] ? -1 : 1
}

/** Whether every version from `min` on has what came with the release `since`. */
export function knownFrom(since: string, min: string): boolean {
  if (!isVersion(min)) return false
  const order = compareCores(min, since)
  return order > 0 || (order === 0 && !min.includes('-'))
}
