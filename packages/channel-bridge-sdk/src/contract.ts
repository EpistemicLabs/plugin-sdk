// What Pandos itself needs of the contract: the bridge and the host (`@engramprotocol/channel-bridge-sdk/contract`). Not an
// import of the npm package: it changes with Pandos.
export { CHANNEL_CAPABILITIES, helloProblem, PROTOCOL_VERSION, readResult, readSendOutcome, readThreadPage, startAfter, toThreadMessage, toThreadRef, toWireMessage, toWireThread } from './channel-protocol'
export type { ExpectedPlugin, MethodResult, ParamsOf, RequestFrame, ResultOf, WireMessage } from './channel-protocol'
export { ChannelError, FramePeer, resultOf } from './frame-peer'
export type { CloseReason, Exchange, FramePeerOptions } from './frame-peer'
export { runChannelWorker } from './channel-worker'
export type { WorkerPipes } from './channel-worker'
export { isChatAccount } from './chats'
export { cursorSchema, providerIdSchema } from './wire-ids'
export { SEND_RECEIPT_META, sendOutcomeOf } from './send-receipt'
export type { SendOutcome, SendReceipt } from './send-receipt'
export { workerEnv } from './worker-env'

/** The version of this SDK, which a manifest's `engines.sdk` names. */
export const SDK_VERSION = '1.2.0'
