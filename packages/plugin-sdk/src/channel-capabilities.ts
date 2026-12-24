/** How a channel's conversations work (`threads` or `chats`), and whether it is linked as a device of a phone. The manifest and the protocol name the same. */
export const CHANNEL_CAPABILITIES = ['threads', 'chats', 'device-link'] as const
export type ChannelCapability = (typeof CHANNEL_CAPABILITIES)[number]
