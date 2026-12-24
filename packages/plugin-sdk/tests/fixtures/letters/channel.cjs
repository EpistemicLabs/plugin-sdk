// A channel on an OAuth sign-in: it says as its identity what token it got.
const { runChannelPlugin } = require('../../../dist/index.js')

void runChannelPlugin({
  type: 'letters',
  configSchema: { safeParse: (config) => ({ success: true, data: config }) },
  createThreads: (_config, { accountId, spaces, accessToken }) => ({
    channel: 'letters', accountId, spaces,
    listen: (listener) => { void listener.onConnected(); return { stop: () => undefined } },
    readThread: async () => ({ kind: 'read', messages: [] }),
    identity: async () => {
      const given = await accessToken()
      return given.kind === 'token' ? { kind: 'known', identity: given.token } : given
    },
  }),
}, { pluginId: 'letters', version: '0.1.0', protocols: [1], capabilities: ['threads'] })
