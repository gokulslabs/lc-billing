import { constants } from 'node:fs'
import { access, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import sharp from 'sharp'
import { HttpError, uuid } from '../http.js'

const fullName = 'full.webp'
const thumbName = 'thumb.webp'
export const maxUpload = 8 * 1024 * 1024
export const mediaGraceMs = 24 * 60 * 60 * 1000

async function readIntegrityBytes(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size === 0 || info.size > maxUpload) return null

    const bytes = Buffer.alloc(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (bytesRead === 0) return null
      offset += bytesRead
    }
    return (await file.stat()).size === bytes.length ? bytes : null
  } finally {
    await file.close()
  }
}

function outsideCheckout(path: string, checkout: string) {
  const offset = relative(checkout, path)
  return offset === '..' || offset.startsWith('..' + sep) || isAbsolute(offset)
}

export async function openMedia(root: string) {
  if (!isAbsolute(root) || !outsideCheckout(resolve(root), process.cwd())) {
    throw new Error('MEDIA_DIR must be an absolute directory outside the application checkout')
  }
  if (process.env.RAILWAY_ENVIRONMENT && (!process.env.RAILWAY_VOLUME_MOUNT_PATH ||
      !resolve(root).startsWith(resolve(process.env.RAILWAY_VOLUME_MOUNT_PATH) + sep))) {
    throw new Error('MEDIA_DIR must be inside the attached Railway volume')
  }
  await mkdir(root, { recursive: true, mode: 0o750 })
  const resolved = await realpath(root)
  if (!outsideCheckout(resolved, await realpath(process.cwd()))) throw new Error('MEDIA_DIR resolves inside the application checkout')
  const mount = process.env.RAILWAY_VOLUME_MOUNT_PATH
  if (mount && !resolved.startsWith(await realpath(mount) + sep)) throw new Error('MEDIA_DIR resolves outside the Railway volume')
  await access(resolved, constants.R_OK | constants.W_OK | constants.X_OK)
  return new MediaStore(resolved)
}

export class MediaStore {
  constructor(private root: string) {}

  private directory(key: string) {
    if (!uuid.safeParse(key).success) throw new Error('Invalid media key')
    return join(this.root, key)
  }

  async write(key: string, full: Buffer, thumb: Buffer) {
    const final = this.directory(key)
    const temp = final + '.pending'
    await mkdir(temp, { mode: 0o750 })
    try {
      await writeFile(join(temp, fullName), full, { flag: 'wx', mode: 0o640 })
      await writeFile(join(temp, thumbName), thumb, { flag: 'wx', mode: 0o640 })
      await rename(temp, final)
    } catch (error) {
      await rm(temp, { recursive: true, force: true })
      throw error
    }
  }

  async integrity(key: string) {
    const directory = this.directory(key)
    const missing: ('full' | 'thumb')[] = []
    for (const [variant, name] of [['full', fullName], ['thumb', thumbName]] as const) {
      try {
        const bytes = await readIntegrityBytes(join(directory, name))
        if (!bytes) {
          missing.push(variant)
          continue
        }
        // Decode the bytes read for this scan so a cached path cannot mask corruption.
        const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 1800 * 1800 })
        const info = await image.metadata()
        if (info.format !== 'webp' || (info.pages ?? 1) !== 1) {
          missing.push(variant)
          continue
        }
        await image.raw().toBuffer()
      } catch { missing.push(variant) }
    }
    return missing
  }

  async hasVariants(key: string) {
    const directory = this.directory(key)
    const files = await Promise.all([fullName, thumbName].map(name => stat(join(directory,name)).catch(() => undefined)))
    return files.every(info => info?.isFile() && info.size > 0 && info.size <= maxUpload)
  }

  read(key: string, variant: 'full' | 'thumb') {
    return readFile(join(this.directory(key), variant === 'full' ? fullName : thumbName))
  }

  delete(key: string) {
    const id = key.endsWith('.pending') ? key.slice(0, -8) : key
    const suffix = key.endsWith('.pending') ? '.pending' : ''
    return rm(this.directory(id) + suffix, { recursive: true, force: true })
  }

  async oldDirectories(before: number) {
    const result: string[] = []
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      if (entry.isDirectory() && uuid.safeParse(entry.name.replace(/\.pending$/, '')).success) {
        const info = await stat(join(this.root, entry.name)).catch(() => null)
        if (info && info.mtimeMs < before) result.push(entry.name)
      }
    }
    return result
  }
}

export async function optimiseImage(buffer: Buffer, mime: string) {
  const expected = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' }[mime]
  if (!expected || !buffer.length || buffer.length > maxUpload) throw new HttpError(415, 'INVALID_IMAGE', 'Upload a JPEG, PNG or WebP image up to 8 MB')
  try {
    const image = sharp(buffer, { failOn: 'warning', limitInputPixels: 24_000_000 })
    const info = await image.metadata()
    if (info.format !== expected || (info.pages ?? 1) !== 1) throw new Error('Unsupported image')
    return await Promise.all([
      image.clone().rotate().resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true }).webp({ quality: 84 }).toBuffer(),
      image.clone().rotate().resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true }).webp({ quality: 76 }).toBuffer(),
    ])
  } catch {
    throw new HttpError(415, 'INVALID_IMAGE', 'Choose an intact, single-frame JPEG, PNG or WebP image under 24 megapixels')
  }
}
