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
  /** What happened; true whatever the account's current classification is. */
  note: string
  /**
   * Auth id of an internal account created during the period, if any. The
   * rendered note states whether that account is in the report's resolved
   * exclusion set at run time, so it never claims an exclusion that did not happen.
   */
  accountUserId?: string
}

export const KNOWN_INTERNAL_ACTIVITY_PERIODS: readonly KnownInternalActivityPeriod[] = Object.freeze([
  {
    id: '2026-12-01-acquisition-audit',
    start: '2026-12-01T22:09:00.000Z',
    endExclusive: '2026-12-01T23:26:00.000Z',
    accountUserId: '5ab0754d-a09b-49dc-8e73-8443f99cfaf6',
    note:
      'This window includes the 2026-12-01 acquisition audit (about 22:09–23:25 UTC): anonymous ' +
      'audit visits to the website and dashboard, then an internal QA account that signed up and ' +
      'ran one search and one save. GA4 recorded that activity as external traffic, and nothing ' +
      'removes or relabels events GA4 has already collected. This time range marks the known ' +
      'audit only: later internal or QA visits made from browsers not marked as internal may ' +
      'also be included in this window\'s GA4 figures. No day has been dropped from the window.',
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

/**
 * States, from the exclusion set actually resolved for this report run, whether
 * the period's internal account is left out of the database totals.
 */
export function accountExclusionStatement(
  period: KnownInternalActivityPeriod,
  excludedUserIds: readonly string[]
): string {
  if (!period.accountUserId) return ''
  return excludedUserIds.includes(period.accountUserId)
    ? 'The QA account is in this report\'s exclusion set, so the database totals above leave it ' +
      'out; GA4 still includes its activity, so GA4 may exceed the database counts for this window.'
    : 'The QA account is NOT in this report\'s exclusion set (it has not been flagged internal), ' +
      'so the database totals above still count it as an external signup.'
}

/** Markdown block for the reconciliation section; empty when nothing overlaps. */
export function renderCoverageNotes(
  window: Pick<ReportingWindow, 'start' | 'endExclusive'>,
  excludedUserIds: readonly string[],
  periods: readonly KnownInternalActivityPeriod[] = KNOWN_INTERNAL_ACTIVITY_PERIODS
): string {
  const notes = coverageNotesForWindow(window, periods)
  if (notes.length === 0) return ''
  const text = notes
    .map(period => [period.note, accountExclusionStatement(period, excludedUserIds)].filter(Boolean).join(' '))
    .join(' ')
  return `**Known internal activity in this window.** ${text}\n`
}
