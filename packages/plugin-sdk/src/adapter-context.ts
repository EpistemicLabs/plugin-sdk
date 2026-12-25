import type { AccessToken } from './access-token'
import type { AccountState } from './account-state'
import type { ChannelUnavailable } from './unavailable'

/**
 * What of a chat the host takes beside texts and images, so a channel hands an older one nothing it would refuse or
 * take for something else.
 *
 *   files   a message's file that is no image, with its name
 *   groups  messages of the groups a task joined, with their group and member
 *   changes that a message was edited or deleted, or got a reaction
 */
export const HOST_FEATURES = ['files', 'groups', 'changes'] as const
export type HostFeature = (typeof HOST_FEATURES)[number]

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
  /** What the host takes beside texts and images; left out by one from before there was more. */
  readonly accepts?: readonly HostFeature[]
  /**
   * An access token of an `oauth2` sign-in, asked before each request to the provider. `refused`: the token the provider did
   * not take; ask with it once, and again without a token means the access is gone. For any other sign-in there is none
   * (`bad_answer`).
   */
  accessToken?(refused?: string): Promise<AccessToken | ChannelUnavailable>
}
