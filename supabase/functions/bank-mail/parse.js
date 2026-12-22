// Turns one Kotak alert email into a transaction. Pure functions, shared by the edge function and the tests.
const BANK = /@(?:[a-z0-9-]+\.)*(?:kotak\.com|kotak\.bank\.in)$/i
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
const pad = n => String(n).padStart(2, '0')

export const istDate = ms => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10)
export const nextDay = k => new Date(Date.parse(k + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10)

export function decode(data) {
  const bin = atob(data.replace(/-/g, '+').replace(/_/g, '/'))
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)))
}

export function htmlToText(h) {
  return h.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ').replace(/&#8377;|&#x20b9;/gi, '₹').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim()
}

export function bodyText(payload) {
  const found = { 'text/plain': '', 'text/html': '' }
  const walk = p => {
    if (!p) return
    if (p.mimeType in found && p.body && p.body.data) found[p.mimeType] += decode(p.body.data) + '\n'
    ;(p.parts || []).forEach(walk)
  }
  walk(payload)
  const plain = found['text/plain'].replace(/\s+/g, ' ').trim()
  return /debited|credited/i.test(plain) ? plain : htmlToText(found['text/html']) || plain
}

// Only trust mail that really came from the bank: right domain, and Gmail's own DMARC check passed.
export function fromBank(headers) {
  const get = n => (headers.find(h => h.name.toLowerCase() === n) || {}).value || ''
  const from = get('from'), m = from.match(/<([^<>]+)>\s*$/), addr = (m ? m[1] : from).trim()
  const auth = get('authentication-results')
  return BANK.test(addr) && /^\s*mx\.google\.com\s*;/i.test(auth) && /\bdmarc=pass\b/i.test(auth)
}

function findDate(text, ms) {
  const mail = istDate(ms)
  const m = text.match(/\bon\s+(\d{1,2})[-\/. ](\d{1,2}|[a-z]{3})[a-z]*[-\/., ]+(\d{4}|\d{2})\b/i)
  if (!m) return mail
  const mo = MON[m[2].toLowerCase()] || +m[2], y = m[3].length === 2 ? 2000 + +m[3] : +m[3]
  const k = `${y}-${pad(mo)}-${pad(+m[1])}`, t = Date.parse(k + 'T00:00:00Z')
  // a date far from when the email arrived was misread, so use the arrival date
  return isNaN(t) || Math.abs(t - Date.parse(mail + 'T00:00:00Z')) > 5 * 864e5 ? mail : k
}

const clean = s => s.replace(/\b[x*]*\d{9,}\b(?!@)/gi, ' ').replace(/\s+/g, ' ').replace(/^[\s.,:;-]+|[\s.,:;-]+$/g, '').slice(0, 80)
const STOP = '\\s+(?:(?:under|via|through|towards|using|on\\s+\\d|UPI\\s+Ref|with\\s+(?:UPI|Ref)|Ref)\\b|\\()'

// Returns {dir, amount, who, date, rrn}, or null when this is not a completed bank account payment or credit.
export function parseAlert(text, ms) {
  const t = text.replace(/\s+/g, ' ')
  const AMT = '(?:Rs\\.?|INR|₹)\\s*([\\d,]+(?:\\.\\d{1,2})?)'
  const DONE = '(?:has been|have been|is|was)\\s+(?:successfully\\s+)?(debited|credited)'
  let m = t.match(new RegExp(AMT + '\\s*(?:/-)?\\s+' + DONE, 'i')), amount, verb
  if (m) { amount = m[1]; verb = m[2] }
  else {
    m = t.match(new RegExp('account\\b[^.]{0,60}?\\s' + DONE + '\\s+(?:with|by|for)\\s+' + AMT, 'i'))
    if (!m) return null
    verb = m[1]; amount = m[2]
  }
  const at = m.index, sentence = t.slice(at, at + 400).split(/Need assistance|Dear Customer|If (?:you|this)|In case|Not you/i)[0]
  if (/credit card/i.test(sentence)) return null
  amount = Math.round(parseFloat(amount.replace(/,/g, '')) * 100) / 100
  if (!(amount > 0)) return null
  const dir = verb.toLowerCase() === 'credited' ? 'in' : 'out'
  const rest = sentence.slice(m[0].length)
  const start = '\\b' + (dir === 'in' ? '(?:from|by)' : 'to') + '\\s+(?!your\\b)'
  // names can hold dots ("Pvt. Ltd."), so a full stop only ends the name when no "under / via / on" follows it
  const w = rest.match(new RegExp(start + '(.{1,80}?)' + STOP, 'i')) || rest.match(new RegExp(start + '(.+?)(?:\\.\\s|\\.?$)', 'i'))
  const r = sentence.match(/(?:RRN|UPI|UTR|Ref(?:erence)?)[^\d]{0,30}(\d{12})\b/i)
  return { dir, amount, who: w ? clean(w[1]) : '', date: findDate(sentence, ms), rrn: r ? r[1] : null }
}

export function typeFor(x) {
  if (x.dir === 'in') return 'received'
  if (/zerodha/i.test(x.who)) return 'investment'
  return x.amount > 500 ? 'household' : 'personal'
}

// Finds an entry that already records this payment (typed by hand, or from a statement). Each entry matches once.
export function findExisting(x, entries, used) {
  const side = e => (e.type === 'received' ? 'in' : 'out')
  const free = entries.filter(e => !used.has(e.id) && e.src !== 'mail' && side(e) === x.dir && Math.abs(Number(e.amount) - x.amount) < 0.005)
  return (x.rrn && free.find(e => (e.note || '').includes(x.rrn))) || free.find(e => e.date === x.date) || null
}
