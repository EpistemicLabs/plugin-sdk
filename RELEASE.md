# Releasing to npm

A version on npm cannot be changed or used again. So the archive is reviewed first, and that archive is what is published:
`release/release.json` holds its digests, `release/plugin-sdk.files` every file in it, and `npm run pack` stops on any other.
`release/api.json` lists what a plugin can import; `npm test` stops when that changed.

## A new version

1. Change by hand:
   - `version` in `packages/plugin-sdk/package.json`, and `SDK_VERSION` in its `src/sdk-version.ts`;
   - `CHANGELOG.md`: a part for the version;
   - `COMPATIBILITY.md`: "For 1.4.0 that is still 1.2.0" names the version, and the first SDK that knows every field of a `plugin.json`. That
     second one changes only with a new field. In a new 1.x.0, also the row 1.4.**x**;
   - `release/api.json`: a new or missing export, by the rules of `COMPATIBILITY.md`.
2. `npm test`, then `npm run build && node scripts/pack.mjs --update`. It writes the version everywhere else: into `package-lock.json`, and into
   what the examples ask for, their lock files and the README of Field Notes. Read the diff and commit it.
3. `npm run pack && npm run check:install`.
4. Run the `release` workflow on `main`. It builds again, compares the digests, publishes, and installs it
   from npm without a login.

After a release, tag its commit `v<version>`. The template in `eml-plugins` is compared with `examples/field-notes` of that tag.

## The first version, by hand

Trusted publishing can be set up only for a package that exists. So an owner of the npm organisation `pandos.ai` publishes the first
archive, from a clean checkout of the reviewed commit, with npm 11.15 or later and two-factor authentication on:

```
npm ci --ignore-scripts && npm test && npm run pack && npm run check:install
npm login
node scripts/publish.mjs --dry-run
node scripts/publish.mjs
npm logout
node scripts/check-install.mjs --public
```

**This version has no provenance.** npm says where an archive was built only when a workflow publishes it. What ties this one to its source
is `release/release.json`: anyone can build the tagged commit and compare. Do not set up trusted publishing yet.

## The second version: the workflow takes over

A trusted publisher that is set up and not used expires after two days. So it is set up only when the next version is reviewed and on
`main`, ready to go out:

1. The repository is public, and `repository.url` in the package's `package.json` is exactly its address: else npm refuses the
   publication or its provenance. The GitHub environment `npm` has a required reviewer.
2. Set it up, logged in as an owner:

   ```
   npm trust github @pandos.ai/plugin-sdk --file release.yml --repo EpistemicLabs/plugin-sdk --env npm --allow-publish
   ```

3. Run the `release` workflow within two days. It has to publish the new version: a run that finds the version on npm already publishes
   nothing, and does not count as a use. npm adds the provenance by itself.
4. When the two days passed first, delete the expired one (`npm trust list <package>`, `npm trust revoke --id <id> <package>`) and start again at 2.
5. **Only after that version is on npm**, have the package refuse tokens in its settings on npmjs.com. Before, nobody could publish if the
   workflow does not work.

## After a release

`node scripts/check-install.mjs --public` works on any machine: a home of its own, no login, nothing of your npm settings.
It compares npm's archive with `release/release.json`, checks npm's signatures, and builds and tests both examples.

A bad version is not removed: deprecate that one version (`npm deprecate <package>@<version> "<why, and what to use>"`) and
release the next. `npm deprecate` without a version marks every version there is.
