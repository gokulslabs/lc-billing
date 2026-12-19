import { expect, test } from '@playwright/test'
import writeXlsx from 'write-excel-file/node'
import readXlsx from 'read-excel-file/node'
import { columns } from '../src/admin/workbook'
import sharp from 'sharp'

test('retry a photo, resume an Excel import, publish and unpublish without duplicate stock', async ({
  page,
}) => {
  test.setTimeout(60000)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('http://127.0.0.1:3100/admin-login')
  await page.locator('#email').fill('admin@example.test')
  await page.locator('#password').fill('Cotton-Mango!27')
  await page.locator('#password').press('Enter')
  await page.waitForURL(/admin\//)
  await page.getByRole('button', { name: 'Toggle Sidebar' }).click()
  await expect(page.locator('[data-sidebar="menu-button"][href="/admin/inventory"]')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Online Store' })).toHaveCount(0)
  await page.goto('/admin/online-store')
  await page.getByRole('button', { name: 'Imports & media', exact: true }).click()
  const download = page.waitForEvent('download')
  await page.getByText('Download Excel template', { exact: true }).click()
  const template = await download
  expect(template.suggestedFilename()).toBe('ladies-collections-onboarding.xlsx')
  const workbook = await readXlsx((await template.path())!)
  expect(workbook.find((sheet) => sheet.sheet === 'Catalogue')?.data[0]).toEqual([...columns])
  const rows = [
    [...columns],
    [
      'SPR-003',
      'Indigo tunic',
      'Synthetic silk',
      'kurtas',
      'spring',
      'Demo tunic',
      'Silk',
      'Dry clean',
      'Three days',
      'Free size',
      'SPR-003-RED',
      'IN7012350',
      'Red',
      '#83133A',
      'Free',
      '1499.29',
      '',
      '1',
      'BILLING-PILOT',
      '1',
      'TRUE',
    ],
  ]
  const input = await writeXlsx(
    rows.map((row) => row.map((value) => ({ value, type: String }))),
    { sheet: 'Catalogue' },
  ).toBuffer()
  await page.getByLabel('1. Choose an Excel or CSV workbook').setInputFiles({
    name: 'sample.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: input,
  })
  await page
    .getByLabel('Opening stock location')
    .selectOption({ label: 'Counted shelf (BILLING-PILOT) · online' })
  await page.getByRole('button', { name: '2. Validate workbook' }).click()
  await expect(page.getByText(/1 new products/)).toBeVisible()
  const png = await sharp({ create: { width: 110, height: 160, channels: 3, background: '#852344' } })
    .png()
    .toBuffer()
  await page
    .getByLabel('3. Select or drop product photos')
    .setInputFiles({ name: 'SPR-003__01.png', mimeType: 'image/png', buffer: png })
  await expect(page.getByText('SPR-003__01.png', { exact: true })).toBeVisible()
  let uploads = 0
  await page.route('**/api/v1/staff/media', (route) => {
    uploads++
    if (uploads === 1)
      return route.fulfill({
        status: 429,
        headers: { 'Retry-After': '1' },
        json: { message: 'Synthetic upload pacing' },
      })
    if (uploads === 2)
      return route.fulfill({ status: 503, json: { message: 'Temporary synthetic upload outage' } })
    return route.continue()
  })
  await page.getByRole('button', { name: 'Upload this photo' }).click()
  await expect(page.getByText('Temporary synthetic upload outage')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Imports & media', exact: true }).click()
  await page.getByRole('button', { name: 'Upload this photo' }).click()
  await expect(page.getByText(/1 of 1 photos uploaded/)).toBeVisible()
  let first = ''
  await page.route('**/api/v1/staff/catalog/batches', async (route) => {
    const body = route.request().postDataJSON()
    if (body.dryRun || first) return route.continue()
    first = body.operationId
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    await route.abort()
  })
  await page.getByText('I reviewed the drafts, photos and physical opening counts.').click()
  await page.getByRole('button', { name: '5. Import drafts', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Resume or retry batches' })).toBeEnabled()
  await page.reload()
  await page.getByRole('button', { name: 'Imports & media', exact: true }).click()
  const retry = page.waitForRequest(
    (request) => request.url().endsWith('/staff/catalog/batches') && !request.postDataJSON().dryRun,
  )
  await page.getByRole('button', { name: 'Resume or retry batches' }).click()
  expect((await retry).postDataJSON().operationId).toBe(first)
  await expect(page.getByText(/1\/1 batches committed/)).toBeVisible()
  await expect(page.getByText(/1 products pass publishing checks/)).toBeVisible()
  const desk = page.locator('.admin-shell')
  await desk.getByRole('button', { name: 'Products', exact: true }).click()
  const product = desk.getByRole('button', { name: /Indigo tunic/ })
  await expect(product).toHaveCount(1)
  await expect(product).toContainText(/draft/i)
  await desk.getByRole('checkbox', { name: /Select Indigo tunic/ }).check()
  await desk.getByRole('button', { name: 'Review bulk publication' }).click()
  await desk.getByLabel(/I approve these changes/).check()
  await desk.getByRole('button', { name: 'Publish reviewed products' }).click()
  await expect(product).toContainText(/published/i)
  const listing = '/api/v1/products/spr-003'
  expect((await page.request.get(listing)).status()).toBe(200)
  await product.click()
  await desk.getByRole('button', { name: 'Unpublish', exact: true }).click()
  await expect(product).toContainText(/draft/i)
  expect((await page.request.get(listing)).status()).toBe(404)
  await desk.getByRole('button', { name: 'Inventory', exact: true }).click()
  await desk.getByLabel('Find SKU or barcode').fill('IN7012350')
  await desk.getByRole('button', { name: 'Search inventory' }).click()
  await expect(desk.getByText(/On hand: 1/)).toBeVisible()
  await expect(desk.getByText('IN7012350', { exact: true })).toBeVisible()
})
