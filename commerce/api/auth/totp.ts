import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function base32(bytes: Buffer) {
  let pending = 0
  let bits = 0
  let result = ''
  for (const byte of bytes) {
    pending = (pending << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      result += alphabet[(pending >>> bits) & 31]
    }
  }
  return bits ? result + alphabet[(pending << (5 - bits)) & 31] : result
}

export function totp(secret: Buffer, step: number) {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = createHmac('sha1', secret).update(counter).digest()
  const offset = mac[mac.length - 1] & 15
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0')
}

export function verifiedStep(secret: Buffer, code: string, after: number, now = Date.now()) {
  if (!/^\d{6}$/.test(code)) return undefined
  const step = Math.floor(now / 30000)
  return [step, step - 1, step + 1].find(candidate => candidate > after &&
    timingSafeEqual(Buffer.from(totp(secret, candidate)), Buffer.from(code)))
}

export function seal(secret: Buffer, key: string, staffId: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv)
  cipher.setAAD(Buffer.from(staffId))
  const encrypted = Buffer.concat([cipher.update(secret), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
}

export function unseal(value: string, key: string, staffId: string) {
  const sealed = Buffer.from(value, 'base64url')
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), sealed.subarray(0, 12))
  cipher.setAAD(Buffer.from(staffId))
  cipher.setAuthTag(sealed.subarray(12, 28))
  return Buffer.concat([cipher.update(sealed.subarray(28)), cipher.final()])
}
