# Hotline: a chat channel and tools that work through Pandos

What Field Notes does not show, against a made-up service where every person is one chat:

- `src/tools.ts`: tools that send, read, find and link chats with the grant `chats`, and one that saves a file for the session
  with the grant `session-files`. Pandos does both (`PandosHost`), for the session that calls and no other.
- `src/channel.ts`: a channel with chats and an ordinary sign-in. It hands over every message, and sends when Pandos asks.
- `tests/plugin.test.ts`: both parts as Pandos runs them, against the made-up Pandos of the test kit (`tools.pandos`).

`npm ci && npm test` builds and tests it. How to load a plugin, and the rules it keeps, are in the README of Field Notes.
