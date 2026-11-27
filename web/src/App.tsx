import { useEffect, useMemo, useState } from 'react'
import { connectInjected, devWallet, type Signer, type Eip712 } from './wallet'

interface Service { id: string; name: string; description: string; priceUsd: string }
interface Config {
  mode: 'mock' | 'live'
  merchantName: string
  sellerPayTo: string
  policy: { maxPerPaymentUsd: number; dailyBudgetUsd: number; allowedPayees: string[] }
  spentTodayUsd: number
  services: Service[]
}
interface Log { at: string; actor: string; message: string }
interface Task {
  id: string
  serviceId: string
  input: string
  budgetUsd: number
  payer: string
  state: string
  quote?: { priceUsd: string; payTo: string; merchantName: string }
  order?: { flowId: string; paymentRequestId: string }
  prepared?: { eip712: Eip712; token_total_raw: string; quote_expires_at: string; pay_to: string; payer: string }
  status?: string
  txHash?: string
  attributionVerified?: boolean
  result?: string
  error?: string
  logs: Log[]
  createdAt: string
}

const STEPS: Array<{ key: string; label: string }> = [
  { key: 'quote', label: '402 quote' },
  { key: 'policy', label: 'Policy' },
  { key: 'order', label: 'HSP order' },
  { key: 'sign', label: 'You sign' },
  { key: 'submit', label: 'You submit' },
  { key: 'settle', label: 'On-chain' },
  { key: 'deliver', label: 'Delivered' },
]

function stepIndex(t: Task): number {
  switch (t.state) {
    case 'quoting': return t.order ? 2 : t.quote ? 1 : 0
    case 'rejected_by_policy': return 1
    case 'awaiting_signature': return 3
    case 'awaiting_submit_approval': return 4
    case 'submitted': return 5
    case 'settled': return 6
    case 'delivered': return 7
    default: return t.order ? 2 : 0
  }
}

const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—')

async function api<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined)
  const j = await r.json()
  if (!r.ok) throw new Error(j.error ?? r.statusText)
  return j
}

export default function App() {
  const [config, setConfig] = useState<Config | null>(null)
  const [tasks, setTasks] = useState<Task[]>([])
  const [signer, setSigner] = useState<Signer | null>(null)
  const [serviceId, setServiceId] = useState('market-brief')
  const [input, setInput] = useState('HSK Chain')
  const [budget, setBudget] = useState('1')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api<Config>('/api/config').then(setConfig).catch((e) => setError(e.message))
    api<Task[]>('/api/tasks').then(setTasks)
    const es = new EventSource('/api/events')
    es.onmessage = (ev) => {
      const t: Task = JSON.parse(ev.data)
      setTasks((prev) => [t, ...prev.filter((p) => p.id !== t.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
    }
    return () => es.close()
  }, [])

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label); setError(null)
    try { await fn() } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }

  const start = () => run('start', async () => {
    if (!signer) throw new Error('Connect a wallet first')
    await api('/api/tasks', { serviceId, input, budgetUsd: Number(budget), payer: signer.address })
  })

  const sign = (t: Task) => run(`sign-${t.id}`, async () => {
    if (!signer) throw new Error('Connect a wallet first')
    if (signer.address.toLowerCase() !== t.payer.toLowerCase()) throw new Error('Connected wallet is not this task\'s payer')
    const signature = await signer.signTypedData(t.prepared!.eip712)
    await api(`/api/tasks/${t.id}/sign`, { signature })
  })

  const submit = (t: Task) => run(`submit-${t.id}`, () => api(`/api/tasks/${t.id}/submit`, {}))

  const service = useMemo(() => config?.services.find((s) => s.id === serviceId), [config, serviceId])

  return (
    <div className="shell">
      <header>
        <div className="brand">
          <span className="logo">⇄</span>
          <div>
            <h1>AgentPay Relay</h1>
            <p>Agent-to-agent payments on HSK Chain via HSP — with a human in the loop.</p>
          </div>
        </div>
        <div className="header-right">
          {config && <span className={`badge ${config.mode}`}>{config.mode === 'live' ? 'HSP QA · live' : 'Mock HSP · demo'}</span>}
          {signer ? (
            <span className="wallet">{signer.kind === 'dev' ? 'Dev wallet' : 'Wallet'} {short(signer.address)}</span>
          ) : (
            <>
              <button onClick={() => run('connect', async () => setSigner(await connectInjected()))}>Connect wallet</button>
              {config?.mode === 'mock' && <button className="ghost" onClick={() => setSigner(devWallet())}>Use dev wallet (mock)</button>}
            </>
          )}
        </div>
      </header>

      {error && <div className="error" onClick={() => setError(null)}>{error}</div>}

      <main>
        <aside>
          <section className="card">
            <h2>New task for the buyer agent</h2>
            <label>Service from seller agent
              <select value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
                {config?.services.map((s) => <option key={s.id} value={s.id}>{s.name} — ${s.priceUsd}</option>)}
              </select>
            </label>
            {service && <p className="hint">{service.description}</p>}
            <label>Input
              <input value={input} onChange={(e) => setInput(e.target.value)} />
            </label>
            <label>Task budget (USD)
              <input value={budget} onChange={(e) => setBudget(e.target.value)} inputMode="decimal" />
            </label>
            <button className="primary" disabled={!signer || busy === 'start'} onClick={start}>Let the agent buy it</button>
          </section>

          {config && (
            <section className="card">
              <h2>Spending policy</h2>
              <dl>
                <dt>Per payment</dt><dd>${config.policy.maxPerPaymentUsd}</dd>
                <dt>Daily budget</dt><dd>${config.policy.dailyBudgetUsd}</dd>
                <dt>Allowed payees</dt><dd>{config.policy.allowedPayees.map(short).join(', ') || 'any'}</dd>
                <dt>Merchant</dt><dd>{config.merchantName}</dd>
              </dl>
              <p className="hint">The agent proposes, policy filters, you approve twice: before signing and before submission.</p>
            </section>
          )}
        </aside>

        <section className="tasks">
          {tasks.length === 0 && <div className="empty">No tasks yet. Connect a wallet and give the buyer agent something to buy.</div>}
          {tasks.map((t) => {
            const idx = stepIndex(t)
            const failed = t.state === 'failed' || t.state === 'rejected_by_policy'
            return (
              <article key={t.id} className={`task ${t.state}`}>
                <div className="task-head">
                  <div>
                    <h3>{t.serviceId} · “{t.input}”</h3>
                    <span className="muted">task {t.id} · budget ${t.budgetUsd}{t.quote ? ` · price $${t.quote.priceUsd}` : ''}</span>
                  </div>
                  <span className={`state ${failed ? 'bad' : t.state === 'delivered' ? 'good' : ''}`}>{t.state.replaceAll('_', ' ')}</span>
                </div>

                <ol className="steps">
                  {STEPS.map((s, i) => (
                    <li key={s.key} className={i < idx ? 'done' : i === idx && !failed ? 'now' : i === idx && failed ? 'fail' : ''}>{s.label}</li>
                  ))}
                </ol>

                {(t.state === 'awaiting_signature' || t.state === 'awaiting_submit_approval') && t.prepared && (
                  <div className="approve">
                    <h4>{t.state === 'awaiting_signature' ? 'Review before signing' : 'Review before submission'}</h4>
                    <dl>
                      <dt>Recipient</dt><dd className="mono">{t.prepared.pay_to}</dd>
                      <dt>Payer</dt><dd className="mono">{t.prepared.payer}</dd>
                      <dt>token_total_raw</dt><dd className="mono">{t.prepared.token_total_raw} (raw units)</dd>
                      <dt>Quote expires</dt><dd>{new Date(t.prepared.quote_expires_at).toLocaleTimeString()}</dd>
                    </dl>
                    {t.state === 'awaiting_signature' ? (
                      <button className="primary" disabled={busy === `sign-${t.id}`} onClick={() => sign(t)}>Approve &amp; sign {t.prepared.eip712.primaryType}</button>
                    ) : (
                      <button className="primary" disabled={busy === `submit-${t.id}`} onClick={() => submit(t)}>Approve &amp; submit payment</button>
                    )}
                  </div>
                )}

                {t.status && (
                  <div className="status-row">
                    <span>HSP status <b>{t.status}</b></span>
                    {t.attributionVerified !== undefined && <span>attribution {t.attributionVerified ? '✓' : '✗'}</span>}
                    {t.txHash && <span className="mono">tx {short(t.txHash)}</span>}
                  </div>
                )}

                {t.result && <pre className="result">{t.result}</pre>}
                {t.error && <p className="error-inline">{t.error}</p>}

                <details>
                  <summary>Agent log ({t.logs.length})</summary>
                  <ul className="log">
                    {t.logs.map((l, i) => (
                      <li key={i}><span className={`actor ${l.actor}`}>{l.actor}</span><span>{l.message}</span></li>
                    ))}
                  </ul>
                </details>
              </article>
            )
          })}
        </section>
      </main>
    </div>
  )
}
