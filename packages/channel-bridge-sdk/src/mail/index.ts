// Mail (`@engramprotocol/channel-bridge-sdk/mail`), for the channels built into Pandos. No plugin package can bring one yet,
// so the npm package has no such import.
export type { Channel } from './address'
export { domainOf, normalizeMailAddress } from './address'
export type { InboundMessage } from './inbound-message'
export type { ChannelAccount, OutgoingMessage, SendOutcome, SyncResult } from './account'
export type { ChannelAdapter } from './adapter'
export { defineChannelAdapter } from './adapter'
export type { ChannelHarness } from './contract-tests'
export { channelAccountContract } from './contract-tests'
