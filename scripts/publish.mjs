// Publishes the packed archives npm does not have yet. A version that is there is left alone, when it is the same archive.
// Run `npm run pack` first. Whoever runs it has to be logged in, or be the release workflow.
//
//   node scripts/publish.mjs --dry-run   only say what it would do
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const dryRun = process.argv.includes('--dry-run')
const missing = []
// All are looked at before one is published.
for (const each of JSON.parse(readFileSync(join(ROOT, 'release', 'release.json'), 'utf8'))) {
  const { name, version, file, integrity } = each
  const archive = join(ROOT, 'artifacts', file)
  if (`sha512-${createHash('sha512').update(readFileSync(archive)).digest('base64')}` !== integrity) throw new Error(`${file} is not the reviewed archive`)
  const response = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}`)
  if (!response.ok && response.status !== 404) throw new Error(`npm answers ${response.status} for ${name}`)
  const there = response.ok ? (await response.json()).versions[version] : undefined
  if (there && there.dist.integrity !== integrity) throw new Error(`npm has another ${name}@${version}: raise the version`)
  if (there) console.log(`${name}@${version} is there already`)
  else missing.push({ ...each, archive })
}
for (const { name, version, tag, archive } of missing) {
  console.log(`${dryRun ? 'would publish' : 'publishing'} ${name}@${version} under ${tag}`)
  if (!dryRun) execFileSync('npm', ['publish', archive, '--registry', 'https://registry.npmjs.org', '--access', 'public', '--tag', tag, '--ignore-scripts'], { stdio: 'inherit' })
}
