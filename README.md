# Pandos plugin SDK

The package a Pandos plugin is built with.

| Folder | What |
| --- | --- |
| `packages/channel-bridge-sdk` | `@engramprotocol/channel-bridge-sdk`: tool servers, channels and the test kit |
| `examples/field-notes` | a complete plugin, built and tested with it |

```
npm ci
npm test                 # compiles and tests the package
npm run pack             # packs it into artifacts/ and checks what is in it
npm run check:install    # installs it in an empty folder, and builds and tests Field Notes with it
```

[RELEASE.md](./RELEASE.md) says how a version gets to npm. MIT, see [LICENSE](./LICENSE).
