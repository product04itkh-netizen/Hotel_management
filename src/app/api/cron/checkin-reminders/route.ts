import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendTelegramNotification, buildMessage } from '@/lib/telegram'
import { formatCurrency, formatTime12h } from '@/lib/utils'

// Runs once a day (see vercel.json) and tells each branch's Telegram chat which
// guests arrive in two days, so the team can prepare before they turn up.
//
// - Uses the service-role client: a cron has no signed-in user, and the
//   reminder log is not readable from the browser.
// - Each reservation is reminded once per check-in date. The log row is claimed
//   BEFORE sending, so a retried or overlapping run cannot double-send; if
//   Telegram refuses, the claim is released so the next run tries again. A
//   booking moved to a new date is reminded again for the new date.
// - `?dry=1` reports what would be sent without sending or claiming anything.

export const dynamic = 'force-dynamic'

const LEAD_DAYS = 2
const KIND = 'checkin_2d'
const TZ = 'Asia/Phnom_Penh'   // the hotels' local day, not the server's (UTC)

function localToday(): string {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date())
}
function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
function prettyDate(iso: string): string {
  return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  })
}
function nightsBetween(a: string, b: string): number {
  return Math.max(0, Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000))
}
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

export async function GET(request: NextRequest) {
  // Vercel sends "Authorization: Bearer <CRON_SECRET>" to cron invocations.
  // With no secret configured the route stays closed rather than open.
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ ok: false, error: 'CRON_SECRET is not set on this deployment' }, { status: 500 })
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }

  const dry = request.nextUrl.searchParams.get('dry') === '1'
  let admin
  try { admin = createAdminClient() } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 })
  }

  const today = localToday()
  const target = addDays(today, LEAD_DAYS)

  const { data: settingsRows, error: sErr } = await admin.from('hotel_settings')
    .select('branch_id, hotel_name, telegram_bot_token, telegram_chat_id, telegram_enabled, notification_events')
    .eq('telegram_enabled', true)
  if (sErr) return NextResponse.json({ ok: false, error: sErr.message }, { status: 500 })

  const report: any[] = []
  for (const s of settingsRows ?? []) {
    const label = s.hotel_name ?? s.branch_id
    if (!s.branch_id) { report.push({ branch: label, skipped: 'settings row has no branch' }); continue }
    const switchedOff = !(s.notification_events ?? []).includes('checkin_reminder')
    // A dry run still previews a branch whose switch is off, so the message can be reviewed first.
    if (switchedOff && !dry) { report.push({ branch: label, skipped: 'Check-in Reminder is switched off in Settings' }); continue }
    if (!s.telegram_bot_token || !s.telegram_chat_id) { report.push({ branch: label, skipped: 'Telegram bot token or chat is not set' }); continue }

    const { data: reservations, error: rErr } = await admin.from('reservations')
      .select('id, reservation_number, check_in_date, check_out_date, arrival_time, adults, children, pax_count, total_amount, deposit, special_requests, status, guest:guests(full_name, phone), house:houses(name, code), line_items:reservation_line_items(label, qty, sort_order)')
      .eq('branch_id', s.branch_id).eq('check_in_date', target).in('status', ['confirmed', 'pending'])
    if (rErr) { report.push({ branch: label, error: rErr.message }); continue }

    const previews: Record<string, string> = {}
    const sent: string[] = [], already: string[] = [], failed: { ref: string; error: string }[] = []
    for (const r of (reservations ?? []) as any[]) {
      const ref = r.reservation_number as string

      if (!dry) {
        const { error: claimErr } = await admin.from('reservation_reminders')
          .insert({ reservation_id: r.id, kind: KIND, for_date: r.check_in_date, branch_id: s.branch_id })
        if (claimErr) {
          if (claimErr.code === '23505') { already.push(ref); continue }   // already reminded
          failed.push({ ref, error: `could not record the reminder: ${claimErr.message}` }); continue
        }
      }

      const items = ((r.line_items ?? []) as any[]).slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
      const adults = Number(r.adults ?? 0), kids = Number(r.children ?? 0)
      const pax = r.pax_count != null ? Number(r.pax_count) : adults + kids
      const balance = Math.max(0, Number(r.total_amount ?? 0) - Number(r.deposit ?? 0))
      const data = {
        hotel_name: s.hotel_name ?? undefined,
        guest_name: r.guest?.full_name ?? 'Guest',
        phone: r.guest?.phone ?? undefined,
        house_name: r.house?.code ? `${r.house.name} (${r.house.code})` : r.house?.name ?? '—',
        check_in: prettyDate(r.check_in_date),
        check_out: prettyDate(r.check_out_date),
        arrival_time: r.arrival_time ? formatTime12h(r.arrival_time) : undefined,
        nights: nightsBetween(r.check_in_date, r.check_out_date),
        pax: kids > 0 ? `${pax} (${adults} adult${adults === 1 ? '' : 's'}, ${kids} child${kids === 1 ? '' : 'ren'})` : pax,
        add_ons: items.length ? clip(items.map(i => `• ${i.label}${Number(i.qty) > 1 ? ` ×${i.qty}` : ''}`).join('\n'), 800) : undefined,
        special_requests: r.special_requests ? clip(String(r.special_requests), 400) : undefined,
        balance_due: Number(r.total_amount ?? 0) > 0 && balance < 0.005 ? 'Fully paid' : formatCurrency(balance),
        reservation_number: ref,
      }

      if (dry) { sent.push(ref); previews[ref] = buildMessage('checkin_reminder', data); continue }
      const res = await sendTelegramNotification(s.telegram_bot_token, s.telegram_chat_id, { event: 'checkin_reminder', data })
      if (res.ok) { sent.push(ref); continue }
      // Release the claim so tomorrow's run (or a manual rerun) can try again.
      await admin.from('reservation_reminders').delete().eq('reservation_id', r.id).eq('kind', KIND).eq('for_date', r.check_in_date)
      failed.push({ ref, error: res.error ?? 'Telegram refused the message' })
    }
    report.push({ branch: label, checkInDate: target, ...(dry && switchedOff ? { note: 'switch is OFF in Settings — a real run would skip this branch' } : {}), [dry ? 'wouldSend' : 'sent']: sent, alreadyReminded: already, failed, ...(dry ? { previews } : {}) })
  }

  return NextResponse.json({ ok: true, dry, today, remindingForCheckIn: target, branches: report })
}
