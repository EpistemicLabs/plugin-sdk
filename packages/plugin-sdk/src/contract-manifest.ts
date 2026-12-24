// The rules of a plugin.json as Pandos itself reads one (`@pandos.ai/plugin-sdk/contract/manifest`). Apart from contract.ts: Pandos's
// domain takes them, so nothing here reaches a server, a socket or a process.
export { CHANNEL_CAPABILITIES } from './channel-capabilities'
export { HOST_GRANTS, pluginIdSchema, readManifestV2, runsPerSignIn } from './plugin-manifest'
export type { HostGrant, ManifestResult, PluginManifest } from './plugin-manifest'
export { channelDescriptionSchema, chatToolsSchema, phoneTextsSchema } from './manifest-texts'
export type { ChatToolNames, PhoneTexts } from './manifest-texts'
export type { OAuthSignIn } from './oauth-sign-in'
