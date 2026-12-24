// Packs what is released into artifacts/ and reads the archive back: it holds exactly the files release/<name>.files
// lists, nothing in them is private, and it is byte for byte the one of release/release.json, which the lock files of
// the examples pin too. Needs `npm run build` first. Nothing is published.
//
//   node scripts/pack.mjs            pack and check
//   node scripts/pack.mjs --update   also write these anew, and the version the examples and package-lock.json name; read their diff before you commit it
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const OUT = join(ROOT, 'artifacts')
const MIT = readFileSync(join(ROOT, 'LICENSE'), 'utf8')
const update = process.argv.includes('--update')
/** What a published package.json may say. Scripts, devDependencies and workspace links are none of a user's business. */
const FIELDS = new Set(['name', 'version', 'description', 'license', 'repository', 'main', 'types', 'exports', 'typesVersions', 'files', 'publishConfig', 'engines', 'dependencies', 'peerDependencies', 'peerDependenciesMeta'])
/** The only packages a release may need: each is on the public registry. */
const NEEDS = new Set(['zod', '@modelcontextprotocol/sdk'])
const PRIVATE = [
  ['a home folder', /\/home\/[a-z]|\/Users\/[A-Za-z]|[A-Z]:\\Users\\/],
  ['a mail address', /[\w.+-]+@(?!example\.|shop\.example)[a-z0-9-]+\.(?:com|ai|io|de|net|org)\b/i],
  ['a key', /-----BEGIN [A-Z ]*PRIVATE KEY|\bnpm_[A-Za-z0-9]{20}|\bgh[pousr]_[A-Za-z0-9]{20}|\bxox[abprs]-\w{8}|\bsk-[A-Za-z0-9_-]{20}|\bAKIA[0-9A-Z]{16}|\beml_[A-Za-z0-9]{24}/],
  ['a private host', /\.ts\.net\b|\b(?:10|192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d+\.\d+\b/],
  ['a source map', /sourceMappingURL|sourcesContent/],
  ['a workspace link', /"workspace:|"(?:file|link):/],
  ['Pandos’s own licence', /Pandos Licence|UNLICENSED|All rights reserved|Affero/],
]
const EXAMPLES = readdirSync(join(ROOT, 'examples')).map((example) => {
  const [file, own, readme] = ['package-lock.json', 'package.json', 'README.md'].map((name) => join(ROOT, 'examples', example, name))
  return { example, file, lock: JSON.parse(readFileSync(file, 'utf8')), own, asks: readFileSync(own, 'utf8'), readme, says: readFileSync(readme, 'utf8') }
})
/** The repository's own lock file names the version of each package in it. */
const OWN_LOCK = join(ROOT, 'package-lock.json')
const ownLock = JSON.parse(readFileSync(OWN_LOCK, 'utf8'))
/** What the README of an example says of the SDK it is built with. */
const BUILT_WITH = /(?<=\bbuilt with version )\d[\w.-]*(?= of the SDK)/g
/** The archives that were reviewed. */
const RELEASE = join(ROOT, 'release', 'release.json')
const problems = []
const expect = (holds, text) => { if (!holds) problems.push(text) }

rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT)
const work = mkdtempSync(join(tmpdir(), 'plugin-sdk-pack-'))
const released = []
try {
  for (const folder of ['plugin-sdk']) {
    // The archive keeps the files' modes, and those come from the umask of whoever checked them out.
    const list = join(ROOT, 'release', `${folder}.files`)
    const allowed = existsSync(list) ? readFileSync(list, 'utf8').trim().split('\n') : []
    for (const file of allowed) if (existsSync(join(ROOT, 'packages', folder, file))) chmodSync(join(ROOT, 'packages', folder, file), 0o644)
    const { name, version } = JSON.parse(readFileSync(join(ROOT, 'packages', folder, 'package.json'), 'utf8'))
    const filename = `${name.slice(1).replace('/', '-')}-${version}.tgz`
    execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', OUT], { cwd: join(ROOT, 'packages', folder), stdio: 'ignore' })
    const archive = join(OUT, filename)
    const listing = execFileSync('tar', ['-tvzf', archive], { encoding: 'utf8' }).trim().split('\n')
    expect(listing.every((line) => line.startsWith('-')), `${filename} holds something other than plain files`)
    const files = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n').map((path) => path.replace(/^package\//, '')).sort()
    if (update) writeFileSync(list, `${files.join('\n')}\n`)
    else for (const file of files) expect(allowed.includes(file), `${filename} holds ${file}, which is not on its list`)
    if (!update) for (const file of allowed) expect(files.includes(file), `${filename} lacks ${file}`)

    const into = join(work, folder)
    mkdirSync(into)
    execFileSync('tar', ['-xzf', archive, '-C', into])
    const text = (file) => readFileSync(join(into, 'package', file), 'utf8')
    for (const file of files) {
      for (const [what, pattern] of PRIVATE) {
        const found = pattern.exec(text(file))
        expect(!found, `${filename}: ${file} holds ${what}: ${found?.[0]}`)
      }
      expect(!text(file).includes(homedir()) && !text(file).includes(ROOT), `${filename}: ${file} names this machine`)
    }
    const manifest = JSON.parse(text('package.json'))
    expect(text('LICENSE') === MIT && manifest.license === 'MIT', `${filename} is not under the MIT License of this repository`)
    for (const field of Object.keys(manifest)) expect(FIELDS.has(field), `${filename}: package.json has the field ${field}`)
    for (const [name, range] of Object.entries(manifest.dependencies)) expect(NEEDS.has(name) && /^\^\d+\.\d+\.\d+$/.test(range), `${filename} needs ${name}@${range}`)
    expect(readFileSync(join(ROOT, 'packages', folder, 'dist', 'sdk-version.js'), 'utf8').includes(`SDK_VERSION = '${manifest.version}'`), 'SDK_VERSION is not the version of the package')

    const bytes = readFileSync(archive)
    const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`
    const wanted = { version: manifest.version, resolved: `https://registry.npmjs.org/${manifest.name}/-/${manifest.name.split('/')[1]}-${manifest.version}.tgz`, integrity }
    const range = `^${manifest.version}`
    if (update) ownLock.packages[`packages/${folder}`].version = manifest.version
    expect(ownLock.packages[`packages/${folder}`].version === manifest.version, `package-lock.json has another version of ${manifest.name}`)
    for (const each of EXAMPLES) {
      const { example, lock } = each
      const entry = lock.packages[`node_modules/${manifest.name}`]
      if (update) {
        Object.assign(entry, wanted, { dependencies: manifest.dependencies, engines: manifest.engines })
        lock.packages[''].dependencies[manifest.name] = range
        // As text: the author's own way of writing the file stays.
        each.asks = each.asks.replace(/("@pandos\.ai\/plugin-sdk": ")[^"]*/, (_, key) => `${key}${range}`)
        each.says = each.says.replace(BUILT_WITH, manifest.version)
      }
      for (const [field, value] of Object.entries(wanted)) expect(entry?.[field] === value, `the lock file of ${example} has another ${field} of ${manifest.name}`)
      expect(lock.packages[''].dependencies[manifest.name] === range && JSON.parse(each.asks).dependencies[manifest.name] === range, `${example} asks for another ${manifest.name}`)
      for (const [version] of each.says.matchAll(BUILT_WITH)) expect(version === manifest.version, `the README of ${example} names version ${version} of the SDK`)
    }
    released.push({
      name: manifest.name, version: manifest.version, tag: manifest.publishConfig.tag ?? 'latest', file: filename, files: files.length, bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'), shasum: createHash('sha1').update(bytes).digest('hex'), integrity,
    })
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
const text = `${JSON.stringify(released, null, 2)}\n`
if (update) writeFileSync(RELEASE, text)
expect(readFileSync(RELEASE, 'utf8') === text, 'these are not the archives of release/release.json')
if (problems.length > 0) {
  console.error(problems.join('\n'))
  rmSync(OUT, { recursive: true, force: true })
  process.exit(1)
}
if (update) writeFileSync(OWN_LOCK, `${JSON.stringify(ownLock, null, 2)}\n`)
if (update) for (const { file, lock, own, asks, readme, says } of EXAMPLES) {
  writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`)
  writeFileSync(own, asks)
  writeFileSync(readme, says)
}
writeFileSync(join(OUT, 'SHA256SUMS'), released.map(({ sha256, file }) => `${sha256}  ${file}\n`).join(''))
for (const { name, version, files, bytes, sha256 } of released) console.log(`${name}@${version}  ${files} files, ${bytes} bytes\n  sha256 ${sha256}`)
