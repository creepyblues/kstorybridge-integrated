import assert from 'node:assert/strict'
import test from 'node:test'

import {
  countAuthoritativeInterest,
  countAuthoritativeReportTotals,
  countAuthoritativeSignups,
  countAuthoritativeTitleWorkflow,
  isExcludedProfile,
  ReportCountError,
  resolveExcludedCreatorIds,
  resolveExcludedInterestEmails,
} from './report-authoritative-counts.ts'
import { NO_REPORT_EXCLUSIONS, resolveReportExclusions } from './report-exclusions.ts'
import {
  createFakeReportClient,
  createReportFixture,
  FIXTURE_WINDOW,
} from './report-count-fixtures.mjs'

async function setup(overrides = {}) {
  const fixture = createReportFixture()
  const client = createFakeReportClient({ ...fixture, ...overrides })
  const exclusions = await resolveReportExclusions(client)
  return { client, exclusions, fixture }
}

test('fixture sanity: with no exclusions every in-window row is counted', async () => {
  const { client } = await setup()

  const totals = await countAuthoritativeReportTotals(client, FIXTURE_WINDOW, NO_REPORT_EXCLUSIONS)

  assert.deepEqual(totals.signups, { buyer: 8, creator: 2 })
  assert.deepEqual(totals.titleWorkflow, { draft_created: 5, submitted: 3, approved: 2, published: 2 })
  assert.equal(totals.interest, 7)
})

test('signups: ordinary customers are counted; flagged, admin, mixed-case and changed-email profiles are not', async () => {
  const { client, exclusions } = await setup()

  const signups = await countAuthoritativeSignups(client, FIXTURE_WINDOW, exclusions)

  // Buyers left: u-customer, u-customer-2, u-string-flag (a string 'true' is not the flag).
  // Removed: u-qa (flag), u-qa-mixed (mixed-case profile email), u-qa-changed (changed
  // profile email, matched by id), u-admin (admin, upper-case profile email),
  // p-legacy-admin (admin with no auth account, matched by email case-insensitively).
  assert.equal(signups.buyer, 3)
  // Creators left: u-creator. Removed: u-qa-creator. p-admin-creator is outside the window.
  assert.equal(signups.creator, 1)
})

test('signups: each identity rule is what excludes the profile it is meant to', async () => {
  const { exclusions } = await setup()

  assert.equal(isExcludedProfile({ id: 'u-customer', email: 'buyer@studio.example' }, exclusions), false)
  assert.equal(isExcludedProfile({ id: 'u-qa', email: 'qa.agent@internal.example' }, exclusions), true)
  // Mixed-case and padded email, unknown id: email match must be case-insensitive.
  assert.equal(isExcludedProfile({ id: 'other', email: '  QA.Agent@Internal.EXAMPLE ' }, exclusions), true)
  // Changed email: nothing but the id links the row.
  assert.equal(isExcludedProfile({ id: 'u-qa-changed', email: 'anything@else.example' }, exclusions), true)
  assert.equal(isExcludedProfile({ id: 'u-qa-changed', email: null }, exclusions), true)
  // Admin resolved to an auth id as well as an email.
  assert.equal(isExcludedProfile({ id: 'u-admin', email: 'renamed@else.example' }, exclusions), true)
  assert.equal(isExcludedProfile({ id: 'x', email: 'legacy.admin@KSTORYBRIDGE.example' }, exclusions), true)
  // Inactive admins are not excluded.
  assert.equal(isExcludedProfile({ id: 'x', email: 'former.admin@studio.example' }, exclusions), false)
  assert.equal(isExcludedProfile({ id: null, email: null }, exclusions), false)
})

test('title workflow: drafts of excluded creators are removed by id and by email match', async () => {
  const { client, exclusions } = await setup()

  const creatorIds = await resolveExcludedCreatorIds(client, exclusions)
  // By auth id (profile email is mixed case, so email alone would be fragile).
  assert.equal(creatorIds.has('u-qa-creator'), true)
  // By case-insensitive email: a legacy creator row not keyed by the admin's auth id.
  assert.equal(creatorIds.has('p-admin-creator'), true)
  assert.equal(creatorIds.has('u-creator'), false)

  const counts = await countAuthoritativeTitleWorkflow(client, FIXTURE_WINDOW, exclusions)

  // Remaining drafts: d-1, d-2 (customer creator) and d-5 (no creator recorded).
  assert.deepEqual(counts, { draft_created: 3, submitted: 1, approved: 1, published: 1 })
})

test('buyer interest: excluded by auth email, by profile email and regardless of case', async () => {
  const { client, exclusions } = await setup()

  const emails = await resolveExcludedInterestEmails(client, exclusions)
  assert.equal(emails.has('qa.agent@internal.example'), true)
  assert.equal(emails.has('mixed.case@internal.example'), true)
  // Current buyer-profile email of an excluded id, lowercased.
  assert.equal(emails.has('new.profile@elsewhere.example'), true)
  assert.equal(emails.has('admin@kstorybridge.example'), true)
  assert.equal(emails.has('buyer@studio.example'), false)

  const interest = await countAuthoritativeInterest(client, FIXTURE_WINDOW, exclusions)

  // Counted: i-1 (customer), i-8 (customer, exactly at window start) and i-6 (see next test).
  // Removed: i-2 (auth email), i-3 (upper-case row), i-4 (profile email), i-5 (admin).
  // i-7 is exactly at endExclusive and is outside the window.
  assert.equal(interest, 3)
})

test('buyer interest limit: a row under an address that is no longer the account\'s stays counted', async () => {
  const fixture = createReportFixture()
  const onlyRetired = {
    ...fixture.tables,
    title_interests: fixture.tables.title_interests.filter(row => row.id === 'i-6'),
  }
  const client = createFakeReportClient({ ...fixture, tables: onlyRetired })
  const exclusions = await resolveReportExclusions(client)

  // title_interests has no user id, so this row cannot be tied to any account.
  assert.equal(await countAuthoritativeInterest(client, FIXTURE_WINDOW, exclusions), 1)
})

test('window boundaries: start is inclusive, endExclusive is exclusive', async () => {
  const client = createFakeReportClient({
    tables: {
      user_buyers: [
        { id: 'a', email: 'a@studio.example', created_at: '2026-11-30T07:59:59.999Z' },
        { id: 'b', email: 'b@studio.example', created_at: '2026-11-30T08:00:00.000Z' },
        { id: 'c', email: 'c@studio.example', created_at: '2026-12-07T07:59:59.999Z' },
        { id: 'd', email: 'd@studio.example', created_at: '2026-12-07T08:00:00.000Z' },
      ],
      user_creators: [],
    },
  })

  const signups = await countAuthoritativeSignups(client, FIXTURE_WINDOW, NO_REPORT_EXCLUSIONS)

  assert.deepEqual(signups, { buyer: 2, creator: 0 })
})

test('reads every page when a table exceeds one page', async () => {
  const rows = Array.from({ length: 2500 }, (_, index) => ({
    id: `id-${String(index).padStart(5, '0')}`,
    buyer_email: index % 5 === 0 ? 'QA.Agent@internal.example' : `buyer${index}@studio.example`,
    created_at: '2026-12-02T00:00:00.000Z',
  }))
  const { exclusions } = await setup()
  const client = createFakeReportClient({ tables: { title_interests: rows, user_buyers: [] } })

  const interest = await countAuthoritativeInterest(client, FIXTURE_WINDOW, exclusions)

  assert.equal(interest, 2000)
  const pages = client.calls.queries.filter(call => call.table === 'title_interests')
  assert.deepEqual(pages.map(call => call.range), [[0, 999], [1000, 1999], [2000, 2999]])
})

test('fails closed on a query error, without leaking the upstream message', async () => {
  const { exclusions } = await setup()
  const fixture = createReportFixture()
  const client = createFakeReportClient({
    ...fixture,
    errors: { user_buyers: { message: 'permission denied for qa.agent@internal.example' } },
  })

  await assert.rejects(
    () => countAuthoritativeSignups(client, FIXTURE_WINDOW, exclusions),
    error => {
      assert.ok(error instanceof ReportCountError)
      assert.equal(error.code, 'report_count_query_failed')
      assert.equal(error.table, 'user_buyers')
      assert.equal(error.reason, 'query_error')
      assert.doesNotMatch(error.message, /@|permission denied/)
      return true
    }
  )
})

test('fails closed when the excluded-creator lookup errors', async () => {
  const { exclusions } = await setup()
  const fixture = createReportFixture()
  const client = createFakeReportClient({ ...fixture, errors: { user_creators: { message: 'boom' } } })

  await assert.rejects(
    () => countAuthoritativeTitleWorkflow(client, FIXTURE_WINDOW, exclusions),
    error => error instanceof ReportCountError && error.table === 'user_creators'
  )
})

test('fails closed when the excluded-profile-email lookup for interests errors', async () => {
  const { exclusions } = await setup()
  const fixture = createReportFixture()
  const client = createFakeReportClient({ ...fixture, errors: { user_buyers: { message: 'boom' } } })

  await assert.rejects(
    () => countAuthoritativeInterest(client, FIXTURE_WINDOW, exclusions),
    error => error instanceof ReportCountError && error.table === 'user_buyers'
  )
})

test('pages through a server-side row cap smaller than the page size', async () => {
  const { exclusions } = await setup()
  const fixture = createReportFixture()
  const client = createFakeReportClient({ ...fixture, maxRows: 2 })

  assert.deepEqual(await countAuthoritativeSignups(client, FIXTURE_WINDOW, exclusions), {
    buyer: 3,
    creator: 1,
  })
})

test('fails closed when a read stops short of its exact count', async () => {
  const stalled = {
    from: () => ({
      select: () => {
        const builder = {
          gte: () => builder,
          lt: () => builder,
          not: () => builder,
          in: () => builder,
          order: () => builder,
          range: from =>
            Promise.resolve(
              from === 0
                ? { data: [{ id: 'a', email: 'a@studio.example' }], error: null, count: 3 }
                : { data: [], error: null, count: 3 }
            ),
        }
        return builder
      },
    }),
  }

  await assert.rejects(
    () => countAuthoritativeSignups(stalled, FIXTURE_WINDOW, NO_REPORT_EXCLUSIONS),
    error => error instanceof ReportCountError && error.reason === 'truncated_read'
  )
})

test('fails closed when the exact count is unavailable', async () => {
  const noCount = {
    from: () => ({
      select: () => {
        const builder = {
          gte: () => builder,
          lt: () => builder,
          order: () => builder,
          range: () => Promise.resolve({ data: [], error: null, count: null }),
        }
        return builder
      },
    }),
  }

  await assert.rejects(
    () => countAuthoritativeSignups(noCount, FIXTURE_WINDOW, NO_REPORT_EXCLUSIONS),
    error => error instanceof ReportCountError && error.reason === 'count_unavailable'
  )
})

test('a full report resolves exclusions once: one admin query and one auth scan', async () => {
  const fixture = createReportFixture()
  const client = createFakeReportClient(fixture)

  const exclusions = await resolveReportExclusions(client)
  await countAuthoritativeReportTotals(client, FIXTURE_WINDOW, exclusions)

  assert.equal(client.calls.listUsers.length, 1)
  assert.equal(client.calls.queries.filter(call => call.table === 'admin').length, 1)
})

test('the count helpers issue reads only against the expected tables', async () => {
  const { client, exclusions } = await setup()
  client.calls.queries.length = 0

  await countAuthoritativeReportTotals(client, FIXTURE_WINDOW, exclusions)

  assert.deepEqual(
    [...new Set(client.calls.queries.map(call => call.table))].sort(),
    ['title_drafts', 'title_interests', 'user_buyers', 'user_creators']
  )
})
