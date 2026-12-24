import { describe, expect, it } from 'vitest'
import { workerEnv } from '../src/worker-env'

// What a plugin's process gets of its parent's environment. Every value is made up.

describe('workerEnv', () => {
  it('passes on what every program needs and no other variable', () => {
    expect(workerEnv({ PATH: '/bin', LANG: 'C', NO_PROXY: 'localhost', SOME_TOKEN: 'secret', NODE_OPTIONS: '--import x', COCKPIT_URL: 'u' }))
      .toEqual({ PATH: '/bin', LANG: 'C', NO_PROXY: 'localhost' })
  })

  it.each(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'])('passes on where the proxy of %s is, never its sign-in', (name) => {
    const passed = (value: string) => workerEnv({ [name]: value })[name]
    expect(passed('http://proxy.example:8080')).toBe('http://proxy.example:8080')
    expect(passed('proxy.example:8080')).toBe('proxy.example:8080')
    expect(passed('http://user:secret@proxy.example:8080/')).toBe('http://proxy.example:8080')
    expect(passed('socks5://user:secret@proxy.example:1080')).toBe('socks5://proxy.example:1080')
    expect(passed('user:secret@proxy.example:8080')).toBe('proxy.example:8080')
    expect(passed('http://proxy.example:8080/?key=secret')).toBe('http://proxy.example:8080')
  })

  it.each(['http://user:sec/ret@proxy.example:80', 'http://user:12/3@proxy.example', 'http://user:a#b@proxy.example', 'not a url @', '://secret'])('leaves out a proxy it cannot read: %s', (value) => {
    expect(workerEnv({ HTTPS_PROXY: value })).toEqual({})
  })
})
