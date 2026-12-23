// Builds the plugin's package into package/: plugin.json, one script per part with everything it needs in it, and the
// licences of what was bundled. This folder is what Pandos loads, and what a release packs.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { build } from 'esbuild'

const OUT = 'package'
const { parts } = JSON.parse(readFileSync('plugin.json', 'utf8'))
await rm(OUT, { recursive: true, force: true })
await mkdir(OUT)

const { metafile } = await build({
  entryPoints: Object.values(parts).map(({ entry }) => ({ in: entry.replace(/^dist\//, 'src/').replace(/\.cjs$/, '.ts'), out: entry.replace(/\.cjs$/, '') })),
  outdir: OUT, outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', target: 'node22', metafile: true, logLevel: 'warning',
})
await copyFile('plugin.json', join(OUT, 'plugin.json'))

/** The folder of the npm package a bundled file belongs to; null for the plugin's own files. */
function packageOf(file) {
  const steps = file.split(/[\\/]/)
  const at = steps.lastIndexOf('node_modules')
  return at < 0 ? null : steps.slice(0, at + (steps[at + 1].startsWith('@') ? 3 : 2)).join(sep)
}
const notices = [...new Set(Object.keys(metafile.inputs).map(packageOf))].filter((folder) => folder !== null).sort().map((folder) => {
  const { name, version, license } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
  const texts = readdirSync(folder).filter((file) => /^(licen[cs]e|notice)/i.test(file)).map((file) => readFileSync(join(folder, file), 'utf8').trim())
  return [`## ${name} ${version} (${license ?? 'no licence named'})`, ...texts].join('\n\n')
})
await writeFile(join(OUT, 'THIRD_PARTY_LICENSES.md'), `${notices.join('\n\n')}\n`)
if (existsSync('LICENSE')) await copyFile('LICENSE', join(OUT, 'LICENSE'))
