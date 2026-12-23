// Turns one bank alert email into a transaction. Pure functions, shared by the edge function and the tests.

// Only RBI-regulated banks can hold a .bank.in address, so all of those are trusted. The rest are banks' older addresses.
const BANKS = {
  'kotak.com': 'Kotak', 'hdfcbank.net': 'HDFC Bank', 'hdfcbank.com': 'HDFC Bank', 'icicibank.com': 'ICICI Bank', 'axisbank.com': 'Axis Bank',
  'sbi.co.in': 'SBI', 'yesbank.in': 'Yes Bank', 'idfcfirstbank.com': 'IDFC First', 'indusind.com': 'IndusInd Bank', 'federalbank.co.in': 'Federal Bank',
  'pnb.co.in': 'PNB', 'bankofbaroda.com': 'Bank of Baroda', 'bankofbaroda.co.in': 'Bank of Baroda', 'canarabank.com': 'Canara Bank',
  'unionbankofindia.com': 'Union Bank', 'unionbankofindia.bank': 'Union Bank', 'idbi.co.in': 'IDBI Bank', 'aubank.in': 'AU Bank',
  'rblbank.com': 'RBL Bank', 'bandhanbank.com': 'Bandhan Bank', 'bankofindia.co.in': 'Bank of India', 'indianbank.co.in': 'Indian Bank',
  'dbs.com': 'DBS', 'sc.com': 'Standard Chartered', 'hsbc.co.in': 'HSBC',
}
// Banks in the Emirates, looked for only in accounts kept in dirhams
const UAE = {
  'emiratesnbd.com': 'Emirates NBD', 'emiratesislamic.ae': 'Emirates Islamic', 'adcb.com': 'ADCB', 'bankfab.com': 'FAB', 'mashreq.com': 'Mashreq', 'mashreqbank.com': 'Mashreq',
  'dib.ae': 'Dubai Islamic Bank', 'adib.ae': 'ADIB', 'adib.com': 'ADIB', 'rakbank.ae': 'RAKBANK', 'cbd.ae': 'CBD', 'hsbc.ae': 'HSBC',
}
const BANK_IN = ['kotak', 'hdfcbank', 'icici', 'axis', 'sbi', 'yes', 'idfcfirst', 'indusind', 'federal', 'pnb', 'bankofbaroda', 'canarabank', 'unionbankofindia', 'idbi', 'au', 'rbl', 'bandhan', 'bankofindia', 'indianbank']
// Gmail search for likely alerts. parseAlert and fromBank make the real decision.
const FROM = `from:(bank.in OR ${BANK_IN.map(b => b + '.bank.in').join(' OR ')} OR ${Object.keys(BANKS).join(' OR ')})`
export const QUERY = FROM + ' {debited credited withdrawn deducted deposited "has a debit" "has a credit" "has credit" "debit card"}'

export const QUERY_AED = QUERY.replace(')', ' OR ' + Object.keys(UAE).join(' OR ') + ')').replace('{', '{purchase "credit card" ')

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
const pad = n => String(n).padStart(2, '0')

export const istDate = ms => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10)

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

// The bank's domain when the mail really came from a bank (Gmail's own DMARC check passed), otherwise null.
export function fromBank(headers, aed = false) {
  const get = n => (headers.find(h => h.name.toLowerCase() === n) || {}).value || ''
  const from = get('from'), m = from.match(/<([^<>]+)>\s*$/), addr = (m ? m[1] : from).trim().toLowerCase()
  const auth = get('authentication-results')
  if (!/^[^\s@]+@[a-z0-9.-]+$/.test(addr) || !/^\s*mx\.google\.com\s*;/i.test(auth) || !/\bdmarc=pass\b/i.test(auth)) return null
  const host = addr.split('@')[1], own = host.match(/(?:^|\.)([a-z0-9-]+\.bank\.in)$/)
  if (own) return own[1]
  return Object.keys(aed ? { ...BANKS, ...UAE } : BANKS).find(d => host === d || host.endsWith('.' + d)) || null
}
export function bankName(domain) {
  if (BANKS[domain] || UAE[domain]) return BANKS[domain] || UAE[domain]
  const n = domain.split('.')[0]
  const old = Object.keys(BANKS).find(d => d.startsWith(n))
  return old ? BANKS[old] : n.length <= 4 ? n.toUpperCase() : n[0].toUpperCase() + n.slice(1)
}

function findDate(text, ms) {
  const mail = istDate(ms), sep = '[-\\/. ,]+', mon = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*'
  let y, mo, d, m
  if ((m = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/))) [, y, mo, d] = m
  else if ((m = text.match(new RegExp('\\b(\\d{1,2})' + sep + mon + sep + '(\\d{4}|\\d{2})\\b', 'i')))) { d = m[1]; mo = MON[m[2].toLowerCase()]; y = m[3] }
  else if ((m = text.match(new RegExp('\\b' + mon + sep + '(\\d{1,2})' + sep + '(\\d{4})\\b', 'i')))) { mo = MON[m[1].toLowerCase()]; d = m[2]; y = m[3] }
  else if ((m = text.match(/\b(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4}|\d{2})\b/))) [, d, mo, y] = m
  else return mail
  const k = `${+y < 100 ? 2000 + +y : +y}-${pad(+mo)}-${pad(+d)}`, t = Date.parse(k + 'T00:00:00Z')
  // a date far from when the email arrived was misread, so use the arrival date
  return isNaN(t) || Math.abs(t - Date.parse(mail + 'T00:00:00Z')) > 5 * 864e5 ? mail : k
}

const clean = s => s.replace(/\b[x*]*\d{9,}\b(?!@)/gi, ' ').replace(/\s+/g, ' ').replace(/^[\s.,:;-]+|[\s.,:;-]+$/g, '').slice(0, 80)
const STOP = '\\s+(?:(?:under|via|through|using|on\\s+(?:\\d+|[a-z]{3}\\s+\\d+)|at\\s+\\d+|UPI\\s+(?:Ref|transaction)|with\\s+(?:UPI|Ref)|Ref|Info|Available|Avl)\\b|\\()'
export const AMOUNT = '([\\d,]+(?:\\.\\d{1,2})?)'
const CUR = '(?:Rs\\.?|INR\\.?|₹)\\s*', AMT = CUR + AMOUNT
const CUR_AED = '(?:(?:\\b(?:Rs|INR|AED|Dhs?)\\.?)|₹|د\\.إ)\\s*', IS_AED = /(?:\b(?:AED|Dhs?)\.?|د\.إ)\s*[\d,]/i
const ACC = '(?:account|a/c|acct|ac)\\b'
const OUT = 'debited|deducted|withdrawn', IN = 'credited|deposited'
const DONE = `(?:has been|have been|is|was|has)\\s+(?:successfully\\s+)?(${OUT}|${IN})\\b`
const isIn = v => /^(credit|deposit)/i.test(v)
// Each reads one common way Indian banks word a finished transaction.
const shapes = AMT => [
  [new RegExp(AMT + '\\s*(?:/-)?\\s+' + DONE, 'i'), 1, m => isIn(m[2])],
  [new RegExp(ACC + '.{0,60}?\\s' + DONE + '\\s+(?:(?:with|by|for|of)\\s+)?(?:an? (?:amount|sum) of\\s+)?' + AMT, 'i'), 2, m => isIn(m[1])],
  [new RegExp(`amount\\s+(${OUT}|${IN})\\s*:?\\s*` + AMT, 'i'), 2, m => isIn(m[1])],
  [new RegExp(ACC + '.{0,40}?\\shas\\s+(?:a\\s+)?(debit|credit)\\b.{0,60}?\\s(?:of|for)\\s+' + AMT, 'i'), 2, m => isIn(m[1])],
  [new RegExp('using your\\b.{0,40}?debit card\\b.{0,30}?\\sfor\\s+' + AMT, 'i'), 1, () => false],
]
const NOT_DONE = /\b(?:will be|shall be|to be|declined|failed|unsuccessful|(?:not|n't)(?: been| be)?|if|requested|due)\s*(?:successfully\s*)?$|\b(?:declined|failed|unsuccessful)\b/i
const SHAPES = shapes(AMT)
// Dirham accounts read both currencies, and also the way banks in the Emirates word card payments
// (from published samples, not from a real email to this app).
const SHAPES_AED = (AMT => [...shapes(AMT),
  [new RegExp('\\b(?:purchase|payment|transaction) of\\s+' + AMT + '.{0,40}?\\scard\\b', 'i'), 1, () => false],
  [new RegExp('\\bcard\\b.{0,40}?\\s(?:has been|was|is) used for\\s+(?:an? (?:purchase|payment|transaction) of\\s+)?' + AMT, 'i'), 1, () => false],
  [new RegExp('\\byou have withdrawn\\s+' + AMT, 'i'), 1, () => false],
])(CUR_AED + AMOUNT)

function nameFrom(rest, isCredit, sentence) {
  // UPI address, often with the person's name after it: "VPA abc@bank NAME on ..." or "VPA abc@bank (NAME)"
  const sender = rest.match(/\bSender\s*:\s*(.{2,60}?)\s*\(VPA/i)
  if (sender) return clean(sender[1])
  const vpa = rest.match(/\bVPA\s*:?\s*([^\s@()]+@[a-z0-9.]+[a-z0-9])\s*(?:\(([^)]{2,60})\)|(.{2,60}?)(?=\s+on\s|\.\s|\.?$))?/i)
  if (vpa) return clean(vpa[2] || (/^on\s/i.test(vpa[3] || '') ? '' : vpa[3]) || '') || vpa[1]
  // "Info: UPI/P2M/522012345678/SHOP NAME/..."
  const info = sentence.match(/(?:^|[\s:])((?:UPI|IMPS|NEFT|RTGS|POS|ATM|ACH|NACH|BIL)[\/\-*:].{3,100}?)(?=\.\s|\.?$|\s+(?:of|on|If|Available|Avl|The|Please|Need)\b)/i)
  if (info) {
    const part = info[1].split(/[\/*:]|-(?=\d|\D{3})/).map(x => x.trim()).find(x => x.length > 2 && !/\d{4}|^(?:UPI|IMPS|NEFT|RTGS|POS|ATM|ACH|NACH|BIL|P2[AMP]|DR|CR)$/i.test(x) && /[a-z]{2}/i.test(x))
    if (part) return clean(part)
  }
  const start = '\\b' + (isCredit ? '(?:from|by)' : '(?:to|towards|at)') + '\\s+(?!your\\b|UPI\\b|(?:NEFT|IMPS|RTGS|cash|transfer)\\b|\\d)'
  // names can hold dots ("Pvt. Ltd."), so a full stop only ends the name when no "under / via / on" follows it
  const w = rest.match(new RegExp(start + '(.{1,80}?)' + STOP, 'i')) || rest.match(new RegExp(start + '(.{1,80}?)(?:\\.\\s|\\.?$)', 'i'))
  return w ? clean(w[1]) : ''
}
// Cash taken out at a machine or branch, or paid in, going by the sentence that reports it (not by later advice about ATM cards).
function isCash(before, matched, rest, credit) {
  const near = (matched + rest.split(/\.\s+(?=[A-Z])/)[0]).replace(/\bATM\s*(?:-|cum|PIN|card)\b/gi, ' ')
  if (/\b(?:UPI|VPA|IMPS|NEFT|RTGS|cheque)\b/i.test(near)) return false
  if (/\bcash\s+(?:deposit|withdraw|wdl)/i.test(before + near)) return true
  return credit ? /\bdeposited\b.{0,60}\bcash\b|\bcash\b.{0,40}\bdeposited\b|\b(?:CDM|by cash|in cash)\b/i.test(near) : /\bATM\b|\bwithdrawn\b/i.test(near)
}
const TAIL = /Need assistance|Dear (?:Customer|Sir)|If (?:you|this|not)\b|In case|Not you|Not done by|Warm regards|Regards|Call us/i

// Credit card spends, read only in dirham accounts: the card is what is used there day to day. Wordings from real ICICI and
// Axis alerts. The amount is tied to the words around it, because both emails also list the card's limits in rupees.
const CARDS = [
  /\bcredit card\s+\S+\s+has been used for a transaction of\s+(?<cur>[A-Z]{3}|Rs\.?|₹)\s*(?<amount>[\d,]+(?:\.\d+)?)\s+on\s+(?<date>.{6,14}?)\s+at\s+[\d:]+\s*\.?\s*Info\s*:\s*(?<who>.{1,80}?)\s*(?:\.?\s+(?:The\s+)?Available\b|\.\s|\.?$)/i,
  /\bcredit card transaction\b.{0,60}?\btransaction amount\s*:?\s*(?<cur>[A-Z]{3}|Rs\.?|₹)\s*(?<amount>[\d,]+(?:\.\d+)?)\s+merchant name\s*:?\s*(?<who>.{1,80}?)\s+(?:axis bank )?credit card no\b.{0,40}?\bdate\s*&\s*time\s*:?\s*(?<date>[\d\/-]{6,10})/i,
]
function cardSpend(t, ms) {
  for (const re of CARDS) {
    const m = t.match(re)
    if (!m || /\b(?:declined|failed|unsuccessful|reversed|refund(?:ed)?)\b/i.test(t.slice(Math.max(0, m.index - 150), m.index) + m[0])) continue
    const { cur, amount, who, date } = m.groups, code = /^(?:rs|₹|inr)/i.test(cur) ? 'INR' : cur.toUpperCase(), n = toAmount(amount)
    if (!(n > 0) || !/^(?:INR|AED)$/.test(code)) return null // another currency: listed as not added
    const x = { dir: 'out', amount: n, who: clean(who), date: findDate(date, ms), rrn: null }
    if (code === 'AED') x.cur = 'AED'
    return x
  }
  return null
}
// Paying the card's bill from the bank: those spends are already in, one by one. Alerts that say "credit card" are never
// read as bank payments, so only payments through a bill app or with a short name are left to catch here.
export const isCardBill = x => x.dir === 'out' && /\bcred(?:\.club|\s+club)?(?:@|$)|\b(?:credit ?card|card ?bill|cc ?(?:bill|payment))\b/i.test(x.who)

// Returns {dir, amount, who, date, rrn}, or null when this is not a completed bank account payment or credit.
// aed: the account is kept in dirhams, so dirham alerts are read too, and those come back with cur 'AED'.
export function parseAlert(text, ms, aed = false) {
  const t = text.replace(/\s+/g, ' ')
  const card = aed && cardSpend(t, ms)
  if (card) return card
  let best = null
  for (const [re, at, credit] of aed ? SHAPES_AED : SHAPES) {
    const m = t.match(re)
    if (!m || (best && best.m.index <= m.index)) continue
    if (NOT_DONE.test(t.slice(Math.max(0, m.index - 40), m.index).trimEnd()) || /\b(?:not|will|shall)\b/i.test(m[0])) continue
    best = { m, amount: m[at], credit: credit(m) }
  }
  if (!best) return null
  const { m, credit } = best
  const sentence = t.slice(m.index, m.index + m[0].length) + t.slice(m.index + m[0].length, m.index + 420).split(TAIL)[0]
  if (/credit card|\b(?:declined|failed|unsuccessful)\b/i.test(sentence)) return null
  // adverts also say money "is credited": a real alert names the account or card, and sets no conditions
  if (!new RegExp(ACC + (aed ? '|\\bcard\\b' : '|debit card'), 'i').test(t.slice(Math.max(0, m.index - 120), m.index) + sentence)) return null
  if (/\b(?:when|once|after) you\b|\beligible\b|\bT&C|\bterms and conditions|\boffer\b|\bloans?\b|\bup ?to\s+(?:Rs|INR|₹)/i.test(t.slice(Math.max(0, m.index - 60), m.index).trimEnd() + ' ' + sentence)) return null
  const amount = toAmount(best.amount)
  if (!(amount > 0)) return null
  const rest = sentence.slice(m[0].length)
  const r = sentence.match(/(?:RRN|UPI|UTR|Ref(?:erence)?|IMPS)[^\d]{0,30}(\d{12})\b/i) || sentence.match(/\/(\d{12})\//)
  const x = { dir: credit ? 'in' : 'out', amount, who: nameFrom(aed ? rest.split(/\.\s+(?:Your\s+)?(?:Avl|Available)\b/i)[0] : rest, credit, sentence), date: findDate(rest, ms), rrn: r ? r[1] : null }
  if (aed && IS_AED.test(m[0])) x.cur = 'AED'
  if (isCash(t.slice(Math.max(0, m.index - 60), m.index), m[0], rest, credit)) x.cash = true
  return x
}
const toAmount = s => Math.round(parseFloat(s.replace(/,/g, '')) * 100) / 100

// Is an email we could not read still worth learning? Offers, OTPs, card bills and upcoming payments are not.
// Only the words around an amount count: many banks mention OTPs, credit cards and offers in the footer of every alert.
const FOOTER = /\b(?:please )?(?:do not|don't|never) share\b|\b(?:always open|warm regards|regards|disclaimer|terms of use)\b/i
export function looksLikeAlert(text, aed = false) {
  const t = text.replace(/\s+/g, ' ')
  // a card spend in a wording or currency that cardSpend does not know
  if (aed && /\bcredit card\b/i.test(t) && /\b(?:transaction of|transaction amount\s*:?|spent|used for)\s*(?:[A-Z]{3}|Rs\.?|₹)\s*\d/i.test(t) && !/\b(?:declined|failed|unsuccessful|OTP is|offers?|cashback)\b/i.test(t.split(FOOTER)[0])) return true
  for (const m of t.matchAll(new RegExp(aed ? CUR_AED + AMOUNT : AMT, 'gi'))) {
    const end = m.index + m[0].length
    const near = t.slice(Math.max(0, m.index - 150), end) + t.slice(end, end + 150).split(TAIL)[0].split(FOOTER)[0]
    if (/\b(?:debited|credited|withdrawn|deducted|deposited|debit|credit)\b/i.test(near) &&
      !/\b(?:OTP|one[- ]time password|will be (?:debited|credited|deducted)|pre-?approved|offers?|cashback|statement|declined|failed|credit card|loans?|vouchers?)\b/i.test(near)) return true
  }
  return false
}

// ---- learned formats: the email's own words, with the changing parts left open ----
const lit = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[Xx*\\]*\d[\dXx*]*/g, '[\\dXx*]+').replace(/\s+/g, '\\s+')
const HOLE = { amount: '(?<amount>[\\d,]+(?:\\.\\d{1,2})?)', who: '(?<who>.{1,80}?)', date: '(?<date>.{5,30}?)', ref: '(?<ref>[A-Za-z0-9]{6,24})' }

// parts: exact pieces copied from text: {amount, phrase, who, date, ref}. phrase is the wording that says money moved, and
// always stays in the pattern so a balance or a limit is never taken for a payment. Null when a piece is not in the text.
export function buildFormat(text, parts) {
  const t = text.replace(/\s+/g, ' ')
  const am = t.match(new RegExp(CUR + '(' + lit0(parts.amount || '') + ')(?![\\d,]|\\.\\d)', 'i'))
  if (!parts.amount || !am) return null
  const at = am.index + am[0].length - am[1].length
  const near = (v, i = -1) => { for (let j = t.indexOf(v); j >= 0; j = t.indexOf(v, j + 1)) if (i < 0 || Math.abs(j - at) < Math.abs(i - at)) i = j; return i }
  const spots = [{ k: 'amount', i: at, n: am[1].length }]
  for (const k of ['who', 'date', 'ref']) {
    const v = (parts[k] || '').replace(/\s+/g, ' ').trim()
    if (!v) continue
    const i = near(v) // the copy nearest to the amount
    if (i < 0) return null
    if (Math.abs(i - at) > 400) continue
    spots.push({ k, i, n: v.length })
  }
  const phrase = (parts.phrase || '').replace(/\s+/g, ' ').trim(), ph = phrase.length > 4 ? near(phrase) : -1
  if (ph < 0 || Math.abs(ph - at) > 200) return null
  spots.sort((a, b) => a.i - b.i)
  for (let i = 1; i < spots.length; i++) if (spots[i].i < spots[i - 1].i + spots[i - 1].n) return null
  const first = spots[0], last = spots[spots.length - 1], end = Math.max(last.i + last.n, ph + phrase.length)
  let from = Math.max(0, Math.min(first.i - 12, ph)); while (from > 0 && t[from - 1] !== ' ') from--
  let to = Math.min(t.length, end + 12); while (to < t.length && t[to] !== ' ') to++
  let p = lit(t.slice(from, first.i)), pos = first.i
  for (const s of spots) { p += lit(t.slice(pos, s.i)) + HOLE[s.k]; pos = s.i + s.n }
  return p + (to > pos ? lit(t.slice(pos, to)) : '$')
}
const lit0 = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function readFormat(f, text, ms) {
  const m = text.replace(/\s+/g, ' ').match(new RegExp(f.pattern, 'i'))
  if (!m) return null
  const g = m.groups, amount = toAmount(g.amount)
  if (!(amount > 0)) return null
  const x = { dir: f.dir, amount, who: clean(g.who || ''), date: findDate(g.date || '', ms), rrn: /^\d{12}$/.test(g.ref || '') ? g.ref : null }
  if (isCash('', m[0], '', f.dir === 'in')) x.cash = true
  return x
}

// Swaps long numbers (accounts, references, phones) for made-up ones of the same length before an email is shown to the AI.
export function disguise(text, digit = () => Math.floor(Math.random() * 10)) {
  return text.replace(/\s+/g, ' ').replace(/https?:\/\/\S+/g, '[link]')
    .replace(new RegExp(`(${CUR}[\\d,]+(?:\\.\\d+)?)|\\d{4,}`, 'gi'), (all, money) => money || /^20[2-9]\d$/.test(all) ? all : all.replace(/\d/g, digit))
}

export function typeFor(x) {
  if (x.cash) return x.dir === 'in' ? 'cashin' : 'cashout'
  if (x.dir === 'in') return 'received'
  if (/zerodha/i.test(x.who)) return 'investment'
  return x.amount > 500 ? 'household' : 'personal'
}

// Rates: [{date, rate}] with rupees for one dirham, oldest first. The day's own rate, or the last one before it (weekends, holidays).
export function rateOn(rates, date) {
  const r = rates.filter(r => r.date <= date).pop() || rates[0]
  return r ? r.rate : null
}
// The same payment in dirhams. A rupee one is converted, and keeps what the bank said in memo.
export function toAed(x, rates) {
  if (x.cur === 'AED') return x
  return { ...x, cur: 'AED', amount: Math.max(0.01, Math.round(x.amount / rateOn(rates, x.date) * 100) / 100), memo: '₹' + x.amount.toLocaleString('en-IN') }
}

// Finds an entry that already records this payment (typed by hand, or from a statement). Each entry matches once.
// A converted amount rarely equals what someone typed, so 2% either way counts as the same.
export function findExisting(x, entries, used) {
  const near = x.memo ? x.amount * 0.02 : 0.005
  const side = e => (e.type === 'received' || e.type === 'cashin' ? 'in' : 'out')
  const free = entries.filter(e => !used.has(e.id) && e.src !== 'mail' && side(e) === x.dir && Math.abs(Number(e.amount) - x.amount) < near)
  return (x.rrn && free.find(e => (e.note || '').includes(x.rrn))) || free.find(e => e.date === x.date) ||
    // a statement can date a payment a day before or after the email does
    free.find(e => e.src === 'stmt' && Math.abs(Date.parse(e.date) - Date.parse(x.date)) <= 864e5) || null
}

// Days an imported statement covers in full. Its last day may be cut short, so that one is left out.
export function statementDays(entries) {
  const days = new Set(entries.filter(e => e.src === 'stmt').map(e => e.date))
  days.delete([...days].sort().pop())
  return days
}
