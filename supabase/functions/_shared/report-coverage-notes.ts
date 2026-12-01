// Known periods in which internal activity reached analytics labelled as
// external. A report whose window overlaps one of them must say so rather than
// present its GA-versus-database variance as clean.
//
// This is disclosure only. Nothing here drops a day, alters a count, or
// relabels a collected GA event.

import type { ReportingWindow } from './reporting-window.ts'

export interface KnownInternalActivityPeriod {
  id: string
  /** Inclusive start, UTC. */
  start: string
  /** Exclusive end, UTC. */
  endExclusive: string
  note: string
}

export const KNOWN_INTERNAL_ACTIVITY_PERIODS: readonly KnownInternalActivityPeriod[] = Object.freeze([
  {
    id: '2026-12-01-acquisition-audit',
    start: '2026-12-01T22:09:00.000Z',
    endExclusive: '2026-12-01T23:26:00.000Z',
    note:
      'This window includes the 2026-12-01 acquisition audit (about 22:09–23:25 UTC): anonymous ' +
      'audit visits to the website and dashboard, then an internal QA account that signed up and ' +
      'ran one search and one save. GA4 recorded that activity as external traffic, and flagging ' +
      'the QA account afterwards does not remove or relabel events GA4 has already collected. ' +
      'Database totals generated after the account was flagged leave it out, so differences ' +
      'between GA4 and database counts in this window may include this known QA activity. ' +
      'No day has been dropped from the window.',
  },
])

export function coverageNotesForWindow(
  window: Pick<ReportingWindow, 'start' | 'endExclusive'>,
  periods: readonly KnownInternalActivityPeriod[] = KNOWN_INTERNAL_ACTIVITY_PERIODS
): KnownInternalActivityPeriod[] {
  const windowStart = window.start.getTime()
  const windowEnd = window.endExclusive.getTime()
  return periods.filter(period => {
    const periodStart = Date.parse(period.start)
    const periodEnd = Date.parse(period.endExclusive)
    return windowStart < periodEnd && windowEnd > periodStart
  })
}

/** Markdown block for the reconciliation section; empty when nothing overlaps. */
export function renderCoverageNotes(
  window: Pick<ReportingWindow, 'start' | 'endExclusive'>,
  periods: readonly KnownInternalActivityPeriod[] = KNOWN_INTERNAL_ACTIVITY_PERIODS
): string {
  const notes = coverageNotesForWindow(window, periods)
  if (notes.length === 0) return ''
  return `**Known internal activity in this window.** ${notes.map(note => note.note).join(' ')}\n`
}
