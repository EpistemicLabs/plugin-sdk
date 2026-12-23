import type { AccountState } from './account-state'

/** An account state in memory; `failNextSet` makes the next `set` fail, writing nothing. */
export function memoryAccountState(): AccountState & { failNextSet(): void } {
  const values = new Map<string, Uint8Array>()
  let failNext = false
  return {
    async get(keys) {
      const found: Record<string, Uint8Array> = {}
      for (const key of keys) {
        const value = values.get(key)
        if (value !== undefined) found[key] = Uint8Array.from(value)
      }
      return found
    },
    async set(entries) {
      if (failNext) {
        failNext = false
        throw new Error('the account state could not be written')
      }
      for (const [key, value] of Object.entries(entries)) {
        if (value === null) values.delete(key)
        else values.set(key, Uint8Array.from(value))
      }
    },
    async clear() {
      values.clear()
    },
    failNextSet() {
      failNext = true
    },
  }
}
