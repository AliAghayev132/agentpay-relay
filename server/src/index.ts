import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpHspClient } from './hsp/mcpClient.js'
import { MockHspClient } from './hsp/mockClient.js'
import type { HspClient } from './hsp/types.js'
import { sellerRouter, SERVICES } from './agents/seller.js'
import { BuyerAgent } from './agents/buyer.js'
import { PolicyEngine } from './agents/policy.js'
import { receiptRecorder } from './receipts.js'

const PORT = Number(process.env.PORT ?? 8787)
const MODE = (process.env.HSP_MODE ?? 'mock') as 'mock' | 'live'
const MERCHANT_NAME = process.env.MERCHANT_NAME ?? 'CoreStudio'
const SELLER_PAY_TO = process.env.SELLER_PAY_TO ?? '0x5e11e700000000000000000000000000000000a1'

const hsp: HspClient =
  MODE === 'live' ? new McpHspClient(process.env.HSP_MCP_URL ?? 'https://mcp-qa.hashkeymerchant.com/') : new MockHspClient()

const policy = new PolicyEngine({
  maxPerPaymentUsd: Number(process.env.MAX_PER_PAYMENT_USD ?? 2),
  dailyBudgetUsd: Number(process.env.DAILY_BUDGET_USD ?? 10),
  allowedPayees: (process.env.ALLOWED_PAYEES ?? SELLER_PAY_TO).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
})

const app = express()
app.use(cors())
app.use(express.json())

app.use('/seller', sellerRouter(hsp, { merchantName: MERCHANT_NAME, payTo: SELLER_PAY_TO }))

const buyer = new BuyerAgent(hsp, policy, `http://127.0.0.1:${PORT}/seller`, receiptRecorder())

app.get('/api/config', (_req, res) => {
  res.json({ mode: hsp.mode, merchantName: MERCHANT_NAME, sellerPayTo: SELLER_PAY_TO, policy: policy.policy, spentTodayUsd: policy.spentToday(), services: SERVICES.map(({ prompt, ...s }) => s) })
})
app.get('/api/tasks', (_req, res) => res.json(buyer.list()))

const wrap = (fn: (req: express.Request) => Promise<unknown>) => async (req: express.Request, res: express.Response) => {
  try {
    res.json(await fn(req))
  } catch (e) {
    res.status(400).json({ error: (e as Error).message })
  }
}

app.post(
  '/api/tasks',
  wrap(async (req) => {
    const { serviceId, input, budgetUsd, payer } = req.body ?? {}
    if (!/^0x[0-9a-fA-F]{40}$/.test(payer ?? '')) throw new Error('Connect a wallet first: payer must be an EVM address')
    return buyer.create({ serviceId: String(serviceId), input: String(input ?? ''), budgetUsd: Number(budgetUsd ?? 1), payer })
  }),
)
app.post('/api/tasks/:id/sign', wrap(async (req) => buyer.sign(String(req.params.id), String(req.body?.signature ?? ''))))
app.post('/api/tasks/:id/submit', wrap(async (req) => buyer.submit(String(req.params.id))))

app.get('/api/events', (req, res) => {
  res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  res.flushHeaders()
  const send = (t: unknown) => res.write(`data: ${JSON.stringify(t)}\n\n`)
  buyer.on('update', send)
  req.on('close', () => buyer.off('update', send))
})

// Serve the built dashboard when present.
const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist')
app.use(express.static(webDist))

app.listen(PORT, () => {
  console.log(`AgentPay Relay on http://localhost:${PORT}  (HSP mode: ${hsp.mode}, merchant: ${MERCHANT_NAME})`)
})
