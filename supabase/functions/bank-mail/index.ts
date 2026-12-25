// Reads bank transaction alerts from the signed-in user's Gmail and adds them to their entries.
// Secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET (the same Google client the app's sign-in uses),
// and optionally ANTHROPIC_API_KEY, which lets it learn alert formats it has not seen (learn.ts).
import { createClient } from 'npm:@supabase/supabase-js@2'
import { bankName, bodyText, findExisting, fromBank, isCardBill, isNotice, istDate, looksLikeAlert, maskWording, parseAlert, QUERY, QUERY_AED, rateOn, readFormat, statementDays, toAed, typeFor } from './parse.js'
import { canLearn, learnFormat } from './learn.ts'
import { pushes } from './push.ts'

const APP = 'https://money-eta-topaz.vercel.app'
const REDIRECT = APP + '/'
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly'
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me/'
const PER_RUN = 120
// Offer people to share the masked wording of alerts the app cannot read. Off until the app's owner says yes.
const SHARE_ON = false
const SAMPLES_PER_RUN = 5
const LEARN_PER_USER = 8, LEARN_PER_DAY = 40 // AI calls in 24 hours, to keep the cost small

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const CID = Deno.env.get('GOOGLE_CLIENT_ID')?.trim() ?? '', SECRET = Deno.env.get('GOOGLE_CLIENT_SECRET')?.trim() ?? ''

const cors = { 'Access-Control-Allow-Origin': APP, 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin' }
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
class Fail extends Error {}
const must = <T>(r: { data: T; error: unknown }): T => { if (r.error) throw r.error; return r.data }

// ---- the Gmail token is encrypted before it is stored ----
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u)), unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0))
const key = async () => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', new TextEncoder().encode('bank-mail:' + SECRET)), 'AES-GCM', false, ['encrypt', 'decrypt'])
async function seal(s: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  return b64(iv) + '.' + b64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), new TextEncoder().encode(s))))
}
async function open(s: string) {
  const [iv, data] = s.split('.').map(unb64)
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await key(), data))
}

const push = pushes({ db, seal, open, app: APP })

async function google(params: Record<string, string>) {
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ client_id: CID, client_secret: SECRET, ...params }) })
  const j = await r.json()
  if (!r.ok) throw Object.assign(new Error('google token: ' + j.error), { code: j.error })
  return j
}
async function gmail(path: string, token: string) {
  const r = await fetch(GMAIL + path, { headers: { Authorization: 'Bearer ' + token } })
  const j = await r.json()
  if (!r.ok) {
    console.error('gmail', r.status, j.error?.status)
    if (r.status === 403 && /has not been used|disabled/i.test(j.error?.message ?? '')) throw new Fail('The Gmail API is not switched on in Google Cloud yet.')
    throw new Fail('Gmail did not answer properly. Try again in a minute.')
  }
  return j
}

async function getLink(uid: string) { return must(await db.from('mail_links').select('*').eq('user_id', uid).maybeSingle()) }

type Format = { domain: string; dir: 'in' | 'out'; pattern: string }
async function formats(domains: string[]): Promise<Format[]> {
  return domains.length ? must(await db.from('mail_formats').select('domain, dir, pattern').eq('ok', true).in('domain', domains)) as Format[] : []
}
const read = (known: Format[], domain: string, text: string, ms: number, aed: boolean) => {
  for (const f of known) if (f.domain === domain) { const x = readFormat(f, text, ms); if (x) return x }
  return parseAlert(text, ms, aed)
}

// Is this account kept in dirhams? Rupee payments are then converted before they are added.
async function inAed(uid: string) {
  return must(await db.from('user_settings').select('currency').eq('user_id', uid).maybeSingle())?.currency === 'AED'
}
// Rupees for one dirham, day by day. Without a rate nothing is added, and the same emails are read again next time.
async function aedRates(first: string): Promise<{ date: string; rate: number }[]> {
  const from = new Date(Date.parse(first) - 10 * 864e5).toISOString().slice(0, 10)
  try {
    const r = await fetch(`https://api.frankfurter.dev/v2/rates?from=${from}&base=AED&quotes=INR`, { signal: AbortSignal.timeout(15e3) })
    if (!r.ok) throw new Error('status ' + r.status)
    const rows = (await r.json()).filter((x: { quote: string; rate: number }) => x.quote === 'INR' && x.rate > 5 && x.rate < 100)
    if (!rows.length) throw new Error('no rates')
    return rows.sort((a: { date: string }, b: { date: string }) => a.date < b.date ? -1 : 1)
  } catch (e) {
    console.error('rates', String(e))
    throw new Fail('Couldn’t get the exchange rate, so no bank emails were added. The app will try again.')
  }
}

async function learnsLeft(uid: string) {
  const day = must(await db.from('mail_formats').select('user_id').gte('created_at', new Date(Date.now() - 864e5).toISOString()).limit(1000))!
  return day.length < LEARN_PER_DAY && day.filter(r => r.user_id === uid).length < LEARN_PER_USER
}

async function status(uid: string) {
  const link = await getLink(uid)
  const waiting = link ? must(await db.from('mail_seen').select('subject, received_at, domain, tries').eq('user_id', uid).eq('result', 'unread').order('received_at', { ascending: false }).limit(200))! : []
  const next = waiting.find(r => r.domain && r.tries < 1)
  return {
    allowed: true, ready: !!(CID && SECRET), connected: !!link, expired: !!link?.expired, email: link?.email, since: link?.since, lastSync: link?.last_sync,
    ...(SHARE_ON && link ? { share: link.share } : {}),
    unread: waiting.slice(0, 5).map(r => ({ subject: r.subject, received_at: r.received_at, bank: r.domain ? bankName(r.domain) : null })),
    push: await push.offer(uid).catch(e => { console.error('push offer', e?.message); return null }), // never let this stop bank emails
    learn: next && SHARE_ON && link?.share && canLearn() && await learnsLeft(uid) ? bankName(next.domain) : null,
  }
}

async function access(link: { token_enc: string }) {
  return (await google({ grant_type: 'refresh_token', refresh_token: await open(link.token_enc) })).access_token as string
}

// Works out one unread email's format with AI, saves it for everyone at that bank, and lets the next sync read those emails.
async function learn(uid: string) {
  const link = await getLink(uid)
  if (!link || !SHARE_ON || !link.share || !canLearn() || !(await learnsLeft(uid))) return { learned: false, ...(await status(uid)) }
  const rows = must(await db.from('mail_seen').select('msg_id, domain').eq('user_id', uid).eq('result', 'unread').lt('tries', 1).order('received_at', { ascending: false }).limit(20))!
  const row = rows.find(r => r.domain)
  if (!row) return { learned: false, ...(await status(uid)) }
  const m = await gmail(`messages/${row.msg_id}?format=full`, await access(link))
  const text = bodyText(m.payload), ms = Number(m.internalDate)
  let learned = !!read(await formats([row.domain]), row.domain, text, ms, await inAed(uid)) // a friend's email may have taught it already
  if (!learned) {
    const got = await learnFormat(text, ms)
    must(await db.from('mail_formats').insert({ user_id: uid, domain: row.domain, ok: got.kind === 'format', dir: got.kind === 'format' ? got.dir : null, pattern: got.kind === 'format' ? got.pattern : null, note: got.kind }))
    learned = got.kind === 'format'
    if (!learned) must(await db.from('mail_seen').update(got.kind === 'not-payment' ? { result: 'ignored', tries: 1 } : { tries: 1 }).eq('user_id', uid).eq('msg_id', row.msg_id))
  }
  if (learned) {
    must(await db.from('mail_seen').delete().eq('user_id', uid).eq('result', 'unread').eq('domain', row.domain))
    must(await db.from('mail_links').update({ last_sync: null }).eq('user_id', uid)) // look at those emails again
  }
  return { learned, ...(await status(uid)) }
}

async function listIds(q: string, token: string) {
  const ids: string[] = []
  let page = ''
  do {
    const j = await gmail(`messages?maxResults=500&q=${encodeURIComponent(q)}${page ? '&pageToken=' + page : ''}`, token)
    for (const m of j.messages ?? []) ids.push(m.id)
    page = j.nextPageToken ?? ''
  } while (page)
  return ids
}

async function connect(uid: string, code: string) {
  let tok
  try { tok = await google({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT }) }
  catch (e) { console.error(String(e)); throw new Fail('Google did not accept the connection. Please tap Connect again.') }
  if (!String(tok.scope).split(' ').includes(SCOPE) || !tok.refresh_token) throw new Fail('Gmail permission was not given. Connect again and allow reading email.')
  const { emailAddress } = await gmail('profile', tok.access_token)
  const old = await getLink(uid), same = old?.email === emailAddress
  // begin at the 1st of this month; connecting the same Gmail again carries on from where it was
  const since = same ? old.since : istDate(Date.now()).slice(0, 8) + '01'
  must(await db.from('mail_links').upsert({ user_id: uid, email: emailAddress, token_enc: await seal(tok.refresh_token), since, expired: false, last_sync: same ? old.last_sync : null }))
  return status(uid)
}

async function disconnect(uid: string) {
  const link = await getLink(uid)
  if (link) {
    try { await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token: await open(link.token_enc) }) }) } catch (e) { console.error('revoke', String(e)) }
    must(await db.from('mail_samples').delete().eq('user_id', uid))
    must(await db.from('mail_links').delete().eq('user_id', uid))
  }
  return status(uid)
}

// The person's own choice. Turning it off also removes what they shared.
async function share(uid: string, on: boolean) {
  if (!SHARE_ON) throw new Fail('This is not available yet.')
  must(await db.from('mail_links').update({ share: on }).eq('user_id', uid))
  if (on) {
    // read the ones waiting again, now keeping their wording
    must(await db.from('mail_seen').delete().eq('user_id', uid).eq('result', 'unread'))
    must(await db.from('mail_links').update({ last_sync: null }).eq('user_id', uid))
  } else must(await db.from('mail_samples').delete().eq('user_id', uid))
  return status(uid)
}

async function sync(uid: string) {
  const link = await getLink(uid)
  if (!link) throw new Fail('Gmail is not connected.')
  const aed = await inAed(uid)
  const startedAt = new Date().toISOString()
  let token: string
  try { token = await access(link) }
  catch (e) {
    if ((e as { code?: string }).code !== 'invalid_grant') throw e
    must(await db.from('mail_links').update({ expired: true }).eq('user_id', uid))
    return { added: [], ...(await status(uid)) }
  }

  // look back 3 days before the last check so a late email is not missed
  const from = Math.max(Date.parse(link.since + 'T00:00:00+05:30'), link.last_sync ? Date.parse(link.last_sync) - 3 * 864e5 : 0)
  const ids = await listIds(`${aed ? QUERY_AED : QUERY} after:${Math.floor(from / 1000)}`, token)

  const seen = new Set<string>()
  for (let i = 0; i < ids.length; i += 100) must(await db.from('mail_seen').select('msg_id').eq('user_id', uid).in('msg_id', ids.slice(i, i + 100)))!.forEach(r => seen.add(r.msg_id))
  const fresh = ids.filter(i => !seen.has(i)).reverse(), batch = fresh.slice(0, PER_RUN)

  const msgs = []
  for (let i = 0; i < batch.length; i += 10) msgs.push(...await Promise.all(batch.slice(i, i + 10).map(id => gmail(`messages/${id}?format=full`, token))))
  msgs.sort((a, b) => Number(a.internalDate) - Number(b.internalDate))

  const added: string[] = []
  if (msgs.length) {
    const existing = must(await db.from('entries').select('id,type,amount,date,note,src').eq('user_id', uid).eq('deleted', false).gte('date', istDate(from - 7 * 864e5)).limit(1000))!
    const done = must(await db.from('mail_seen').select('entry_id').eq('user_id', uid).eq('result', 'matched').limit(1000))!
    const used = new Set<string>(done.map(r => r.entry_id))
    const mails = msgs.map(m => { const headers = m.payload?.headers ?? []; return { m, headers, ms: Number(m.internalDate), domain: fromBank(headers, aed) as string | null } })
    const known = await formats([...new Set(mails.map(x => x.domain).filter(Boolean))] as string[])
    const covered = statementDays(existing)
    const rows = new Map<string, Record<string, unknown>>(), log = [], samples = []
    const rates = aed ? await aedRates(istDate(from)) : []
    for (const { m, headers, ms, domain } of mails) {
      const rec = { user_id: uid, msg_id: m.id, received_at: new Date(ms).toISOString(), result: 'ignored', entry_id: null as string | null, subject: null as string | null, domain }
      log.push(rec)
      const text = bodyText(m.payload), got = domain ? read(known, domain, text, ms, aed) : null
      if (!got) {
        if (isNotice(headers.find((h: { name: string }) => h.name.toLowerCase() === 'subject')?.value ?? '') || !looksLikeAlert(text, aed)) continue // offers, OTPs, card bills
        rec.result = 'unread'
        rec.subject = (domain ? '' : 'Not confirmed as a bank: ') + String(headers.find((h: { name: string }) => h.name.toLowerCase() === 'subject')?.value ?? '').replace(/\d{3,}/g, '…').slice(0, 120)
        if (SHARE_ON && link.share && domain && samples.length < SAMPLES_PER_RUN) samples.push({ user_id: uid, msg_id: m.id, domain, wording: maskWording(text) })
        continue
      }
      if (got.date < link.since) continue
      if (aed && isCardBill(got)) continue // the card's spends are already in, so its bill is not a second payment
      const x = aed ? toAed(got, rates) : got
      const hit = findExisting(x, existing, used)
      if (hit) { used.add(hit.id); rec.result = 'matched'; rec.entry_id = hit.id; continue }
      if (covered.has(x.date)) continue // the statement has that whole day, so this was left out or deleted on purpose
      const type = typeFor(got)
      const id = x.rrn ? 'm-' + x.rrn : 'm-g' + m.id
      rec.result = 'added'; rec.entry_id = id
      if (!rows.has(id)) rows.set(id, { user_id: uid, id, type, amount: x.amount, date: x.date, ts: rec.received_at, note: x.who, src: 'mail', ...(x.memo ? { memo: x.memo } : {}) })
    }
    // ignoreDuplicates: an entry the user already edited or deleted is never brought back
    if (rows.size) added.push(...must(await db.from('entries').upsert([...rows.values()], { onConflict: 'user_id,id', ignoreDuplicates: true }).select('id'))!.map(r => r.id))
    must(await db.from('mail_seen').upsert(log, { onConflict: 'user_id,msg_id', ignoreDuplicates: true }))
    // never let this stop the person's payments from being added
    if (samples.length) { const { error } = await db.from('mail_samples').upsert(samples, { onConflict: 'user_id,msg_id', ignoreDuplicates: true }); if (error) console.error('samples', error.message) }
  }
  const more = fresh.length > batch.length
  must(await db.from('mail_links').update({ expired: false, ...(more ? {} : { last_sync: startedAt }) }).eq('user_id', uid))
  return { added, more, ...(await status(uid)) }
}

// Called every 5 minutes by the database (supabase/background-schedule.sql): reads new bank emails with the app closed, then notifies.
async function background() {
  const c = await push.config(), news = new Map<string, { ids: string[]; expired: boolean }>()
  const links = must(await db.from('mail_links').select('user_id').eq('expired', false).order('last_sync', { ascending: true, nullsFirst: true }))!.filter(l => push.allows(c, l.user_id))
  const until = Date.now() + 90e3 // whoever is left goes first next time
  for (let i = 0; i < links.length && Date.now() < until; i += 4) await Promise.all(links.slice(i, i + 4).map(async ({ user_id }) => {
    try { const r = await sync(user_id); news.set(user_id, { ids: r.added, expired: !!r.expired }) }
    catch (e) { console.error('background', e instanceof Error ? e.message : JSON.stringify(e)) }
  }))
  return { read: news.size, sent: await push.deliver(news) }
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  try {
    const cronKey = req.headers.get('x-cron-key')
    if (cronKey) {
      if (cronKey !== (await push.config()).cron_key) return json({ error: 'Not allowed' }, 401)
      return json(await background())
    }
    const body = await req.json().catch(() => ({}))
    if (body.action === 'sort') return json({ ok: await push.sort(body.pass, body.to) }) // from a notification, which has no sign-in
    const { data: { user } } = await db.auth.getUser((req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, ''))
    if (!user) return json({ error: 'Please sign in again.' }, 401)
    if (body.action === 'status') return json(await status(user.id))
    if (body.action === 'push-on') {
      const r = await push.on(user.id, body.sub)
      if (!r) throw new Fail('This phone couldn’t be added.')
      return json(r)
    }
    if (body.action === 'push-off') return json(await push.off(user.id, body.endpoint))
    if (body.action === 'push-set') return json(await push.choose(user.id, body.endpoint, body.choices))
    if (body.action === 'push-test') return json(await push.test(user.id, body.endpoint))
    if (body.action === 'disconnect') return json(await disconnect(user.id))
    if (!CID || !SECRET) throw new Fail('The Google keys are not saved in Supabase yet.')
    if (body.action === 'start') {
      if (typeof body.state !== 'string' || body.state.length < 20) return json({ error: 'Bad request' }, 400)
      return json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: CID, redirect_uri: REDIRECT, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent select_account', state: body.state }) })
    }
    if (body.action === 'connect') return json(await connect(user.id, String(body.code ?? '')))
    if (body.action === 'sync') return json(await sync(user.id))
    if (body.action === 'share') return json(await share(user.id, body.on === true))
    if (body.action === 'learn') return json(await learn(user.id))
    return json({ error: 'Bad request' }, 400)
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, 422)
    console.error(e)
    return json({ error: 'Something went wrong while reading bank emails.' }, 500)
  }
})
