// Run: node --test tests/*.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { bankName, bodyText, buildFormat, disguise, findExisting, fromBank, isCardBill, isNotice, looksLikeAlert, maskWording, parseAlert, QUERY_AED, readFormat, statementDays, toAed, typeFor } from '../supabase/functions/bank-mail/parse.js'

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
  assert.equal(typeFor({ dir: 'out', amount: 9000, who: 'x' }), 'personal') // never Household by size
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
    ['Rs.900.00 has been debited from your account XX1234 to VPA cashew@ybl (CASHEW ATM STORES) on 21-12-26. Your UPI transaction reference number is 635500000011.', 'personal'],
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
  assert.ok(!/98765432|635500000099|1,250\.50|21-12-2026|Rahul|MEERA|STORES/i.test(first), first)
  const [, amount, who, date, ref] = first.match(/Rs ([\d,.]+) moved.* favour of (.*) dated (\S+) ref (\d+)/)
  const pattern = buildFormat(first, { amount, phrase: 'moved out as debit', who, date, ref })
  assert.equal(readFormat({ dir: 'out', pattern }, odd('1,250.50', 'MEERA STORES', '21-12-2026', '635500000099'), at).amount, 1250.5)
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

// ---- wordings of particular banks. Published by other people, with every name, number and amount here made up. ----
const D21 = '2026-12-21'
const PUBLISHED = [
  ['ICICI iMobile UPI', 'You have successfully made a UPI payment of ₹1,320 using the iMobile app to TEST MEDICALS. The payment was initiated from your ICICI bank account XXXXXXXX1234 through transaction ID 635500000101 on Dec 21, 2026 at 06:59 PM. In case you did not initiate this request', 'out', 1320, 'TEST MEDICALS', '635500000101'],
  ['ICICI account, UPI', 'Your ICICI Bank Account XX123 has been debited with INR 450.00 on 21-Dec-26. Info: UPI/635500000102/TEST TIFFINS/shop5abc@ptys. The Available Balance is INR 12,345.67.', 'out', 450, 'TEST TIFFINS', '635500000102'],
  ['ICICI account, balance first', 'your ICICI Bank Account XX123 has been credited with INR 750.00 on 21-Dec-26. The Available Balance is INR 12,000.00. Info: UPI/P2A/635500000103/a.friend@okhdfcbank.', 'in', 750, 'a.friend@okhdfcbank', '635500000103'],
  ['ICICI interest', 'Your ICICI Bank Account XX123 has been credited with INR 91 on 21-Dec-26. Info: XX123:Int.Pd:30-09-2026 to 20-12-2026. NEVER SHARE your Card number', 'in', 91, 'Interest', null],
  ['ICICI IMPS', 'You have made an online IMPS payment of Rs. 1,500.00 towards A FRIEND on Dec 21, 2026 at 10:15 hours from your ICICI Bank Savings Account XXXX1234. The Transaction ID is 635500000104.', 'out', 1500, 'A FRIEND', '635500000104'],
  ['ICICI net banking', 'You have made an online payment of INR 2,340.00 towards TESTPOWER from your Account XX123 on 21-Dec-26 at 23:02 hours. The Transaction ID is 9988776655.', 'out', 2340, 'TESTPOWER', null],
  ['ICICI debit card', 'A purchase of INR 1,240.00 has been made using your Debit Card linked to ICICI Bank Account XX123 on 21-Dec-26. Info: VPS*TESTMART .The available balance in your account is INR 48,210.55.In case you have not', 'out', 1240, 'TESTMART', null],
  ['Kotak 811 UPI payment', 'You have successfully made a UPI payment of Rs.250.00 towards TEST STORE through the Kotak811 App. UPI ID: teststore@kotak Date: 21/12/2026 UPI Reference Number: 635500000105', 'out', 250, 'TEST STORE', '635500000105'],
  ['Kotak 811 UPI credit', 'You’ve received a UPI Credit in your Kotak A/c (XX9999). Here\'s the summary of your transaction: Date: 21-Dec-26 Amount: ₹2500.50 Sender: A FRIEND UPI Reference Number (RRN): 635500000106 View balance:', 'in', 2500.5, 'A FRIEND', '635500000106'],
  ['Kotak payment gateway', 'As requested, Rs. 550.00 has been debited from your Account No. XX1234 on 21-DEC-26 through Kotak Mahindra Payment Gateway vide Ref No. 0227000000 against merchant TESTPAY.', 'out', 550, 'TESTPAY', null],
  ['Kotak debit card', 'Your transaction of Rs.331.00 on TEST PAYMENTS using Kotak Bank Debit Card XX1234 on 21/12/2026 19:21:23 from your account XX1234 has been processed. The transaction reference No is 635500000107 & Available balance is Rs.12.00.', 'out', 331, 'TEST PAYMENTS', '635500000107'],
  ['Kotak IMPS credit', 'We wish to inform you that your account xx1234 is credited by Rs. 25000.00 on 21-Dec-2026 for IMPS transaction. Please find the details as below: Sender Name: A PARENT Sender Mobile No: 9190XX1234 IMPS Reference No: 635500000108 Remarks : x', 'in', 25000, 'A PARENT', '635500000108'],
  ['Kotak IMPS debit', 'your Account xx1234 is debited for Rs. 750.00 on 21-Dec-2026 towards IMPS transaction. Beneficiary Name: A FRIEND Beneficiary Account No: XX99 Beneficiary IFSC: TEST0002386 IMPS Reference No: 635500000109', 'out', 750, 'A FRIEND', '635500000109'],
  ['Kotak NEFT credit', 'Rs. 50000 has been credited to your Kotak Bank a/c XX1234 on 21-DEC-26 via NEFT transaction from Test Corp. Your Unique Transaction Reference Number (UTR) is: TEST001', 'in', 50000, 'Test Corp', null],
  ['Kotak NACH', 'Your account XXXXXXXX1234 has been debited towards NACH/ECS transaction as per details below. Beneficiary: TEST FUND UMRN Number: KKBK0000000000123456 Amount: Rs.5,000.00 Transaction date : 21/12/2026 This message was sent by the System', 'out', 5000, 'TEST FUND', null],
  ['Kotak refund', 'The amount of Rs. 24.00 has been credited to your Kotak Bank Account XXXXXX1234 against your recent Debit Card transaction with RRN 635500000110. This message was sent by the System :21/12/26 14:20', 'in', 24, 'Debit card refund', '635500000110'],
  ['HDFC UPI, masked address', 'Rs.40.00 is debited from your account ending 1234 towards VPA ******1234@ybl (TEST TEA) on 21-12-26. UPI transaction reference no.: 635500000111. If you did not', 'out', 40, 'TEST TEA', '635500000111'],
  ['HDFC debit card', 'Rs.159.00 is debited from your HDFC Bank Debit Card ending 1234 at TESTPLAY on 21 Dec, 2026 at 10:06:41.', 'out', 159, 'TESTPLAY', null],
  ['HDFC SIP', 'Rs.500.00  has been debited from HDFC Bank Account Number XXXXXXXXXX1234 towards TEST FUND  with UMRN HDFC0000000001  on 21-Dec-2026.', 'out', 500, 'TEST FUND', null],
  ['HDFC NEFT to a person', 'Rs. 1234.56 has been deducted from your HDFC Bank account ending in XX1234 for a transfer to payee A FRIEND via NEFT using HDFC Bank Online Banking.', 'out', 1234.56, 'A FRIEND', null],
  ['HDFC transfer in', 'Rs.INR 2,500.00 has been successfully added to your account ending XX1234 from FT- A FRIEND on 21-DEC-2026. The available balance in your account is Rs. INR 12,345.00', 'in', 2500, 'A FRIEND', null],
  ['HDFC NEFT in', 'You have received a credit in your account. Amount received: INR 100.00 Account: XX1234 Date: 21-DEC-2026 Reference Details: NEFT Cr-TEST0000001-TEST CORP-A PERSON-TESTN52026 Available Balance: INR 200.00', 'in', 100, 'TEST CORP', null],
  ['HDFC IMPS', 'INR 10,000.00 has been debited from your account ending xxxxxx1234 on 21-12-26 and credited to the account ending xxxxxx5678 via IMPS.', 'out', 10000, 'Account transfer', null],
  ['Axis UPI', "Here's the summary of your transaction: Amount Debited: INR 20.00 Account Number: XX1234 Date & Time: 21-12-26, 19:12:55 IST Transaction Info: UPI/P2M/635500000112/Test Shop If this transaction was not initiated by you", 'out', 20, 'Test Shop', '635500000112'],
  ['Axis UPI credit', 'Amount Credited: INR 1,500.00 Account Number: XX1234 Date & Time: 21-12-26, 09:05:10 IST Transaction Info: UPI/P2A/635500000113/A FRIEND /HDFC/UPI Feel free to connect with us', 'in', 1500, 'A FRIEND', '635500000113'],
  ['Axis transfer', 'We wish to inform you that your A/c no. XX1234 has been debited with INR 7000.00 on 21-12-2026 11:55:06 IST by NBSM/100000002/TEST INVES. To check your available balance, please click here .', 'out', 7000, 'TEST INVES', null],
  ['Axis salary', 'your A/c no. XX1234 has been credited with INR 12345.00 on 21-12-2026 at 06:31:33 IST by NEFT/TESTN000000000001/TEST CORP. To check your available balance', 'in', 12345, 'TEST CORP', null],
  ['Axis debit card', 'INR 3000.00 has been debited from your A/c no. XX1234 on 21-12-2026 23:33:41 at PUR/TEST CAFE', 'out', 3000, 'TEST CAFE', null],
  ['SBI transfer', 'Greetings from SBI ! Your A/C XXXXX001234 Debited INR 500.00 on 21/12/26 -Transferred to Ms. A FRIEND. Avl Balance INR 9,096.15-SBI', 'out', 500, 'Ms. A FRIEND', null],
  ['SBI debit card', 'Thank you for using your SBI Debit Card for the transaction below. Terminal Owner Name TEST PAY INDIA Terminal Id ABC00000 Date & Time Dec 21, 2026, 15:58 Transaction Number 635500000114 Amount (INR) 1234.00 Last 4 Digit of Card X1234 Transaction Type PURCHASE Channel ECOM', 'out', 1234, 'TEST PAY INDIA', '635500000114'],
  ['SBI NEFT credit', 'Your account has been credited for NEFT received as per the details given below Credited to Your A/c:XX1234. Amount: INR 12,000.00. UTR No.: TESTN1234567 Date: 21/12/2026 Sent by: TEST TRADERS Sender Bank IFSC: TEST0001234', 'in', 12000, 'TEST TRADERS', null],
  ['SBI auto-debit', 'Your A/C XXXXX001234 has a debit by NACH of Rs 2000.00 on 21/12/26. Avl Bal Rs 10.00', 'out', 2000, '', null],
  ['Maharashtra UPI', 'Your A/c No xx 1234 debited by INR 363.00 on 21-DEC-2026 with UPI RRN :635500000115. A/c Bal is INR 0.13 CR and AVL Bal is INR 0.13 CR', 'out', 363, '', '635500000115'],
  ['Maharashtra NEFT', 'Your A/c No xxxx1234 has been credited by Rs. 10,000.00 on 21-DEC-2026 TEST0000998 NEFT TESTN22026032 LIC02136P-TEST INSURER. A/c Bal is Rs. 10,363.13CR', 'in', 10000, 'TEST INSURER', null],
  ['Baroda transfer', 'Rs. 900.00 debited from A/c no. XXXXXXXXXX1234 on 21/12/2026 via bob World and transferred to self-linked/third party within bank A/c no. XXXXXXXXXX5678 with transaction Id 77001 - Bank of Baroda.', 'out', 900, 'bob World', null],
  ['Baroda NEFT', 'NEFT of Rs. 800.00 to A FRIEND is accepted via bob World on 21/12/2026 with UTR no. TESTN01 - Bank of Baroda.', 'out', 800, 'A FRIEND', null],
  ['Saraswat', 'Below is a summary of Credit Transaction: Date, Time : 21-12-2026 09:29:04 Credit Account No: XX1234 Amount: INR 600.00 Particulars: - UPI/635500000116/A FRIEND/SB We advise that you keep this email as a reference', 'in', 600, 'A FRIEND', '635500000116'],
  ['NKGSB UPI', 'Sent Rs.210.00 from NKGSB Bank A/C X123 on 21-12-26 UPI/DEBIT/635500000117/shop@upi/TEST SHOP.Clr bal Rs.9257.37.', 'out', 210, 'TEST SHOP', '635500000117'],
  ['Yes Bank', 'An amount of INR 345.00 has been credited to your A/C. No. XX1234 on 21-DEC-2026 10:20:30 on account of NEFT:TEST0000/From:Mr. A FRIEND.', 'in', 345, 'Mr. A FRIEND', null],
  ['IndusInd', 'Your IndusInd Bank Account 12XXXX1234 has been Debited for INR 250.00 towards UPI/635500000118/DR/A FRIEND/HDFC/a@ok. The balance available', 'out', 250, 'A FRIEND', '635500000118'],
  ['IDFC First UPI', 'Your A/C XXXXXXX1234 has been debited by INR 250.00 on 21-12-2026 13:45:10 vide UPI payment reference 635500000119 paid to TEST CAFE. New balance is INR 1.00.', 'out', 250, 'TEST CAFE', '635500000119'],
]
// SMS wordings, tried on email because no email of that kind could be found
const GUESSED = [
  ['Bank of India', 'Rs.200.00 debited A/cXX1234 and credited to TEST SHOP via UPI Ref No 635500000120 on 21Dec26. Call 1800', 'out', 200, 'TEST SHOP', '635500000120'],
  ['Bank of Baroda out', 'Rs.250.00 Dr. from A/C XXXXXX1234 and Cr. to shop@icici. Ref:635500000121. AvlBal:Rs12090.50(2026:12:21 10:15:32). Not you?', 'out', 250, 'shop@icici', '635500000121'],
  ['Bank of Baroda in', 'Rs.5000.00 Cr. to A/C XXXXXX1234 from friend@okaxis. Ref:635500000122. AvlBal:Rs17090.50(2026:12:21 09:02:11) - BOB', 'in', 5000, 'friend@okaxis', '635500000122'],
  ['SBI UPI', 'Dear UPI user A/C X1234 debited by 30.0 on date 21Dec26 trf to TEST SHOP Refno 635500000123. If not u?', 'out', 30, 'TEST SHOP', '635500000123'],
  ['Kotak', 'Sent Rs.300.00 from Kotak Bank AC X1234 to shop@icici on 21-12-26.UPI Ref 635500000124. Not you, https://x', 'out', 300, 'shop@icici', '635500000124'],
  ['ICICI', 'ICICI Bank Acct XX123 debited for Rs 840.00 on 21-Dec-26; TEST SHOP credited. UPI:635500000125. Call', 'out', 840, 'TEST SHOP', '635500000125'],
]
for (const [kind, list] of [['published', PUBLISHED], ['guess', GUESSED]]) for (const [name, text, dir, amount, who, rrn] of list) test(`${kind}: ${name}`, () => {
  assert.deepEqual(parseAlert('Dear Customer, ' + text, Date.parse('2026-12-22T05:00:00Z')), { dir, amount, who, date: /NEFT to a person|IndusInd|Kotak refund/.test(name) ? '2026-12-22' : D21, rrn })
  assert.equal(parseAlert('Dear Customer, ' + text, Date.parse('2026-12-22T05:00:00Z'), true).amount, amount) // a dirham account reads the rupees too
})
test('published: cash at a machine', () => {
  for (const [t, type, amount] of [
    ['Your account XX1234 is credited with INR 4,000.00 on 21/12/26 at 17:12:50 at TEST ROAD via Cash Deposit Machine. Your available balance is INR 9,000.00', 'cashin', 4000],
    ['NKGSB a/c X123 is DEBITED INR 10000.00 on 21-12-2026 ATM 21-12-2026 202425 TEST NAGAR.Clr bal is INR 9257.37.', 'cashout', 10000],
    ['INR 2000.00 has been debited from your A/c no. XX1234 on 21-12-2026 23:33:41 at ATM-WDL/TEST ROAD. Available balance: INR 10.00', 'cashout', 2000],
  ]) { const x = parseAlert('Dear Customer, ' + t, at); assert.equal(x.amount, amount); assert.equal(typeFor(x), type, t) }
})
test('published: emails that are not a payment from or to the account', () => {
  for (const t of [
    'Your NEFT Txn. with Ref. no TEST001 for Rs. 900.00 has been credited to beneficiary : A FRIEND on 21 Dec 2026 at 10:00',
    'RTGS Transaction with reference number TEST01 for INR 12,345.00 has been credited to the beneficiary account number XXXXXXX9999 on 21-12-2026 at 10:20:30.',
    'Your RTGS transfer has been completed successfully. Transaction Details: Amount: INR 99,999.99 Credited to beneficiary A/c ending: XX0000 Date & Time: 21-12-2026 at 10:30:00',
    'Your beneficiary A FRIEND has received ₹12,345.00 on 21-12-2026 transferred via NEFT UTR TEST000.',
    'The Kotak Bank Debit Card XX1234 transaction of Rs. 5662.00 at TEST SHOP, on 21/12/2026 20:31:52 is declined as you have exceeded the limit',
    'You have made a UPI payment of ₹1,320. Credit Card: ICICI Bank Credit Card XXXX1234 Payee: TEST STORES Date and Time: Dec 21, 2026 , 06:59 PM Transaction ID: 635500000126',
    'Payment of Rs.1234.56 was credited towards your IDFC FIRST Bank Credit Card ending XX1234 on 21-12-2026.',
    '123456 is the OTP for the transaction of INR 500.00 at TEST SHOP using your HDFC Bank Debit Card ending 1234.',
    'Get 10% cashback up to Rs 500 when you shop with your SBI Debit Card this festive season.',
  ]) assert.equal(parseAlert('Dear Customer, ' + t, at), null, t)
})
test('co-operative banks are trusted on their own domains only', () => {
  const h = from => [{ name: 'From', value: from }, { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass' }]
  assert.equal(bankName(fromBank(h('Saraswat <alert@saraswatbank.co.in>'))), 'Saraswat Bank')
  assert.equal(bankName(fromBank(h('alerts@bankofmaharashtra.bank.in'))), 'Bank of Maharashtra')
  assert.equal(bankName(fromBank(h('no-reply@bankofbaroda.bank.in'))), 'Bank of Baroda')
  assert.equal(bankName(fromBank(h('cbsalerts.sbi@alerts.sbi.bank.in'))), 'SBI')
  assert.equal(fromBank(h('x@saraswatbank.co.in.evil.example')), null)
})

test('dirham accounts: a reversed card spend comes back, in a rupee account it is ignored', () => {
  const rows = [
    ['Transaction Amount: AED 45 Merchant Name: TEST RIDES Axis Bank Credit Card No. XX1234 Date & Time: 21-12-26, 18:22:10 IST Transaction Status: REVERSED', 45, 'Refund: TEST RIDES', 'AED'],
    ['We have received merchant credit refund on your ICICI Bank Credit Card XX1234 for INR 438.96 on December 21, 2026 from TEST PAY. We wish', 438.96, 'Refund: TEST PAY', undefined],
    ['We wish to inform you that the reversal of AED 18.53 has been done on your ICICI Bank Credit Card XX1234 on December 21, 2026. For any', 18.53, 'Refund: Credit Card', 'AED'],
  ]
  for (const [t, amount, who, cur] of rows) {
    const x = parseAlert('Dear Customer, ' + t, at, true)
    assert.deepEqual([x.dir, x.amount, x.who, x.date, x.cur], ['in', amount, who, D21, cur])
    assert.equal(parseAlert('Dear Customer, ' + t, at), null)
  }
})
// guess: the withdrawal twin of ICICI's published debit card email
test('ICICI debit card used at a machine', () => {
  const t = c => `Dear Customer, Cash withdrawal of ${c} 200.00 has been made at an ATM using your Debit Card linked to ICICI Bank Account XX123 on 21-Dec-26. Info: ATM*TEST ROAD .The available balance in your account is INR 48,210.55.`
  const a = parseAlert(t('INR'), at), b = parseAlert(t('AED'), at, true)
  assert.deepEqual([a.dir, a.amount, a.date, a.cash], ['out', 200, D21, true])
  assert.deepEqual([b.dir, b.amount, b.date, b.cash, b.cur], ['out', 200, D21, true, 'AED'])
})

test('shared wording holds nothing about the person', () => {
  const t = maskWording('Dear Asha Rao, Rs.1,250.50 has been remitted from your A/c XX4321 to MEERA STORES, Dadar (VPA meera.s@okaxis) on 21-Dec-26. Ref 635500000199. See https://x.example/a?id=77 or mail asha@example.com. आशा')
  assert.ok(!/asha|rao|meera|stores|dadar|okaxis|example|आशा|[0-8]/i.test(t), t)
  assert.ok(t.includes('Rs.9,999.99 has been remitted from your A/c X9999 to Xxxx Xxxx'), t)
  assert.ok(t.includes('99-Dec-99') && t.includes('Ref 999999999999'), t)
})

test('learning: a name next to the amount does not end up in the format', () => {
  const mail = (n, a, w) => `Dear ${n}, Rs ${a} moved out as debit to ${w} on 21-12-2026.`
  const d = disguise(mail('Asha Rao', '40.00', 'MEERA STORES')), [, amount, who, date] = d.match(/Rs ([\d.]+) .* to (.*) on (.*)\.$/)
  const pattern = buildFormat(d, { amount, phrase: 'moved out as debit', who, date })
  assert.ok(!/asha|rao|meera|[qzjvw]{6}/i.test(pattern), pattern)
  const x = readFormat({ dir: 'out', pattern }, mail('Vijay Kumar Singh', '75.00', 'TEA SHOP'), at)
  assert.deepEqual([x.amount, x.who, x.date], [75, 'TEA SHOP', '2026-12-21'])
})

test('a reminder to update an email address is not listed as unreadable', () => {
  assert.ok(isNotice('Update your email ID to receive transaction alerts'))
  assert.ok(!isNotice('Transaction alert: your account is debited'))
})
