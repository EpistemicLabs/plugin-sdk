# Releasing to npm

A version on npm cannot be changed or used again. So the archive is reviewed first, and that archive is what is published:
`release/release.json` holds its digests, `release/channel-bridge-sdk.files` every file in it, and `npm run pack` stops on any other.

## A new version

1. Raise `version` in `packages/channel-bridge-sdk/package.json` and `SDK_VERSION` in its `src/contract.ts`.
2. `npm test`, then `npm run build && node scripts/pack.mjs --update`. Read the diff of `release/` and commit it.
3. `npm run pack && npm run check:install`.
4. Run the `release` workflow on `main`. It builds again, compares the digests, publishes, and installs it
   from npm without a login.

After a release, tag its commit `v<version>`. The template in `eml-plugins` is compared with `examples/field-notes` of that tag.

## The first time

Trusted publishing is set up only for a package that exists. So an owner publishes the first archive by hand,
from a clean checkout of the reviewed commit, with npm 11.15 or later and two-factor authentication on:

```
npm ci --ignore-scripts && npm test && npm run pack && npm run check:install
npm login
node scripts/publish.mjs --dry-run
node scripts/publish.mjs
npm logout
node scripts/check-install.mjs --public
```

Then the workflow takes over:

```
npm trust github @engramprotocol/channel-bridge-sdk --file release.yml --repo EpistemicLabs/plugin-sdk --env npm --allow-publish
```

Give the GitHub environment `npm` a required reviewer, and set the package on npmjs.com to refuse tokens.

## After a release

`node scripts/check-install.mjs --public` works on any machine: a home of its own, no login, nothing of your npm settings.
It compares npm's archive with `release/release.json`, checks npm's signatures, and builds and tests Field Notes.

A bad version is not removed: deprecate that one version (`npm deprecate <package>@<version> "<why, and what to use>"`) and
release the next. `npm deprecate` without a version marks every version there is.
