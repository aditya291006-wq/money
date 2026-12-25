// Run: node --test tests/*.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULTS, eveningDue, eveningNotice, india, isQuiet, okChoices, openBook, paymentNotices, pushHost, sundayDue, sundayNotice } from '../supabase/functions/bank-mail/notices.js'

const now = Date.parse('2026-12-26T15:14:00Z') // Saturday, 8:44 PM in India
const e = (id, type, amount, note, x = {}) => ({ id, type, amount, note, date: '2026-12-26', ts: '2026-12-26T15:10:00Z', src: 'mail', ok: false, cat: null, ...x })
const book = (entries, prefs = {}, x = {}) => openBook({ entries, prefs: { from: '2026-12-01T00:00:00Z', ...prefs }, categories: [{ id: 'c1', name: 'Food' }], currency: 'INR', ...x })
const say = (entries, prefs, choices = {}, x) => paymentNotices(entries.map(r => r.id), book(entries, prefs, x), { ...DEFAULTS, ...choices }, now)

test('one payment asks for its category', () => {
  assert.deepEqual(say([e('m-1', 'personal', 250, 'Swiggy')]), [{ title: '₹250 to Swiggy', body: 'Personal or Household? Tap to choose.', tag: 'pay-m-1', go: 'home', ask: 'm-1' }])
})
test('a remembered shop is not asked about again', () => {
  const [n] = say([e('m-1', 'personal', 480, 'Blinkit')], { rules: { 'out|blinkit': { t: 'household' } } })
  assert.equal(n.body, 'Counted as Household, like last time.'); assert.equal(n.ask, undefined)
  assert.equal(say([e('m-1', 'personal', 480, 'Blinkit')], { rules: { 'out|blinkit': { t: 'personal', cat: 'c1' } } })[0].body, 'Counted as Food, like last time.')
})
test('Zerodha is Investment', () => assert.equal(say([e('m-1', 'investment', 2000, 'Zerodha')])[0].body, 'Counted as Investment.'))
test('money received shows the balance, starting balance included', () => {
  const [n] = say([e('m-1', 'received', 5000, 'A Parent')], { start: 14300.5 })
  assert.equal(n.title, '₹5,000 received'); assert.equal(n.body, 'Balance in hand is now ₹19,300.5.')
})
test('several payments share one message', () => {
  const [n, ...rest] = say([e('a', 'personal', 100, 'Swiggy'), e('b', 'personal', 200, 'Rapido'), e('c', 'personal', 340, 'Metro')])
  assert.equal(n.title, '3 new payments, ₹640'); assert.match(n.body, /^\w+, \w+ and \w+\. Tap to sort them\.$/); assert.equal(rest.length, 0); assert.equal(n.ask, undefined)
})
test('hidden names and amounts stay hidden everywhere', () => {
  const rows = [e('a', 'personal', 9999, 'Swiggy'), e('b', 'received', 5000, 'A Parent')], c = { ...DEFAULTS, hide: true }, b = book(rows, { lim: { personal: 10000 } })
  const all = [...paymentNotices(['a', 'b'], b, c, now), eveningNotice(b, c, now), sundayNotice(b, c, now)]
  assert.equal(all.length, 5); assert.doesNotMatch(JSON.stringify(all.map(n => [n.title, n.body, n.ask])), /₹|\d|Swiggy|Parent/)
})
test('limits speak once, when the line is crossed', () => {
  const old = e('o', 'personal', 8900, 'x'), a = e('a', 'personal', 150, 'Swiggy'), c = { ...DEFAULTS, pay: false }, p = { lim: { personal: 10000 } }
  assert.deepEqual(paymentNotices(['a'], book([old, a], p), c, now).map(n => [n.title, n.body]), [['Close to your Personal limit', '₹9,050 of ₹10,000 spent this month.']])
  assert.equal(paymentNotices(['b'], book([old, a, e('b', 'personal', 50, 'y')], p), c, now).length, 0)
  assert.equal(paymentNotices(['b'], book([old, a, e('b', 'personal', 5000, 'y')], p), c, now)[0].title, 'Over your Personal limit')
})
test('old emails and switched-off kinds stay quiet', () => {
  assert.equal(say([e('a', 'personal', 100, 'x', { ts: '2026-12-24T10:00:00Z' })]).length, 0)
  assert.equal(say([e('a', 'personal', 100, 'x'), e('b', 'received', 1, 'y')], {}, { pay: false, in: false }).length, 0)
})
test('dirham account', () => assert.equal(say([e('a', 'personal', 25, 'Carrefour')], {}, {}, { currency: 'AED' })[0].title, 'AED 25 to Carrefour'))
test('evening and Sunday', () => {
  const rows = [e('a', 'personal', 250, 'Swiggy'), e('b', 'household', 480, 'Blinkit', { ok: true }), e('c', 'personal', 150, 'Rapido', { ok: true }), e('d', 'personal', 99, 'old', { date: '2026-12-20', ok: true })]
  assert.deepEqual(eveningNotice(book(rows), DEFAULTS, now), { title: 'You spent ₹880 today', body: '3 payments. 1 still needs Personal or Household.', tag: 'eve', go: 'home' })
  assert.equal(eveningNotice(book([]), DEFAULTS, now), null)
  assert.equal(sundayNotice(book(rows), DEFAULTS, Date.parse('2026-12-27T14:32:00Z')).body, 'You spent ₹880. Tap for the Sunday check-in.')
})
test('the clock is India’s', () => {
  const t = s => Date.parse(s)
  assert.equal(india(t('2026-12-26T18:30:00Z')).day, '2026-12-27')
  assert.equal(isQuiet(t('2026-12-26T17:29:00Z')), false); assert.equal(isQuiet(t('2026-12-26T17:30:00Z')), true); assert.equal(isQuiet(t('2026-12-27T02:29:00Z')), true); assert.equal(isQuiet(t('2026-12-27T02:30:00Z')), false)
  assert.equal(eveningDue(t('2026-12-26T15:30:00Z')), true); assert.equal(eveningDue(t('2026-12-26T15:29:00Z')), false)
  assert.equal(sundayDue(t('2026-12-27T14:30:00Z')), true); assert.equal(sundayDue(t('2026-12-26T14:30:00Z')), false)
})
test('only push services are called', () => {
  for (const u of ['https://fcm.googleapis.com/fcm/send/x', 'https://web.push.apple.com/Qabc', 'https://updates.push.services.mozilla.com/wpush/v2/x']) assert.ok(pushHost(u), u)
  for (const u of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://evilpush.apple.com.x/', 'https://notpush.apple.com/x', 'https://localhost/x', 'https://fcm.googleapis.com:8080/x', '']) assert.ok(!pushHost(u), u)
})
test('choices are only true or false', () => assert.deepEqual(okChoices({ pay: false, in: 'x', other: 1 }), { ...DEFAULTS, pay: false }))
