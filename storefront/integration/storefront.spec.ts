import { expect, test } from '@playwright/test'
import sharp from 'sharp'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

test('publish an existing counted saree with a photo and shop it on desktop and phone', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(90000)
  if (baseURL !== 'http://127.0.0.1:3100') throw Error('Requires the isolated Billing demo')
  const name = 'Teal Stripe Saree'
  const path = '/product/tst-008'
  const buffer = process.env.LC_TEST_SAREE
    ? await readFile(process.env.LC_TEST_SAREE)
    : await sharp({ create: { width: 800, height: 1100, channels: 3, background: '#257369' } })
        .webp()
        .toBuffer()
  await page.goto('/admin-login')
  await page.locator('#email').fill('admin@example.test')
  await page.locator('#password').fill('Cotton-Mango!27')
  await page.locator('#password').press('Enter')
  await page.waitForURL(/admin\//)
  await page.goto('/admin/online-store')
  const desk = page.locator('.admin-shell')
  const click = (name: string) => desk.getByRole('button', { name, exact: true }).click()
  await click('Store settings')
  await desk.getByLabel(/Free delivery threshold/).fill('250000')
  await desk.getByLabel('Return window (days)').fill('0')
  await desk.getByLabel('Exchange window (days)').fill('0')
  await click('Publish store settings')
  await expect(desk.getByText('Store settings published.')).toBeVisible()
  await click('Products')
  await click('List Billing product')
  await desk.getByRole('button', { name: /Teal Stripe Saree/ }).click()
  await desk.getByLabel('IN7012353').check()
  await desk.getByLabel('Size', { exact: true }).fill('Free size')
  await desk.getByLabel('Colour', { exact: true }).fill('Teal')
  await desk.getByLabel('Swatch', { exact: true }).fill('#257369')
  await click('Create online draft')
  for (const [field, text] of Object.entries({
    Subtitle: 'Fine stripes in deep teal',
    Description: 'A deep teal saree with fine stripes, a contrasting border and a tasseled finish.',
    'Fabric and composition': 'Sample for fit and colour preview.',
    'Care instructions': 'Follow the garment care label.',
    'Dispatch information': 'Dispatch estimate shown for this sample only.',
    'Size guide instructions': 'Free size',
  }))
    await desk.getByLabel(field, { exact: true }).fill(text)
  const upload = page.waitForResponse(
    (r) => r.url().endsWith('/staff/media') && r.request().method() === 'POST',
  )
  await desk.getByLabel('Upload image').setInputFiles({ name: 'teal.webp', mimeType: 'image/webp', buffer })
  await desk.locator('.admin-media-row img').evaluate((img: HTMLImageElement) => img.decode())
  const { id: key } = await (await upload).json()
  expect(key).toBeTruthy()
  await click('Publish product')
  const item = desk.getByRole('button', { name: /Teal Stripe Saree/ })
  await expect(item).toContainText(/published/i)
  for (const mobile of [false, true]) {
    const shopper = await browser.newPage({
      baseURL,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: 'reduce',
    })
    const card = shopper.locator('article.product-card').filter({ hasText: name })
    await shopper.goto('/')
    await expect(card.first()).toBeVisible()
    await expect(shopper.locator('.campaign-button')).toHaveAttribute('href', '/collections')
    await expect(card.first().locator('.product-card-media img').first()).toHaveAttribute('src',new RegExp(key))
    await shopper.getByRole('button', { name: 'Search', exact: true }).first().click()
    await shopper.getByLabel('Search products').fill('Teal Stripe')
    await shopper.getByLabel('Search products').press('Enter')
    await expect(card.first()).toBeVisible()
    await shopper.goto('/collections?category=sarees')
    await expect(card.first()).toBeVisible()
    await shopper.goto('/collections/spring')
    await expect(shopper.locator('h1')).toHaveText('Spring')
    await expect(card).toHaveCount(0)
    await shopper.goto('/collections/shop-all')
    await card.first().getByRole('link', { name, exact: true }).first().click()
    await expect(shopper.locator('h1')).toHaveText(name)
    await expect(shopper.locator('.product-category')).toHaveText('Sarees')
    await expect(shopper.locator('.product-category')).toHaveAttribute('href', '/collections?category=sarees')
    const photo = shopper.locator('.gallery-main img').first()
    await expect(photo).toHaveAttribute('src', new RegExp(key!))
    await photo.evaluate((img: HTMLImageElement) => img.decode())
    await expect(shopper.locator('.product-price')).toContainText('₹50,000')
    await expect(shopper.getByRole('button', { name: 'Free size', exact: true })).toBeVisible()
    await shopper.evaluate(() => document.fonts.ready.then(() => true))
    expect(await shopper.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (process.env.LC_PREVIEW_DIR)
      await shopper.screenshot({
        path: join(process.env.LC_PREVIEW_DIR, mobile ? 'mobile.png' : 'desktop.png'),
        fullPage: mobile,
        animations: 'disabled',
      })
    await shopper.getByRole('button', { name: 'Open image gallery' }).click()
    await expect(shopper.getByRole('dialog').locator('img').first()).toBeVisible()
    await shopper.keyboard.press('Escape')
    await shopper.locator('.product-wish:visible, .gallery-wish:visible').click()
    await expect(shopper.locator('.product-wish:visible, .gallery-wish:visible')).toHaveAttribute('aria-pressed', 'true')
    await shopper.goto('/wishlist')
    await card.first().getByRole('link', { name, exact: true }).first().click()
    await shopper.getByRole('button', { name: 'Add to Bag' }).filter({ visible: true }).first().click()
    await expect(shopper.getByRole('dialog')).toContainText('₹50,000')
    await expect(shopper.getByRole('dialog')).toContainText('Free delivery from ₹2,500')
    await shopper.goto('/delivery')
    await expect(shopper.locator('main')).toContainText('Standard delivery is ₹250.')
    await shopper.goto('/returns')
    await expect(shopper.locator('main')).toContainText(
      'Online requests for returns are currently unavailable',
    )
    await shopper.close()
  }
  await item.click()
  await click('Unpublish')
  await expect(item).toContainText(/draft/i)
  const guest = await browser.newPage({ baseURL })
  await guest.goto(path)
  await expect(guest.getByRole('heading', { name: 'Page not found' })).toBeVisible()
  await guest.goto('/collections?q=Teal+Stripe')
  await expect(guest.getByRole('link', { name, exact: true })).toHaveCount(0)
  expect((await guest.request.get('/api/v1/products/tst-008')).status()).toBe(404)
  await guest.close()
})
