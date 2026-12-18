import { expect, test } from '@playwright/test'

test('collection photography loads on a phone when a bundled detail has no thumbnail', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/collections/sarees')

  const photo = page.locator('.collection-detail img')
  await expect(photo).toBeVisible()
  await expect.poll(() => photo.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
})
