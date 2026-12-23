// Whether someone with nothing but npm can use the release: in an empty folder, with a home of its own and no login, the
// SDK is installed by name and version, every import is tried as JavaScript and as types, and the Field Notes plugin
// is installed, built and tested with it.
//
//   node scripts/check-install.mjs                 before a release: from a registry on this machine that has artifacts/
//   node scripts/check-install.mjs --public [file] after it: from registry.npmjs.org, and the archive there has to be
//                                                  the one of release/release.json, or of the file named
import { execFile } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { startRegistry } from './local-registry.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const NPM = 'https://registry.npmjs.org'
const [mode, named] = process.argv.slice(2)
if (mode && mode !== '--public') {
  console.error('usage: check-install.mjs [--public [release.json]]')
  process.exit(2)
}
const release = JSON.parse(readFileSync(named ? resolve(named) : join(ROOT, 'release', 'release.json'), 'utf8'))
const sdk = release.find(({ name }) => name === '@engramprotocol/channel-bridge-sdk')

const work = mkdtempSync(join(tmpdir(), 'plugin-sdk-install-'))
const home = join(work, 'home')
mkdirSync(home)
// Nothing of the caller's environment: no token, no npm setting, no NODE_PATH.
const env = { HOME: home, USERPROFILE: home, TMPDIR: work, PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter), npm_config_cache: join(work, 'cache'), npm_config_userconfig: join(home, '.npmrc'), npm_config_globalconfig: join(home, 'global-npmrc'), npm_config_update_notifier: 'false', npm_config_audit: 'false', npm_config_fund: 'false' }
const run = promisify(execFile)
/** Not execFileSync: the registry answers from this process. */
async function sh(cwd, command, ...args) {
  try {
    return (await run(command, args, { cwd, env, encoding: 'utf8', maxBuffer: 1 << 26 })).stdout
  } catch (error) {
    throw new Error(`${command} ${args.join(' ')}\n${error.stdout}\n${error.stderr}`)
  }
}
const ok = (text) => console.log(`  ✓ ${text}`)
const folderOf = (name) => { const folder = join(work, name); mkdirSync(folder); return folder }
const write = (folder, files) => { for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), typeof text === 'string' ? text : JSON.stringify(text, null, 2)) }

const local = mode ? null : await startRegistry()
const registry = local?.url ?? NPM
/** Every import, in an empty project. */
async function asUser() {
  const user = folderOf('user')
  write(user, {
    'package.json': { name: 'user', private: true },
    'use.mjs': `import { defineThreadAdapter, runChannelPlugin, sendTool } from '${sdk.name}'
import { SDK_VERSION } from '${sdk.name}/contract'
import { manifestTextProblems } from '${sdk.name}/manifest'
import { toolPartContract, startTestChannel } from '${sdk.name}/testing'
import { CALLER_HEADER, runPluginTools, serveSharedPlugin, sharedPluginSettingsFrom, verifyCaller } from '${sdk.name}/tools'
if (![defineThreadAdapter, runChannelPlugin, sendTool, manifestTextProblems, toolPartContract, startTestChannel, runPluginTools, serveSharedPlugin, sharedPluginSettingsFrom, verifyCaller].every((each) => typeof each === 'function')) throw new Error('not all there')
if (SDK_VERSION !== '${sdk.version}' || typeof CALLER_HEADER !== 'string') throw new Error('wrong values')
`,
    'use.cjs': `for (const [name, one] of [['${sdk.name}', 'sendTool'], ['${sdk.name}/contract', 'FramePeer'], ['${sdk.name}/manifest', 'manifestTextProblems'], ['${sdk.name}/testing', 'channelPartContract'], ['${sdk.name}/tools', 'runPluginTools']]) if (typeof require(name)[one] !== 'function') throw new Error(name)
`,
    'use.ts': `import { defineThreadAdapter, sendTool, type ThreadAccount, type SendReceipt } from '${sdk.name}'
import { SDK_VERSION } from '${sdk.name}/contract'
import type { ChatToolNames, PhoneTexts } from '${sdk.name}/manifest'
import { startTestTools, type TestTools } from '${sdk.name}/testing'
import { runPluginTools, type PluginCaller, type PluginToolsOptions } from '${sdk.name}/tools'
export const version: '${sdk.version}' = SDK_VERSION
export const run: (options: PluginToolsOptions) => Promise<void> = runPluginTools
export type All = [ThreadAccount, SendReceipt, TestTools, PluginCaller, ChatToolNames, PhoneTexts]
// @ts-expect-error a number is no adapter: the types are really there
defineThreadAdapter(1)
void [sendTool, startTestTools]
`,
  })
  await sh(user, 'npm', 'install', '--ignore-scripts', `${sdk.name}@${sdk.version}`)
  const tree = JSON.parse(await sh(user, 'npm', 'ls', '--all', '--json'))
  if (tree.problems) throw new Error(tree.problems.join('\n'))
  const locked = JSON.parse(readFileSync(join(user, 'package-lock.json'), 'utf8')).packages
  for (const { name, integrity } of release) if (locked[`node_modules/${name}`].integrity !== integrity) throw new Error(`${name} was locked as another archive`)
  ok('it installs into an empty project, with public dependencies only')
  await sh(user, 'node', 'use.mjs')
  await sh(user, 'node', 'use.cjs')
  ok('every import works with import and require, without vitest')
  await sh(user, 'npm', 'install', '--ignore-scripts', '--save-dev', 'typescript@7.0.2', '@types/node@22', 'vitest@^5.1.0')
  for (const [module, resolution] of [['nodenext', 'nodenext'], ['preserve', 'bundler']]) {
    await sh(user, 'npx', '--no-install', 'tsc', '--noEmit', '--strict', '--target', 'es2023', '--module', module, '--moduleResolution', resolution, '--types', 'node', '--skipLibCheck', 'false', 'use.ts')
  }
  ok('the types check as a whole, for Node and for bundlers')
  if (!local) {
    await sh(user, 'npm', 'audit', 'signatures')
    ok('npm’s signatures hold')
  }
}

/** The Field Notes plugin, from its lock file. */
async function asAuthor() {
  // What the plugin's own folder says is taken over; only where the SDK comes from changes.
  const plugin = join(work, 'field-notes')
  cpSync(join(ROOT, 'examples', 'field-notes'), plugin, { recursive: true, filter: (source) => !/[\\/](?:node_modules|package)$/.test(source) })
  // The lock file names npm's address. A registry on this machine is another one, with the same archive.
  if (local) writeFileSync(join(plugin, 'package-lock.json'), readFileSync(join(plugin, 'package-lock.json'), 'utf8').replaceAll(`${NPM}/@engramprotocol/`, `${registry}/@engramprotocol/`))
  await sh(plugin, 'npm', 'ci')
  const tested = await sh(plugin, 'npm', 'test')
  ok(`Field Notes installs from its lock file, builds and passes its tests (${/Tests +(.*)/.exec(tested.replace(/\u001b\[\d+m/g, ''))?.[1]})`)
  const notices = readFileSync(join(plugin, 'package', 'THIRD_PARTY_LICENSES.md'), 'utf8')
  for (const { name, version } of release) if (!notices.includes(`## ${name} ${version} (MIT)\n\nMIT License`)) throw new Error(`the built plugin does not name ${name} as MIT`)
  ok('the built plugin carries the MIT notice of the SDK')
  // A channel that imported the tool server's part would carry the MCP SDK and its whole HTTP server.
  if (readFileSync(join(plugin, 'package', 'dist', 'channel.cjs'), 'utf8').includes('StreamableHTTPServerTransport')) throw new Error('the channel carries the MCP SDK')
  ok('its channel carries none of the MCP SDK')
}

try {
  console.log(`From ${registry}`)
  if (local) {
    const publisher = join(home, 'publisher-npmrc')
    writeFileSync(publisher, `//${new URL(registry).host}/:_authToken=made-up\n`)
    for (const { name, version, file, tag } of release) {
      const publish = () => sh(work, 'npm', 'publish', join(ROOT, 'artifacts', file), '--registry', registry, `--@engramprotocol:registry=${registry}`, '--userconfig', publisher)
      await publish()
      ok(`${name}@${version} can be published, under ${tag}`)
      const again = await publish().then(() => null, (error) => String(error))
      if (!/previously published/.test(again ?? '')) throw new Error(`a second ${name}@${version} was not refused`)
    }
    ok('the same version is refused the second time')
    // Everyone after this has no token. Other packages come from npm.
    rmSync(publisher)
    writeFileSync(join(home, '.npmrc'), `@engramprotocol:registry=${registry}\n`)
  }

  for (const { name, version, integrity, tag } of release) {
    const response = await fetch(`${registry}/${name.replace('/', '%2f')}`)
    if (!response.ok) throw new Error(`${name}: ${registry} answers ${response.status} to someone without a login`)
    const listed = await response.json()
    const found = listed.versions[version]
    if (!found) throw new Error(`${name}@${version} is not there; latest is ${listed['dist-tags'].latest}`)
    if (found.dist.integrity !== integrity) throw new Error(`${name}@${version} is another archive: ${found.dist.integrity}, not ${integrity}`)
    if (found.deprecated) throw new Error(`${name}@${version} is deprecated: ${found.deprecated}`)
    if (listed['dist-tags'][tag] !== version) throw new Error(`${name}: ${tag} is ${listed['dist-tags'][tag]}, not ${version}`)
    ok(`${name}@${version} is the reviewed archive, readable without a login`)
  }

  // Apart from each other: an author's plugin does not see the first folder.
  const failed = (await Promise.allSettled([asUser(), asAuthor()])).filter(({ status }) => status === 'rejected')
  if (failed.length > 0) throw new Error(failed.map(({ reason }) => reason.message).join('\n'))
} catch (error) {
  console.error(`  ✗ ${error.message}`)
  process.exitCode = 1
} finally {
  await local?.close()
  rmSync(work, { recursive: true, force: true })
}
