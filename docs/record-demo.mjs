// Records the mock-mode demo: node docs/record-demo.mjs (server must be running on :8787)
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)(process.env.PW_PATH ?? 'playwright')

const out = process.argv[2] ?? 'docs/demo'
const browser = await chromium.launch()
const ctx = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
  recordVideo: { dir: out, size: { width: 1280, height: 800 } },
})
const page = await ctx.newPage()
const pause = (ms) => page.waitForTimeout(ms)

await page.goto('http://localhost:8787/')
await pause(2500)
await page.getByRole('button', { name: 'Use dev wallet (mock)' }).click()
await pause(1200)

// 1) A task the policy should block (budget below the price).
await page.locator('label:has-text("Input") input').fill('Uniswap v4 hooks')
await page.locator('select').selectOption('contract-explainer')
await page.locator('label:has-text("budget") input').fill('0.5')
await pause(800)
await page.getByRole('button', { name: 'Let the agent buy it' }).click()
await pause(3500)

// 2) A task within policy, driven to delivery.
await page.locator('select').selectOption('market-brief')
await page.locator('label:has-text("Input") input').fill('HSK Chain')
await page.locator('label:has-text("budget") input').fill('1')
await pause(800)
await page.getByRole('button', { name: 'Let the agent buy it' }).click()
await page.getByRole('button', { name: /Approve & sign/ }).waitFor()
await pause(3000)
await page.getByRole('button', { name: /Approve & sign/ }).click()
await page.getByRole('button', { name: /Approve & submit/ }).waitFor()
await pause(2500)
await page.getByRole('button', { name: /Approve & submit/ }).click()
await page.locator('.task.delivered').first().waitFor({ timeout: 60000 })
await pause(1500)
await page.locator('.task.delivered details summary').first().click()
await pause(5000)
await page.screenshot({ path: `${out}/final.png`, fullPage: true })

await ctx.close()
await browser.close()
console.log('done')
