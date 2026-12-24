# Pandos plugin SDK

The package a Pandos plugin is built with.

| Folder | What |
| --- | --- |
| `packages/channel-bridge-sdk` | `@engramprotocol/channel-bridge-sdk`: tool servers, channels and the test kit |
| `examples/field-notes` | a plugin to start from: a channel with threads, and a tool that sends |
| `examples/chat-and-files` | a channel with chats, and tools that send, read and save files through Pandos |
| `release` | what the next version on npm is: its digests, its files, and what can be imported |

```
npm ci
npm test                 # compiles and tests the package, and compares its exports with release/api.json
npm run pack             # packs it into artifacts/ and checks what is in it
npm run check:install    # installs it in an empty folder, and builds and tests both examples with it
```

The [README of the package](./packages/channel-bridge-sdk/README.md) is the guide for plugin authors. [CHANGELOG.md](./CHANGELOG.md) has the
changes, [COMPATIBILITY.md](./COMPATIBILITY.md) what stays as it is, and [RELEASE.md](./RELEASE.md) how a version gets to npm.

MIT, see [LICENSE](./LICENSE).
