import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

const options = { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 }
const dummyHash = 'scrypt1:' + '0'.repeat(32) + ':' + '0'.repeat(128)

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, options, (error, key) => error ? reject(error) : resolve(key))
  })
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  return 'scrypt1:' + salt.toString('hex') + ':' + (await derive(password, salt)).toString('hex')
}

export async function verifyPassword(password: string, hash = dummyHash) {
  const match = /^scrypt1:([0-9a-f]{32}):([0-9a-f]{128})$/.exec(hash)
  if (!match) return false
  const derived = await derive(password, Buffer.from(match[1], 'hex'))
  return timingSafeEqual(derived, Buffer.from(match[2], 'hex'))
}
