// Compiles the package from nothing into its dist/: a file whose source is gone cannot stay in a release.
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const TSC = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
const folder = join(ROOT, 'packages', 'channel-bridge-sdk')
rmSync(join(folder, 'dist'), { recursive: true, force: true })
execFileSync(process.execPath, [TSC, '-p', folder], { stdio: 'inherit' })
