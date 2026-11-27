/**
 * The eight tools exposed by the HSP Agentic Payment MCP server
 * (https://mcp-qa.hashkeymerchant.com/). Shapes follow the official
 * "HSP Agentic Payment — Setup and Execution Guide"; anything the guide
 * leaves to the live schema is typed loosely and passed through unchanged.
 */

export interface ChainToken {
  symbol: string
  address: string
  decimals: number
  payment_protocol: 'eip3009' | 'permit2'
}

export interface ChainNetwork {
  network: string
  chain_id: number
  tokens: ChainToken[]
}

export interface ChainConfig {
  networks: ChainNetwork[]
  raw?: unknown
}

export interface CartMandate {
  contents: {
    id: string
    cart_expiry: string // RFC3339
    payment_request: {
      method_data: Array<{
        supported_methods: string[] // must be ["https://www.x402.org/"]
        data: {
          x402Version: 2
          network: string
          chain_id: number
          contract_address: string
          coin: string
          pay_to?: string // overridden server-side by create_order.pay_to
        }
      }>
      details: {
        id: string
        display_items: Array<{ label: string; amount: { currency: 'USD'; value: string } }>
        total: { label: string; amount: { currency: 'USD'; value: string } }
      }
    }
  }
}

export interface CreateOrderResult {
  flow_id: string
  payment_request_id: string
  payment_url?: string
}

export interface Eip712Payload {
  domain: Record<string, unknown>
  types: Record<string, Array<{ name: string; type: string }>>
  primaryType: string
  message: Record<string, unknown>
}

export interface PrepareResult {
  eip712: Eip712Payload
  cart_hash: string
  token_total_raw: string
  quote_expires_at: string
  pay_to: string
  payer: string
  payment_request_id: string
  payment_payload: unknown
  payment_mandate_contents: unknown
}

export interface FinalizeResult {
  payment_mandate_json: unknown
}

export type PaymentStatus =
  | 'payment-submitted'
  | 'payment-verified'
  | 'payment-processing'
  | 'payment-included'
  | 'payment-timeout'
  | 'payment-safe'
  | 'payment-finalized'
  | 'payment-failed'

export interface QueryResult {
  status: PaymentStatus | string
  attribution_verified: boolean
  payment: {
    network?: string
    to_pay_address?: string
    payer_address?: string
    tx_signature?: string
    status_reason?: string
  }
}

/** States after which polling stops (guide §8). */
export const TERMINAL_STATUSES = new Set(['payment-safe', 'payment-finalized', 'payment-failed'])
/** States in which a seller may release the paid resource. */
export const SETTLED_STATUSES = new Set(['payment-safe', 'payment-finalized'])

export interface HspClient {
  readonly mode: 'live' | 'mock'
  getChainConfig(): Promise<ChainConfig>
  createOrder(args: { merchantName: string; payTo: string; cart: CartMandate }): Promise<CreateOrderResult>
  getOrder(flowId: string): Promise<unknown>
  preparePayment(args: { flowId: string; payer: string; protocol: 'eip3009' | 'permit2' }): Promise<PrepareResult>
  finalizePayment(args: {
    signature: string
    paymentPayload: unknown
    paymentMandateContents: unknown
    cartHash: string
  }): Promise<FinalizeResult>
  estimateFee(args: Record<string, unknown>): Promise<unknown>
  submitPayment(paymentMandateJson: unknown): Promise<{ status: string }>
  queryPayment(args: { flowId: string; paymentRequestId: string; merchantName: string }): Promise<QueryResult>
}
