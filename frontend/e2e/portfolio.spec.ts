import { test, expect, login, route, savedRun } from './helpers'

test('PORT-02 asset capacity, duplicates, weights and one missing market recover safely', async ({ page, account }) => {
  test.setTimeout(100_000)
  await login(page, account)
  await route(page, '#portfolio')
  const rows = page.locator('.allocation-row:not(.header)')
  await expect(rows.first()).toBeVisible()
  const original = await rows.locator('strong').allTextContents()
  const picker = page.getByRole('dialog', { name: '选择组合标的' })
  const open = page.getByRole('button', { name: '选择资产', exact: true })
  await open.click()
  const search = picker.getByLabel('搜索可添加资产')
  await search.fill(original[0])
  await expect(picker.getByRole('checkbox', { name: new RegExp(original[0], 'i') })).toHaveCount(0)
  await search.clear()
  await picker.getByRole('checkbox').first().locator('..').click()
  await picker.getByRole('button', { name: '取消', exact: true }).click()
  await expect(rows).toHaveCount(original.length)

  await open.click()
  const candidates = picker.getByRole('checkbox')
  for (let slot = 0; slot < 12 - original.length; slot++) {
    await candidates.nth(slot).locator('..').click()
    await expect(candidates.nth(slot)).toBeChecked()
  }
  await expect(candidates.nth(12 - original.length)).toBeDisabled()
  await picker.getByRole('button', { name: '添加所选资产', exact: true }).click()
  await expect(rows).toHaveCount(12)
  await expect(open).toBeDisabled()
  const names = await rows.locator('strong').allTextContents()
  expect(new Set(names).size).toBe(12)
  for (const asset of names.slice(2)) await page.getByRole('button', { name: '移除 ' + asset, exact: true }).click()
  await expect(rows).toHaveCount(2)
  await expect(page.getByRole('button', { name: '移除 ' + names[0], exact: true })).toBeDisabled()
  await expect(open).toBeEnabled()

  await page.getByLabel(names[0] + ' 目标权重', { exact: true }).fill('30')
  await page.getByLabel(names[1] + ' 目标权重', { exact: true }).fill('20')
  await expect(page.locator('.weight-total')).toContainText('50.00%')
  await page.getByRole('button', { name: '归一化至100%', exact: true }).click()
  await expect(page.getByLabel(names[0] + ' 目标权重', { exact: true })).toHaveValue('60.0')
  await expect(page.getByLabel(names[1] + ' 目标权重', { exact: true })).toHaveValue('40.0')
  await expect(page.locator('.weight-total')).toContainText('100.00%')

  const routePattern = '**/api/v1/market/manifest?*'
  let missing = 0
  await page.route(routePattern, async request => {
    if (new URL(request.request().url()).searchParams.get('symbol') !== names[1]) return request.continue()
    missing++
    await request.fulfill({ status: 202, json: { status: 'preparing', message: names[1] + ' 行情尚未发布' } })
  })
  let saved = 0
  page.on('request', request => {
    if (request.url().endsWith('/api/v1/compute/runs') && request.method() === 'POST') saved++
  })
  const run = page.getByRole('button', { name: '运行回测', exact: true })
  await run.click()
  await expect(page.getByText(names[1] + ' 行情尚未发布', { exact: true })).toBeVisible()
  expect(missing).toBeGreaterThan(0)
  expect(saved).toBe(0)
  await page.unroute(routePattern)
  const recovered = await savedRun(page, () => run.click())
  expect(recovered.assets.map((asset: { symbol: string }) => asset.symbol)).toEqual(names.slice(0, 2))
  expect(saved).toBe(1)
})

test('PORT-04 typed weights, explicit normalization and stock/bond defaults match saved results', async ({ page, account }) => {
  await login(page, account)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('投资组合').click()
  await page.getByLabel('行情数据源').selectOption('demo')
  const weight = (symbol: string) => page.getByLabel(symbol + ' 目标权重', { exact: true })
  const run = () => button('运行回测').click()
  const typed = async (symbol: string, value: string) => {
    await weight(symbol).selectText()
    await weight(symbol).pressSequentially(value, { delay: 50 })
    await weight(symbol).blur()
    await expect(weight(symbol)).toHaveValue(value)
  }
  const saved: number[][] = []
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/compute/runs')) {
      saved.push(request.postDataJSON().request.assets.map((asset: { weight: number }) => asset.weight))
    }
  })
  await typed('SPY', '25')
  await run()
  await expect(page.locator('.error-banner')).toContainText('100%')
  await typed('TLT', '45')
  await typed('GLD', '7.5')
  const result = await savedRun(page, run)
  expect(saved).toEqual([[0.25, 0.45, 0.15, 0.075, 0.075]])
  expect(result.weight_history[0].weights.SPY).toBeCloseTo(0.25, 6)
  for (const symbol of ['SPY', 'TLT', 'IEF', 'GLD', 'GC=F']) await weight(symbol).fill('0')
  await run()
  await expect(page.locator('.error-banner')).toContainText('不能全部为零')
  await expect(button('归一化至100%')).toBeDisabled()
  await expect(page.getByText('总收益', { exact: true })).toBeHidden()
  expect(saved).toHaveLength(1)
  await weight('SPY').fill('30')
  await weight('TLT').fill('20')
  await button('归一化至100%').click()
  await expect(weight('SPY')).toHaveValue('60.0')
  await expect(weight('TLT')).toHaveValue('40.0')
  const strategy = page.getByRole('combobox', { name: '组合策略', exact: true })
  await strategy.selectOption('sixty_forty')
  const split = await savedRun(page, run)
  expect(split.assets.map((asset: { symbol: string }) => asset.symbol)).toEqual(['SPY', 'TLT'])
  expect(split.weight_history[0].weights.SPY).toBeCloseTo(0.6, 6)
  expect(split.weight_history[0].weights.TLT).toBeCloseTo(0.4, 6)
  for (const [name, value] of [[/首项资产目标/, '55'], [/目标年化波动/, '14']] as const) {
    const field = page.getByRole('spinbutton', { name })
    await field.fill(value)
    await field.blur()
    await expect(field).toHaveValue(value)
  }
  await button('恢复组合默认参数').click()
  await strategy.selectOption('risk_parity')
  const risk = await savedRun(page, run)
  expect(risk.strategy.id).toBe('risk_parity')
  await strategy.selectOption('all_weather')
  await expect(weight('IEF')).toHaveValue('0.0')
})

test('PORT-05 portfolio has independent period and provider and scopes errors to its own tab', async ({ page, account }) => {
  await login(page, account)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const source = page.getByLabel('行情数据源')
  await button('15分').click()
  await source.selectOption('binance')
  await button('投资组合').click()
  const period = page.getByLabel('组合K线周期')
  await expect(period).toHaveValue('1d')
  await expect(source).toHaveValue('auto')
  await expect(source.locator('option[value="binance"]')).toBeDisabled()
  await period.selectOption('15m')
  await source.selectOption('yahoo')
  const queries: URLSearchParams[] = []
  await page.route('**/api/v1/market/manifest?*', async route => {
    const query = new URL(route.request().url()).searchParams
    if (query.get('symbol') === 'BTC-USD') return route.continue()
    queries.push(query)
    await route.fulfill({ status: 202, json: { status: 'preparing', message: '本组合缺少分时行情' } })
  })
  await button('运行回测').click()
  await expect(page.locator('.error-banner')).toContainText('本组合缺少分时行情')
  expect(queries.length).toBeGreaterThan(0)
  for (const query of queries) {
    expect(query.get('interval')).toBe('15m')
    expect(query.get('data_source')).toBe('yahoo')
  }
  await button('策略实验室').click()
  await expect(page.getByRole('heading', { name: '我的策略' })).toBeVisible()
  await expect(page.getByText('本组合缺少分时行情')).toBeHidden()
  await button('行情与回测').click()
  await expect(button('15分')).toHaveAttribute('aria-pressed', 'true')
  await expect(source).toHaveValue('binance')
  await button('投资组合').click()
  await expect(period).toHaveValue('15m')
  await expect(source).toHaveValue('yahoo')
  await period.selectOption('1d')
  await expect(page.locator('.error-banner')).toBeHidden()
})
