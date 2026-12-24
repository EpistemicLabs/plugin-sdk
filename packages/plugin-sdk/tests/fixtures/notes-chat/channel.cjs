// A channel with chats that connects once a made-up phone is linked, and keeps its link. It has one group and sends text files.
const { runChannelPlugin } = require('../../../dist/index.js')

const GROUP = { channelId: 'garden@group', threadTs: '' }

function createThreads(_config, { accountId, spaces, state, accepts = [] }) {
  let listener = null
  // What it was told to hand over, for reading it back.
  const written = []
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
    readThread: async () => ({ kind: 'read', messages: written }),
    chatOf: (to) => (to === GROUP.channelId ? { ...GROUP, group: true } : to.startsWith('+') ? { channelId: to, threadTs: '' } : null),
    addressOf: ({ channelId }) => (channelId === GROUP.channelId ? null : channelId),
    // A text to `garden@group` comes back from a member, with a file or an image when it is the name of one.
    send: async (to, text) => {
      if (to === GROUP.channelId) {
        const mimeType = { 'a.pdf': 'application/pdf', 'a.png': 'image/png' }[text]
        const files = mimeType && [{ kind: mimeType.startsWith('image/') ? 'image' : 'file', mimeType, name: text, data: Uint8Array.from([1]) }]
        const message = { thread: GROUP, ts: String(written.length + 1).padStart(4, '0'), sender: { kind: 'contact', name: 'Kim' }, text, group: { name: 'Garden' }, ...(files ? { files } : {}) }
        written.push(message)
        await listener.onMessage(message)
      }
      // One to `change` comes back as an edit of the message A.
      if (to === 'change') await listener.onChange?.({ thread: GROUP, message: 'A', id: 'C1', at: Date.now(), by: { kind: 'self', name: 'you' }, kind: 'edited', text })
      if (status.state !== 'connected') return { kind: 'failed', reason: 'not_connected', retryable: true }
      if (!to.startsWith('+')) return { kind: 'failed', reason: 'invalid_recipient', retryable: false }
      // The service took it, and something broke after.
      if (text === 'breaks') throw new Error('no answer')
      return { kind: 'sent', thread: { channelId: to, threadTs: '' }, ts: '0001', address: to }
    },
    sendFile: async (to, { name, mimeType, data }, caption) => (mimeType === 'text/plain'
      ? { kind: 'sent', thread: { channelId: to, threadTs: '' }, ts: `${name}/${data.length}/${caption}`, address: '' }
      : { kind: 'failed', reason: 'file_not_allowed', retryable: false }),
    joinGroup: async () => (accepts.includes('groups') ? { kind: 'joined', thread: GROUP, name: 'Garden', size: 3, already: false } : { kind: 'failed', reason: 'not_supported', retryable: false }),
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
