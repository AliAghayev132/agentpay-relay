import { randomBytes, randomUUID, createHash } from 'node:crypto'
import type { CartMandate, ChainConfig, HspClient, PrepareResult, QueryResult } from './types.js'

/**
 * Offline stand-in for the HSP gateway, used for local development and the
 * demo video while the real QA endpoint requires an IP allowlist. It follows
 * the same call sequence and status progression as the guide, and it checks
 * that a signature was actually produced before accepting finalize_payment,
 * but it does not move funds or touch a chain. Every response is flagged
 * `mock: true` so it can never be mistaken for a real settlement.
 */
const SEPOLIA_USDC = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'

interface MockOrder {
  flowId: string
  paymentRequestId: string
  merchantName: string
  payTo: string
  cart: CartMandate
  payer?: string
  submittedAt?: number
  txHash?: string
}

export class MockHspClient implements HspClient {
  readonly mode = 'mock' as const
  private orders = new Map<string, MockOrder>()
  /** Seconds after submit at which each status is reported. */
  private timeline: Array<[number, QueryResult['status']]> = [
    [0, 'payment-submitted'],
    [2, 'payment-verified'],
    [4, 'payment-processing'],
    [6, 'payment-included'],
    [9, 'payment-safe'],
    [14, 'payment-finalized'],
  ]

  async getChainConfig(): Promise<ChainConfig> {
    return {
      networks: [
        {
          network: 'ethereum-sepolia',
          chain_id: 11155111,
          tokens: [{ symbol: 'USDC', address: SEPOLIA_USDC, decimals: 6, payment_protocol: 'eip3009' }],
        },
      ],
      raw: { mock: true },
    }
  }

  async createOrder({ merchantName, payTo, cart }: { merchantName: string; payTo: string; cart: CartMandate }) {
    const flowId = `mock_flow_${randomUUID().slice(0, 8)}`
    const paymentRequestId = `mock_pr_${randomUUID().slice(0, 8)}`
    this.orders.set(flowId, { flowId, paymentRequestId, merchantName, payTo, cart })
    return { flow_id: flowId, payment_request_id: paymentRequestId, payment_url: `https://example.invalid/mock/${flowId}` }
  }

  async getOrder(flowId: string) {
    const o = this.orders.get(flowId)
    if (!o) throw new Error('unknown flow_id')
    return { flow_id: o.flowId, gas_fee_advanced: true, cart_mandate: o.cart, mock: true }
  }

  async preparePayment({ flowId, payer }: { flowId: string; payer: string; protocol: 'eip3009' | 'permit2' }): Promise<PrepareResult> {
    const o = this.orders.get(flowId)
    if (!o) throw new Error('unknown flow_id')
    o.payer = payer
    const usd = Number(o.cart.contents.payment_request.details.total.amount.value)
    const raw = String(Math.round(usd * 1e6))
    const nonce = '0x' + randomBytes(32).toString('hex')
    const validBefore = Math.floor(Date.now() / 1000) + 300
    const eip712 = {
      domain: { name: 'USDC', version: '2', chainId: 11155111, verifyingContract: SEPOLIA_USDC },
      types: {
        TransferWithAuthorization: [
          { name: 'from', type: 'address' },
          { name: 'to', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'validAfter', type: 'uint256' },
          { name: 'validBefore', type: 'uint256' },
          { name: 'nonce', type: 'bytes32' },
        ],
      },
      primaryType: 'TransferWithAuthorization',
      message: { from: payer, to: o.payTo, value: raw, validAfter: '0', validBefore: String(validBefore), nonce },
    }
    const cartHash = createHash('sha256').update(JSON.stringify(o.cart)).digest('hex')
    return {
      eip712,
      cart_hash: cartHash,
      token_total_raw: raw,
      quote_expires_at: new Date(validBefore * 1000).toISOString(),
      pay_to: o.payTo,
      payer,
      payment_request_id: o.paymentRequestId,
      payment_payload: { payload: { signature: '' }, mock: true },
      payment_mandate_contents: { flow_id: flowId, mock: true },
    }
  }

  async finalizePayment(a: { signature: string; paymentPayload: unknown; paymentMandateContents: unknown; cartHash: string }) {
    if (!/^0x[0-9a-fA-F]{130}$/.test(a.signature)) throw new Error('signature must be a 65-byte hex string')
    const flowId = (a.paymentMandateContents as any)?.flow_id
    return { payment_mandate_json: { flow_id: flowId, cart_hash: a.cartHash, signature: a.signature, mock: true } }
  }

  async estimateFee() {
    return { gas_fee_usd: '0.00', gas_fee_advanced: true, mock: true }
  }

  async submitPayment(paymentMandateJson: unknown) {
    const flowId = (paymentMandateJson as any)?.flow_id
    const o = this.orders.get(flowId)
    if (!o) throw new Error('unknown mandate')
    o.submittedAt = Date.now()
    o.txHash = '0x' + randomBytes(32).toString('hex')
    return { status: 'payment-submitted' }
  }

  async queryPayment({ flowId, merchantName }: { flowId: string; paymentRequestId: string; merchantName: string }): Promise<QueryResult> {
    const o = this.orders.get(flowId)
    if (!o?.submittedAt) throw new Error('payment not submitted')
    const elapsed = (Date.now() - o.submittedAt) / 1000
    const status = [...this.timeline].reverse().find(([t]) => elapsed >= t)![1]
    const broadcast = elapsed >= 4
    return {
      status,
      attribution_verified: merchantName === o.merchantName,
      payment: {
        network: 'ethereum-sepolia (mock)',
        to_pay_address: o.payTo,
        payer_address: o.payer,
        tx_signature: broadcast ? o.txHash : '',
      },
    }
  }
}
