import type { AccountState } from './account-state'

/** What the bridge knows about an account before its adapter creates it. */
export interface AdapterContext {
  /** Unique across all accounts of the bridge. */
  readonly accountId: string
  /** The agent spaces where its plugin is on: its messages are routed among their jobs. */
  readonly spaces: readonly string[]
  /** What the account keeps between starts (a chat channel's keys), owner-only in the bridge's database. */
  readonly state: AccountState
  /** False: Pandos drops whatever the account brings now, as it is on in no space or may hand over nothing. None of its messages is written down for later. */
  readonly keeps?: boolean
}
