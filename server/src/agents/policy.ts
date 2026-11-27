/**
 * Spending policy for the buyer agent. The agent may only *propose* a payment
 * that passes every rule; a human still approves signing and submission.
 */
export interface SpendPolicy {
  maxPerPaymentUsd: number
  dailyBudgetUsd: number
  /** Lower-cased recipient addresses the agent may pay. Empty = any. */
  allowedPayees: string[]
}

export interface PolicyDecision {
  ok: boolean
  reasons: string[]
}

export class PolicyEngine {
  private spent: Array<{ at: number; usd: number }> = []

  constructor(public policy: SpendPolicy) {}

  spentToday(now = Date.now()) {
    const dayAgo = now - 24 * 3600 * 1000
    this.spent = this.spent.filter((s) => s.at > dayAgo)
    return this.spent.reduce((sum, s) => sum + s.usd, 0)
  }

  evaluate(args: { priceUsd: number; payTo: string; taskBudgetUsd: number }): PolicyDecision {
    const reasons: string[] = []
    const { priceUsd, payTo, taskBudgetUsd } = args
    if (!(priceUsd > 0)) reasons.push('Quoted price is not a positive amount.')
    if (priceUsd > taskBudgetUsd) reasons.push(`Price $${priceUsd} exceeds this task's budget of $${taskBudgetUsd}.`)
    if (priceUsd > this.policy.maxPerPaymentUsd)
      reasons.push(`Price $${priceUsd} exceeds the per-payment cap of $${this.policy.maxPerPaymentUsd}.`)
    const today = this.spentToday()
    if (today + priceUsd > this.policy.dailyBudgetUsd)
      reasons.push(`Daily budget $${this.policy.dailyBudgetUsd} would be exceeded (already $${today.toFixed(2)}).`)
    if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) reasons.push('Recipient is not a valid EVM address.')
    if (this.policy.allowedPayees.length && !this.policy.allowedPayees.includes(payTo.toLowerCase()))
      reasons.push('Recipient is not on the allow-list.')
    return { ok: reasons.length === 0, reasons: reasons.length ? reasons : ['All spending rules passed.'] }
  }

  record(usd: number) {
    this.spent.push({ at: Date.now(), usd })
  }
}
