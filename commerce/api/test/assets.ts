import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import sharp from 'sharp'

// Public frontend assets live in ../storefront. Give the original catalogue
// import tests real local WebP files for their fixture keys only.
export default async function setup() {
  const fixtures = JSON.parse(await readFile('api/test/fixtures/catalog.json', 'utf8'))
  const images = new Set<string>()
  for (const product of fixtures.products)
    for (const color of product.variants) {
      for (const key of color.images) images.add(key)
    }
  const sample = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#444' } })
    .webp()
    .toBuffer()
  await mkdir('public/images', { recursive: true })
  const created: string[] = []
  for (const key of images) {
    if (!/^[a-z0-9-]+$/.test(key)) throw Error('Invalid fixture key')
    const file = 'public/images/' + key + '.webp'
    try {
      await writeFile(file, sample, { flag: 'wx' })
      created.push(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  return async () => {
    await Promise.all(created.map((file) => unlink(file)))
  }
}
