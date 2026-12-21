import {readFile} from 'node:fs/promises'
import {test,expect,login,route,resetLedger,savedRun,password} from './helpers'

test('AUTH-06 real logout and same-page account switch clear prior ledger and compute visibility',async({page,account})=>{
 await login(page,account);await resetLedger(page);const result=await savedRun(page,()=>page.getByRole('button',{name:'运行回测',exact:true}).click());await route(page,'#/journal/accounts');await page.getByRole('button',{name:'新增账户',exact:true}).click();const marker='Synthetic previous owner '+Date.now();await page.getByRole('dialog').getByLabel('账户名称',{exact:true}).fill(marker);await page.getByRole('dialog').getByRole('button',{name:'保存账户',exact:true}).click();await expect(page.getByRole('dialog')).toBeHidden();await page.locator('.workspace-switcher summary').click();await page.getByRole('button',{name:'退出 Trine',exact:true}).click();await expect(page.getByLabel('登录邮箱')).toBeVisible();expect((await page.request.get('/api/ledger')).status()).toBe(401);await page.goBack();await expect(page.getByLabel('登录邮箱')).toBeVisible()
 await page.getByLabel('登录邮箱').fill('outsider@e2e.example.test');await page.getByLabel('密码',{exact:true}).fill(password);await page.getByRole('button',{name:'登录 Trine',exact:true}).click();await expect(page.getByLabel('登录邮箱')).toBeHidden();await route(page,'#/journal/accounts');await expect(page.getByRole('button',{name:'新增账户',exact:true})).toBeVisible();await expect(page.getByText(marker,{exact:true})).toHaveCount(0);expect((await page.request.get('/api/v1/runs/'+result.run_id)).status()).toBe(404)
 for(const hash of ['#/journal/overview','#/journal/journal','#/journal/plans','#/journal/settings']){await route(page,hash);await expect(page.locator('.journal-root:not([hidden])')).toBeVisible();await expect(page.getByText(marker,{exact:true})).toHaveCount(0)}
 for(const [hash,ready] of [['#/trading',page.getByRole('button',{name:'新建运行',exact:true}).first()],['#research',page.getByRole('heading',{name:'我的策略',exact:true})],['#quantjudge',page.getByRole('navigation',{name:'策略市场页面'})],['#single',page.getByRole('button',{name:'运行回测',exact:true})]] as const){await route(page,hash);await expect(ready).toBeVisible();await expect(page.getByText(marker,{exact:true})).toHaveCount(0)}
 await page.reload();await expect(page.getByRole('button',{name:'运行回测',exact:true})).toBeVisible();expect((await (await page.request.get('/api/ledger')).json()).state.accounts.some((a:{name:string})=>a.name===marker)).toBe(false)
})

test('LAB-13 ranked parameter choice changes the real run and template reset reload export preserve values',async({page,account})=>{
 await login(page,account);await page.locator('.strategy-select-wrap .select-shell select').selectOption('sma_cross');const panel=page.locator('.strategy-panel');const sweep=panel.locator('.parameter-sweep');await sweep.getByText('比较参数',{exact:true}).click();await sweep.getByRole('checkbox',{name:'快速周期',exact:true}).check();await sweep.getByLabel('快速周期 最小值',{exact:true}).fill('5');await sweep.getByLabel('快速周期 最大值',{exact:true}).fill('10');await sweep.getByLabel('快速周期 每次增加',{exact:true}).fill('5');await sweep.getByRole('button',{name:'开始比较',exact:true}).click();await expect(sweep.getByRole('status')).toContainText('成功 2');const rows=sweep.locator('.sweep-scroll table').last().locator('tbody tr');await expect(rows).toHaveCount(2);const returns=await rows.evaluateAll(rows=>rows.map(row=>Number(row.querySelectorAll('td')[1].textContent!.replace('%',''))));expect(returns[0]).toBeGreaterThanOrEqual(returns[1]);const value=/快速周期：\s*(\d+)/.exec(await rows.first().innerText())![1];await rows.first().getByRole('button',{name:'使用这组',exact:true}).click();await expect(panel.locator('.strategy-params').getByLabel(/快速周期/)).toHaveValue(value);const saved=page.waitForResponse(r=>r.url().endsWith('/compute/runs')&&r.request().method()==='POST');await savedRun(page,()=>page.getByRole('button',{name:'运行回测',exact:true}).click());expect((await saved).request().postDataJSON().request.params.fast).toBe(Number(value))
 await route(page, '#research')
 const toggle = page.getByRole('button', { name: '模板', exact: true })
 await toggle.click()
 const template = page.locator('.template-strategy-workspace')
 await template.getByRole('combobox', { name: '策略模板', exact: true }).selectOption('sma_cross')
 const fast = template.locator('.template-parameter-grid').getByLabel(/快速周期/)
 const initial = await fast.inputValue()
 const changed = String(Number(initial) + 1)
 await fast.fill(changed)
 const name = 'Synthetic template copy ' + Date.now()
 await template.getByLabel('策略名称', { exact: true }).fill(name)
 await template.getByRole('button', { name: '保存副本', exact: true }).click()
 await expect(template.getByRole('status')).toContainText('参数副本已保存')
 await template.getByRole('button', { name: '恢复当前模板默认参数', exact: true }).click()
 await expect(fast).toHaveValue(initial)
 await page.reload()
 await toggle.click()
 await template.getByText(/我的参数副本（/).click()
 await template.getByRole('button', { name, exact: true }).click()
 await expect(fast).toHaveValue(changed)
 const pending = page.waitForEvent('download')
 await template.getByRole('button', { name: '导出', exact: true }).click()
 const output = JSON.parse(await readFile((await (await pending).path())!, 'utf8'))
 expect(output).toMatchObject({ schema: 'atlas.template-strategy/v1', name, strategy_id: 'sma_cross', params: { fast: Number(changed) } })
 await template.getByRole('button', { name: '应用到行情与回测' }).click()
 await expect(panel.locator('.strategy-params').getByLabel(/快速周期/)).toHaveValue(changed)
 const applied = page.waitForResponse(r => r.url().endsWith('/compute/runs') && r.request().method() === 'POST')
 await savedRun(page, () => page.getByRole('button', { name: '运行回测', exact: true }).click())
 expect((await applied).request().postDataJSON().request).toMatchObject({ strategy_id: 'sma_cross', params: { fast: Number(changed) } })
})
