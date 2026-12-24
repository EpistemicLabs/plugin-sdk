// The channel: every message people write goes to Pandos, which wakes the task that holds the chat or puts it in the Inbox.
import { setTimeout as wait } from 'node:timers/promises'
import { defineThreadAdapter, runChannelPlugin, type ChatAccount, type ThreadMessage } from '@engramprotocol/channel-bridge-sdk'
import { z } from 'zod'
import { id, parts, version } from '../plugin.json'
import { HotlineService, Refused, type HotlineMessage } from './service'

const EVERY_MS = 1000
const RETRY_MS = 5000

/** A chat is one thread: `threadTs` is empty. */
const chatWith = (person: string) => ({ channelId: person, threadTs: '' })
const messageOf = ({ person, id: ts, own, text }: HotlineMessage): ThreadMessage => ({
  thread: chatWith(person), ts, text,
  sender: own ? { kind: 'self', name: 'You' } : { kind: 'contact', name: person, address: person },
})

const adapter = defineThreadAdapter({
  type: id,
  configSchema: z.object({ apiKey: z.string().min(1), service: z.url() }),
  createThreads({ apiKey, service: address }, { accountId, spaces, state, keeps }): ChatAccount {
    const service = new HotlineService(address, apiKey)
    let connected = false
    return {
      channel: id, accountId, spaces, keepsUnlinked: true,
      listen(listener) {
        const stopping = new AbortController()
        const { signal } = stopping
        const follow = async (): Promise<never> => {
          let after = Buffer.from((await state.get(['after'])).after ?? []).toString()
          let messages = await service.after(after, undefined, signal)
          connected = true
          await listener.onConnected(signal)
          for (;;) {
            for (const message of messages) {
              // `keeps` is false while the plugin is on in no space: Pandos would drop it.
              if (!message.own && keeps !== false) await listener.onMessage(messageOf(message))
              after = message.id
              await state.set({ after: Buffer.from(after) })
            }
            await wait(EVERY_MS, undefined, { signal })
            messages = await service.after(after, undefined, signal)
          }
        }
        void (async () => {
          while (!signal.aborted) {
            await follow().catch(() => undefined)
            connected = false
            await wait(RETRY_MS, undefined, { signal }).catch(() => undefined)
          }
        })()
        return { stop: () => stopping.abort() }
      },
      async readThread({ channelId }, after, signal) {
        return { kind: 'read', messages: (await service.after(after, channelId, signal)).map(messageOf) }
      },
      chatOf: (to) => (/^[a-z]+$/.test(to) ? chatWith(to) : null),
      addressOf: ({ channelId }) => channelId,
      async lookup(person) {
        try {
          return await service.knows(person) ? { kind: 'found', thread: chatWith(person), address: person } : { kind: 'not_on_channel' }
        } catch {
          return { kind: 'unavailable', reason: 'unreachable', retryable: true }
        }
      },
      async send(to, text) {
        try {
          const { id: ts, person } = await service.send(to, text)
          return { kind: 'sent', thread: chatWith(person), ts, address: person }
        } catch (error) {
          // Only the service's own no is certain. After anything else the message may be there: Pandos sends it no second time.
          return error instanceof Refused
            ? { kind: 'failed', reason: 'not_on_channel', retryable: false }
            : { kind: 'failed', reason: 'outcome_unknown', retryable: false }
        }
      },
      // Nothing is linked to a phone: the sign-in is the API key, and it ends in Pandos.
      link: {
        status: () => ({ state: connected ? 'connected' : 'connecting' }),
        start: async () => ({ state: connected ? 'connected' : 'connecting' }),
        unlink: async () => ({ confirmed: true }),
      },
    }
  },
})

void runChannelPlugin(adapter, { pluginId: id, version, protocols: parts.channel.protocols, capabilities: ['chats'] })
