// A channel that polls the test's notes service; `flaw` (a value of the sign-in) makes it break one rule.
const { runChannelPlugin } = require('../../../dist/index.js')

const flaw = process.env.TZ?.startsWith('flaw-') ? process.env.TZ.slice(5) : ''
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

function createThreads({ service, apiKey }, { accountId, spaces, state }) {
  const notes = async () => (await fetch(service, { headers: { authorization: apiKey } })).json()
  const messageOf = ({ room, at, text }) => ({ thread: { channelId: room, threadTs: 'first' }, ts: at, sender: { kind: 'member', name: 'Kim' }, text: flaw === 'trims' ? text.split('\n')[0] : text })
  return {
    channel: 'field-notes', accountId, spaces,
    listen(listener) {
      let stopped = false
      // Asks for something of an account that is none of its own.
      if (flaw === 'other-account') require('node:fs').writeSync(3, `${JSON.stringify({ v: 1, type: 'request', id: 'other', method: 'state.clear', params: { account: 'another' } })}\n`)
      void (async () => {
        await listener.onConnected()
        let after = Buffer.from((await state.get(['after'])).after ?? '').toString()
        while (!stopped) {
          for (const note of (await notes()).filter(({ at }) => at > after)) {
            const message = messageOf(note)
            const wanted = flaw === 'asks-nobody' || (await listener.wants(message.thread))
            const stored = !wanted || (await listener.onMessage(message).then(() => true, () => flaw === 'loses'))
            if (!stored) break
            after = note.at
            await state.set({ after: Buffer.from(after) })
          }
          await wait(10)
        }
      // What was under way as it stopped has nobody to answer it any more.
      })().catch((error) => { if (!stopped) throw error })
      return { stop: () => { stopped = true } }
    },
    ...(flaw === 'no-identity' ? {} : { identity: async () => ({ kind: 'known', identity: flaw === 'empty-identity' ? '' : flaw === 'another-identity' ? `process ${process.pid}` : 'kim at notes' }) }),
    // One note a page, as a provider with small pages has it.
    readThread: async ({ channelId }, after) => (flaw === 'small-pages' ? (([first, ...rest]) => ({ kind: 'read', messages: first ? [messageOf(first)] : [], ...(rest.length ? { next: first.at } : {}) }))((await notes()).filter(({ room, at }) => room === channelId && at > after)) : { kind: 'read', messages: flaw === 'loses' ? [] : (await notes()).filter(({ room, at }) => room === channelId && at > after).map(messageOf) }),
  }
}

const configSchema = { safeParse: (config) => (config.apiKey && config.service ? { success: true, data: config } : { success: false }) }
void runChannelPlugin({ type: 'field-notes', configSchema, createThreads }, { pluginId: 'field-notes', version: flaw === 'version' ? '9.9.9' : '0.3.0', protocols: [1], capabilities: ['threads'] })
