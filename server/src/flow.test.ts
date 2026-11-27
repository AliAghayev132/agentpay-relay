import { test } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { MockHspClient } from './hsp/mockClient.js'
import { PolicyEngine } from './agents/policy.js'
import { BuyerAgent, type Task } from './agents/buyer.js'
import { sellerRouter } from './agents/seller.js'

const PAY_TO = '0x5e11e700000000000000000000000000000000a1'
const PAYER = '0xb0b0000000000000000000000000000000000b0b'

async function setup(maxPerPaymentUsd = 2) {
  const hsp = new MockHspClient()
  const app = express()
  app.use('/seller', sellerRouter(hsp, { merchantName: 'CoreStudio', payTo: PAY_TO }))
  const server = app.listen(0)
  const port = (server.address() as AddressInfo).port
  const policy = new PolicyEngine({ maxPerPaymentUsd, dailyBudgetUsd: 10, allowedPayees: [PAY_TO] })
  const buyer = new BuyerAgent(hsp, policy, `http://127.0.0.1:${port}/seller`)
  return { buyer, server, port }
}

const until = (buyer: BuyerAgent, id: string, pred: (t: Task) => boolean, ms = 30000) =>
  new Promise<Task>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout; state=${buyer.get(id)?.state}`)), ms)
    const check = (t: Task) => {
      if (t.id === id && pred(t)) {
        clearTimeout(timer)
        buyer.off('update', check)
        resolve(t)
      }
    }
    buyer.on('update', check)
    const now = buyer.get(id)
    if (now) check(now)
  })

test('seller answers unpaid requests with 402 terms', async () => {
  const { server, port } = await setup()
  const r = await fetch(`http://127.0.0.1:${port}/seller/services/market-brief/run?input=HSK`)
  assert.equal(r.status, 402)
  const body: any = await r.json()
  assert.equal(body.accepts[0].payTo, PAY_TO)
  assert.equal(body.accepts[0].priceUsd, '0.50')
  server.close()
})

test('policy rejects a price above the per-payment cap', async () => {
  const { buyer, server } = await setup(0.25)
  const t = await buyer.create({ serviceId: 'market-brief', input: 'HSK', budgetUsd: 5, payer: PAYER })
  const done = await until(buyer, t.id, (x) => x.state === 'rejected_by_policy' || x.state === 'failed')
  assert.equal(done.state, 'rejected_by_policy')
  server.close()
})

test('full flow: 402 → order → sign → submit → settle → delivered, and no replay', async () => {
  const { buyer, server, port } = await setup()
  const t = await buyer.create({ serviceId: 'market-brief', input: 'HSK', budgetUsd: 1, payer: PAYER })
  await until(buyer, t.id, (x) => x.state === 'awaiting_signature')
  await assert.rejects(buyer.submit(t.id), /expected awaiting_submit_approval/)
  await buyer.sign(t.id, '0x' + randomBytes(65).toString('hex'))
  await until(buyer, t.id, (x) => x.state === 'awaiting_submit_approval')
  await buyer.submit(t.id)
  const done = await until(buyer, t.id, (x) => x.state === 'delivered' || x.state === 'failed')
  assert.equal(done.state, 'delivered', done.error)
  assert.ok(done.result)
  assert.ok(done.txHash?.startsWith('0x'))

  const replay = await fetch(`http://127.0.0.1:${port}/seller/services/market-brief/run?input=HSK`, {
    headers: { 'x-hsp-flow-id': done.order!.flowId, 'x-hsp-payment-request-id': done.order!.paymentRequestId },
  })
  assert.equal(replay.status, 409)
  server.close()
})
