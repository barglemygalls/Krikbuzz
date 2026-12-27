import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'

function scrypt(password: string, salt: Buffer, length: number, options: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, length, options, (error, derivedKey) => error ? reject(error) : resolve(derivedKey))
  })
}
const COST = 16_384
const BLOCK_SIZE = 8
const PARALLELIZATION = 1
const KEY_BYTES = 64

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await scrypt(password, salt, KEY_BYTES, { N: COST, r: BLOCK_SIZE, p: PARALLELIZATION }) as Buffer
  return ['scrypt', COST, BLOCK_SIZE, PARALLELIZATION, salt.toString('base64url'), key.toString('base64url')].join('$')
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [algorithm, n, r, p, saltText, keyText, extra] = encoded.split('$')
  if (algorithm !== 'scrypt' || extra !== undefined || !n || !r || !p || !saltText || !keyText) return false
  const cost = Number(n)
  const blockSize = Number(r)
  const parallelization = Number(p)
  if (cost !== COST || blockSize !== BLOCK_SIZE || parallelization !== PARALLELIZATION) return false
  const expected = Buffer.from(keyText, 'base64url')
  const salt = Buffer.from(saltText, 'base64url')
  if (expected.length !== KEY_BYTES || salt.length !== 16) return false
  const actual = await scrypt(password, salt, expected.length, { N: cost, r: blockSize, p: parallelization }) as Buffer
  return timingSafeEqual(expected, actual)
}
