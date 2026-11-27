import { Router } from 'express'
import type { HspClient } from '../hsp/types.js'
import { SETTLED_STATUSES } from '../hsp/types.js'
import { generateText } from '../llm.js'

export interface SellerConfig {
  merchantName: string
  payTo: string
}

interface Service {
  id: string
  name: string
  description: string
  priceUsd: string
  prompt: (input: string) => string
}

export const SERVICES: Service[] = [
  {
    id: 'market-brief',
    name: 'Market brief',
    description: 'A short AI-written brief on a token, protocol or market topic.',
    priceUsd: '0.50',
    prompt: (input) =>
      `Write a concise 5-bullet market brief about "${input}" for a crypto trader. Be factual and flag uncertainty.`,
  },
  {
    id: 'contract-explainer',
    name: 'Smart-contract explainer',
    description: 'Plain-language explanation of what a contract or protocol feature does and its main risks.',
    priceUsd: '1.00',
    prompt: (input) => `Explain in plain language what "${input}" does and list its three main risks.`,
  },
]

/**
 * The seller agent sells services over HTTP using x402-style payment
 * negotiation: an unpaid request gets `402 Payment Required` with the terms,
 * and a request carrying an HSP flow id is served only after the seller has
 * itself confirmed — via query_payment — that the payment reached at least
 * payment-safe, is attributed to its merchant name and went to its address.
 * Each flow id unlocks exactly one response.
 */
export function sellerRouter(hsp: HspClient, cfg: SellerConfig) {
  const r = Router()
  const redeemed = new Set<string>()

  r.get('/services', (_req, res) => {
    res.json(SERVICES.map(({ prompt, ...s }) => s))
  })

  r.get('/services/:id/run', async (req, res) => {
    const service = SERVICES.find((s) => s.id === req.params.id)
    if (!service) return res.status(404).json({ error: 'unknown service' })
    const input = String(req.query.input ?? '').slice(0, 200)

    const flowId = req.header('x-hsp-flow-id')
    const paymentRequestId = req.header('x-hsp-payment-request-id')

    if (!flowId || !paymentRequestId) {
      return res.status(402).json({
        x402Version: 2,
        error: 'payment_required',
        resource: `${req.baseUrl}/services/${service.id}/run`,
        accepts: [
          {
            scheme: 'hsp-agentic-payment',
            supported_methods: ['https://www.x402.org/'],
            priceUsd: service.priceUsd,
            currency: 'USD',
            payTo: cfg.payTo,
            merchantName: cfg.merchantName,
            description: service.description,
          },
        ],
      })
    }

    if (redeemed.has(flowId)) return res.status(409).json({ error: 'this payment was already redeemed' })

    const q = await hsp.queryPayment({ flowId, paymentRequestId, merchantName: cfg.merchantName })
    const problems: string[] = []
    if (!SETTLED_STATUSES.has(q.status)) problems.push(`status is ${q.status}`)
    if (!q.attribution_verified) problems.push('payment is not attributed to this merchant')
    if (q.payment.to_pay_address && q.payment.to_pay_address.toLowerCase() !== cfg.payTo.toLowerCase())
      problems.push('payment went to a different address')
    if (problems.length) return res.status(402).json({ error: 'payment_not_settled', problems, status: q.status })

    redeemed.add(flowId)
    const output = await generateText(service.prompt(input), { service: service.name, input })
    res.json({
      service: service.id,
      input,
      output,
      receipt: { flowId, paymentRequestId, status: q.status, txHash: q.payment.tx_signature, mode: hsp.mode },
    })
  })

  return r
}
