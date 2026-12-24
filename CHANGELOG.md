# Changes

Versions follow [COMPATIBILITY.md](./COMPATIBILITY.md). 1.0.0 to 1.2.0 were never on npm: 1.3.0 is the first version there.

For the record: up to 1.2.0 the package was called `@engramprotocol/channel-bridge-sdk`. From 1.3.0 on it is `@pandos.ai/plugin-sdk`; nothing
is published under the earlier name.

## 1.5.0

1.4.0 is another change, for media in chats, and comes out before this version. What it adds is not contained here.

**New**

- `plugin.json`: the sign-in method `oauth2`. The plugin names the provider, its addresses, scopes and extra parameters; Pandos runs the sign-in and
  keeps the refresh token. `clientSteps` says how the user makes their OAuth client there. It needs `engines.sdk.min` 1.5.0.
  Its addresses are at a domain name, and a parameter that asks for more than `scopes` says is refused.
- An access token of that sign-in, for as long as it holds: `accessToken` of the `PandosHost` in a tool, and of what `createThreads` gets in a channel.
- `threads.link` of the `PandosHost`: links a thread that is there already to the caller's task, without sending. It needs the grant `task-replies`.
- `saveFile` takes up to 25 files in one tool call, with the same caller. Before, the second one was refused.
- `startTestTools` and `startTestChannel` take `accessToken`, and `pandos.calls` holds linked threads as `link-thread`.

**Changed**

- `newServer` gets a `PandosHost` also for a plugin whose only grant is `task-replies`, and for one with an `oauth2` sign-in.

## 1.3.0

**New**

- `manifestProblems` checks a whole `plugin.json` by the rules Pandos installs it by, and both part contracts call it. It takes the
  place of `manifestTextProblems`, which knew three fields.
- `runPluginTools` hands `newServer` a `PandosHost` in place of an address and a key: `saveFile`, and `chats.send`, `read`, `find` and
  `link`. What a refusal or an unknown outcome means is in the README. `callerOf` finds the caller of a tool call; `pandosHost` makes the same client for a test.
- `startTestTools` has `pandos`, a made-up Pandos the tools call back. It refuses what the real one refuses, and can lose an answer.
- `startTestChannel` has `chats.send` and `chats.find`, for a channel with chats. `send` says what became of the message as the channel's own `send` does.
- A channel can say whose account a sign-in is: `identity()` of a `ThreadAccount`. Pandos then hands the open threads of a sign-in that was
  replaced over to the new one of the same account. A thread stays where it is when that is not certain, or when an answer another open task has
  not read would be lost. It is asked before the connection stands too, and more than once, so it must not depend on it. A channel without it runs as before, and a Pandos without it never asks, so nothing goes over there. `startTestChannel` has `identity()` too, and the
  contract for channels checks that it stays the same after a restart.
- A second example, `examples/chat-and-files`.
- The README has every field and rule of a `plugin.json`.

**Fixed**

- `onConnected` passes its signal on: a catch-up ends as soon as its connection does. Before, the signal of a channel was not looked at.

**Taken away**, before the first version on npm

- `/contract`: only Pandos uses it.
- The types and functions for mail channels. A plugin package cannot bring one.
- What was not meant for plugins in the other imports. `release/api.json` lists what is left.

The key of a send receipt in a tool's answer, `pandos/send-receipt`, is final.

## 1.2.0

- `plugin.json`: each optional text may stand only where it means something, and needs `engines.sdk.min` 1.2.0.

## 1.1.0

- `plugin.json`: `auth.phone`, `parts.channel.description` and `parts.channel.chatTools`.

## 1.0.0

- The tool server, channels with threads and with chats, `sendTool`, and the test kit.
