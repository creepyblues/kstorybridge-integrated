// Authoritative (database) counts for the funnel report, with internal and
// admin accounts left out.
//
// The helpers take an injected Supabase-like client so the exact code that
// runs in funnel-report-cron is exercised by unit tests and by the read-only
// dry-run script. They only issue SELECT reads.
//
// Rows are fetched for the window and matched in code rather than with
// PostgREST `in(email, …)` filters. That keeps the identity rules in one place
// and makes them independent of how an email happens to be cased in a row.
// Every read is checked against its exact count; a short read throws instead
// of producing a total that silently includes excluded accounts.

import { normalizeReportEmail, type ReportExclusions } from './report-exclusions.ts'
import type { ReportingWindow } from './reporting-window.ts'
import type { SignupCounts } from './signup-reconciliation.ts'
import type { TitleWorkflowCounts } from './title-workflow-reconciliation.ts'

export const REPORT_COUNT_QUERY_FAILED = 'report_count_query_failed'

export type ReportCountFailureReason = 'query_error' | 'count_unavailable' | 'truncated_read'

/** Sanitized: the message names only the table and a fixed reason. */
export class ReportCountError extends Error {
  code: typeof REPORT_COUNT_QUERY_FAILED
  table: string
  reason: ReportCountFailureReason

  constructor(table: string, reason: ReportCountFailureReason) {
    super(`${REPORT_COUNT_QUERY_FAILED}: table=${table} reason=${reason}`)
    this.name = 'ReportCountError'
    this.code = REPORT_COUNT_QUERY_FAILED
    this.table = table
    this.reason = reason
  }
}

type Row = Record<string, unknown>

interface ReportCountQueryResult {
  data: Row[] | null
  error: { message?: string } | null
  count: number | null
}

/** The subset of the supabase-js query builder these helpers use. */
export interface ReportCountQuery extends PromiseLike<ReportCountQueryResult> {
  gte: (column: string, value: string) => ReportCountQuery
  lt: (column: string, value: string) => ReportCountQuery
  not: (column: string, operator: string, value: unknown) => ReportCountQuery
  in: (column: string, values: string[]) => ReportCountQuery
  order: (column: string, options?: { ascending?: boolean }) => ReportCountQuery
  range: (from: number, to: number) => ReportCountQuery
}

export interface ReportCountClient {
  from: (table: string) => {
    select: (columns: string, options?: { count?: 'exact' }) => ReportCountQuery
  }
}

const PAGE_SIZE = 1000
const MAX_PAGES = 200
const ID_FILTER_CHUNK = 100

interface FetchSpec {
  table: string
  columns: string
  orderBy: string
  apply?: (query: ReportCountQuery) => ReportCountQuery
  pageSize?: number
}

/** Read every matching row, verifying the total against the exact count. */
async function fetchAllRows(client: ReportCountClient, spec: FetchSpec): Promise<Row[]> {
  const pageSize = spec.pageSize ?? PAGE_SIZE
  const rows: Row[] = []
  let expected: number | null = null

  for (let page = 0; ; page += 1) {
    if (page >= MAX_PAGES) throw new ReportCountError(spec.table, 'truncated_read')

    const base = client.from(spec.table).select(spec.columns, { count: 'exact' })
    const filtered = spec.apply ? spec.apply(base) : base
    // Advance by the rows actually received, so a server-side row cap smaller
    // than the page size still pages through everything.
    const offset = rows.length
    let result: ReportCountQueryResult
    try {
      result = await filtered
        .order(spec.orderBy, { ascending: true })
        .range(offset, offset + pageSize - 1)
    } catch {
      throw new ReportCountError(spec.table, 'query_error')
    }

    if (result.error) throw new ReportCountError(spec.table, 'query_error')
    if (typeof result.count !== 'number' || !Array.isArray(result.data)) {
      throw new ReportCountError(spec.table, 'count_unavailable')
    }

    expected = result.count
    rows.push(...result.data)
    if (rows.length >= expected || result.data.length === 0) break
  }

  // A read that stops short of its exact count (or overshoots it because rows
  // changed mid-read) must not be turned into a total.
  if (expected === null || rows.length !== expected) {
    throw new ReportCountError(spec.table, 'truncated_read')
  }
  return rows
}

const inWindow = (column: string, window: ReportingWindow) => (query: ReportCountQuery) =>
  query
    .gte(column, window.start.toISOString())
    .lt(column, window.endExclusive.toISOString())

const asString = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/**
 * A profile row belongs to an excluded account when its id is an excluded auth
 * id, or its email (trimmed, case-insensitive) is an excluded email. The id
 * match is what covers a profile whose email was changed or is mixed case.
 */
export function isExcludedProfile(
  profile: { id?: unknown; email?: unknown },
  exclusions: ReportExclusions,
  lookup = buildExclusionLookup(exclusions)
): boolean {
  const id = asString(profile.id)
  if (id !== null && lookup.userIds.has(id)) return true
  const email = normalizeReportEmail(asString(profile.email))
  return email !== null && lookup.emails.has(email)
}

function buildExclusionLookup(exclusions: ReportExclusions): {
  userIds: Set<string>
  emails: Set<string>
} {
  return {
    userIds: new Set(exclusions.userIds),
    emails: new Set(
      exclusions.emails
        .map(email => normalizeReportEmail(email))
        .filter((email): email is string => email !== null)
    ),
  }
}

/** New buyer and creator profiles created in the window, excluded accounts left out. */
export async function countAuthoritativeSignups(
  client: ReportCountClient,
  window: ReportingWindow,
  exclusions: ReportExclusions
): Promise<SignupCounts> {
  const lookup = buildExclusionLookup(exclusions)

  const countExternalProfiles = async (table: 'user_buyers' | 'user_creators') => {
    const rows = await fetchAllRows(client, {
      table,
      columns: 'id,email',
      orderBy: 'id',
      apply: inWindow('created_at', window),
    })
    return rows.filter(row => !isExcludedProfile(row, exclusions, lookup)).length
  }

  const [buyer, creator] = await Promise.all([
    countExternalProfiles('user_buyers'),
    countExternalProfiles('user_creators'),
  ])
  return { buyer, creator }
}

/**
 * Creator profile ids whose drafts must not count: every excluded auth id
 * (`user_creators.id` is the auth id), plus any creator profile whose email
 * matches an excluded email case-insensitively.
 */
export async function resolveExcludedCreatorIds(
  client: ReportCountClient,
  exclusions: ReportExclusions
): Promise<Set<string>> {
  const ids = new Set(exclusions.userIds)
  if (exclusions.emails.length === 0) return ids

  const lookup = buildExclusionLookup(exclusions)
  const creators = await fetchAllRows(client, {
    table: 'user_creators',
    columns: 'id,email',
    orderBy: 'id',
  })
  for (const creator of creators) {
    const id = asString(creator.id)
    if (id !== null && isExcludedProfile(creator, exclusions, lookup)) ids.add(id)
  }
  return ids
}

/** Title-draft outcomes in the window, drafts of excluded creators left out. */
export async function countAuthoritativeTitleWorkflow(
  client: ReportCountClient,
  window: ReportingWindow,
  exclusions: ReportExclusions
): Promise<TitleWorkflowCounts> {
  const excludedCreatorIds = await resolveExcludedCreatorIds(client, exclusions)

  const countExternalDrafts = async (
    timestamp: 'created_at' | 'submitted_at' | 'approved_at',
    linkedOnly = false
  ) => {
    const rows = await fetchAllRows(client, {
      table: 'title_drafts',
      columns: 'id,creator_id',
      orderBy: 'id',
      apply: query => {
        const windowed = inWindow(timestamp, window)(query)
        return linkedOnly ? windowed.not('published_title_id', 'is', null) : windowed
      },
    })
    return rows.filter(row => {
      const creatorId = asString(row.creator_id)
      return creatorId === null || !excludedCreatorIds.has(creatorId)
    }).length
  }

  const [draftCreated, submitted, approved, published] = await Promise.all([
    countExternalDrafts('created_at'),
    countExternalDrafts('submitted_at'),
    countExternalDrafts('approved_at'),
    countExternalDrafts('approved_at', true),
  ])

  return { draft_created: draftCreated, submitted, approved, published }
}

/**
 * Emails under which an excluded account may have recorded buyer interest:
 * the excluded emails themselves plus the current `user_buyers` profile email
 * of every excluded auth id.
 */
export async function resolveExcludedInterestEmails(
  client: ReportCountClient,
  exclusions: ReportExclusions
): Promise<Set<string>> {
  const emails = buildExclusionLookup(exclusions).emails

  for (let offset = 0; offset < exclusions.userIds.length; offset += ID_FILTER_CHUNK) {
    const chunk = exclusions.userIds.slice(offset, offset + ID_FILTER_CHUNK)
    const profiles = await fetchAllRows(client, {
      table: 'user_buyers',
      columns: 'id,email',
      orderBy: 'id',
      apply: query => query.in('id', chunk),
    })
    for (const profile of profiles) {
      const email = normalizeReportEmail(asString(profile.email))
      if (email) emails.add(email)
    }
  }
  return emails
}

/**
 * Buyer-interest rows created in the window, excluded accounts left out.
 *
 * LIMIT — email only. `title_interests` stores `buyer_email` and no user id
 * (express-interest writes the caller's auth email, lowercased). A row can
 * therefore only be attributed through an email: the account's current auth
 * email or its current buyer-profile email. A row recorded under an address
 * that is now neither (for example an old auth email changed since) cannot be
 * tied back to the account and stays counted.
 */
export async function countAuthoritativeInterest(
  client: ReportCountClient,
  window: ReportingWindow,
  exclusions: ReportExclusions
): Promise<number> {
  const excludedEmails = await resolveExcludedInterestEmails(client, exclusions)
  const rows = await fetchAllRows(client, {
    table: 'title_interests',
    columns: 'id,buyer_email',
    orderBy: 'id',
    apply: inWindow('created_at', window),
  })
  return rows.filter(row => {
    const email = normalizeReportEmail(asString(row.buyer_email))
    return email === null || !excludedEmails.has(email)
  }).length
}

export interface AuthoritativeReportCounts {
  signups: SignupCounts
  titleWorkflow: TitleWorkflowCounts
  interest: number
}

/** All three authoritative counts for one already-resolved exclusion set. */
export async function countAuthoritativeReportTotals(
  client: ReportCountClient,
  window: ReportingWindow,
  exclusions: ReportExclusions
): Promise<AuthoritativeReportCounts> {
  const signups = await countAuthoritativeSignups(client, window, exclusions)
  const titleWorkflow = await countAuthoritativeTitleWorkflow(client, window, exclusions)
  const interest = await countAuthoritativeInterest(client, window, exclusions)
  return { signups, titleWorkflow, interest }
}
