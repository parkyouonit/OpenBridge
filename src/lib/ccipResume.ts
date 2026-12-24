import type { RecordItem } from './zetaHistory'
const key = 'bridge:ccip:last-form:v1'
export type FormState = { source: string; dest: string; symbol: string; input: string; approvalId?: string }
export function savedForm(): Partial<FormState> {
  try {
    const v = JSON.parse(sessionStorage.getItem(key) || localStorage.getItem(key) || 'null')
    if (
      v &&
      /^\d+$/.test(v.source) &&
      /^\d+$/.test(v.dest) &&
      typeof v.input === 'string' &&
      typeof v.symbol === 'string'
    )
      return v
  } catch {
    /* First visit or browser storage unavailable. */
  }
  return {}
}
export function saveForm(v: FormState) {
  try {
    sessionStorage.setItem(key, JSON.stringify(v))
    localStorage.setItem(key, JSON.stringify(v))
  } catch {
    /* Transaction history independently checks storage. */
  }
}
export function approvedForm(
  r: RecordItem | undefined,
  form: FormState,
  sender?: string,
  recipient?: string,
  token?: string,
) {
  return (
    !!r &&
    r.id === form.approvalId &&
    r.source === 'success' &&
    r.kind === 'approve' &&
    r.route?.source.selector === form.source &&
    r.route.dest.selector === form.dest &&
    r.symbol === form.symbol &&
    r.amount === form.input &&
    r.sender === sender &&
    r.recipient === recipient &&
    r.token === token
  )
}
