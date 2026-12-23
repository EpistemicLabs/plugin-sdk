// The channel: it brings what people write back to the task that wrote to them. Pandos runs one process for all sign-ins.
import { setTimeout as wait } from 'node:timers/promises'
import { defineThreadAdapter, runChannelPlugin, type ThreadMessage } from '@engramprotocol/channel-bridge-sdk'
import { z } from 'zod'
import { id, parts, version } from '../plugin.json'
import { NotesService, type Note } from './service'

const EVERY_MS = 1000
const RETRY_MS = 5000

const messageOf = (note: Note): ThreadMessage => ({
  thread: { channelId: note.room, threadTs: note.thread },
  ts: note.id,
  sender: { kind: note.own ? 'self' : 'member', name: note.author },
  text: note.text,
})

const adapter = defineThreadAdapter({
  type: id,
  // A sign-in's values: the settings, and the secrets the manifest names for the channel.
  configSchema: z.object({ apiKey: z.string().min(1), service: z.url() }),
  createThreads({ apiKey, service: address }, { accountId, spaces, state }) {
    const service = new NotesService(address, apiKey)
    return {
      channel: id, accountId, spaces,
      listen(listener) {
        const stopping = new AbortController()
        const { signal } = stopping
        /** Hands over what is new, one after the other, and keeps how far it came only once that is stored. */
        const follow = async (): Promise<never> => {
          await listener.onConnected(signal)
          let after = Buffer.from((await state.get(['after'])).after ?? []).toString()
          for (;;) {
            for (const note of await service.after(after, signal)) {
              const message = messageOf(note)
              if (!note.own && await listener.wants(message.thread)) await listener.onMessage(message)
              after = note.id
              await state.set({ after: Buffer.from(after) })
            }
            await wait(EVERY_MS, undefined, { signal })
          }
        }
        void (async () => {
          while (!signal.aborted) {
            // The service or Pandos did not answer: connect again, from where it was.
            await follow().catch(() => undefined)
            await wait(RETRY_MS, undefined, { signal }).catch(() => undefined)
          }
        })()
        return { stop: () => stopping.abort() }
      },
      async readThread({ channelId, threadTs }, after, signal) {
        const notes = await service.thread(channelId, threadTs, after, signal)
        return { kind: 'read', messages: notes.map(messageOf) }
      },
    }
  },
})

void runChannelPlugin(adapter, { pluginId: id, version, protocols: parts.channel.protocols, capabilities: ['threads'] })
