// What the cockpit's host needs of the contract, apart from the bridge's own parts (`@engramprotocol/channel-bridge-sdk/contract`).
export { helloProblem, PROTOCOL_VERSION } from './channel-protocol'
export { FramePeer } from './frame-peer'
export { SEND_RECEIPT_META, sendOutcomeOf } from './send-receipt'
export type { SendOutcome, SendReceipt } from './send-receipt'
export { workerEnv } from './worker-env'

/** The version of this SDK, which a manifest's `engines.sdk` names. */
export const SDK_VERSION = '1.2.0'
