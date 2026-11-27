/**
 * Optional LLM for the seller's paid output. Set ANTHROPIC_API_KEY (Claude) or
 * OPENAI_API_KEY to get real generations; without a key the seller returns a
 * clearly labelled placeholder so the payment flow can still be demonstrated.
 */
export async function generateText(prompt: string, meta: { service: string; input: string }): Promise<string> {
  try {
    if (process.env.ANTHROPIC_API_KEY) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-5',
          max_tokens: 600,
          messages: [{ role: 'user', content: prompt }],
        }),
      })
      const j: any = await r.json()
      if (r.ok) return j.content?.map((c: any) => c.text).join('\n') ?? ''
      throw new Error(j.error?.message ?? r.statusText)
    }
    if (process.env.OPENAI_API_KEY) {
      const r = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
        body: JSON.stringify({
          model: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
          messages: [{ role: 'user', content: prompt }],
        }),
      })
      const j: any = await r.json()
      if (r.ok) return j.choices?.[0]?.message?.content ?? ''
      throw new Error(j.error?.message ?? r.statusText)
    }
  } catch (e) {
    return `[LLM unavailable: ${(e as Error).message}]`
  }
  return [
    `[Template output — set ANTHROPIC_API_KEY or OPENAI_API_KEY for a live AI-generated ${meta.service.toLowerCase()}]`,
    ``,
    `${meta.service}: ${meta.input}`,
    `• Paid for by the buyer agent through HSP; this text is the resource the payment unlocked.`,
    `• The seller released it only after query_payment reported payment-safe with team attribution verified.`,
    `• The same flow id cannot unlock it a second time.`,
  ].join('\n')
}
