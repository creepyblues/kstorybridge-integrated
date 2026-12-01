import assert from 'node:assert/strict'
import test from 'node:test'

import {
  coverageNotesForWindow,
  KNOWN_INTERNAL_ACTIVITY_PERIODS,
  renderCoverageNotes,
} from './report-coverage-notes.ts'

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
  assert.equal(renderCoverageNotes(WEEK_BEFORE), '')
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
  const markdown = renderCoverageNotes(AUDIT_WEEK)

  assert.match(markdown, /^\*\*Known internal activity in this window\.\*\*/)
  assert.match(markdown, /recorded that activity as external/)
  assert.match(markdown, /does not remove or relabel events GA4 has already collected/)
  assert.match(markdown, /No day has been dropped/)
  // No personal data in a report note.
  assert.doesNotMatch(markdown, /@|[0-9a-f]{8}-[0-9a-f]{4}-/)
})

test('periods are well formed', () => {
  for (const period of KNOWN_INTERNAL_ACTIVITY_PERIODS) {
    assert.ok(Date.parse(period.start) < Date.parse(period.endExclusive), period.id)
  }
})
