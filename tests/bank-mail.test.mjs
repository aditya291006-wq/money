// Run: node --test tests/*.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { bankName, bodyText, buildFormat, disguise, findExisting, fromBank, isCardBill, looksLikeAlert, parseAlert, QUERY_AED, readFormat, statementDays, toAed, typeFor } from '../supabase/functions/bank-mail/parse.js'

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
  assert.equal(fromBank(h('HDFC Bank <alerts@hdfcbank.bank.in>', ok)), 'hdfcbank.bank.in')
  assert.equal(bankName('hdfcbank.bank.in'), 'HDFC Bank')
  assert.equal(fromBank(h('x <a@fakebank.in>', ok)), null)
  assert.equal(fromBank(h('x <a@hdfcbank.bank.in.evil.example>', ok)), null)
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

// Wordings of other banks, written from public descriptions, not from real emails.
const OTHERS = [
  ['HDFC UPI', 'Rs.150.00 has been debited from account 1234 to VPA shop@okaxis SHOP NAME on 21-12-26. Your UPI transaction reference number is 635500000011. If you did not authorize this', 'out', 150, 'SHOP NAME', '635500000011'],
  ['HDFC UPI, newer', 'Greetings from HDFC Bank! Rs.26.00 is debited from your account ending 1234 towards VPA q123@ybl (TEA STALL) on 21-12-26. UPI transaction reference no.: 635500000012. If you did not', 'out', 26, 'TEA STALL', '635500000012'],
  ['HDFC credit', 'Rs. 500.00 is successfully credited to your account **1234 by VPA abc@ybl A FRIEND on 21-12-26. Your UPI transaction reference number is 635500000013.', 'in', 500, 'A FRIEND', '635500000013'],
  ['HDFC credit, newer', 'Rs.500.00 has been successfully credited to your HDFC Bank account ending in 1234. Date: 21-12-26 Sender: A FRIEND (VPA: abc@ybl) UPI Reference No.: 635500000014', 'in', 500, 'A FRIEND', '635500000014'],
  ['HDFC debit card', 'Thank you for using your HDFC Bank Debit Card ending 1234 for Rs 499.00 at BIG BAZAAR on 21-12-2026 14:00:00. Not you?', 'out', 499, 'BIG BAZAAR', null],
  ['ICICI debit', 'Your ICICI Bank Account XX123 has been debited with INR 500.00 on Dec 21, 2026. Info: UPI-635500000015-SWIGGY. The Available Balance in your Account is INR 1,000.00.', 'out', 500, 'SWIGGY', '635500000015'],
  ['ICICI credit', 'Your ICICI Bank Account XX123 has been credited with INR 40,000.00 on Dec 21, 2026. Info: NEFT-ABCD0001-EMPLOYER LTD. The Available Balance', 'in', 40000, 'EMPLOYER LTD', null],
  ['Axis table', 'Amount Debited: INR 100.00 Account Number: XX1234 Date & Time: 21-12-26, 14:45:19 IST Transaction Info: UPI/P2M/635500000016/SWIGGY LTD If this transaction was not initiated by you', 'out', 100, 'SWIGGY LTD', '635500000016'],
  ['SBI debit', 'Your A/C XXXXX1234 has a debit by transfer of Rs 500.00 on 21/12/26. Avl Bal Rs 1,000.00.', 'out', 500, '', null],
  ['SBI credit', 'Your A/C XXXXXXX1234 has credit for UPI/CR/635500000017/A FRIEND of Rs 250.00 on 21/12/26', 'in', 250, 'A FRIEND', '635500000017'],
  ['IDFC First', 'Your A/C XXXXX1234 has been debited by INR 100.00 on 21/12/2026 14:00. New balance is INR 900.00', 'out', 100, '', null],
  ['ATM', 'Rs.2,000.00 has been withdrawn from your account XX1234 at SBI ATM PUNE on 21-12-2026.', 'out', 2000, 'SBI ATM PUNE', null],
]
for (const [name, text, dir, amount, who, rrn] of OTHERS) test('other banks: ' + name, () => assert.deepEqual(parseAlert('Dear Customer, ' + text, at), { dir, amount, who, date: '2026-12-21', rrn, ...(name === 'ATM' && { cash: true }) }))

// Made-up wordings: no real cash email has been seen yet.
const CASH = [
  ['Rs.2,000.00 has been withdrawn from your account XX1234 at SBI ATM PUNE on 21-12-2026.', 'cashout', 2000],
  ['Your account XX1234 has been debited with Rs.1,500.00 on 21-12-2026 for ATM withdrawal at MG ROAD.', 'cashout', 1500],
  ['Cash withdrawal alert: Rs.500.00 has been debited from your A/c XX1234 on 21-12-2026.', 'cashout', 500],
  ['Rs.4,000.00 has been deposited in your account XX1234 by cash on 21-12-2026.', 'cashin', 4000],
  ['Your account XX1234 has been credited with Rs.3,000.00 on 21-12-2026 towards cash deposit at PUNE branch.', 'cashin', 3000],
  ['Rs.2,500.00 has been credited to your account XX1234 through Cash Deposit Machine on 21-12-2026.', 'cashin', 2500],
]
for (const [text, type, amount] of CASH) test('cash: ' + text.slice(0, 60), () => {
  const x = parseAlert('Dear Customer, ' + text + ' Never share your ATM PIN.', at); assert.equal(x.amount, amount); assert.equal(typeFor(x), type)
})
test('not cash: payments that only mention cash or an ATM card', () => {
  for (const [t, type] of [
    ['Rs.900.00 has been debited from your account XX1234 to VPA cashew@ybl (CASHEW ATM STORES) on 21-12-26. Your UPI transaction reference number is 635500000011.', 'household'],
    ['Rs.90.00 has been debited from your account XX1234 to VPA shop@ybl on 21-12-26. To block your card visit any ATM.', 'personal'],
    ['Thank you for using your HDFC Bank ATM cum Debit Card ending 1234 for Rs 499.00 at BIG BAZAAR on 21-12-2026 14:00:00.', 'personal'],
    ['Rs.700.00 has been deposited in your account XX1234 through NEFT from EMPLOYER on 21-12-2026.', 'received'],
  ]) { const x = parseAlert('Dear Customer, ' + t, at); assert.ok(x, t); assert.equal(typeFor(x), type, t) }
})
test('cash: a deposit typed by hand is not added twice', () => {
  const x = parseAlert('Rs.4,000.00 has been deposited in your account XX1234 by cash on 21-12-2026.', at)
  assert.equal(findExisting(x, [{ id: 'a', type: 'cashin', amount: 4000, date: '2026-12-21', note: '' }], new Set()).id, 'a')
})
test('adverts are not payments', () => {
  for (const t of ['Loan offer Rs 5000 credited fast', 'Get Rs.500 credited to your account when you open an FD', 'Rs.500 cashback is credited to your account once you spend Rs.5,000', 'Loans up to Rs 5,00,000 is credited to your account in minutes', 'Rs.100 is credited for every friend']) assert.equal(parseAlert(t, at), null, t)
})
test('other banks: not a bank account payment', () => {
  for (const t of ['Rs.900 has been debited from your HDFC Bank Credit Card ending 1234 towards AMAZON on 21 Dec, 2026', 'Rs.50.00 has not been debited', 'Your UPI txn of Rs.50.00 has failed. Rs.50.00 debited will be returned']) assert.equal(parseAlert(t, at), null)
  assert.ok(!looksLikeAlert('Pre-approved loan offer! Rs 5,00,000 credited in minutes'))
  assert.ok(looksLikeAlert('Sum of Rs 50 moved, debit no 4'))
})
test('footer words do not hide an alert we cannot read', () => {
  const foot = ' If this transaction was not initiated by you, call us. Regards, Axis Bank Ltd. Do not share your OTP with anyone. Credit card | Loans | Offers'
  assert.ok(looksLikeAlert('Debit alert for your account. Transaction Amount: INR 250.00 Account Number: XXXX' + foot))
  assert.ok(!looksLikeAlert('Transaction alert on Axis Bank Credit Card no. XXXX. Transaction Amount: INR 250.00' + foot))
  assert.ok(!looksLikeAlert('INR 250.00 will be debited from your account tomorrow.' + foot))
  assert.ok(!looksLikeAlert('Use OTP 1234 to approve the debit of INR 250.00.' + foot))
})
// wordings written from memory, not checked against a real Axis email
test('Axis Bank wordings (no real sample)', () => {
  const ms = Date.parse('2026-12-10T05:00:00Z'), want = { dir: 'out', amount: 250, who: 'TEST SHOP', date: '2026-12-10', rrn: '612345678901' }
  assert.deepEqual(parseAlert('Dear Customer, We wish to inform you that INR 250.00 has been debited from your A/c no. XXXX on 10-12-2026 at 10:15:11 IST by UPI/P2M/612345678901/TEST SHOP.', ms), want)
  assert.deepEqual(parseAlert('Here are the details of your transaction: Amount Debited: INR 250.00 Account Number: XXXX Date & Time: 10-12-26, 10:15:11 IST Transaction Info: UPI/P2M/612345678901/TEST SHOP If this transaction was not initiated by you', ms), want)
})

const odd = (a, w, d, r) => `Hello Rahul, Txn: Sum of Rs ${a} moved out as debit from no XX98765432 in favour of ${w} dated ${d} ref ${r}. Balance Rs 9,000.00`
test('learning: a format learned from one email reads the next one', () => {
  const first = disguise(odd('1,250.50', 'MEERA STORES', '21-12-2026', '635500000099'))
  assert.ok(!first.includes('98765432') && !first.includes('635500000099') && first.includes('1,250.50') && first.includes('21-12-2026'))
  const pattern = buildFormat(first, { amount: '1,250.50', phrase: 'moved out as debit', who: 'MEERA STORES', date: '21-12-2026', ref: first.match(/ref (\d+)/)[1] })
  assert.ok(!/Rahul|MEERA/.test(pattern))
  assert.deepEqual(readFormat({ dir: 'out', pattern }, odd('80', 'OTHER PERSON', '20-12-2026', '635400000011'), at), { dir: 'out', amount: 80, who: 'OTHER PERSON', date: '2026-12-20', rrn: '635400000011' })
  assert.equal(readFormat({ dir: 'out', pattern }, 'Your balance is Rs 9,000.00', at), null)
})
test('learning: made-up pieces are refused', () => {
  const t = odd('10', 'A B', '21-12-2026', '635500000099')
  assert.equal(buildFormat(t, { amount: '99', phrase: 'moved out as debit' }), null)
  assert.equal(buildFormat(t, { amount: '10', phrase: 'has been debited' }), null)
  assert.equal(buildFormat(t, { amount: '10', phrase: 'moved out as debit', who: 'NOT THERE' }), null)
})

test('an imported statement is not counted again', () => {
  const x = parseAlert(UPI, at), st = (id, date, amount = 29) => ({ id, src: 'stmt', type: 'personal', amount, date, note: '' })
  assert.equal(findExisting(x, [st('a', '2026-12-20'), st('b', '2026-12-21')], new Set()).id, 'b')
  assert.equal(findExisting(x, [st('a', '2026-12-22')], new Set()).id, 'a')
  assert.equal(findExisting(x, [st('a', '2026-12-23')], new Set()), null)
  assert.equal(findExisting(x, [{ ...st('a', '2026-12-22'), src: null }], new Set()), null)
  assert.deepEqual([...statementDays([st('a', '2026-12-19'), st('b', '2026-12-20'), st('c', '2026-12-21'), { ...st('d', '2026-12-25'), src: 'mail' }])], ['2026-12-19', '2026-12-20'])
})

// ---- accounts kept in dirhams (wordings published by others, no real sample) ----
const RATES = [{ date: '2026-12-18', rate: 25 }, { date: '2026-12-21', rate: 20 }]
for (const [name, text, amount, who, cash] of [
  ['card purchase', 'Purchase of AED 34.50 with Debit Card ending XXXX at CAREEM NETWORKS FZ, Dubai. Avl Bal AED 5,204.11.', 34.5, 'CAREEM NETWORKS FZ, Dubai'],
  ['card used', 'Your Debit Card ending with XXXX has been used for AED 116.00 on 2026-12-21 at SEVEN-ELEVEN. Your available balance is AED 2805.00.', 116, 'SEVEN-ELEVEN'],
  ['cash machine', 'You have withdrawn AED 500.00 from ATM at MALL OF THE EMIRATES using card ending XXXX. Available balance AED 3,120.50.', 500, 'MALL OF THE EMIRATES', true],
  ['deducted', 'AED 1,800.00 has been deducted from your account as POS transaction.', 1800, ''],
]) test('dirham alert: ' + name, () => {
  const x = parseAlert(text, at, true)
  assert.deepEqual([x.dir, x.amount, x.who, x.cur, !!x.cash], ['out', amount, who, 'AED', !!cash])
  assert.equal(toAed(x, RATES).amount, amount)
  assert.equal(parseAlert(text, at), null) // a rupee account never takes dirhams for rupees
})
test('dirham credit, and things that are not payments', () => {
  const x = parseAlert('AED 5,000.00 has been credited to your account XXXX on 21-12-2026.', at, true)
  assert.deepEqual([x.dir, x.amount, x.cur], ['in', 5000, 'AED'])
  assert.equal(parseAlert('Purchase of AED 90.00 with Credit Card ending XXXX at SHOP.', at, true), null)
  assert.equal(parseAlert('Purchase of AED 90.00 with Debit Card ending XXXX at SHOP was declined.', at, true), null)
  assert.equal(parseAlert('Get a cashback offer on every purchase of AED 100 with your debit card.', at, true), null)
  assert.ok(looksLikeAlert('Your account was debited: AED 12.00', true)); assert.ok(!looksLikeAlert('Your account was debited: AED 12.00'))
})
test('rupee alert in a dirham account is converted at the rate of its day', () => {
  const x = parseAlert(UPI, at, true)
  assert.equal(x.cur, undefined); assert.equal(x.amount, 29)
  assert.deepEqual([toAed(x, RATES).amount, toAed(x, RATES).memo], [1.45, '₹29'])
  assert.equal(toAed({ ...x, amount: 1000, date: '2026-12-20' }, RATES).amount, 40) // a Sunday uses the rate before it
  const e = [{ id: 'a', type: 'personal', amount: 1.44, date: '2026-12-21', note: '' }]
  assert.equal(findExisting(toAed(x, RATES), e, new Set()).id, 'a'); assert.equal(findExisting({ ...x, amount: 1.45 }, e, new Set()), null)
})
test('banks in the Emirates count only for dirham accounts', () => {
  const h = from => [{ name: 'From', value: from }, { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass header.from=x' }]
  assert.equal(fromBank(h('ENBD <alerts@emiratesnbd.com>'), true), 'emiratesnbd.com'); assert.equal(fromBank(h('ENBD <alerts@emiratesnbd.com>')), null)
  assert.equal(fromBank(h('x@notemiratesnbd.com'), true), null)
  assert.ok(QUERY_AED.includes('emiratesnbd.com') && QUERY_AED.includes('kotak.com') && QUERY_AED.includes('{purchase "credit card" debited'))
})
test('dirham mode reads every rupee wording exactly as before', () => {
  assert.deepEqual(parseAlert(UPI, at, true), parseAlert(UPI, at))
})

// ---- credit card spends in dirham accounts: real ICICI and Axis wordings, with made-up details ----
const LIMITS = ' The Available Credit Limit on your card is INR 11,111.11 and Total Credit Limit is INR 99,000.00. The above limits are a total of the limits of all the Credit Cards issued to the primary card holder, including any supplementary cards. In case you have not done this transaction, to report it please call us. Never share your OTP, URN, CVV or passwords with anyone. Discover a new way of paying your Credit Card bills from your bank account.'
const icici = (amt, info) => `Dear Customer, Your ICICI Bank Credit Card XX0000 has been used for a transaction of ${amt} on Dec 20, 2026 at 03:10:11. Info: ${info}.` + LIMITS
const axis = (amt, shop) => `<style>x{}</style><p>21-12-2026</p><p>Dear Test Person,</p><p>Here's the summary of your Axis Bank Credit Card Transaction:</p><table><tr><td><img alt="x"></td><td>Transaction Amount:<br>${amt}</td></tr><tr><td>Merchant Name:<br>${shop}</td></tr><tr><td>Axis Bank Credit Card No.<br>XX0000</td></tr><tr><td>Date &amp; Time:<br>20-12-2026, 17:20:05 IST</td></tr><tr><td>Available Limit*:<br>INR 22222.22</td></tr><tr><td>Total Credit Limit*:<br>INR 99000</td></tr></table><p>*The information above includes the available and total credit limit across all of your Axis Bank credit cards.</p><p>If this transaction was not intiated by you: SMS BLOCK</p>`
const viaMail = html => bodyText({ mimeType: 'text/html', body: { data: enc(html) } })
test('ICICI and Axis card spends', () => {
  const want = { dir: 'out', amount: 41.5, who: 'TEST CABS', date: '2026-12-20', rrn: null, cur: 'AED' }
  assert.deepEqual(parseAlert(viaMail('<p>' + icici('AED 41.50', 'TEST CABS') + '</p>'), at, true), want)
  assert.deepEqual(parseAlert(viaMail(axis('AED 41.5', 'Test Cabs')), at, true), { ...want, who: 'Test Cabs' })
  assert.equal(parseAlert(icici('AED 1,041.50', 'SHOP.AE L.L.C DUBAI'), at, true).amount, 1041.5)
  assert.equal(parseAlert(icici('AED 1,041.50', 'SHOP.AE L.L.C DUBAI'), at, true).who, 'SHOP.AE L.L.C DUBAI')
})
test('card spends in rupees are converted, and other currencies are listed, not guessed', () => {
  for (const t of [icici('INR 1,000.00', 'SHOP'), viaMail(axis('INR 1000', 'SHOP'))]) {
    const x = parseAlert(t, at, true)
    assert.deepEqual([x.amount, x.cur, toAed(x, RATES).amount, toAed(x, RATES).memo], [1000, undefined, 40, '₹1,000'])
  }
  for (const t of [icici('USD 9.99', 'SHOP'), viaMail(axis('USD 9.99', 'SHOP'))]) { assert.equal(parseAlert(t, at, true), null); assert.ok(looksLikeAlert(t, true)) }
})
test('card spends stay out of rupee accounts, and declined ones out of all', () => {
  for (const t of [icici('AED 41.50', 'SHOP'), icici('INR 41.50', 'SHOP'), viaMail(axis('INR 41.5', 'SHOP'))]) assert.equal(parseAlert(t, at), null)
  assert.equal(parseAlert(viaMail(axis('AED 41.5', 'SHOP').replace('Transaction:', 'Transaction: declined')), at, true), null)
})
test('paying the card bill is not a second payment', () => {
  for (const who of ['CRED Club', 'cred.club@axisb', 'CRED', 'ICICI Credit Card', 'CC Payment']) assert.ok(isCardBill({ dir: 'out', who }), who)
  for (const who of ['Credence Books', 'SACRED HEART SCHOOL', 'Card Factory', '']) assert.ok(!isCardBill({ dir: 'out', who }), who)
  assert.equal(parseAlert('Rs.5,000.00 has been debited from your account XXXX on 21-12-26 towards ICICI Credit Card payment.', at, true), null)
})
