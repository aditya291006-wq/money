// Reads bank transaction alerts from the signed-in user's Gmail and adds them to their entries.
// Secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET (the same Google client the app's sign-in uses),
// and optionally ANTHROPIC_API_KEY, which lets it learn alert formats it has not seen (learn.ts).
import { createClient } from 'npm:@supabase/supabase-js@2'
import { bankName, bodyText, findExisting, fromBank, istDate, looksLikeAlert, nextDay, parseAlert, QUERY, QUERY_IN, readFormat, typeFor } from './parse.js'
import { canLearn, learnFormat } from './learn.ts'

const APP = 'https://money-eta-topaz.vercel.app'
const REDIRECT = APP + '/'
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly'
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me/'
const PER_RUN = 120
const SALARY = 40000, LOOK_BACK = 60 // reading starts at the latest credit this big, looking back this many days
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
const read = (known: Format[], domain: string, text: string, ms: number) => {
  for (const f of known) if (f.domain === domain) { const x = readFormat(f, text, ms); if (x) return x }
  return parseAlert(text, ms)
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
    allowed: true, ready: !!(CID && SECRET), connected: !!link, expired: !!link?.expired, email: link?.email, since: link?.since, startKind: link?.start_kind, lastSync: link?.last_sync,
    unread: waiting.slice(0, 5).map(r => ({ subject: r.subject, received_at: r.received_at, bank: r.domain ? bankName(r.domain) : null })),
    learn: next && canLearn() && await learnsLeft(uid) ? bankName(next.domain) : null,
  }
}

async function access(link: { token_enc: string }) {
  return (await google({ grant_type: 'refresh_token', refresh_token: await open(link.token_enc) })).access_token as string
}

// Works out one unread email's format with AI, saves it for everyone at that bank, and lets the next sync read those emails.
async function learn(uid: string) {
  const link = await getLink(uid)
  if (!link || !canLearn() || !(await learnsLeft(uid))) return { learned: false, ...(await status(uid)) }
  const rows = must(await db.from('mail_seen').select('msg_id, domain').eq('user_id', uid).eq('result', 'unread').lt('tries', 1).order('received_at', { ascending: false }).limit(20))!
  const row = rows.find(r => r.domain)
  if (!row) return { learned: false, ...(await status(uid)) }
  const token = await access(link), m = await gmail(`messages/${row.msg_id}?format=full`, token)
  const text = bodyText(m.payload), ms = Number(m.internalDate)
  let learned = !!read(await formats([row.domain]), row.domain, text, ms) // a friend's email may have taught it already
  if (!learned) {
    const got = await learnFormat(text, ms)
    must(await db.from('mail_formats').insert({ user_id: uid, domain: row.domain, ok: got.kind === 'format', dir: got.kind === 'format' ? got.dir : null, pattern: got.kind === 'format' ? got.pattern : null, note: got.kind }))
    learned = got.kind === 'format'
    if (!learned) must(await db.from('mail_seen').update(got.kind === 'not-payment' ? { result: 'ignored', tries: 1 } : { tries: 1 }).eq('user_id', uid).eq('msg_id', row.msg_id))
  }
  if (learned) {
    must(await db.from('mail_seen').delete().eq('user_id', uid).eq('result', 'unread').eq('domain', row.domain))
    // the salary may have been in the wording just learned
    let start = {}
    if (link.start_kind === 'month') {
      const found = await findSalary(token)
      const added = must(await db.from('mail_seen').select('msg_id').eq('user_id', uid).eq('result', 'added').limit(1))!
      if (found && (found.since < link.since || !added.length)) start = found
    }
    must(await db.from('mail_links').update({ ...start, last_sync: null }).eq('user_id', uid)) // look at those emails again
  }
  return { learned, ...(await status(uid)) }
}

type Start = { since: string; since_at: string | null; start_kind: 'statement' | 'salary' | 'month' }
async function listIds(q: string, token: string, max = Infinity) {
  const ids: string[] = []
  let page = ''
  do {
    const j = await gmail(`messages?maxResults=500&q=${encodeURIComponent(q)}${page ? '&pageToken=' + page : ''}`, token)
    for (const m of j.messages ?? []) ids.push(m.id)
    page = j.nextPageToken ?? ''
  } while (page && ids.length < max)
  return ids.slice(0, max)
}

// The latest credit of SALARY or more, so the balance begins with the money that came in. Gmail lists newest first.
async function findSalary(token: string): Promise<Start | null> {
  const ids = await listIds(`${QUERY_IN} after:${Math.floor(Date.now() / 1000) - LOOK_BACK * 86400}`, token, 400)
  for (let i = 0; i < ids.length; i += 20) {
    const mails = (await Promise.all(ids.slice(i, i + 20).map(id => gmail(`messages/${id}?format=full`, token))))
      .map(m => ({ m, ms: Number(m.internalDate), domain: fromBank(m.payload?.headers ?? []) as string | null })).filter(x => x.domain).sort((a, b) => b.ms - a.ms)
    const known = await formats([...new Set(mails.map(x => x.domain!))])
    for (const { m, ms, domain } of mails) {
      const x = read(known, domain!, bodyText(m.payload), ms)
      if (x && x.dir === 'in' && x.amount >= SALARY) return { since: x.date, since_at: new Date(ms).toISOString(), start_kind: 'salary' }
    }
  }
  return null
}

// After the last imported statement if there is one (it already covers earlier days), else the salary, else this month.
async function findStart(uid: string, token: string): Promise<Start> {
  const today = istDate(Date.now()), earliest = istDate(Date.now() - LOOK_BACK * 864e5)
  const last = must(await db.from('entries').select('date').eq('user_id', uid).eq('src', 'stmt').eq('deleted', false).order('date', { ascending: false }).limit(1))!
  if (last.length) {
    const next = nextDay(last[0].date)
    return { since: next < earliest ? earliest : next > today ? today : next, since_at: null, start_kind: 'statement' }
  }
  return await findSalary(token) ?? { since: today.slice(0, 8) + '01', since_at: null, start_kind: 'month' }
}

async function connect(uid: string, code: string) {
  let tok
  try { tok = await google({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT }) }
  catch (e) { console.error(String(e)); throw new Fail('Google did not accept the connection. Please tap Connect again.') }
  if (!String(tok.scope).split(' ').includes(SCOPE) || !tok.refresh_token) throw new Fail('Gmail permission was not given. Connect again and allow reading email.')
  const { emailAddress } = await gmail('profile', tok.access_token)
  const old = await getLink(uid), same = old?.email === emailAddress
  // connecting the same Gmail again carries on from where it was
  const start: Start = same ? { since: old.since, since_at: old.since_at, start_kind: old.start_kind } : await findStart(uid, tok.access_token)
  must(await db.from('mail_links').upsert({ user_id: uid, email: emailAddress, token_enc: await seal(tok.refresh_token), ...start, expired: false, last_sync: same ? old.last_sync : null }))
  return status(uid)
}

async function disconnect(uid: string) {
  const link = await getLink(uid)
  if (link) {
    try { await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token: await open(link.token_enc) }) }) } catch (e) { console.error('revoke', String(e)) }
    must(await db.from('mail_links').delete().eq('user_id', uid))
  }
  return status(uid)
}

async function sync(uid: string) {
  const link = await getLink(uid)
  if (!link) throw new Fail('Gmail is not connected.')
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
  const ids = await listIds(`${QUERY} after:${Math.floor(from / 1000)}`, token)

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
    const mails = msgs.map(m => { const headers = m.payload?.headers ?? []; return { m, headers, ms: Number(m.internalDate), domain: fromBank(headers) as string | null } })
    const known = await formats([...new Set(mails.map(x => x.domain).filter(Boolean))] as string[])
    const rows = new Map<string, Record<string, unknown>>(), log = []
    for (const { m, headers, ms, domain } of mails) {
      const rec = { user_id: uid, msg_id: m.id, received_at: new Date(ms).toISOString(), result: 'ignored', entry_id: null as string | null, subject: null as string | null, domain }
      log.push(rec)
      const text = bodyText(m.payload), x = domain ? read(known, domain, text, ms) : null
      if (!x) {
        if (!looksLikeAlert(text)) continue // offers, OTPs, card bills
        rec.result = 'unread'
        rec.subject = (domain ? '' : 'Not confirmed as a bank: ') + String(headers.find((h: { name: string }) => h.name.toLowerCase() === 'subject')?.value ?? '').replace(/\d{3,}/g, '…').slice(0, 120)
        continue
      }
      if (x.date < link.since || (link.since_at && ms < Date.parse(link.since_at))) continue
      const hit = findExisting(x, existing, used)
      if (hit) { used.add(hit.id); rec.result = 'matched'; rec.entry_id = hit.id; continue }
      const id = x.rrn ? 'm-' + x.rrn : 'm-g' + m.id
      rec.result = 'added'; rec.entry_id = id
      if (!rows.has(id)) rows.set(id, { user_id: uid, id, type: typeFor(x), amount: x.amount, date: x.date, ts: rec.received_at, note: x.who, src: 'mail' })
    }
    // ignoreDuplicates: an entry the user already edited or deleted is never brought back
    if (rows.size) added.push(...must(await db.from('entries').upsert([...rows.values()], { onConflict: 'user_id,id', ignoreDuplicates: true }).select('id'))!.map(r => r.id))
    must(await db.from('mail_seen').upsert(log, { onConflict: 'user_id,msg_id', ignoreDuplicates: true }))
  }
  const more = fresh.length > batch.length
  must(await db.from('mail_links').update({ expired: false, ...(more ? {} : { last_sync: startedAt }) }).eq('user_id', uid))
  return { added, more, ...(await status(uid)) }
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  try {
    const { data: { user } } = await db.auth.getUser((req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, ''))
    if (!user) return json({ error: 'Please sign in again.' }, 401)
    const body = await req.json().catch(() => ({}))
    if (body.action === 'status') return json(await status(user.id))
    if (body.action === 'disconnect') return json(await disconnect(user.id))
    if (!CID || !SECRET) throw new Fail('The Google keys are not saved in Supabase yet.')
    if (body.action === 'start') {
      if (typeof body.state !== 'string' || body.state.length < 20) return json({ error: 'Bad request' }, 400)
      return json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: CID, redirect_uri: REDIRECT, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent select_account', state: body.state }) })
    }
    if (body.action === 'connect') return json(await connect(user.id, String(body.code ?? '')))
    if (body.action === 'sync') return json(await sync(user.id))
    if (body.action === 'learn') return json(await learn(user.id))
    return json({ error: 'Bad request' }, 400)
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, 422)
    console.error(e)
    return json({ error: 'Something went wrong while reading bank emails.' }, 500)
  }
})
