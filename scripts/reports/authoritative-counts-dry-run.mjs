#!/usr/bin/env node
/**
 * Read-only dry run of the funnel report's authoritative (database) counts.
 *
 * Runs the same shared helpers funnel-report-cron uses — exclusion resolver and
 * the three count helpers — and prints the totals with and without the admin /
 * internal-account exclusions.
 *
 * What it does NOT do:
 *   - it does not import or call funnel-report-cron, send-analytics-report, or
 *     any email / Slack / report-run code, and it claims no report run;
 *   - it does not write. Live mode installs a fetch guard that rejects every
 *     request that is not a GET or HEAD, so a write cannot leave the process;
 *   - it prints counts only. No email address or user id is printed unless
 *     --show-identities is passed.
 *
 * Usage:
 *   # in-memory fixture, no network, no credentials
 *   node scripts/reports/authoritative-counts-dry-run.mjs --fixture
 *
 *   # live, read-only (requires explicit credentials in the environment)
 *   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… \
 *     node scripts/reports/authoritative-counts-dry-run.mjs --days 7
 *   …                                                      --start 2026-11-30T08:00:00Z --end 2026-12-07T08:00:00Z
 *
 * Options: --days N (complete Pacific days ending today, like the report),
 *          --start ISO --end ISO (explicit window, end exclusive),
 *          --json, --show-identities
 *
 * Exit codes: 0 ok, 1 a lookup or count failed (fail-closed), 2 could not run.
 */

import {
  countAuthoritativeReportTotals,
  ReportCountError,
} from '../../supabase/functions/_shared/report-authoritative-counts.ts'
import {
  NO_REPORT_EXCLUSIONS,
  ReportExclusionLookupError,
  resolveReportExclusions,
} from '../../supabase/functions/_shared/report-exclusions.ts'
import { coverageNotesForWindow } from '../../supabase/functions/_shared/report-coverage-notes.ts'
import { reportingWindow } from '../../supabase/functions/_shared/reporting-window.ts'

const READ_METHODS = new Set(['GET', 'HEAD'])

export function parseArgs(argv) {
  const options = { fixture: false, json: false, showIdentities: false, days: null, start: null, end: null }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--fixture') options.fixture = true
    else if (arg === '--json') options.json = true
    else if (arg === '--show-identities') options.showIdentities = true
    else if (arg === '--days') options.days = Number(argv[++index])
    else if (arg === '--start') options.start = argv[++index]
    else if (arg === '--end') options.end = argv[++index]
    else throw new Error(`Unknown option: ${arg}`)
  }
  return options
}

export function resolveWindow(options, now = new Date()) {
  if (options.start || options.end) {
    if (!options.start || !options.end) throw new Error('--start and --end must be given together')
    const start = new Date(options.start)
    const endExclusive = new Date(options.end)
    if (Number.isNaN(start.getTime()) || Number.isNaN(endExclusive.getTime()) || start >= endExclusive) {
      throw new Error('--start and --end must be valid ISO timestamps with start before end')
    }
    return {
      start,
      endExclusive,
      startDate: start.toISOString().slice(0, 10),
      endDate: endExclusive.toISOString().slice(0, 10),
    }
  }
  return reportingWindow(options.days ?? 7, now)
}

/** fetch wrapper that refuses anything but a read. */
export function createReadOnlyFetch(baseFetch = globalThis.fetch) {
  return async (input, init) => {
    const requestMethod = typeof input === 'object' && input !== null ? input.method : undefined
    const method = String(init?.method ?? requestMethod ?? 'GET').toUpperCase()
    if (!READ_METHODS.has(method)) {
      throw new Error(`read-only dry run: refused ${method} request`)
    }
    return baseFetch(input, init)
  }
}

async function createLiveClient(env) {
  const url = env.SUPABASE_URL
  const key = env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    throw new Error(
      'Refusing to run: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY explicitly, or use --fixture.'
    )
  }
  const { createClient } = await import('@supabase/supabase-js')
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: createReadOnlyFetch() },
  })
}

export async function runDryRun(client, window, { showIdentities = false } = {}) {
  const exclusions = await resolveReportExclusions(client)
  const withExclusions = await countAuthoritativeReportTotals(client, window, exclusions)
  const withoutExclusions = await countAuthoritativeReportTotals(client, window, NO_REPORT_EXCLUSIONS)

  return {
    window: { start: window.start.toISOString(), endExclusive: window.endExclusive.toISOString() },
    excludedIdentities: {
      userIds: exclusions.userIds.length,
      emails: exclusions.emails.length,
      adminEmails: exclusions.adminEmails.length,
      adminUserIds: exclusions.adminUserIds.length,
      internalUserIds: exclusions.internalUserIds.length,
      ...(showIdentities ? { detail: exclusions } : {}),
    },
    withExclusions,
    withoutExclusions,
    removedByExclusion: {
      buyerSignups: withoutExclusions.signups.buyer - withExclusions.signups.buyer,
      creatorSignups: withoutExclusions.signups.creator - withExclusions.signups.creator,
      draftsCreated: withoutExclusions.titleWorkflow.draft_created - withExclusions.titleWorkflow.draft_created,
      draftsSubmitted: withoutExclusions.titleWorkflow.submitted - withExclusions.titleWorkflow.submitted,
      draftsApproved: withoutExclusions.titleWorkflow.approved - withExclusions.titleWorkflow.approved,
      draftsPublished: withoutExclusions.titleWorkflow.published - withExclusions.titleWorkflow.published,
      buyerInterest: withoutExclusions.interest - withExclusions.interest,
    },
    coverageNotes: coverageNotesForWindow(window).map(note => note.id),
    limits: [
      'Buyer interest is matched by email only (title_interests has no user id).',
      'Database counts only: collected GA events and delivered reports are not changed by this.',
    ],
  }
}

function printText(result, source) {
  const row = (label, a, b) => `  ${label.padEnd(22)} ${String(a).padStart(8)} ${String(b).padStart(10)}`
  const { withExclusions: w, withoutExclusions: n } = result
  console.log(`Authoritative counts dry run (${source}, read-only)`)
  console.log(`Window: ${result.window.start} → ${result.window.endExclusive} (end exclusive)`)
  console.log(
    `Excluded identities: ${result.excludedIdentities.userIds} user ids, ${result.excludedIdentities.emails} emails ` +
      `(${result.excludedIdentities.internalUserIds} flagged internal, ${result.excludedIdentities.adminEmails} active admin emails)`
  )
  console.log(row('', 'reported', 'unfiltered'))
  console.log(row('Buyer signups', w.signups.buyer, n.signups.buyer))
  console.log(row('Creator signups', w.signups.creator, n.signups.creator))
  console.log(row('Drafts created', w.titleWorkflow.draft_created, n.titleWorkflow.draft_created))
  console.log(row('Drafts submitted', w.titleWorkflow.submitted, n.titleWorkflow.submitted))
  console.log(row('Drafts approved', w.titleWorkflow.approved, n.titleWorkflow.approved))
  console.log(row('Drafts published', w.titleWorkflow.published, n.titleWorkflow.published))
  console.log(row('Buyer interest', w.interest, n.interest))
  if (result.coverageNotes.length) console.log(`Coverage notes for this window: ${result.coverageNotes.join(', ')}`)
  for (const limit of result.limits) console.log(`Note: ${limit}`)
  if (result.excludedIdentities.detail) console.log(JSON.stringify(result.excludedIdentities.detail, null, 2))
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exit(2)
  }

  let client
  let window
  let source
  try {
    if (options.fixture) {
      const fixtures = await import('../../supabase/functions/_shared/report-count-fixtures.mjs')
      client = fixtures.createFakeReportClient(fixtures.createReportFixture())
      window = options.start || options.days ? resolveWindow(options) : fixtures.FIXTURE_WINDOW
      source = 'in-memory fixture'
    } else {
      client = await createLiveClient(process.env)
      window = resolveWindow(options)
      source = 'live database'
    }
  } catch (error) {
    console.error(error.message)
    process.exit(2)
  }

  try {
    const result = await runDryRun(client, window, { showIdentities: options.showIdentities })
    if (options.json) console.log(JSON.stringify({ source, ...result }, null, 2))
    else printText(result, source)
  } catch (error) {
    // Both error types carry only fixed strings and a table name.
    if (error instanceof ReportExclusionLookupError || error instanceof ReportCountError) {
      console.error(`Failed closed: ${error.message}`)
    } else {
      console.error('Failed closed: unexpected error (details withheld; rerun with NODE_DEBUG to investigate)')
    }
    process.exit(1)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main()
}
