// Turns one bank alert email into a transaction. Pure functions, shared by the edge function and the tests.

// Only RBI-regulated banks can hold a .bank.in address, so all of those are trusted. The rest are banks' older addresses.
const BANKS = {
  'kotak.com': 'Kotak', 'hdfcbank.net': 'HDFC Bank', 'hdfcbank.com': 'HDFC Bank', 'icicibank.com': 'ICICI Bank', 'axisbank.com': 'Axis Bank',
  'sbi.co.in': 'SBI', 'yesbank.in': 'Yes Bank', 'idfcfirstbank.com': 'IDFC First', 'indusind.com': 'IndusInd Bank', 'federalbank.co.in': 'Federal Bank',
  'pnb.co.in': 'PNB', 'bankofbaroda.com': 'Bank of Baroda', 'bankofbaroda.co.in': 'Bank of Baroda', 'canarabank.com': 'Canara Bank',
  'unionbankofindia.com': 'Union Bank', 'unionbankofindia.bank': 'Union Bank', 'unionbankofindia.co.in': 'Union Bank', 'mahabank.co.in': 'Bank of Maharashtra', 'saraswatbank.co.in': 'Saraswat Bank', 'nkgsb-bank.com': 'NKGSB Bank', 'idbi.co.in': 'IDBI Bank', 'aubank.in': 'AU Bank',
  'rblbank.com': 'RBL Bank', 'bandhanbank.com': 'Bandhan Bank', 'bankofindia.co.in': 'Bank of India', 'indianbank.co.in': 'Indian Bank',
  'dbs.com': 'DBS', 'sc.com': 'Standard Chartered', 'hsbc.co.in': 'HSBC',
}
// Banks in the Emirates, looked for only in accounts kept in dirhams
const UAE = {
  'emiratesnbd.com': 'Emirates NBD', 'emiratesislamic.ae': 'Emirates Islamic', 'adcb.com': 'ADCB', 'bankfab.com': 'FAB', 'mashreq.com': 'Mashreq', 'mashreqbank.com': 'Mashreq',
  'dib.ae': 'Dubai Islamic Bank', 'adib.ae': 'ADIB', 'adib.com': 'ADIB', 'rakbank.ae': 'RAKBANK', 'cbd.ae': 'CBD', 'hsbc.ae': 'HSBC',
}
const BANK_IN = ['kotak', 'hdfcbank', 'icici', 'axis', 'sbi', 'yes', 'idfcfirst', 'indusind', 'federal', 'pnb', 'bankofbaroda', 'canarabank', 'unionbankofindia', 'idbi', 'au', 'rbl', 'bandhan', 'bankofindia', 'indianbank', 'bankofmaharashtra', 'saraswat', 'nkgsb']
// Gmail search for likely alerts. parseAlert and fromBank make the real decision.
const FROM = `from:(bank.in OR ${BANK_IN.map(b => b + '.bank.in').join(' OR ')} OR ${Object.keys(BANKS).join(' OR ')})`
export const QUERY = FROM + ' {debited credited withdrawn deducted deposited "has a debit" "has a credit" "has credit" "debit card" "UPI payment" "UPI credit" "online payment" "fund transfer" "NEFT payment" "IMPS payment" "RTGS payment" "using iMobile" "successfully added" "you have transferred" "amount received" "is accepted" "initiated a RTGS" "credit transaction" "debit transaction" "UPI Ref" "NKGSB Bank"}'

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
  if (domain === 'bankofmaharashtra.bank.in') return 'Bank of Maharashtra'
  const n = domain.split('.')[0]
  const old = Object.keys(BANKS).find(d => d.startsWith(n))
  return old ? BANKS[old] : n.length <= 4 ? n.toUpperCase() : n[0].toUpperCase() + n.slice(1)
}

function findDate(text, ms) {
  const mail = istDate(ms), sep = '[-\\/. ,]*', mon = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*'
  let y, mo, d, m
  if ((m = text.match(/\b(20\d{2})[-:](\d{2})[-:](\d{2})\b/))) [, y, mo, d] = m
  else if ((m = text.match(new RegExp('\\b(\\d{1,2})' + sep + mon + sep + '(\\d{4}|\\d{2})\\b', 'i')))) { d = m[1]; mo = MON[m[2].toLowerCase()]; y = m[3] }
  else if ((m = text.match(new RegExp('\\b' + mon + sep + '(\\d{1,2})' + sep + '(\\d{4})\\b', 'i')))) { mo = MON[m[1].toLowerCase()]; d = m[2]; y = m[3] }
  else if ((m = text.match(/\b(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4}|\d{2})\b/))) [, d, mo, y] = m
  else return mail
  const k = `${+y < 100 ? 2000 + +y : +y}-${pad(+mo)}-${pad(+d)}`, t = Date.parse(k + 'T00:00:00Z')
  // a date far from when the email arrived was misread, so use the arrival date
  return isNaN(t) || Math.abs(t - Date.parse(mail + 'T00:00:00Z')) > 5 * 864e5 ? mail : k
}

const clean = s => s.replace(/\b[x*]*\d{9,}\b(?!@)/gi, ' ').replace(/\s+/g, ' ').replace(/^[\s.,:;-]+|[\s.,:;-]+$/g, '').slice(0, 80)
const STOP = '\\s+(?:(?:under|via|through|using|on\\s+(?:\\d+|[a-z]{3}\\s+\\d+)|at\\s+\\d+|UPI\\s+(?:Ref|transaction)|with\\s+(?:UPI|UMRN|Ref)|Ref|Info|Available|Avl)\\b|\\()'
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
  [new RegExp('\\b(?:purchase|payment|transaction|withdrawal) of\\s+' + AMT + '.{0,60}?\\scard\\b', 'i'), 1, () => false],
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
  if (/\bATM[- ]?WDL\b/i.test(matched)) return true
  if (/\b(?:UPI|VPA|IMPS|NEFT|RTGS|cheque)\b/i.test(near)) return false
  if (/\bcash\s+(?:deposit|withdraw|wdl)/i.test(before + near)) return true
  return credit ? /\bdeposited\b.{0,60}\bcash\b|\bcash\b.{0,40}\bdeposited\b|\b(?:CDM|by cash|in cash)\b/i.test(near) : /\bATM\b|\bwithdrawn\b/i.test(near)
}
const TAIL = /This message was sent|Need assistance|Dear (?:Customer|Sir)|If (?:you|this|not)\b|In case|Not you|Not done by|Warm regards|Regards|Call us/i

// Credit card spends, read only in dirham accounts: the card is what is used there day to day. Wordings from real ICICI and
// Axis alerts. The amount is tied to the words around it, because both emails also list the card's limits in rupees.
const CARDS = [
  /\bcredit card\s+\S+\s+has been used for a transaction of\s+(?<cur>[A-Z]{3}|Rs\.?|₹)\s*(?<amount>[\d,]+(?:\.\d+)?)\s+on\s+(?<date>.{6,14}?)\s+at\s+[\d:]+\s*\.?\s*Info\s*:\s*(?<who>.{1,80}?)\s*(?:\.?\s+(?:The\s+)?Available\b|\.\s|\.?$)/i,
  /\bcredit card transaction\b.{0,60}?\btransaction amount\s*:?\s*(?<cur>[A-Z]{3}|Rs\.?|₹)\s*(?<amount>[\d,]+(?:\.\d+)?)\s+merchant name\s*:?\s*(?<who>.{1,80}?)\s+(?:axis bank )?credit card no\b.{0,40}?\bdate\s*&\s*time\s*:?\s*(?<date>[\d\/-]{6,10})/i,
]
// Money put back on the card, so the spend it undoes does not lower the balance for good. From published Axis and ICICI emails.
const REFUNDS = [
  /\btransaction amount\s*:?\s*(?<cur>[A-Z]{3}|Rs\.?|₹)\s*(?<amount>[\d,]+(?:\.\d+)?)\s+merchant name\s*:?\s*(?<who>.{1,80}?)\s+(?:axis bank )?credit card no\b.{0,40}?\bdate\s*&\s*time\s*:?\s*(?<date>[\d\/-]{6,10}).{0,60}?\btransaction status\s*:?\s*reversed\b/i,
  /\bmerchant credit refund on your ICICI Bank Credit Card \S+ for\s+(?<cur>[A-Z]{3}|Rs\.?|₹)\s*(?<amount>[\d,]+(?:\.\d+)?) on (?<date>.{6,20}?) from (?<who>.{1,80}?)(?:\.\s|\.?$)/i,
  /\breversal of\s+(?<cur>[A-Z]{3}|Rs\.?|₹)\s*(?<amount>[\d,]+(?:\.\d+)?) has been done on your ICICI Bank (?<who>Credit Card) \S+ on (?<date>.{6,20}?)(?:\.\s|\.?$)/i,
]
function cardSpend(t, ms) {
  for (const re of REFUNDS) {
    const m = t.match(re)
    if (!m) continue
    const { cur, amount, who, date } = m.groups, code = /^(?:rs|₹|inr)/i.test(cur) ? 'INR' : cur.toUpperCase(), n = toAmount(amount)
    if (!(n > 0) || !/^(?:INR|AED)$/.test(code)) return null
    return { dir: 'in', amount: n, who: 'Refund: ' + clean(who), date: findDate(date, ms), rrn: null, ...(code === 'AED' && { cur: 'AED' }) }
  }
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

// ---- wordings of particular banks ----
// REAL: worded as in real alerts, seen here (Kotak UPI) or published with the private parts changed. GUESS: the bank's SMS
// wording, for banks whose alert emails could not be found. From 1 January 2027 the RBI wants an email for every payment, and
// banks usually send the same words both ways. Each pattern names its parts: amount, who or info (a "UPI/P2M/ref/NAME" line),
// ref, and way (debited or credited) where one pattern reads both.
const RS = '(?:(?:Rs\\.?|INR\\.?|₹)\\s*)+(?<amount>[\\d,]*\\.?\\d+)(?:/-)?'
const WHO = '(?<who>.{1,80}?)', WAY = '(?<way>debited|credited)', REF = '(?<ref>[A-Za-z0-9]+)', ON = 'on\\s+(?:date\\s+)?.{5,30}?'
const INFO = '(?<info>\\S.{0,120}?)(?=\\s*\\.?\\s*(?:Clr bal|Not you\\b)|\\s*\\.?\\s+(?:If|Feel free|Always|To check|Call|Need|The|Available|Avl|A/c Bal|We advise|In case|NEVER|For|Warm|Regards|New balance)\\b|\\s*(?<!\\b(?:Mr|Ms|Mrs|Dr))\\.(?:The\\b|\\s|$)|\\s*$)'
const BANK_WORDS = [
  // ICICI, REAL
  ['out', `made an? UPI payment of ${RS} using the iMobile app to ${WHO}\\.?\\s+The payment was initiated from your ICICI bank account \\S+ through transaction ID ${REF}(?: on .{8,20})?`],
  ['out', `made an online (?:(?:IMPS|NEFT|RTGS|ICICI fund transfer) )?payment of ${RS} towards ${WHO} (?:${ON} )?from your (?:ICICI Bank )?(?:Savings |Current )?Account \\S+(?:\\s+${ON})?\\.\\s+The Transaction ID is ${REF}`],
  ['out', `made a payment of ${RS} using iMobile towards ${WHO} from your Account \\S+`],
  ['', `\\bAccount \\S+ has been ${WAY} with ${RS} ${ON}\\.\\s*(?:The Available Balance is \\S+ [\\d,.]+\\s+)?Info\\s*:\\s*${INFO}`],
  ['out', `(?:purchase|withdrawal) of ${RS} has been made .{0,40}?using your Debit Card linked to .{0,30}?Account \\S+ ${ON}\\.\\s*Info\\s*:\\s*${INFO}`],
  // Kotak and Kotak 811, REAL
  ['out', `${RS} has been debited from your Account No\\.? \\S+ ${ON} through Kotak Mahindra Payment Gateway vide Ref No\\.? ${REF} against merchant ${WHO}(?:\\.\\s|\\.?$)`],
  ['in', `received a UPI Credit in your Kotak A/c.{0,80}?Date\\s*:.{5,20}?Amount\\s*:\\s*${RS} Sender\\s*:\\s*${WHO} UPI Reference Number(?: \\(RRN\\))?\\s*:\\s*${REF}`],
  ['out', `made a UPI payment of ${RS} towards ${WHO} through the Kotak\\s?811 App\\..{0,100}?UPI Reference Number\\s*:\\s*${REF}`],
  ['', `\\baccount \\S+ is ${WAY} (?:by|for|with) ${RS} ${ON} (?:for|towards) IMPS\\b.{0,80}?(?:Sender|Beneficiary) Name\\s*:\\s*${WHO} (?:Sender Mobile|Beneficiary (?:Account|A/c|IFSC|Mobile)|IMPS Reference).{0,120}?IMPS Reference No\\.?\\s*:\\s*${REF}`],
  ['in', `${RS} has been credited to your Kotak Bank a/c \\S+ ${ON} via (?:NEFT|RTGS|IMPS) transaction from ${WHO}\\.\\s+Your Unique\\b`],
  ['in', `${RS} is credited to your Kotak Bank Account \\S+ for (?<who>reversal of UPI) transaction`],
  ['in', `amount of ${RS} has been credited to your Kotak Bank Account \\S+ against your recent (?<who>Debit Card) transaction(?: with RRN ${REF})?`],
  ['out', `\\baccount \\S+ has been debited towards NACH/ECS transaction.{0,40}?Beneficiary\\s*:\\s*${WHO} UMRN Number\\s*:\\s*\\S+ Amount\\s*:\\s*${RS}(?: Transaction date\\s*:\\s*\\S+)?`],
  ['out', `Your transaction of ${RS} (?:on|at) ${WHO} using Kotak Bank Debit Card \\S+ ${ON} from your account \\S+ has been processed\\.(?: The transaction reference No\\.? is ${REF})?`],
  // HDFC, REAL
  ['out', `${RS} has been debited from your account ending \\S+ ${ON} and credited to the (?<who>account ending) \\S+ via IMPS`],
  ['in', `Amount received\\s*:\\s*${RS} Account\\s*:\\s*\\S+ Date\\s*:\\s*\\S+ Reference Details\\s*:\\s*NEFT Cr-[A-Z0-9]+-${WHO}-`],
  ['in', `${RS} has been successfully added to your account ending \\S+ from (?:FT\\s*-\\s*)?${WHO} on \\d\\S+`],
  ['out', `${RS} has been deducted from your .{0,40}?\\S*\\d for a transfer to payee ${WHO} via (?:NEFT|IMPS|RTGS|HDFC)\\b`],
  ['out', `initiated an? (?:RTGS|NEFT|IMPS) transaction of ${RS} from your HDFC Bank A/c \\S+ for a transfer to payee ${WHO} using HDFC\\b`],
  ['out', `You have transferred ${RS} to your (?<who>PPF|SSY|PPF/Sukanya Samriddhi Yojana|Sukanya Samriddhi Yojana) Account.{0,40}? from your A/c No\\.? \\S+ through Online Banking on \\S+`],
  // Axis, REAL. The credit table was published too; the "by" sentence carries transfers, SIPs and fees.
  ['', `Amount ${WAY}\\s*:\\s*${RS} Account Number\\s*:\\s*\\S+ Date & Time\\s*:.{8,30}? Transaction Info\\s*:\\s*${INFO}`],
  ['', `A/c no\\.? \\S+ has been ${WAY} with ${RS} on \\S+(?: at)? [\\d:]+(?: IST)? (?:by|at|from) ${INFO}`],
  ['', `${RS} has been ${WAY} (?:from|to) your A/c no\\.? \\S+ on \\S+(?: at)? [\\d:]+(?: IST)?\\.? (?:by|at|from|Info-|Reference no\\. -) ${INFO}`],
  // SBI, REAL
  ['', `Your A/C \\S+ ${WAY} ${RS} on \\S+ ?-\\s*(?:Transferred to|(?:Deposit by )?transfer from|Deposit by transfer from)?\\s*${WHO}\\.? Avl Bal`],
  ['out', `Terminal Owner Name ${WHO} Terminal Id \\S+ Date & Time .{8,24}? Transaction Number ${REF} Amount \\(INR\\) (?<amount>[\\d,]*\\.?\\d+) Last 4 Digit of Card \\S+ Transaction Type (?:PURCHASE|(?:ATM |CASH )*WITHDRAWAL)\\b`],
  ['in', `account has been credited for NEFT received.{0,60}?A/c\\s*:\\s*\\S+ Amount\\s*:\\s*${RS}\\.? UTR No\\.?\\s*:\\s*\\S+ Date\\s*:\\s*\\S+ Sent by\\s*:\\s*${WHO} Sender Bank`],
  // Bank of Maharashtra, REAL
  ['out', `Your A/c No\\.? .{4,20}? debited by ${RS} on \\S+ with UPI RRN\\s*:\\s*${REF}`],
  ['in', `Your A/c No\\.? .{4,20}? has been credited by ${RS} on \\S+ \\S+ (?:NEFT|RTGS|IMPS) \\S+ (?:[A-Z0-9]*\\d[A-Z0-9]*-)?${WHO}\\.? A/c Bal`],
  // Bank of Baroda, REAL: only bob World transfers are emailed so far
  ['out', `${RS} debited from A/c no\\.? \\S+ on \\S+ via (?<who>bob World) and transferred to .{0,60}?A/c no\\.? \\S+ with transaction Id ${REF}`],
  ['out', `NEFT of ${RS} to ${WHO} is accepted via bob World on \\S+ with UTR no\\.? ${REF}`],
  // Mumbai co-operative banks, REAL: Saraswat and NKGSB
  ['', `summary of (?<way>Debit|Credit) Transaction\\s*:\\s*Date, Time\\s*:.{8,24}? (?:Debit|Credit) Account No\\s*:\\s*\\S+ Amount\\s*:\\s*${RS} Particulars\\s*:\\s*-?\\s*${INFO}`],
  ['', `\\b(?<way>Sent|Received) ${RS} (?:from|in) NKGSB Bank A/C \\S+ on \\S+ ${INFO}`],
  ['', `NKGSB a/c \\S+ is ${WAY} ${RS} on \\S+ ${INFO}`],
  // Yes Bank, IndusInd and IDFC First, REAL (published)
  ['', `An amount of ${RS} has been ${WAY} to your A/C\\.? No\\.? \\S+ on \\S+ [\\d:]+ on account of ${INFO}`],
  ['', `IndusInd (?:Bank )?Account (?:No\\.? )?\\S+ has been ${WAY} for ${RS} towards ${INFO}`],
  ['', `Your A/C \\S+ has been ${WAY} (?:with|by) ${RS} ${ON} vide \\S+ payment reference ${REF} (?:received from|paid to) ${WHO}\\.? New bal`],
  // GUESS: SMS wordings of Bank of India, Bank of Baroda, SBI, Kotak and ICICI
  ['out', `${RS} debited (?:from )?(?:your )?A/c\\s?\\S+ and credited to ${WHO} via UPI Ref(?:erence)?\\s?(?:No)?\\.?\\s*:?\\s*${REF}(?: on \\S+)?`],
  ['in', `${RS} credited to (?:your )?A/?c\\s?\\S+ on \\S+ by UPI ref\\s?(?:No)?\\.?\\s*:?\\s*${REF}`],
  ['out', `${RS} Dr\\.? from A/C \\S+ and Cr\\.? to ${WHO}\\.? Ref\\s*:\\s*${REF}(?:\\. AvlBal\\S+)?`],
  ['in', `${RS} Cr\\.? to A/C \\S+ from ${WHO}\\.? Ref\\s*:\\s*${REF}(?:\\. AvlBal\\S+)?`],
  ['out', `A/C \\S+ debited by (?:Rs\\.?\\s*)?(?<amount>[\\d,]*\\.?\\d+) on date \\S+ trf to ${WHO} Ref\\s?no\\.? ${REF}`],
  ['', `\\b(?<way>Sent|Received) ${RS} (?:from|in your) Kotak Bank A/?C \\S+ (?:to|from) ${WHO} on \\S+?\\.\\s?UPI Ref\\s*:?\\s*${REF}`],
  ['out', `ICICI Bank Acct \\S+ debited for ${RS} on \\S+; ${WHO} credited\\. UPI\\s*:\\s*${REF}`],
].map(([dir, re]) => [dir, new RegExp(re, 'i')])

// The other party in a bank's own narration: "UPI/P2M/635500000001/SHOP NAME/HDFC", "NEFT:REF/From:NAME", "ACH-DR-NAME-REF".
const RAIL = /^(?:UPI|IMPS|NEFT|RTGS|POS|PUR|WDL|VPS|IPS|ATM|ACH|E?NACH|ECS|BIL|MMT|NBSM|INF|INFT|P2[AMPV]|DR|CR|DEBIT|CREDIT|FROM|TO|N|NA)$/i
function narrated(info) {
  if (/\bInt\.? ?Pd\b/i.test(info)) return 'Interest'
  if (/^BIL\b/i.test(info) && !/[a-z]{3}/i.test(info.slice(3))) return 'Bill payment'
  const parts = info.split(/[\/*:]|-(?=\d|\D{3})/).map(p => p.trim()).filter(p => p.length > 1 && !RAIL.test(p) && /[a-z]{2}/i.test(p))
  const name = parts.find(p => !p.includes('@') && !/\d{4}/.test(p))
  return clean(name || '') || (info.match(/[^\s\/@:]+@[a-z][a-z0-9.]*[a-z0-9]/i) || [''])[0]
}
// Money another person's account received, or the second email about one transfer. The debit has its own alert.
const SECOND_MAIL = /\bcredited to (?:the |your )?beneficiary\b|\bbeneficiary .{1,60}? has received\b/i

// Alerts that name no one, only what happened
const LABEL = { 'account ending': 'Account transfer', 'reversal of upi': 'UPI reversal', 'debit card': 'Debit card refund' }
function bankWords(t, ms) {
  for (const [dir, re] of BANK_WORDS) {
    const m = t.match(re)
    if (!m) continue
    const { amount, who = '', info = '', ref = '', way = '' } = m.groups, all = m[0].replace(who || '\0', ' ')
    if (/credit card/i.test(all) || NOT_DONE.test(t.slice(Math.max(0, m.index - 40), m.index).trimEnd()) || /\b(?:declined|failed|unsuccessful)\b/i.test(all)) continue
    const n = toAmount(amount)
    if (!(n > 0)) continue
    const rrn = /^\d{12}$/.test(ref) ? ref : (/UPI|IMPS|P2[AM]/i.test(info) && info.match(/(?<!\d)\d{12}(?!\d)/) || [null])[0]
    const x = { dir: dir || (/^(?:credit|receiv)/i.test(way) ? 'in' : 'out'), amount: n, who: info ? narrated(info) : clean(LABEL[who.toLowerCase()] ?? who.replace(/^VPA\s+/i, '')), date: findDate(all.slice(all.indexOf(amount) + amount.length) + ' ' + all.slice(0, all.indexOf(amount)), ms), rrn }
    if (isCash('', all, '', x.dir === 'in')) x.cash = true
    return x
  }
  return null
}

// Returns {dir, amount, who, date, rrn}, or null when this is not a completed bank account payment or credit.
// aed: the account is kept in dirhams, so dirham alerts are read too, and those come back with cur 'AED'.
export function parseAlert(text, ms, aed = false) {
  const t = text.replace(/\s+/g, ' ')
  const card = aed && cardSpend(t, ms)
  if (card) return card
  const known = bankWords(t, ms)
  if (known) return known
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
  if (/credit card|\b(?:declined|failed|unsuccessful)\b/i.test(sentence) || SECOND_MAIL.test(sentence)) return null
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
// Kotak's reminder to update an email address talks about alerts but holds no payment
export const isNotice = subject => /^\s*update your (?:email|e-mail|mobile|contact|kyc|pan)\b/i.test(subject)
const FOOTER = /\b(?:please )?(?:do not|don't|never) share\b|\b(?:always open|warm regards|regards|disclaimer|terms of use)\b/i
export function looksLikeAlert(text, aed = false) {
  const t = text.replace(/\s+/g, ' ')
  // a card spend in a wording or currency that cardSpend does not know
  if (aed && /\bcredit card\b/i.test(t) && /\b(?:transaction of|transaction amount\s*:?|spent|used for)\s*(?:[A-Z]{3}|Rs\.?|₹)\s*\d/i.test(t) && !/\b(?:declined|failed|unsuccessful|OTP is|offers?|cashback)\b/i.test(t.split(FOOTER)[0])) return true
  for (const m of t.matchAll(new RegExp(aed ? CUR_AED + AMOUNT : AMT, 'gi'))) {
    const end = m.index + m[0].length
    const near = t.slice(Math.max(0, m.index - 150), end) + t.slice(end, end + 150).split(TAIL)[0].split(FOOTER)[0]
    if (/\b(?:debited|credited|withdrawn|deducted|deposited|debit|credit)\b|\bmade an? [\w ]{0,25}payment of\b/i.test(near) &&
      !/\b(?:OTP|one[- ]time password|will be (?:debited|credited|deducted)|pre-?approved|offers?|cashback|statement|declined|failed|credit card|loans?|vouchers?)\b/i.test(near)) return true
  }
  return false
}

// ---- learned formats: the email's own words, with the changing parts left open ----
const HIDDEN = 'qzjvw'
const HID = new RegExp(`[${HIDDEN}]{6}(?:[\\s.,'&-]+[${HIDDEN}]{6})*`, 'gi')
const lit = s => s.split(HID).map(lit1).join('.{1,60}?')
const lit1 = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[Xx*\\]*\d[\dXx*]*/g, '[\\dXx*]+').replace(/\s+/g, '\\s+')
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
  if (ph < 0 || Math.abs(ph - at) > 200 || !/[a-z]{4}/i.test(phrase.replace(HID, ''))) return null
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

// Wording kept so an unknown format can be added later, with nothing about the person in it. Only common banking words from
// this list are kept. Every other word (names, shops, places) becomes Xxxx, every digit 9, and addresses and links go.
const PLAIN = new Set(('c see jan feb mar apr may jun jul aug sep oct nov dec moved sum favour gone left added favouring against hereby dt acc ending transacted a abhyudaya about above ac account accounts acct across added address advise after against alert alerts all already also always am amount amt an and any app application approved are as assistance at atm au auto autopay avail available avbl avl axis bal balance bandhan bank banking baroda base been being below beneficiary bill biller block bob boi bom branch business but by call can canara cannot card cash cdm central centre channel charge charged charges cheque chq clear cleared clearing click clr code collect complete completed confirm contact continue cosmos cr credit credited credits current customer cut date dated day days dear debit debited debits deducted deposit deposited description desk details did digital direct disclaimer dispute do does done down dr due during ecs effected email emails emi ended ending enquiry executed failed federal fee feel first fixed following for fraud free from fund funds gateway generated getting greetings had has have hdfc hello help helpline here hi hours however hrs icici id idbi idfc if ifsc immediately imobile imps in india indian indusind info inform information initiated inr instantly instruction interest internet into is issue ist it its ka kindly kotak last ledger limit limited linked ltd machine made mahabank maharashtra mail maintained mandate manner may merchant message mobile mobilebanking mode money mr mrs ms my nach name narration national near neft net netbanking never new nkgsb no not note notification now number of on one online only or order otp our out over paid particulars party password pay payee payer paying payment payments per phone pin please pm pnb pos post posted procedure processed punjab purchase query rbl re reach receipt received recent record recurring ref reference refund refunded regarding regards registered remark remarks remitted remitter reply report request requested reversal reversed rrn rs rtgs rupees salary saraswat saving savings sbi secure security self send sender sent service services settled share shared si sincerely sms spent standing state statement status subject success successful successfully such summary support svc system team terminal thank thanks that the their then there these this through thru till time tjsb to toll towards transaction transactions transfer transferred trf trxn txn type umrn unauthorised unauthorized under union unique up upi upto us use used user using utr value via view visit vpa was we website welcome were whatsapp while will wish with withdrawal withdrawn withdrew within world would yes yono you your yours').split(' '))
const keep = w => PLAIN.has(w.toLowerCase())
export function maskWording(text) {
  const t = text.replace(/\s+/g, ' ')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '[link]').replace(/[^\s@:(<]+@[^\s)>,]+/g, 'xxx@xxx').replace(/\p{Nd}/gu, '9')
    .replace(/[\p{L}\p{M}]+/gu, w => keep(w) || w === 'xxx' || w === 'link' ? w : /^[Xx]+$/.test(w) ? 'X' : 'Xxxx')
  const m = t.match(/(?:Rs\.?|INR\.?|AED|Dhs?\.?|₹)\s*9/i), i = m ? m.index : 0
  return t.slice(Math.max(0, i - 400), i + 800).trim()
}

export function readFormat(f, text, ms) {
  const m = text.replace(/\s+/g, ' ').match(new RegExp(f.pattern, 'i'))
  if (!m) return null
  const g = m.groups, amount = toAmount(g.amount)
  if (!(amount > 0)) return null
  const x = { dir: f.dir, amount, who: clean(g.who || ''), date: findDate(g.date || '', ms), rrn: /^\d{12}$/.test(g.ref || '') ? g.ref : null }
  if (isCash('', m[0], '', f.dir === 'in')) x.cash = true
  return x
}

// What the AI is shown: common banking words stay, every other word (names, shops, places, addresses) becomes made-up letters
// from HIDDEN, and every digit, amounts too, is swapped. The pattern built from this is then tried on the real email.
export function disguise(text, pick = n => Math.floor(Math.random() * n)) {
  const word = () => { let w = ''; while (w.length < 6) w += HIDDEN[pick(HIDDEN.length)]; return w }
  return text.replace(/\s+/g, ' ').replace(/(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/[^\s@:(<]+@[^\s)>,]+/g, word)
    .replace(/\p{Nd}+/gu, n => n.replace(/\p{Nd}/gu, (d, i) => i ? pick(10) : 1 + pick(9)))
    .replace(/[\p{L}\p{M}]+/gu, w => keep(w) || new RegExp(`^[${HIDDEN}]{6}$`).test(w) ? w : /^[Xx]+$/.test(w) ? 'XX' : w === w.toUpperCase() ? word().toUpperCase() : word())
}

// A payment is never Household by its size: it starts as Personal, and the app asks the person (Yash's choice, 2026-12-23).
export function typeFor(x) {
  if (x.cash) return x.dir === 'in' ? 'cashin' : 'cashout'
  if (x.dir === 'in') return 'received'
  if (/zerodha/i.test(x.who)) return 'investment'
  return 'personal'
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
