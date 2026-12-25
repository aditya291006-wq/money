// Phone notifications: which phones get them, and sending them. The wording is in notices.js.
import webpush from 'npm:web-push@3.6.7'
import { eveningDue, eveningNotice, expiredNotice, india, isQuiet, okChoices, openBook, paymentNotices, pushHost, sundayDue, sundayNotice } from './notices.js'

type Notice = { title: string; body: string; tag: string; go: string; ask?: string }
type Sub = { endpoint: string; user_id: string; p256dh: string; auth: string; prefs: Record<string, boolean>; held: string[]; last_eve: string | null; last_sun: string | null }
type Config = { public_key: string | null; private_enc: string | null; everyone: boolean; testers: string[]; cron_key: string }
// deno-lint-ignore no-explicit-any
type Deps = { db: any; seal: (s: string) => Promise<string>; open: (s: string) => Promise<string>; app: string }
const MAX_PHONES = 10, ASK_DAYS = 2
const must = <T>(r: { data: T; error: unknown }): T => { if (r.error) throw r.error; return r.data }

export function pushes({ db, seal, open, app }: Deps) {
  const config = async () => must(await db.from('push_config').select('*').eq('id', 1).single()) as Config
  const allows = (c: Config, uid: string) => c.everyone || c.testers.includes(uid)

  // The key pair that proves messages come from this app. Made once, the first time it is needed.
  async function keys(c: Config) {
    if (!c.public_key) {
      const k = webpush.generateVAPIDKeys()
      must(await db.from('push_config').update({ public_key: k.publicKey, private_enc: await seal(k.privateKey) }).eq('id', 1).is('public_key', null))
      c = await config()
    }
    return { publicKey: c.public_key!, privateKey: await open(c.private_enc!) }
  }

  // null means notifications are not offered to this person yet
  async function offer(uid: string) {
    const c = await config()
    return allows(c, uid) ? { key: (await keys(c)).publicKey } : null
  }

  async function send(sub: Sub, n: Notice) {
    const { ask, ...msg } = n
    // the buttons (Android only) carry a sealed pass that can sort this one payment and nothing else
    const pass = ask ? await seal(JSON.stringify({ use: 'sort', uid: sub.user_id, id: ask, until: Date.now() + ASK_DAYS * 864e5 })) : undefined
    const d = webpush.generateRequestDetails({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify({ ...msg, pass }), { vapidDetails: { subject: app, ...(await keys(await config())) }, TTL: 12 * 3600, urgency: 'high' })
    const { 'Content-Length': _, ...headers } = d.headers as Record<string, string>
    const r = await fetch(d.endpoint, { method: 'POST', headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v)])), body: d.body, redirect: 'manual', signal: AbortSignal.timeout(15e3) })
    await r.body?.cancel()
    if (r.status === 404 || r.status === 410) must(await db.from('push_subs').delete().eq('endpoint', sub.endpoint)) // the phone turned them off
    else if (!r.ok) console.error('push', new URL(sub.endpoint).hostname, r.status)
    return r.ok
  }

  const mine = async (uid: string, endpoint: unknown) => must(await db.from('push_subs').select('*').eq('user_id', uid).eq('endpoint', String(endpoint)).maybeSingle()) as Sub | null

  async function on(uid: string, s: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined) {
    const endpoint = String(s?.endpoint ?? ''), p256dh = String(s?.keys?.p256dh ?? ''), auth = String(s?.keys?.auth ?? '')
    if (endpoint.length > 1000 || !pushHost(endpoint) || !/^[\w-]{80,100}={0,2}$/.test(p256dh) || !/^[\w-]{16,32}={0,2}$/.test(auth) || !(await offer(uid))) return null
    const old = await mine(uid, endpoint)
    if (!old) {
      const { count, error } = await db.from('push_subs').select('endpoint', { count: 'exact', head: true }).eq('user_id', uid)
      if (error) throw error
      if (count >= MAX_PHONES) return null
      // a phone belongs to whoever is signed in on it now, so nothing of the person before is kept
      must(await db.from('push_subs').upsert({ endpoint, user_id: uid, p256dh, auth, prefs: okChoices(null), held: [], last_eve: null, last_sun: null }))
    } else if (old.p256dh !== p256dh || old.auth !== auth) must(await db.from('push_subs').update({ p256dh, auth }).eq('endpoint', endpoint))
    return { choices: okChoices(old?.prefs) }
  }
  async function choose(uid: string, endpoint: unknown, prefs: unknown) {
    const choices = okChoices(prefs)
    must(await db.from('push_subs').update({ prefs: choices }).eq('user_id', uid).eq('endpoint', String(endpoint)))
    return { choices }
  }
  async function off(uid: string, endpoint: unknown) { must(await db.from('push_subs').delete().eq('user_id', uid).eq('endpoint', String(endpoint))); return { off: true } }
  async function test(uid: string, endpoint: unknown) {
    const sub = await mine(uid, endpoint)
    return { sent: !!sub && await send(sub, { title: 'Notifications are on', body: 'New bank payments will show up like this.', tag: 'test', go: 'home' }) }
  }

  // A tap on Personal or Household on the notification itself. The sealed pass stands in for signing in.
  async function sort(pass: unknown, to: unknown) {
    if (to !== 'personal' && to !== 'household') return false
    let p
    try { p = JSON.parse(await open(String(pass))) } catch { return false }
    if (p.use !== 'sort' || !(p.until > Date.now())) return false
    // only a payment nobody has sorted yet
    must(await db.from('entries').update({ type: to, cat: null, ok: true, updated_at: new Date().toISOString() }).eq('user_id', p.uid).eq('id', p.id).eq('ok', false).eq('deleted', false).in('type', ['personal', 'household']))
    return true
  }

  async function book(uid: string) {
    const entries = []
    for (let from = 0; ; from += 1000) {
      const page = must(await db.from('entries').select('id,type,amount,date,ts,note,src,cat,ok').eq('user_id', uid).eq('deleted', false).order('id').range(from, from + 999))
      entries.push(...page)
      if (page.length < 1000) break
    }
    const s = must(await db.from('user_settings').select('prefs,categories,currency').eq('user_id', uid).maybeSingle())
    return openBook({ entries, prefs: s?.prefs, categories: s?.categories, currency: s?.currency })
  }

  // news: for each person, the entries just added in the background, and whether Google ended the connection
  async function deliver(news: Map<string, { ids: string[]; expired: boolean }>, now = Date.now()) {
    const c = await config(), today = india(now).day
    const subs = (must(await db.from('push_subs').select('*')) as Sub[]).filter(s => allows(c, s.user_id))
    let sent = 0
    for (const uid of new Set(subs.map(s => s.user_id))) {
      try {
        const fresh = news.get(uid), add = [...(fresh?.ids ?? []), ...(fresh?.expired ? ['expired'] : [])]
        let b: Awaited<ReturnType<typeof book>> | null = null
        for (const sub of subs.filter(s => s.user_id === uid)) {
          const ch = okChoices(sub.prefs), set = (x: Partial<Sub>) => db.from('push_subs').update(x).eq('endpoint', sub.endpoint).then(must)
          if (ch.quiet && isQuiet(now)) { if (add.length) await set({ held: [...new Set([...sub.held, ...add])].slice(-200) }); continue }
          const ids = [...new Set([...sub.held, ...add])], eve = ch.eve && eveningDue(now) && sub.last_eve !== today, sun = ch.sun && sundayDue(now) && sub.last_sun !== today
          if (!ids.length && !eve && !sun) continue
          // marked first: a message that fails to go out is better than the same one every 5 minutes
          await set({ held: [], ...(eve ? { last_eve: today } : {}), ...(sun ? { last_sun: today } : {}) })
          b ??= await book(uid)
          const list: (Notice | null)[] = paymentNotices(ids, b, ch, now) as Notice[]
          if (ids.includes('expired')) list.push(expiredNotice())
          if (eve) list.push(eveningNotice(b, ch, now))
          if (sun) list.push(sundayNotice(b, ch, now))
          for (const n of list) if (n && await send(sub, n)) sent++
        }
      } catch (e) { console.error('notify', e instanceof Error ? e.message : JSON.stringify(e)) } // one person's trouble never stops the others
    }
    return sent
  }

  return { config, allows, offer, on, off, choose, test, sort, deliver }
}
