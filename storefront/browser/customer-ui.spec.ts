import { expect, test, type Page } from '@playwright/test'

async function fits(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
}

for (const width of [320, 1440]) {
  test.describe('Client journey at ' + width + 'px', () => {
    test.use({ viewport: { width, height: width === 320 ? 640 : 960 } })
    test('browse by garment and preview a colour before quick shop', async ({ page }) => {
      await page.goto('/')
      await expect(page.locator('.edit-look[href="/collections/sarees"] img')).toHaveAttribute('src', /silk-drape/)
      await page.getByRole('button', { name: width === 320 ? 'Open menu' : 'Collections', exact: true }).click()
      const menu = page.locator(width === 320 ? '.menu-links' : '.nav-options')
      const sarees = menu.getByRole('link', { name: 'Sarees' })
      await expect(sarees.locator('img')).toHaveAttribute('src', /wine-detail/)
      await expect(menu.getByRole('link', { name: 'Bespoke' })).toBeInViewport()
      expect(await menu.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      await sarees.click()
      const card = page.locator('.product-card').filter({ hasText: 'Gulabi Organza Saree' })
      const swatch = card.getByRole('button', { name: 'Lavender' })
      await swatch.click()
      await expect(swatch).toHaveAttribute('aria-pressed', 'true')
      await expect(page).toHaveURL(/collections\/sarees$/)
      await expect(card.locator('.product-card-media img').first()).toHaveAttribute('src', /lavender/)
      await expect(card.locator('h3 a')).toHaveAttribute('href', /color=Lavender/)
      await fits(page)
      await card.getByRole('button', { name: /Quick shop/ }).click()
      await expect(page.locator('.quick-shop-body img').first()).toHaveAttribute('alt', /Lavender/)
      await fits(page)
    })

    test('catalogue loading, failure, retry, filters and empty search', async ({ page }) => {
      let release!: () => void
      const pending = new Promise<void>(resolve => { release = resolve })
      await page.route('**/products?view=listing*', async route => {
        await pending
        await route.fulfill({ status: 503, json: {} })
      }, { times: 1 })
      await page.goto('/collections')
      await expect(page.locator('.listing-placeholder').first()).toBeVisible()
      release()
      await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click()
      await expect(page.locator('.product-card').first()).toBeVisible()
      await page.locator('.listing-filter').click()
      await page.getByLabel('In stock only').click()
      await expect(page.getByLabel('In stock only')).toBeChecked()
      await page.getByRole('button', { name: /^Show \d+ pieces?$/ }).click()
      await page.getByRole('button', { name: 'Remove in stock filter' }).click()
      await expect(page.locator('.filter-chips')).toHaveCount(0)
      await page.goto('/collections?q=no-such-piece')
      await expect(page.getByText('No pieces found')).toBeVisible()
      await fits(page)
      await page.locator('.empty-state button').click()
      await expect(page.locator('.product-card').first()).toBeVisible()
    })

    test('a long name and unavailable sizes stay readable after a product retry', async ({ page }) => {
      const path = '**/products/meher-lehenga'
      await page.route(path, async route => {
        const response = await route.fetch()
        const product = await response.json()
        product.name = 'Hand-embroidered ' + 'occasionwear'.repeat(8)
        for (const sku of product.skus) sku.available = false
        await route.fulfill({ response, json: product })
      })
      await page.route(path, route => route.fulfill({ status: 503, json: {} }), { times: 1 })
      await page.goto('/product/meher-lehenga')
      await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click()
      await expect(page.locator('.product-info .stock-status')).toHaveText('Out of stock')
      await expect(page.getByRole('button', { name: 'Add to Bag' })).toBeDisabled()
      await fits(page)
      await page.locator('.gallery-open').click()
      await page.keyboard.press('Escape')
      await expect(page.locator('.gallery-open')).toBeFocused()
    })

    test('checkout outage offers a way back and a guest can find order help', async ({ page }) => {
      await page.route('**/checkout/status', route => route.fulfill({ status: 503, json: {} }))
      await page.goto('/checkout')
      await expect(page.getByRole('alert')).toContainText('Reconnect')
      await page.getByRole('link', { name: 'Continue shopping' }).click()
      await expect(page.locator('.listing')).toBeVisible()
      await page.getByRole('link', { name: 'Find a guest order' }).click()
      await expect(page.getByLabel('Private access code')).toBeVisible()
      await fits(page)
      await page.getByRole('link', { name: /Need help/ }).click()
      await expect(page.getByRole('heading', { name: 'Contact the atelier' })).toBeVisible()
    })
  })
}
