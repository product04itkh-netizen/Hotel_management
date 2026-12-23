// Availability for the marketing team: which nights are open, per branch.
//
// Pure functions, no framework or database imports, so they can be tested on
// their own. The calendar image (availabilityImage.tsx), the Monday caption and
// the Thursday "weekend still open" text are all built from the structures here,
// so what the picture shows and what the caption says can never disagree.
//
// A calendar cell is a NIGHT: the cell for Sat 26 Dec means "can a guest
// check in on the 26th". Check-out day itself is free, matching how the app
// treats reservations (check_out_date is exclusive).

export const WEEKS = 4
/** Houses sleeping fewer than this (tents) are footnoted, not drawn. */
export const MIN_PAX_ON_CALENDAR = 4
/** Statuses that hold a house. Cancelled / checked-out / no-show free it. */
const HOLDING = ['confirmed', 'pending', 'checked_in']
/** House states in which it cannot be sold, so it must not be promoted. */
const UNSELLABLE = ['maintenance', 'closed', 'out_of_order']

export interface AvailHouse {
  id: string
  branch_id: string
  name: string
  capacity: number | null
  base_rate_per_night: number | null
  status: string | null
}
export interface AvailReservation {
  house_id: string | null
  check_in_date: string
  check_out_date: string
  status: string
}
export interface AvailBranch { id: string; location: string }

export interface CalHouse { id: string; label: string; pax: number; rate: number }
export interface CalCell {
  date: string
  num: number
  month: string
  first: boolean
  past: boolean
  today: boolean
  holiday: string | null
  /** one flag per entry of BranchCalendar.houses */
  booked: boolean[]
}
export interface CalSaturday { date: string; open: boolean[] }
export interface BranchCalendar {
  name: string
  houses: CalHouse[]
  weeks: CalCell[][]
  saturdays: CalSaturday[]
  footnotes: string[]
}

// ─── dates (YYYY-MM-DD strings, UTC arithmetic so the server's zone never matters)
export function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
/** Mon = 0 … Sun = 6 */
export function dowMon(iso: string): number {
  return (new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7
}
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000)
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
/** "Sat 16 Jan" */
export function fmtDay(iso: string): string {
  return `${DAYS[dowMon(iso)]} ${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`
}
/** "16 Jan" */
export function fmtShort(iso: string): string {
  return `${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`
}
/** The hotels' local day (Cambodia is UTC+7); the server itself runs in UTC. */
export function phnomPenhToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Phnom_Penh' }).format(now)
}

// ─── naming
/** The unit name as it should read in a post: "OnlyOne Homestay #2" -> "Homestay #2". */
function houseLabel(name: string): string {
  const s = name.replace(/^OnlyOne\s+/i, '').trim()
  // The image font is Latin only; a Khmer-named unit must not print as empty boxes.
  return /^[\x20-\x7e]+$/.test(s) ? s : 'Tent'
}

// ─── the calendar
export function buildBranchCalendar(input: {
  branch: AvailBranch
  houses: AvailHouse[]
  reservations: AvailReservation[]
  holidays: Record<string, string>
  today: string
}): BranchCalendar | null {
  const { branch, today, holidays } = input
  const mine = input.houses.filter(h => h.branch_id === branch.id)
  const sellable = mine.filter(h => !UNSELLABLE.includes(h.status ?? ''))
  const shown = sellable
    .filter(h => (h.capacity ?? 0) >= MIN_PAX_ON_CALENDAR)
    .sort((a, b) => (b.capacity ?? 0) - (a.capacity ?? 0) || a.name.localeCompare(b.name))
  if (shown.length === 0) return null

  const holds = (houseId: string, date: string) =>
    input.reservations.some(r =>
      r.house_id === houseId && HOLDING.includes(r.status) && r.check_in_date <= date && r.check_out_date > date)

  const start = addDays(today, -dowMon(today))
  const weeks: CalCell[][] = []
  for (let w = 0; w < WEEKS; w++) {
    const row: CalCell[] = []
    for (let c = 0; c < 7; c++) {
      const date = addDays(start, w * 7 + c)
      row.push({
        date,
        num: Number(date.slice(8)),
        month: MONTHS[Number(date.slice(5, 7)) - 1],
        first: date.slice(8) === '01',
        past: date < today,
        today: date === today,
        holiday: holidays[date] ?? null,
        booked: shown.map(h => holds(h.id, date)),
      })
    }
    weeks.push(row)
  }

  const flat = weeks.flat()
  const saturdays: CalSaturday[] = flat
    .filter(c => dowMon(c.date) === 5 && !c.past)
    .map(c => ({ date: c.date, open: c.booked.map(b => !b) }))

  // Houses left off the picture still matter to whoever promotes the branch.
  const footnotes: string[] = []
  const small = sellable.filter(h => (h.capacity ?? 0) < MIN_PAX_ON_CALENDAR)
  if (small.length) {
    const windowDates = flat.filter(c => !c.past).map(c => c.date)
    const allFree = small.every(h => windowDates.every(d => !holds(h.id, d)))
    const noun = small.every(h => (h.capacity ?? 0) <= 2) ? 'Tents' : 'Small units'
    footnotes.push(allFree
      ? `${noun} (under ${MIN_PAX_ON_CALENDAR} pax) are open every night.`
      : `${noun} (under ${MIN_PAX_ON_CALENDAR} pax) have some nights booked.`)
  }
  for (const h of mine.filter(x => UNSELLABLE.includes(x.status ?? ''))) {
    footnotes.push(`${houseLabel(h.name)} is out of service - do not promote it.`)
  }

  return {
    name: branch.location,
    houses: shown.map(h => ({ id: h.id, label: houseLabel(h.name), pax: h.capacity ?? 0, rate: Math.round(Number(h.base_rate_per_night ?? 0)) })),
    weeks,
    saturdays,
    footnotes,
  }
}

// ─── wording shared by the caption and the Thursday message
function openNames(cal: BranchCalendar, open: boolean[]): string[] {
  return cal.houses.filter((_, i) => open[i]).map(h => h.label)
}
/** "both open" / "Homestay only" / "booked" — for a branch with 2+ houses. */
function openPhrase(cal: BranchCalendar, open: boolean[]): string {
  const names = openNames(cal, open)
  if (names.length === 0) return 'booked'
  if (names.length === cal.houses.length) return cal.houses.length === 1 ? 'open' : 'all open'
  return `${names.join(' + ')} only`
}

/** The Monday caption: the answer in a few lines, because notifications show text, not the picture. */
export function buildCaption(today: string, calendars: BranchCalendar[]): string {
  const lines: string[] = [
    `📅 OPEN DATES · ${fmtDay(today)}`,
    'Next 4 weeks. Green = open · gold box = open Saturday · ★ = public holiday',
  ]
  for (const cal of calendars) {
    lines.push('', cal.name.toUpperCase())
    const openSats = cal.saturdays.filter(s => s.open.some(Boolean))
    if (cal.houses.length === 1) {
      const next = openSats[0]
      lines.push(next
        ? `• Next open Saturday: ${fmtDay(next.date)} (${daysBetween(today, next.date)} days)`
        : '• No open Saturday in the next 4 weeks')
    } else if (openSats.length === 0) {
      lines.push('• No open Saturday in the next 4 weeks')
    } else {
      const all = openSats.filter(s => s.open.every(Boolean)).map(s => fmtShort(s.date))
      const part = openSats.filter(s => !s.open.every(Boolean)).map(s => `${fmtShort(s.date)} (${openPhrase(cal, s.open)})`)
      lines.push(`• Open Saturdays: ${[all.length ? `${all.join(', ')} (all open)` : '', ...part].filter(Boolean).join(' · ')}`)
    }
    for (const cell of cal.weeks.flat().filter(c => c.holiday && !c.past)) {
      lines.push(`• ★ ${fmtDay(cell.date)} ${cell.holiday}: ${openPhrase(cal, cell.booked.map(b => !b))}`)
    }
    for (const f of cal.footnotes) lines.push(`• ${f}`)
  }
  return lines.join('\n')
}

// ─── Thursday: is the coming Saturday still open anywhere?
export interface WeekendCheck {
  date: string
  anyOpen: boolean
  text: string
}
export function weekendCheck(today: string, calendars: BranchCalendar[]): WeekendCheck | null {
  // the coming Saturday (today itself if it is one)
  const sat = addDays(today, (5 - dowMon(today) + 7) % 7)
  const rows: string[] = []
  let anyOpen = false
  for (const cal of calendars) {
    const cell = cal.weeks.flat().find(c => c.date === sat)
    if (!cell) continue
    cal.houses.forEach((h, i) => {
      const open = !cell.booked[i]
      anyOpen ||= open
      rows.push(open
        ? `🟩 ${cal.name} · ${h.label} (${h.pax} pax · $${h.rate})`
        : `🟥 ${cal.name} · ${h.label} — booked`)
    })
  }
  if (rows.length === 0) return null
  const holiday = calendars.flatMap(c => c.weeks.flat()).find(c => c.date === sat && c.holiday)?.holiday
  const head = `🔔 THIS WEEKEND · ${fmtDay(sat)}${holiday ? ` · ★ ${holiday}` : ''}`
  // Open ones first: that is what marketing acts on.
  rows.sort((a, b) => Number(b.startsWith('🟩')) - Number(a.startsWith('🟩')))
  return { date: sat, anyOpen, text: [head, anyOpen ? 'Still open:' : 'Everything is booked.', ...rows].join('\n') }
}
