// What a plugin can import is what release/api.json names, and nothing else: a name that is added, renamed or gone shows up
// in the review of that file. Each entry of the package's `exports` is a plain list of what it exports, so the names can be
// read from it; the built modules are asked too. Needs `npm run build` first.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const folder = resolve(process.argv[2] ?? join(ROOT, 'packages', 'channel-bridge-sdk'))
const approved = JSON.parse(readFileSync(join(ROOT, 'release', 'api.json'), 'utf8'))
const { exports: entries } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
const problems = []
const sorted = (names) => [...names].sort()

/** The names an entry's source exports; anything in it but comments and lists of exports is a problem. */
function listed(entry, source) {
  const names = { values: [], types: [] }
  const rest = source.replace(/^\/\/.*$/gm, '').replace(/^export (type )?\{([^}]*)\} from '\.\/[\w-]+'$/gm, (_line, type, list) => {
    for (const each of list.split(',').map((name) => name.trim()).filter(Boolean)) names[type || each.startsWith('type ') ? 'types' : 'values'].push(each.replace(/^type /, '').replace(/^\S+ as /, ''))
    return ''
  }).trim()
  if (rest) problems.push(`${entry}: only lists of exports belong there, not: ${rest.split('\n')[0]}`)
  return names
}

for (const entry of new Set([...Object.keys(approved), ...Object.keys(entries)])) {
  if (!approved[entry] || !entries[entry]) { problems.push(`${entry}: ${approved[entry] ? 'is gone' : 'is no approved import'}`); continue }
  const names = listed(entry, readFileSync(join(folder, entries[entry].default.replace('./dist/', 'src/').replace(/\.js$/, '.ts')), 'utf8'))
  for (const kind of ['values', 'types']) {
    for (const name of names[kind]) if (!approved[entry][kind].includes(name)) problems.push(`${entry}: ${name} is not approved (${kind})`)
    for (const name of approved[entry][kind]) if (!names[kind].includes(name)) problems.push(`${entry}: ${name} is gone (${kind})`)
  }
  const built = sorted(Object.keys(createRequire(import.meta.url)(join(folder, entries[entry].default))))
  if (built.join() !== sorted(names.values).join()) problems.push(`${entry}: the built module exports ${built.join(', ')}`)
}
if (problems.length > 0) {
  console.error(`What a plugin can import is not what release/api.json says:\n${problems.join('\n')}`)
  process.exit(1)
}
console.log(`What a plugin can import is what release/api.json says: ${Object.entries(approved).map(([entry, { values, types }]) => `${entry} ${values.length + types.length}`).join(', ')}`)
