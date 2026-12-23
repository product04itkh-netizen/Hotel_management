// The marketing calendar picture, one PNG per branch.
//
// Drawn with next/og (satori): every element that holds more than one child must
// be display:flex, and only a subset of CSS exists — so this is deliberately plain
// boxes and text. Everything it shows comes from a BranchCalendar
// (availability.ts); nothing here reads the database.
//
// Open days are loud green and say OPEN; booked days are quiet grey and say
// "booked", so it still reads for anyone who cannot tell green from red.
import { ImageResponse } from 'next/og'
import { DM_SANS_400, DM_SANS_700 } from './availabilityFonts'
import { BranchCalendar, CalCell, fmtDay, fmtShort, daysBetween, WEEKS } from './availability'

const BG = '#FBF9F4', INK = '#231D14', MUTED = '#8A7F6C', CARD = '#FFFFFF', LINE = '#EDE7DA'
const OPEN = '#2E9E5B', BOOKED = '#DDD8CD', BOOKED_TXT = '#8F8878', PAST = '#F1EEE7'
const GOLD = '#C6932A', GOLD_SOFT = '#FDF1DC', NAVY = '#2B2118'

const W = 1080, PAD = 40, GUTTER = 108, CELL_W = 124, GAP = 4, CELL_H = 118
const DOW = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']

const b64 = (s: string) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer }

/** A drawn star: the font has no ★ glyph and the renderer must never go online for one. */
function Star({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24">
      <polygon fill={GOLD} points="12,1.5 15,8.6 22.5,9.2 16.8,14.2 18.6,21.6 12,17.7 5.4,21.6 7.2,14.2 1.5,9.2 9,8.6" />
    </svg>
  )
}

function Cell({ c, nH }: { c: CalCell; nH: number }) {
  const isSat = DOW[(new Date(c.date + 'T00:00:00Z').getUTCDay() + 6) % 7] === 'SAT'
  const anyOpen = c.booked.some(x => !x)
  const goldBox = isSat && anyOpen && !c.past
  const border = c.today ? `3px solid ${NAVY}` : goldBox ? `3px solid ${GOLD}` : `1px solid ${LINE}`
  return (
    <div style={{
      display: 'flex', flexDirection: 'column', width: CELL_W, height: CELL_H, marginRight: GAP,
      background: c.past ? PAST : CARD, border, borderRadius: 12, padding: '9px 8px 8px 10px',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', height: 28 }}>
        <div style={{ display: 'flex', fontSize: 25, fontWeight: 700, color: c.past ? '#B9B2A2' : INK }}>
          {c.first || c.num === 1 ? `${c.num} ${c.month}` : c.num}
        </div>
        {c.holiday && !c.past ? <Star size={22} /> : null}
      </div>
      {!c.past && (
        <div style={{ display: 'flex', flexDirection: 'column', flexGrow: 1, justifyContent: 'flex-end' }}>
          {c.booked.map((bk, i) => (
            <div key={i} style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              height: nH === 1 ? 58 : 29, marginTop: i === 0 ? 0 : 4,
              borderRadius: 7, background: bk ? BOOKED : OPEN,
              color: bk ? BOOKED_TXT : '#FFFFFF',
              fontSize: nH === 1 ? 24 : 15, fontWeight: 700, letterSpacing: bk ? 0 : 0.5,
            }}>
              {bk ? 'booked' : 'OPEN'}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function calendarHeight(cal: BranchCalendar): number {
  const callRows = cal.houses.length === 1 ? 1 : Math.ceil(Math.max(1, cal.saturdays.length) / 2)
  return 232 + WEEKS * (CELL_H + GAP) + 70 + 110 + callRows * 42 + 70 + cal.footnotes.length * 30
}

function holidayLine(cal: BranchCalendar): string {
  return cal.weeks.flat().filter(c => c.holiday && !c.past).map(c => `${fmtShort(c.date)} ${c.holiday}`).join('   ·   ')
}

/** The call-out box: the one thing a marketer wants to know first. */
function callout(cal: BranchCalendar, today: string): { title: string; lines: string[] } {
  const open = cal.saturdays.filter(s => s.open.some(Boolean))
  if (cal.houses.length === 1) {
    const next = open[0]
    return next
      ? { title: 'NEXT OPEN SATURDAY', lines: [`${fmtDay(next.date)}   (${daysBetween(today, next.date)} days away)`] }
      : { title: 'OPEN SATURDAYS', lines: ['None in the next 4 weeks'] }
  }
  if (open.length === 0) return { title: 'OPEN SATURDAYS', lines: ['None in the next 4 weeks'] }
  return {
    title: 'OPEN SATURDAYS',
    lines: open.map(s => {
      const names = cal.houses.filter((_, i) => s.open[i]).map(h => h.label)
      return `${fmtDay(s.date)} · ${names.length === cal.houses.length ? 'both open' : names.join(' + ') + ' only'}`
    }),
  }
}

export function renderCalendar(cal: BranchCalendar, today: string): ImageResponse {
  const nH = cal.houses.length
  const height = calendarHeight(cal)
  const call = callout(cal, today)
  const houseLines = cal.houses.map((h, i) => `${nH > 1 ? (i === 0 ? 'Top bar: ' : 'Lower bar: ') : ''}${h.label} · ${h.pax} pax · $${h.rate}`)
  const first = cal.weeks[0][0].date, last = cal.weeks[WEEKS - 1][6].date
  const hol = holidayLine(cal)

  return new ImageResponse(
    (
      <div style={{ display: 'flex', flexDirection: 'column', width: W, height, background: BG, fontFamily: 'DM Sans', color: INK, padding: `34px ${PAD}px 0 ${PAD}px` }}>
        <div style={{ display: 'flex', fontSize: 50, fontWeight: 700, color: '#3A2A12', letterSpacing: 1 }}>{cal.name.toUpperCase()}</div>
        <div style={{ display: 'flex', fontSize: 22, color: MUTED, marginTop: 6 }}>
          {houseLines.map((l, i) => <div key={i} style={{ display: 'flex', marginRight: 34 }}>{l}</div>)}
        </div>
        <div style={{ display: 'flex', fontSize: 22, color: MUTED, marginTop: 2 }}>{`Next 4 weeks · ${fmtShort(first)} - ${fmtShort(last)}`}</div>

        <div style={{ display: 'flex', marginTop: 22, marginLeft: GUTTER }}>
          {DOW.map(d => (
            <div key={d} style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center', width: CELL_W, height: 38, marginRight: GAP,
              borderRadius: 8, fontSize: 21, fontWeight: 700, letterSpacing: 1,
              color: d === 'SAT' ? '#FFFFFF' : MUTED, background: d === 'SAT' ? GOLD : 'transparent',
            }}>{d}</div>
          ))}
        </div>

        {cal.weeks.map((week, wi) => (
          <div key={wi} style={{ display: 'flex', marginTop: GAP + 2, alignItems: 'center' }}>
            <div style={{ display: 'flex', flexDirection: 'column', width: GUTTER, paddingRight: 10 }}>
              <div style={{ display: 'flex', fontSize: 21, fontWeight: 700 }}>{fmtShort(week[0].date)}</div>
              <div style={{ display: 'flex', fontSize: 19, color: MUTED }}>{`- ${fmtShort(week[6].date)}`}</div>
            </div>
            {week.map(c => <Cell key={c.date} c={c} nH={nH} />)}
          </div>
        ))}

        <div style={{ display: 'flex', alignItems: 'center', fontSize: 20, color: MUTED, marginTop: 18, minHeight: 28 }}>
          {hol ? <div style={{ display: 'flex', marginRight: 8 }}><Star size={20} /></div> : null}
          <div style={{ display: 'flex' }}>{hol}</div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', marginTop: 16, background: GOLD_SOFT, borderRadius: 16, padding: '18px 28px 18px 28px' }}>
          <div style={{ display: 'flex', fontSize: 22, fontWeight: 700, color: GOLD, letterSpacing: 1 }}>{call.title}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', marginTop: 6 }}>
            {call.lines.map((l, i) => (
              <div key={i} style={{ display: 'flex', width: call.lines.length > 1 ? '50%' : '100%', fontSize: call.lines.length > 1 ? 26 : 38, fontWeight: 700, marginTop: 6 }}>{l}</div>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', marginTop: 22, fontSize: 21, color: MUTED }}>
          <div style={{ display: 'flex', width: 46, height: 22, borderRadius: 6, background: OPEN, marginRight: 8 }} />
          <div style={{ display: 'flex', marginRight: 24 }}>Open</div>
          <div style={{ display: 'flex', width: 46, height: 22, borderRadius: 6, background: BOOKED, marginRight: 8 }} />
          <div style={{ display: 'flex', marginRight: 24 }}>Booked</div>
          <div style={{ display: 'flex', marginRight: 8 }}><Star size={22} /></div>
          <div style={{ display: 'flex', marginRight: 24 }}>Public holiday</div>
          <div style={{ display: 'flex', width: 46, height: 22, borderRadius: 6, border: `3px solid ${GOLD}`, marginRight: 8 }} />
          <div style={{ display: 'flex' }}>Open Saturday</div>
        </div>
        {cal.footnotes.map((f, i) => (
          <div key={i} style={{ display: 'flex', fontSize: 20, color: MUTED, marginTop: 8 }}>{f}</div>
        ))}
      </div>
    ),
    {
      width: W,
      height,
      fonts: [
        { name: 'DM Sans', data: b64(DM_SANS_400), weight: 400, style: 'normal' },
        { name: 'DM Sans', data: b64(DM_SANS_700), weight: 700, style: 'normal' },
      ],
    },
  )
}
