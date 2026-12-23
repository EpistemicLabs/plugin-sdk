const PLAIN = ['PATH', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'TMP', 'TEMP', 'SYSTEMROOT', 'WINDIR', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR']
const PROXIES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']

/**
 * The variables a plugin's process gets of this one: where programs and temporary files are, the language, and how the
 * network is reached. Nothing else, so no credential of the host or of another plugin; a proxy goes without its sign-in.
 */
export function workerEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).flatMap(([name, value]): [string, string][] => {
    if (value === undefined) return []
    if (PLAIN.includes(name.toUpperCase())) return [[name, value]]
    const proxy = PROXIES.includes(name.toUpperCase()) ? proxyAddress(value) : null
    return proxy === null ? [] : [[name, proxy]]
  }))
}

/** A proxy's scheme, host and port; null for one that cannot be read, or whose sign-in could be somewhere else in it. */
function proxyAddress(value: string): string | null {
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(value)?.[0] ?? ''
  const text = scheme ? value : `http://${value}`
  const url = URL.canParse(text) ? new URL(text) : null
  if (!url?.host || /@/.test(url.pathname + url.search + url.hash)) return null
  return `${scheme}${url.host}`
}
