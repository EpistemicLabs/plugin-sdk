// What Pandos itself needs of the tool servers (`@engramprotocol/channel-bridge-sdk/contract/tools`): the endpoint, the caller
// assertions, and the settings a process gets. Apart from contract.ts, so the bridge does not carry the MCP SDK.
export { McpHttpEndpoint } from './http-endpoint'
export type { McpHttpCaller, McpHttpEndpointOptions } from './http-endpoint'
export { CALLER_HEADER, CALLER_JWT_HEADER, CALLER_TTL_S, verifyCaller } from './caller-assertion'
export type { CallerClaims, VerifiedCaller } from './caller-assertion'
export { hostSettingsFrom, LISTENING_PREFIX, SHARED_PLUGIN_ENV, sharedPluginSettingsFrom } from './plugin-http'
export type { SharedPluginSettings } from './plugin-http'
