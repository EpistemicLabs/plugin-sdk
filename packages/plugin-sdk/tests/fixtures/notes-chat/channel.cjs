// A channel with chats that connects once a made-up phone is linked, and keeps its link.
const { runChannelPlugin } = require('../../../dist/index.js')

function createThreads(_config, { accountId, spaces, state }) {
  let listener = null
  // Until it is known whether it holds a link.
  let status = { state: 'connecting' }
  const connect = async (phone) => {
    status = { state: 'connected', phone }
    await listener.onConnected()
  }
  return {
    channel: 'notes-chat', accountId, spaces, keepsUnlinked: true,
    listen(given) {
      listener = given
      void state.get(['phone']).then(({ phone }) => {
        if (phone) return connect(Buffer.from(phone).toString())
        status = { state: 'unlinked' }
      })
      return { stop: () => undefined }
    },
    readThread: async () => ({ kind: 'read', messages: [] }),
    chatOf: (to) => (to.startsWith('+') ? { channelId: to, threadTs: '' } : null),
    addressOf: ({ channelId }) => channelId,
    send: async (to, text) => {
      if (status.state !== 'connected') return { kind: 'failed', reason: 'not_connected', retryable: true }
      if (!to.startsWith('+')) return { kind: 'failed', reason: 'invalid_recipient', retryable: false }
      // The service took it, and something broke after.
      if (text === 'breaks') throw new Error('no answer')
      return { kind: 'sent', thread: { channelId: to, threadTs: '' }, ts: '0001', address: to }
    },
    lookup: async () => ({ kind: 'not_on_channel' }),
    link: {
      status: () => status,
      async start(_method, phoneNumber) {
        // The phone enters the code a moment later.
        setTimeout(() => { void state.set({ phone: Buffer.from(phoneNumber) }).then(() => connect(phoneNumber)) }, 50)
        return (status = { state: 'linking', pairingCode: 'MADE-UP' })
      },
      async unlink() {
        await state.clear()
        status = { state: 'unlinked' }
        return { confirmed: true }
      },
    },
  }
}

const configSchema = { safeParse: () => ({ success: true, data: {} }) }
void runChannelPlugin({ type: 'notes-chat', configSchema, createThreads }, { pluginId: 'notes-chat', version: '0.3.0', protocols: [1], capabilities: ['chats', 'device-link'] })
