// Run: node --test tests/*.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { bodyText, findExisting, fromBank, parseAlert, typeFor } from '../supabase/functions/bank-mail/parse.js'

const at = Date.parse('2026-12-21T14:35:00Z') // 8:05 PM IST
const UPI = 'Dear Customer, Rs.29.00 has been successfully debited from your Kotak Bank Account ending XXXX on 21-12-26 to Example Services India Pvt Ltd under UPI Reference Number (RRN) 635500000001. Need assistance? Phone Banking: Call us'
const enc = s => Buffer.from(s).toString('base64url')

test('UPI debit, as in the real alert', () => {
  assert.deepEqual(parseAlert(UPI, at), { dir: 'out', amount: 29, who: 'Example Services India Pvt Ltd', date: '2026-12-21', rrn: '635500000001' })
})
test('payee with dots and commas in the amount', () => {
  const x = parseAlert(UPI.replace('Rs.29.00', 'Rs.1,25,000.50').replace('Example Services India Pvt Ltd', 'M.K. Stores Pvt. Ltd.'), at)
  assert.equal(x.amount, 125000.5); assert.equal(x.who, 'M.K. Stores Pvt. Ltd')
})
test('UPI credit, as in the real alert', () => {
  const t = 'Dear Customer, Rs.200.00 has been successfully credited to your Kotak Bank Account ending XXXX on 15-12-26 from EXAMPLE MIDDLE SURNAME under UPI Reference Number (RRN) 634900000003. Need assistance? Phone Banking: Call us'
  assert.deepEqual(parseAlert(t, Date.parse('2026-12-15T09:00:00Z')), { dir: 'in', amount: 200, who: 'EXAMPLE MIDDLE SURNAME', date: '2026-12-15', rrn: '634900000003' })
})
test('other credit wordings (no real sample)', () => {
  const a = parseAlert('Rs.40,000.00 has been successfully credited to your Kotak Bank Account ending XXXX on 01-12-26 from A PARENT under UPI Reference Number (RRN) 633500000002.', Date.parse('2026-12-01T05:00:00Z'))
  assert.deepEqual(a, { dir: 'in', amount: 40000, who: 'A PARENT', date: '2026-12-01', rrn: '633500000002' })
  const b = parseAlert('Your account XXXX is credited with INR 500 on 21-Dec-2026 by EMPLOYER.', at)
  assert.equal(b.dir, 'in'); assert.equal(b.amount, 500); assert.equal(b.who, 'EMPLOYER')
})
test('payments that have not happened are not counted', () => {
  assert.equal(parseAlert('Rs.199 will be debited from your account on 25-12-26 for AutoPay.', at), null)
  assert.equal(parseAlert('Your payment of Rs.50.00 was declined and not debited.', at), null)
  assert.equal(parseAlert('Rs.900 has been credited to your Kotak Credit Card XXXX.', at), null)
})
test('a date after midnight and a silly date', () => {
  assert.equal(parseAlert(UPI, Date.parse('2026-12-21T18:40:00Z')).date, '2026-12-21')
  assert.equal(parseAlert(UPI.replace('21-12-26', '21-12-20'), at).date, '2026-12-21')
})
test('html mail body', () => {
  const html = '<html><head><title>x</title></head><style>p{}</style><p>' + UPI.replace('to Example', '\r\nto&nbsp;Example') + '</p></html>'
  const t = bodyText({ mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: enc(html) } }] })
  assert.equal(parseAlert(t, at).who, 'Example Services India Pvt Ltd')
})
test('only genuine bank senders', () => {
  const h = (from, auth) => [{ name: 'From', value: from }, { name: 'Authentication-Results', value: auth }]
  const ok = 'mx.google.com; dkim=pass; spf=pass; dmarc=pass (p=REJECT)'
  assert.ok(fromBank(h('Kotak Bank <alerts@kotak.bank.in>', ok)))
  assert.ok(fromBank(h('BankAlerts@kotak.com', ok)))
  assert.ok(!fromBank(h('Kotak Bank <alerts@kotak.com.evil.example>', ok)))
  assert.ok(!fromBank(h('Kotak <alerts@fakekotak.com>', ok)))
  assert.ok(!fromBank(h('"x@kotak.com" <a@evil.example>', ok)))
  assert.ok(!fromBank(h('Kotak Bank <alerts@kotak.com>', 'mx.google.com; dmarc=fail')))
})
test('category rules', () => {
  assert.equal(typeFor({ dir: 'in', amount: 9, who: '' }), 'received')
  assert.equal(typeFor({ dir: 'out', amount: 9000, who: 'ZERODHA BROKING' }), 'investment')
  assert.equal(typeFor({ dir: 'out', amount: 500, who: 'x' }), 'personal')
  assert.equal(typeFor({ dir: 'out', amount: 500.01, who: 'x' }), 'household')
})
test('two equal payments, one already typed: only one matches', () => {
  const x = parseAlert(UPI, at), used = new Set(), es = [{ id: 'a', type: 'household', amount: 29, date: '2026-12-21', note: '' }, { id: 'b', type: 'received', amount: 29, date: '2026-12-21', note: '' }]
  const hit = findExisting(x, es, used); assert.equal(hit.id, 'a'); used.add('a')
  assert.equal(findExisting(x, es, used), null)
})
