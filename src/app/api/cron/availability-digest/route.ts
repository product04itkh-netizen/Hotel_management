import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import khData from '@/data/kh-holidays.json'
import {
  WEEKS, addDays, dowMon, phnomPenhToday, buildBranchCalendar, buildCaption, weekendCheck,
  type AvailBranch, type AvailHouse, type AvailReservation, type BranchCalendar,
} from '@/lib/availability'
import { renderCalendar } from '@/lib/availabilityImage'

// Tells the marketing team which dates are still open, so they can post about them.
//
//   Monday    always  one calendar picture per branch (4 weeks) + a short caption
//   Thursday  only if the coming Saturday is still open somewhere: a short text
//   other days  nothing — availability rarely changes day to day, a daily message
//               would be noise
//
// Runs once a day (see vercel.json) and decides by weekday, so it stays inside the
// Vercel Hobby limit of one run per day per cron. Shows no guest names, payments
// or revenue: only open / booked.
//
// - Sends to the marketing group (MARKETING_CHAT) and the operations chat from Settings, once each: the
//   send is claimed in `availability_digests` BEFORE posting so a
//   retried run cannot double-post; a failed send releases the claim.
// - `?dry=1`            report what would be sent, send nothing, claim nothing
// - `?kind=plan|weekend` send that message now regardless of the weekday
// - `?image=Kampot`     return that branch's calendar as a PNG (no sending)

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

type Kind = 'plan' | 'weekend'

/** "Onlyone support marketing" group. Set MARKETING_TELEGRAM_CHAT_ID on Vercel to change it without a deploy of code. */
const MARKETING_CHAT = process.env.MARKETING_TELEGRAM_CHAT_ID || '-5372034164'

async function loadCalendars(admin: ReturnType<typeof createAdminClient>, today: string): Promise<BranchCalendar[]> {
  const start = addDays(today, -dowMon(today))
  const end = addDays(start, WEEKS * 7)
  const [{ data: branches, error: bErr }, { data: houses, error: hErr }, { data: res, error: rErr }] = await Promise.all([
    admin.from('branches').select('id, location').order('location'),
    admin.from('houses').select('id, branch_id, name, capacity, base_rate_per_night, status'),
    admin.from('reservations').select('house_id, check_in_date, check_out_date, status')
      .lt('check_in_date', end).gt('check_out_date', start).limit(5000),
  ])
  const err = bErr ?? hErr ?? rErr
  if (err) throw new Error(err.message)

  // Holidays for every year the 4-week window touches.
  const years = (khData as any).years as Record<string, Record<string, string>>
  const holidays: Record<string, string> = { ...(years[start.slice(0, 4)] ?? {}), ...(years[end.slice(0, 4)] ?? {}) }

  const out: BranchCalendar[] = []
  for (const b of (branches ?? []) as AvailBranch[]) {
    const cal = buildBranchCalendar({
      branch: b, houses: (houses ?? []) as AvailHouse[], reservations: (res ?? []) as AvailReservation[], holidays, today,
    })
    if (cal) out.push(cal)
  }
  // Kampot first, as agreed; the rest alphabetical.
  return out.sort((a, b) => (a.name === 'Kampot' ? -1 : b.name === 'Kampot' ? 1 : a.name.localeCompare(b.name)))
}

async function tg(token: string, method: string, body: BodyInit, json = false): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', body, ...(json ? { headers: { 'Content-Type': 'application/json' } } : {}),
    })
    const j = await res.json()
    return j.ok ? { ok: true } : { ok: false, error: j.description ?? 'Telegram API error' }
  } catch (e) { return { ok: false, error: String(e) } }
}

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ ok: false, error: 'CRON_SECRET is not set on this deployment' }, { status: 500 })
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }

  const q = request.nextUrl.searchParams
  const dry = q.get('dry') === '1'
  let admin
  try { admin = createAdminClient() } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 })
  }

  const today = phnomPenhToday()
  let calendars: BranchCalendar[]
  try { calendars = await loadCalendars(admin, today) } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 })
  }
  if (calendars.length === 0) return NextResponse.json({ ok: true, today, note: 'no sellable houses found' })

  const imageFor = q.get('image')
  if (imageFor) {
    const cal = calendars.find(c => c.name.toLowerCase() === imageFor.toLowerCase())
    if (!cal) return NextResponse.json({ ok: false, error: `no branch named ${imageFor}` }, { status: 404 })
    return renderCalendar(cal, today)
  }

  const forced = q.get('kind')
  if (forced && forced !== 'plan' && forced !== 'weekend') {
    return NextResponse.json({ ok: false, error: 'kind must be plan or weekend' }, { status: 400 })
  }
  const dow = dowMon(today)
  const kind: Kind | null = (forced as Kind | null) ?? (dow === 0 ? 'plan' : dow === 3 ? 'weekend' : null)
  if (!kind) return NextResponse.json({ ok: true, today, sent: [], note: 'nothing is scheduled for today (plan = Monday, weekend check = Thursday)' })

  const weekend = weekendCheck(today, calendars)
  if (kind === 'weekend' && !forced && !weekend?.anyOpen) {
    return NextResponse.json({ ok: true, today, sent: [], note: 'the coming Saturday is fully booked — no weekend message needed' })
  }
  const caption = buildCaption(today, calendars)
  const forDate = kind === 'weekend' ? (weekend?.date ?? today) : today

  // Two audiences: the marketing group, and the operations chat(s) each branch has
  // set in Settings. All post with the hotel's existing bot (a member of each group).
  // Keyed by chat id, so a chat shared by both branches is sent to once.
  const { data: settings, error: sErr } = await admin.from('hotel_settings')
    .select('telegram_bot_token, telegram_chat_id').eq('telegram_enabled', true)
  if (sErr) return NextResponse.json({ ok: false, error: sErr.message }, { status: 500 })
  const token = (settings ?? []).map(s => s.telegram_bot_token).find(Boolean)
  const targets = new Map<string, { token: string; chat: string }>()
  if (token) {
    targets.set(MARKETING_CHAT, { token, chat: MARKETING_CHAT })
    for (const s of settings ?? []) {
      if (s.telegram_chat_id) targets.set(String(s.telegram_chat_id), { token: s.telegram_bot_token || token, chat: String(s.telegram_chat_id) })
    }
  }
  if (targets.size === 0) return NextResponse.json({ ok: true, today, kind, sent: [], note: 'no branch has Telegram enabled with a bot token' })

  if (dry) {
    return NextResponse.json({
      ok: true, dry, today, kind, forDate, chats: [...targets.values()].map(t => t.chat),
      willSend: kind === 'plan' ? `${calendars.length} calendar images + caption` : 'text message',
      caption: kind === 'plan' ? caption : undefined, weekend: kind === 'weekend' ? weekend : undefined,
    })
  }

  // Render once, send to every chat.
  let photos: ArrayBuffer[] = []
  if (kind === 'plan') {
    try { photos = await Promise.all(calendars.map(c => renderCalendar(c, today).arrayBuffer())) } catch (e) {
      return NextResponse.json({ ok: false, error: `could not draw the calendar: ${String(e)}` }, { status: 500 })
    }
  }

  const sent: string[] = [], already: string[] = [], failed: { chat: string; error: string }[] = []
  for (const t of targets.values()) {
    const { error: claimErr } = await admin.from('availability_digests').insert({ kind, for_date: forDate, chat_id: t.chat })
    if (claimErr) {
      if (claimErr.code === '23505') { already.push(t.chat); continue }
      failed.push({ chat: t.chat, error: `could not record the send: ${claimErr.message}` }); continue
    }

    let res: { ok: boolean; error?: string }
    if (kind === 'plan') {
      const form = new FormData()
      form.append('chat_id', t.chat)
      form.append('media', JSON.stringify(photos.map((_, i) => ({
        type: 'photo', media: `attach://p${i}`, ...(i === 0 ? { caption } : {}),
      }))))
      photos.forEach((buf, i) => form.append(`p${i}`, new Blob([buf], { type: 'image/png' }), `${calendars[i].name.replace(/\s+/g, '_')}.png`))
      res = await tg(t.token, 'sendMediaGroup', form)
    } else {
      res = await tg(t.token, 'sendMessage', JSON.stringify({ chat_id: t.chat, text: weekend!.text }), true)
    }
    if (res.ok) { sent.push(t.chat); continue }
    await admin.from('availability_digests').delete().eq('kind', kind).eq('for_date', forDate).eq('chat_id', t.chat)
    failed.push({ chat: t.chat, error: res.error ?? 'Telegram refused the message' })
  }
  return NextResponse.json({ ok: failed.length === 0, today, kind, forDate, sent, alreadySent: already, failed })
}
