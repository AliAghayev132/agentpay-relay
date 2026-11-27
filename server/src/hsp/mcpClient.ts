import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type {
  CartMandate,
  ChainConfig,
  CreateOrderResult,
  FinalizeResult,
  HspClient,
  PrepareResult,
  QueryResult,
} from './types.js'

const REQUIRED_TOOLS = [
  'get_chain_config',
  'create_order',
  'get_order',
  'prepare_payment',
  'finalize_payment',
  'estimate_fee',
  'submit_payment',
  'query_payment',
] as const
type ToolKey = (typeof REQUIRED_TOOLS)[number]

interface ToolInfo {
  name: string
  properties: Record<string, unknown>
}

/**
 * Live client for the HSP Agentic Payment MCP server.
 *
 * The guide asks callers to use the *live* tool names and input schemas rather
 * than hard-coded ones, so on connect we list the tools, resolve each of the
 * eight by suffix (clients may add namespaces) and refuse to run if any is
 * missing — finalize_payment in particular. Argument names are resolved
 * against each tool's schema; values returned by the server are passed back
 * unchanged.
 */
export class McpHspClient implements HspClient {
  readonly mode = 'live' as const
  private client = new Client({ name: 'agentpay-relay', version: '0.1.0' })
  private tools = new Map<ToolKey, ToolInfo>()
  private connected: Promise<void> | null = null

  constructor(private readonly url: string) {}

  private connect() {
    this.connected ??= (async () => {
      await this.client.connect(new StreamableHTTPClientTransport(new URL(this.url)))
      const { tools } = await this.client.listTools()
      for (const key of REQUIRED_TOOLS) {
        const tool = tools.find((t) => t.name === key || t.name.endsWith(`_${key}`) || t.name.endsWith(`.${key}`))
        if (!tool) throw new Error(`HSP MCP server is missing required tool "${key}" — stopping as the guide requires.`)
        this.tools.set(key, { name: tool.name, properties: (tool.inputSchema?.properties ?? {}) as Record<string, unknown> })
      }
    })()
    return this.connected
  }

  /** Pick the schema's own name for a parameter, e.g. "payer" vs "payer_address". */
  private arg(key: ToolKey, ...candidates: string[]): string {
    const props = Object.keys(this.tools.get(key)!.properties)
    for (const c of candidates) if (props.includes(c)) return c
    for (const c of candidates) {
      const hit = props.find((p) => p.toLowerCase().includes(c.toLowerCase()))
      if (hit) return hit
    }
    return candidates[0]
  }

  private async call<T>(key: ToolKey, args: Record<string, unknown>): Promise<T> {
    await this.connect()
    const res = await this.client.callTool({ name: this.tools.get(key)!.name, arguments: args })
    if (res.isError) {
      const text = Array.isArray(res.content) ? res.content.map((c: any) => c.text ?? '').join('\n') : String(res.content)
      throw new Error(`HSP ${key} failed: ${text}`)
    }
    if (res.structuredContent) return res.structuredContent as T
    const text = Array.isArray(res.content) ? (res.content as any[]).find((c) => c.type === 'text')?.text : undefined
    if (!text) throw new Error(`HSP ${key} returned no content`)
    try {
      return JSON.parse(text) as T
    } catch {
      return text as unknown as T
    }
  }

  async getChainConfig(): Promise<ChainConfig> {
    const raw: any = await this.call('get_chain_config', {})
    const networks = (raw.networks ?? raw.chains ?? (Array.isArray(raw) ? raw : [raw])).map((n: any) => ({
      network: n.network ?? n.name,
      chain_id: Number(n.chain_id ?? n.chainId),
      tokens: (n.tokens ?? []).map((t: any) => ({
        symbol: t.symbol ?? t.coin,
        address: t.address,
        decimals: Number(t.decimals),
        payment_protocol: t.payment_protocol,
      })),
    }))
    return { networks, raw }
  }

  createOrder({ merchantName, payTo, cart }: { merchantName: string; payTo: string; cart: CartMandate }) {
    return this.call<CreateOrderResult>('create_order', {
      [this.arg('create_order', 'merchant_name')]: merchantName,
      [this.arg('create_order', 'pay_to')]: payTo,
      [this.arg('create_order', 'cart_mandate')]: cart,
    })
  }

  getOrder(flowId: string) {
    return this.call('get_order', { [this.arg('get_order', 'flow_id')]: flowId })
  }

  preparePayment({ flowId, payer, protocol }: { flowId: string; payer: string; protocol: 'eip3009' | 'permit2' }) {
    return this.call<PrepareResult>('prepare_payment', {
      [this.arg('prepare_payment', 'flow_id')]: flowId,
      [this.arg('prepare_payment', 'payer', 'payer_address', 'from')]: payer,
      [this.arg('prepare_payment', 'protocol')]: protocol,
    })
  }

  finalizePayment(a: { signature: string; paymentPayload: unknown; paymentMandateContents: unknown; cartHash: string }) {
    return this.call<FinalizeResult>('finalize_payment', {
      [this.arg('finalize_payment', 'signature')]: a.signature,
      [this.arg('finalize_payment', 'payment_payload')]: a.paymentPayload,
      [this.arg('finalize_payment', 'payment_mandate_contents')]: a.paymentMandateContents,
      [this.arg('finalize_payment', 'cart_hash')]: a.cartHash,
    })
  }

  estimateFee(args: Record<string, unknown>) {
    return this.call('estimate_fee', args)
  }

  submitPayment(paymentMandateJson: unknown) {
    return this.call<{ status: string }>('submit_payment', {
      [this.arg('submit_payment', 'payment_mandate_json')]: paymentMandateJson,
    })
  }

  queryPayment({ flowId, paymentRequestId, merchantName }: { flowId: string; paymentRequestId: string; merchantName: string }) {
    return this.call<QueryResult>('query_payment', {
      [this.arg('query_payment', 'flow_id')]: flowId,
      [this.arg('query_payment', 'payment_request_id')]: paymentRequestId,
      [this.arg('query_payment', 'expected_merchant_name')]: merchantName,
    })
  }
}
