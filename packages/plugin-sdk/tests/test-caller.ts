import { generateKeyPairSync, randomUUID, sign } from 'crypto'

/** Names a caller as Pandos does: a signed assertion of its own for each request. */
export function testCaller(audience: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
    mint(expired = false, claims: object = {}): string {
      const iat = Math.floor(Date.now() / 1000) - (expired ? 61 : 0)
      const signed = [{ alg: 'EdDSA', typ: 'JWT' }, { sub: 'test-session', space: 'test-space', aud: audience, iat, exp: iat + 60, jti: randomUUID(), ...claims }].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.')
      return `${signed}.${sign(null, Buffer.from(signed), privateKey).toString('base64url')}`
    },
  }
}
