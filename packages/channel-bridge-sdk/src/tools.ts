// A plugin's tool server (`@engramprotocol/channel-bridge-sdk/tools`). Apart from the rest, so a channel does not carry
// the MCP SDK in its bundle.
export { McpHttpEndpoint } from './http-endpoint'
export type { McpHttpCaller, McpHttpEndpointOptions, McpHttpServer } from './http-endpoint'
export { CALLER_HEADER, CALLER_JWT_HEADER, CALLER_TTL_S, verifyCaller } from './caller-assertion'
export type { CallerClaims, VerifiedCaller } from './caller-assertion'
export { hostSettingsFrom, LISTENING_PREFIX, runPluginTools, serveSharedPlugin, SHARED_PLUGIN_ENV, sharedPluginSettingsFrom } from './plugin-http'
export type { PluginCaller, PluginHostSettings, PluginToolsOptions, SharedPluginOptions, SharedPluginServer, SharedPluginSettings } from './plugin-http'
