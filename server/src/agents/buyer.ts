import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { CartMandate, HspClient, PrepareResult, QueryResult } from '../hsp/types.js'
import { TERMINAL_STATUSES, SETTLED_STATUSES } from '../hsp/types.js'
import { PolicyEngine } from './policy.js'

export type TaskState =
  | 'quoting'
  | 'rejected_by_policy'
  | 'awaiting_signature'
  | 'awaiting_submit_approval'
  | 'submitted'
  | 'settled'
  | 'delivered'
  | 'failed'

export interface TaskLog {
  at: string
  actor: 'buyer' | 'seller' | 'hsp' | 'human' | 'policy'
  message: string
}

export interface Task {
  id: string
  serviceId: string
  input: string
  budgetUsd: number
  payer: string
  state: TaskState
  quote?: { priceUsd: string; payTo: string; merchantName: string }
  order?: { flowId: string; paymentRequestId: string }
  prepared?: Pick<PrepareResult, 'eip712' | 'token_total_raw' | 'quote_expires_at' | 'pay_to' | 'payer'>
  status?: string
  txHash?: string
  attributionVerified?: boolean
  result?: string
  error?: string
  logs: TaskLog[]
  createdAt: string
}

interface Internal {
  prepared?: PrepareResult
  mandate?: unknown
}

/**
 * The buyer agent: given a task and a budget it fetches the seller's 402
 * terms, checks them against its spending policy and drives the HSP flow
 * (create_order → prepare_payment → [human signs] → finalize_payment →
 * [human approves] → submit_payment → query_payment) before redeeming the
 * paid resource. It never holds a private key: signing happens in the
 * user's wallet, and both human checkpoints from the HSP guide are enforced.
 */
export class BuyerAgent extends EventEmitter {
  private tasks = new Map<string, Task>()
  private internal = new Map<string, Internal>()

  constructor(
    private hsp: HspClient,
    private policy: PolicyEngine,
    private sellerBaseUrl: string,
    private recordReceipt?: ((r: { flowId: string; payer: string; payee: string; amountRaw: string; txHash?: string; merchantName: string }) => Promise<string>) | null,
  ) {
    super()
  }

  list() {
    return [...this.tasks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  get(id: string) {
    return this.tasks.get(id)
  }

  private log(t: Task, actor: TaskLog['actor'], message: string) {
    t.logs.push({ at: new Date().toISOString(), actor, message })
    this.emit('update', t)
  }

  private set(t: Task, patch: Partial<Task>) {
    Object.assign(t, patch)
    this.emit('update', t)
  }

  async create(args: { serviceId: string; input: string; budgetUsd: number; payer: string }) {
    const t: Task = {
      id: randomUUID().slice(0, 8),
      ...args,
      state: 'quoting',
      logs: [],
      createdAt: new Date().toISOString(),
    }
    this.tasks.set(t.id, t)
    this.internal.set(t.id, {})
    this.run(t).catch((e) => this.fail(t, e))
    return t
  }

  private fail(t: Task, e: unknown) {
    const msg = e instanceof Error ? e.message : String(e)
    this.set(t, { state: 'failed', error: msg })
    this.log(t, 'buyer', `Stopped: ${msg}`)
  }

  private serviceUrl(t: Task) {
    return `${this.sellerBaseUrl}/services/${encodeURIComponent(t.serviceId)}/run?input=${encodeURIComponent(t.input)}`
  }

  private async run(t: Task) {
    this.log(t, 'buyer', `Requesting "${t.serviceId}" from the seller agent.`)
    const res = await fetch(this.serviceUrl(t))
    if (res.status !== 402) throw new Error(`Expected 402 Payment Required, got ${res.status}`)
    const terms: any = await res.json()
    const offer = terms.accepts?.[0]
    if (!offer) throw new Error('Seller returned no payment terms')
    const quote = { priceUsd: String(offer.priceUsd), payTo: String(offer.payTo), merchantName: String(offer.merchantName) }
    this.set(t, { quote })
    this.log(t, 'seller', `402 Payment Required: $${quote.priceUsd} to ${quote.payTo} (merchant "${quote.merchantName}").`)

    const decision = this.policy.evaluate({ priceUsd: Number(quote.priceUsd), payTo: quote.payTo, taskBudgetUsd: t.budgetUsd })
    for (const r of decision.reasons) this.log(t, 'policy', r)
    if (!decision.ok) return this.set(t, { state: 'rejected_by_policy' })

    if (t.payer.toLowerCase() === quote.payTo.toLowerCase()) throw new Error('Payer and recipient must be different addresses')

    const chain = await this.hsp.getChainConfig()
    const net = chain.networks.find((n) => n.tokens.some((tk) => tk.symbol.toUpperCase() === 'USDC')) ?? chain.networks[0]
    const token = net.tokens.find((tk) => tk.symbol.toUpperCase() === 'USDC') ?? net.tokens[0]
    if (!net || !token) throw new Error('HSP returned no supported network/token')
    this.log(t, 'hsp', `Chain config: ${net.network} (chain ${net.chain_id}), ${token.symbol} ${token.address}, protocol ${token.payment_protocol}.`)

    const cart: CartMandate = {
      contents: {
        id: `cart_${t.id}`,
        cart_expiry: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        payment_request: {
          method_data: [
            {
              supported_methods: ['https://www.x402.org/'],
              data: {
                x402Version: 2,
                network: net.network,
                chain_id: net.chain_id,
                contract_address: token.address,
                coin: token.symbol,
              },
            },
          ],
          details: {
            id: `order_${t.id}`,
            display_items: [{ label: t.serviceId, amount: { currency: 'USD', value: quote.priceUsd } }],
            total: { label: 'Total', amount: { currency: 'USD', value: quote.priceUsd } },
          },
        },
      },
    }
    const order = await this.hsp.createOrder({ merchantName: quote.merchantName, payTo: quote.payTo, cart })
    this.set(t, { order: { flowId: order.flow_id, paymentRequestId: order.payment_request_id } })
    this.log(t, 'hsp', `Order created: flow ${order.flow_id}, request ${order.payment_request_id}.`)

    await this.prepare(t, token.payment_protocol)
  }

  private async prepare(t: Task, protocol: 'eip3009' | 'permit2') {
    const p = await this.hsp.preparePayment({ flowId: t.order!.flowId, payer: t.payer, protocol })
    this.internal.get(t.id)!.prepared = p
    this.set(t, {
      state: 'awaiting_signature',
      prepared: { eip712: p.eip712, token_total_raw: p.token_total_raw, quote_expires_at: p.quote_expires_at, pay_to: p.pay_to, payer: p.payer },
    })
    this.log(t, 'hsp', `Quote locked: ${p.token_total_raw} raw units, expires ${p.quote_expires_at}.`)
    this.log(t, 'buyer', 'Waiting for a human to review and sign the EIP-712 authorization.')
  }

  /** Human checkpoint 1: wallet signature over the returned eip712 data. */
  async sign(id: string, signature: string) {
    const t = this.mustGet(id, 'awaiting_signature')
    const internal = this.internal.get(id)!
    const p = internal.prepared!
    if (Date.parse(p.quote_expires_at) < Date.now()) {
      this.log(t, 'buyer', 'Quote expired — preparing a fresh one. The old signature is discarded.')
      await this.prepare(t, (p.eip712.primaryType === 'PermitTransferFrom' ? 'permit2' : 'eip3009'))
      return t
    }
    this.log(t, 'human', 'Approved and signed the authorization in the wallet.')
    const fin = await this.hsp.finalizePayment({
      signature,
      paymentPayload: p.payment_payload,
      paymentMandateContents: p.payment_mandate_contents,
      cartHash: p.cart_hash,
    })
    internal.mandate = fin.payment_mandate_json
    this.set(t, { state: 'awaiting_submit_approval' })
    this.log(t, 'hsp', 'Payment mandate finalized. Waiting for submission approval.')
    return t
  }

  /** Human checkpoint 2: explicit approval before submit_payment. */
  async submit(id: string) {
    const t = this.mustGet(id, 'awaiting_submit_approval')
    this.log(t, 'human', 'Approved submission.')
    const r = await this.hsp.submitPayment(this.internal.get(id)!.mandate)
    this.policy.record(Number(t.quote!.priceUsd))
    this.set(t, { state: 'submitted', status: r.status })
    this.log(t, 'hsp', `Submitted: ${r.status}. Polling every few seconds.`)
    this.poll(t).catch((e) => this.fail(t, e))
    return t
  }

  private async poll(t: Task) {
    const started = Date.now()
    const interval = this.hsp.mode === 'mock' ? 1500 : 15000
    let last = ''
    for (;;) {
      const q: QueryResult = await this.hsp.queryPayment({
        flowId: t.order!.flowId,
        paymentRequestId: t.order!.paymentRequestId,
        merchantName: t.quote!.merchantName,
      })
      if (q.status !== last) {
        last = q.status
        this.set(t, { status: q.status, txHash: q.payment.tx_signature || t.txHash, attributionVerified: q.attribution_verified })
        this.log(t, 'hsp', `Status: ${q.status}${q.payment.tx_signature ? ` · tx ${q.payment.tx_signature}` : ''}`)
      }
      if (q.status === 'payment-failed') throw new Error(q.payment.status_reason ?? 'payment failed')
      if (SETTLED_STATUSES.has(q.status) && t.state !== 'settled' && t.state !== 'delivered') {
        this.set(t, { state: 'settled' })
        await this.redeem(t)
      }
      if (q.status === 'payment-finalized' || (TERMINAL_STATUSES.has(q.status) && q.status !== 'payment-safe')) return
      if (Date.now() - started > 10 * 60 * 1000 && last !== 'payment-safe') {
        this.log(t, 'buyer', `Pending confirmation — keep flow ${t.order!.flowId} for recovery.`)
        return
      }
      await new Promise((r) => setTimeout(r, interval))
    }
  }

  private async redeem(t: Task) {
    this.log(t, 'buyer', 'Payment is safe on-chain — redeeming the paid resource from the seller.')
    const res = await fetch(this.serviceUrl(t), {
      headers: { 'x-hsp-flow-id': t.order!.flowId, 'x-hsp-payment-request-id': t.order!.paymentRequestId },
    })
    const body: any = await res.json()
    if (!res.ok) throw new Error(`Seller refused: ${JSON.stringify(body)}`)
    this.set(t, { state: 'delivered', result: body.output })
    this.log(t, 'seller', 'Verified the payment with HSP and delivered the result.')
    if (this.recordReceipt) {
      try {
        const hash = await this.recordReceipt({
          flowId: t.order!.flowId,
          payer: t.payer,
          payee: t.quote!.payTo,
          amountRaw: t.prepared!.token_total_raw,
          txHash: t.txHash,
          merchantName: t.quote!.merchantName,
        })
        this.log(t, 'buyer', `Receipt written to AgentPayReceipts on HSK Chain: ${hash}`)
      } catch (e) {
        this.log(t, 'buyer', `Could not write on-chain receipt: ${(e as Error).message}`)
      }
    }
  }

  private mustGet(id: string, state: TaskState) {
    const t = this.tasks.get(id)
    if (!t) throw new Error('unknown task')
    if (t.state !== state) throw new Error(`task is ${t.state}, expected ${state}`)
    return t
  }
}
