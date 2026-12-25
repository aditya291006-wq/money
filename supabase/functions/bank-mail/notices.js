// What a phone notification says, and when it is due. No network or database here, so all of it can be tested.
export const DEFAULTS = { pay: true, in: true, eve: false, lim: true, sun: true, hide: false, quiet: true }
export const okChoices = p => Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, typeof p?.[k] === 'boolean' ? p[k] : v]))

const IST = 5.5 * 36e5
// the clock in India: day (YYYY-MM-DD), hour, and weekday (0 is Sunday)
export function india(ms) {
  const d = new Date(ms + IST)
  return { day: d.toISOString().slice(0, 10), hour: d.getUTCHours(), dow: d.getUTCDay() }
}
export const isQuiet = ms => { const h = india(ms).hour; return h >= 23 || h < 8 }
export const eveningDue = ms => india(ms).hour === 21
export const sundayDue = ms => india(ms).dow === 0 && india(ms).hour === 20

const IN = { received: 1, cashin: 1 }, SPEND = { personal: 1, household: 1 }
const LABEL = { personal: 'Personal', household: 'Household', investment: 'Investment' }
const sum = rows => Math.round(rows.reduce((a, e) => a + Number(e.amount), 0) * 100) / 100
const clip = s => { const a = Array.from(String(s ?? '').trim()); return a.length > 40 ? a.slice(0, 39).join('') + '…' : a.join('') }

export function money(n, cur) {
  return new Intl.NumberFormat(cur === 'AED' ? 'en-AE' : 'en-IN', { style: 'currency', currency: cur === 'AED' ? 'AED' : 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n).replace(/\u00a0/g, ' ')
}

// the shop's name without the bank's reference numbers, the same as whoOf in index.html
function whoOf(e) {
  let n = String(e.note ?? '').trim()
  const m = n.match(/^UPI\/([^\/]*)/i)
  if (m && m[1].trim()) n = m[1]
  return n.replace(/\b\d{9,}\b/g, '').replace(/\/{2,}/g, '/').replace(/^[\s\/-]+|[\s\/-]+$/g, '').replace(/\s+/g, ' ')
}

// The app gives a remembered shop its category when it is next opened. Count it that way here too.
function withRules(e, rules) {
  const who = whoOf(e)
  if (e.src !== 'mail' || e.ok || !who || /^cash/.test(e.type)) return e
  const r = rules?.[(IN[e.type] ? 'in|' : 'out|') + who.toLowerCase()]
  return r && (LABEL[r.t] || IN[r.t]) ? { ...e, type: r.t, cat: r.cat ?? null, ok: true, remembered: true } : e
}

// book: { entries (not deleted), prefs, categories, currency }. Adds the helpers the messages below share.
export function openBook({ entries, prefs, categories, currency }) {
  const all = entries.map(e => withRules(e, prefs?.rules)), cur = currency
  const unsorted = e => e.src === 'mail' && !e.ok && SPEND[e.type] && !(Date.parse(e.ts) < Date.parse(prefs?.from ?? ''))
  return {
    all, cur, unsorted, lim: prefs?.lim ?? {},
    label: e => (categories ?? []).find(c => c.id === e.cat)?.name ?? LABEL[e.type],
    balance: Math.round(((Number(prefs?.start) || 0) + sum(all.filter(e => IN[e.type])) - sum(all.filter(e => !IN[e.type]))) * 100) / 100,
  }
}
const balanceText = b => 'Balance in hand is now ' + (b.balance < 0 ? '−' : '') + money(Math.abs(b.balance), b.cur) + '.'

// Messages for payments that just came in. ids: entries added since the last message to this phone.
export function paymentNotices(ids, book, choices, now) {
  const want = new Set(ids), out = [], m = n => money(n, book.cur)
  // an old email read late is not news
  const rows = book.all.filter(e => want.has(e.id) && Date.parse(e.ts) > now - 864e5).sort((a, b) => a.ts < b.ts ? 1 : -1)
  const paid = rows.filter(e => !IN[e.type]), got = rows.filter(e => IN[e.type])

  if (choices.pay && paid.length) {
    const ask = paid.filter(book.unsorted), tag = 'pay-' + paid[0].id, go = 'home'
    if (choices.hide) out.push({ title: paid.length > 1 ? paid.length + ' new payments' : 'New payment', body: ask.length ? 'Tap to see and sort.' : 'Tap to see.', tag, go })
    else if (paid.length === 1) {
      const e = paid[0], who = clip(whoOf(e)), cash = e.type === 'cashout'
      out.push({
        title: cash ? m(e.amount) + ' cash withdrawn' : m(e.amount) + (who ? ' to ' + who : ' paid'),
        body: cash ? balanceText(book) : ask.length ? 'Personal or Household? Tap to choose.' : `Counted as ${book.label(e)}${e.remembered ? ', like last time' : ''}.`,
        tag, go, ...(ask.length ? { ask: e.id } : {}),
      })
    } else {
      const names = [...new Set(paid.map(e => clip(whoOf(e))).filter(Boolean))], more = names.length - 3
      const list = more > 0 ? names.slice(0, 3).join(', ') + ' and ' + more + ' more' : names.join(', ').replace(/, ([^,]*)$/, ' and $1')
      out.push({ title: `${paid.length} new payments, ${m(sum(paid))}`, body: (list ? list + '. ' : '') + (ask.length ? 'Tap to sort them.' : 'All sorted.'), tag, go })
    }
  }
  if (choices.in && got.length) out.push(choices.hide ? { title: 'Money received', body: 'Tap to see.', tag: 'in-' + got[0].id, go: 'home' }
    : { title: m(sum(got)) + (got.every(e => e.type === 'cashin') ? ' cash deposited' : ' received'), body: balanceText(book), tag: 'in-' + got[0].id, go: 'home' })

  if (choices.lim) for (const t of ['personal', 'household']) {
    const limit = Number(book.lim[t]), month = india(now).day.slice(0, 7)
    if (!(limit > 0)) continue
    const used = book.all.filter(e => e.type === t && e.date.slice(0, 7) === month), after = sum(used), before = sum(used.filter(e => !want.has(e.id)))
    const step = [1, 0.9].find(x => after >= limit * x && before < limit * x) // only when this payment crosses the line
    if (!step) continue
    const over = after > limit
    out.push({
      title: choices.hide ? 'About your spending limit' : over ? `Over your ${LABEL[t]} limit` : step === 1 ? `${LABEL[t]} limit reached` : `Close to your ${LABEL[t]} limit`,
      body: choices.hide ? 'Tap to see.' : `${m(after)} of ${m(limit)} spent this month.`, tag: 'lim-' + t, go: 'insights',
    })
  }
  return out
}

export function eveningNotice(book, choices, now) {
  const day = india(now).day, rows = book.all.filter(e => SPEND[e.type] && e.date === day)
  if (!rows.length) return null
  if (choices.hide) return { title: 'Your day is ready', body: 'Tap to see what you spent.', tag: 'eve', go: 'home' }
  const n = rows.length, k = rows.filter(book.unsorted).length
  return { title: `You spent ${money(sum(rows), book.cur)} today`, body: `${n} payment${n > 1 ? 's' : ''}. ` + (k ? `${k} still need${k > 1 ? '' : 's'} Personal or Household.` : 'All sorted.'), tag: 'eve', go: 'home' }
}

export function sundayNotice(book, choices, now) {
  const first = india(now - 6 * 864e5).day, last = india(now).day
  const spent = sum(book.all.filter(e => SPEND[e.type] && e.date >= first && e.date <= last))
  return { title: 'Your week is ready', body: (choices.hide ? '' : `You spent ${money(spent, book.cur)}. `) + 'Tap for the Sunday check-in.', tag: 'sun', go: 'week' }
}

export const expiredNotice = () => ({ title: 'Bank emails have stopped', body: 'Google asks you to connect again every 7 days. Tap to do it.', tag: 'mail', go: 'mail' })

// Only real push services, so the server can't be made to call any other address.
export function pushHost(endpoint) {
  try {
    const u = new URL(endpoint)
    return u.protocol === 'https:' && !u.port && !u.username && /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/.test(u.hostname)
  } catch { return false }
}
