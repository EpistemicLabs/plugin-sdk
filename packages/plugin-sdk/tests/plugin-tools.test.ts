import { spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, expect, it } from 'vitest'

// A plugin package's tool server as Pandos starts and ends it: runPluginTools of the built package, in a process of its own.

const BUILT = join(__dirname, '../dist/tools.js')
const start = (env: Record<string, string>) => {
  const child = spawn(process.execPath, ['-e', `require(${JSON.stringify(BUILT)}).runPluginTools({ pluginId: 'notes', newServer: () => { throw new Error('not asked for') } })`], { env, stdio: 'pipe' })
  let said = ''
  child.stderr.on('data', (chunk) => { said += String(chunk) })
  return { child, said: () => said, ended: new Promise((done) => child.once('close', done)) }
}

describe('runPluginTools', () => {
  it('says where it listens, lets nobody in without the key, and ends with Pandos', async () => {
    const publicKey = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
    const { child, ended } = start({ EML_MCP_HTTP_KEY: 'placeholder', EML_CALLER_PUBLIC_KEY: publicKey })
    const line = await new Promise<string>((done) => createInterface({ input: child.stdout }).once('line', done))
    expect(line).toMatch(/^EML_MCP_LISTENING \d+$/)
    const url = `http://127.0.0.1:${line.split(' ')[1]}/mcp`
    expect((await fetch(url, { method: 'POST' })).status).toBe(401)
    expect((await fetch(url, { method: 'POST', headers: { authorization: 'Bearer placeholder' } })).status).toBe(409)
    child.stdin.end()
    expect(await ended).toBe(0)
  })

  it('says what is missing when nobody but its author starts it', async () => {
    const { said, ended } = start({})
    expect([await ended, said()]).toEqual([1, 'EML_MCP_HTTP_KEY is not set: Pandos starts this server\n'])
  })
})
