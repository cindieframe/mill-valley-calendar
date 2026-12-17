import { supabaseAdmin as supabase } from './supabaseAdmin'

// Every AI call is logged in `ai_usage` (purpose, model, tokens, cost) so the
// Sources page can show "AI this month $X of $Y" and automatic checks can stop
// at the monthly cap (app_settings.ai_monthly_cap_usd, $10 total for all towns).
// Server-only. Logging never throws: a failed log must not break an import.

// US$ per million tokens, list prices (checked Dec 14, 2026). The Batch API is half price.
const PRICES: Record<string, { input: number; output: number }> = {
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-haiku-4-5-20251001': { input: 1, output: 5 },
}
const UNKNOWN_MODEL = { input: 3, output: 15 }   // count an unlisted model at Sonnet prices, never as free

export type AiPurpose = 'extract' | 'describe' | 'categorize' | 'search' | 'discover' | 'host' | 'happyhour'

export type TokenUsage = { input_tokens?: number | null; output_tokens?: number | null }

export function costUsd(model: string, usage: TokenUsage, batch = false): number {
  const p = PRICES[model] || UNKNOWN_MODEL
  const cost = ((usage.input_tokens || 0) * p.input + (usage.output_tokens || 0) * p.output) / 1_000_000
  return batch ? cost / 2 : cost
}

/** Rough cost of a request before sending it (≈3.5 characters per token; output guessed). */
export function estimateCostUsd(model: string, promptChars: number, maxOutputTokens: number, batch = false): number {
  const input = Math.ceil(promptChars / 3.5)
  const output = Math.min(maxOutputTokens, Math.ceil(input * 0.3) + 300)
  return costUsd(model, { input_tokens: input, output_tokens: output }, batch)
}

export async function logAiUsage(p: {
  purpose: AiPurpose
  model: string
  usage: TokenUsage | null | undefined
  batch?: boolean
  sourceId?: number | null
}): Promise<void> {
  if (!p.usage) return
  try {
    const { error } = await supabase.from('ai_usage').insert({
      purpose: p.purpose,
      model: p.model,
      batch: !!p.batch,
      source_id: p.sourceId ?? null,
      input_tokens: p.usage.input_tokens || 0,
      output_tokens: p.usage.output_tokens || 0,
      cost_usd: Number(costUsd(p.model, p.usage, p.batch).toFixed(5)),
    })
    if (error) console.warn('ai_usage log failed:', error.message)
  } catch (err) {
    console.warn('ai_usage log failed:', err)
  }
}

export type AiBudget = {
  cap: number        // monthly cap, all towns
  spent: number      // this calendar month (Pacific)
  inFlight: number   // estimated cost of batch requests still waiting for results
  left: number       // cap − spent − inFlight
}

/** This month's AI spending against the cap (SQL function ai_budget(), migration 2026-12-14). */
export async function aiBudget(): Promise<AiBudget | null> {
  const { data, error } = await supabase.rpc('ai_budget')
  if (error || !data) {
    console.warn('ai_budget unavailable:', error?.message)
    return null
  }
  const cap = Number(data.cap) || 0
  const spent = Number(data.spent) || 0
  const inFlight = Number(data.in_flight) || 0
  return { cap, spent, inFlight, left: cap - spent - inFlight }
}
