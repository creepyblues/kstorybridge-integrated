import assert from 'node:assert/strict'
import test from 'node:test'

import {
  accountExclusionStatement,
  coverageNotesForWindow,
  KNOWN_INTERNAL_ACTIVITY_PERIODS,
  renderCoverageNotes,
} from './report-coverage-notes.ts'

const QA_USER_ID = '5ab0754d-a09b-49dc-8e73-8443f99cfaf6'
const window = (start, endExclusive) => ({ start: new Date(start), endExclusive: new Date(endExclusive) })

// Weekly windows in America/Los_Angeles (Monday 00:00 PT = 08:00 UTC in winter).
const AUDIT_WEEK = window('2026-11-30T08:00:00.000Z', '2026-12-07T08:00:00.000Z')
const WEEK_BEFORE = window('2026-11-23T08:00:00.000Z', '2026-11-30T08:00:00.000Z')
const WEEK_AFTER = window('2026-12-07T08:00:00.000Z', '2026-12-14T08:00:00.000Z')

test('a window containing the 2026-12-01 audit carries the note', () => {
  const notes = coverageNotesForWindow(AUDIT_WEEK)

  assert.deepEqual(notes.map(note => note.id), ['2026-12-01-acquisition-audit'])
})

test('adjacent windows do not carry the note', () => {
  assert.deepEqual(coverageNotesForWindow(WEEK_BEFORE), [])
  assert.deepEqual(coverageNotesForWindow(WEEK_AFTER), [])
  assert.equal(renderCoverageNotes(WEEK_BEFORE, [QA_USER_ID]), '')
})

test('partial overlap at either edge counts; touching boundaries do not', () => {
  // Window ends one minute into the audit period.
  assert.equal(coverageNotesForWindow(window('2026-11-25T00:00:00.000Z', '2026-12-01T22:10:00.000Z')).length, 1)
  // Window starts in the last minute of the audit period.
  assert.equal(coverageNotesForWindow(window('2026-12-01T23:25:30.000Z', '2026-12-08T00:00:00.000Z')).length, 1)
  // Window ends exactly when the period starts (end is exclusive).
  assert.equal(coverageNotesForWindow(window('2026-11-25T00:00:00.000Z', '2026-12-01T22:09:00.000Z')).length, 0)
  // Window starts exactly when the period ends (period end is exclusive).
  assert.equal(coverageNotesForWindow(window('2026-12-01T23:26:00.000Z', '2026-12-08T00:00:00.000Z')).length, 0)
})

test('a longer window that spans the audit carries the note', () => {
  assert.equal(coverageNotesForWindow(window('2026-11-01T07:00:00.000Z', '2026-12-31T08:00:00.000Z')).length, 1)
})

test('the rendered note discloses without claiming a correction', () => {
  const markdown = renderCoverageNotes(AUDIT_WEEK, [])

  assert.match(markdown, /^\*\*Known internal activity in this window\.\*\*/)
  assert.match(markdown, /recorded that activity as external/)
  assert.match(markdown, /nothing removes or relabels events GA4 has already collected/)
  assert.match(markdown, /No day has been dropped/)
  // No personal data in a report note.
  assert.doesNotMatch(markdown, /@|[0-9a-f]{8}-[0-9a-f]{4}-/)
})

test('when the QA account is in the resolved exclusion set, the note says it is left out', () => {
  const markdown = renderCoverageNotes(AUDIT_WEEK, ['some-admin-id', QA_USER_ID])

  assert.match(markdown, /is in this report's exclusion set, so the database totals above leave it out/)
  assert.match(markdown, /GA4 still includes its activity/)
  assert.doesNotMatch(markdown, /NOT in this report's exclusion set/)
})

test('when the QA account is not flagged, the note says it is still counted', () => {
  for (const excluded of [[], ['some-admin-id']]) {
    const markdown = renderCoverageNotes(AUDIT_WEEK, excluded)

    assert.match(markdown, /NOT in this report's exclusion set/)
    assert.match(markdown, /still count it as an external signup/)
    assert.doesNotMatch(markdown, /leave it out/)
  }
})

test('the note never asserts an exclusion on its own; only the runtime statement does', () => {
  const [period] = coverageNotesForWindow(AUDIT_WEEK)

  assert.doesNotMatch(period.note, /leave it out|left out|excluded/i)
  assert.equal(accountExclusionStatement({ ...period, accountUserId: undefined }, [QA_USER_ID]), '')
})

test('the note says the time range is the known audit, not the only possible contamination', () => {
  const markdown = renderCoverageNotes(AUDIT_WEEK, [])

  assert.match(markdown, /marks the known audit only/)
  assert.match(markdown, /later internal or QA visits made from browsers not marked as internal may also be included/)
  // The disclosed interval itself is not widened.
  assert.equal(KNOWN_INTERNAL_ACTIVITY_PERIODS[0].start, '2026-12-01T22:09:00.000Z')
  assert.equal(KNOWN_INTERNAL_ACTIVITY_PERIODS[0].endExclusive, '2026-12-01T23:26:00.000Z')
})

test('periods are well formed', () => {
  for (const period of KNOWN_INTERNAL_ACTIVITY_PERIODS) {
    assert.ok(Date.parse(period.start) < Date.parse(period.endExclusive), period.id)
  }
})
