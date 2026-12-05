// Slate Lab — admin-only recommender trainer.
//
// An admin submits a company website. This function researches the company,
// infers what it would want to adapt, recommends catalog titles, and records the
// admin's accept/reject decision on each. Decisions feed later runs and scoring.
//
// Access: every action requires an active admin (same check as approve-title).
// Data: reads `titles`; writes only the three slate_lab_* tables.
// External calls: the submitted website (GET) and the OpenAI API.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { authorizeActiveAdminRequest } from '../_shared/admin-authorization.ts'
import {
  DEFAULT_BAR,
  SLATE_LAB_PROMPT_VERSION,
  buildMandateText,
  buildRankingPrompt,
  computeStats,
  evaluateBar,
  extractJsonObject,
  htmlToText,
  normalizeCompanyUrl,
  parseRanking,
  sanitizeProfile,
  scoreReplay,
  statsByVersion,
  type CandidateTitle,
  type CompanyProfile,
  type PastExample,
  type RankedRecommendation,
  type ScoredRun,
} from '../_shared/slate-lab.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-slate-lab-key',
}

const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY')
// Models are settings so different ones can be compared on the same companies.
const RESEARCH_MODELS = (Deno.env.get('SLATE_LAB_RESEARCH_MODELS') ?? 'gpt-4.1,gpt-4o')
  .split(',').map(model => model.trim()).filter(Boolean)
const RANK_MODEL = Deno.env.get('SLATE_LAB_RANK_MODEL') ?? 'gpt-4o'
const FALLBACK_PROFILE_MODEL = 'gpt-4o'
const CANDIDATE_POOL = 40
const EXAMPLE_RUNS = 20

// deno-lint-ignore no-explicit-any
type Db = any

// What the private agent key may do. It cannot record decisions or change lessons.
const AGENT_KEY_ACTIONS = new Set(['find_site', 'analyze', 'run', 'overview'])

/** Compares two secrets without leaking where they differ. */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const digest = async (value: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  const [left, right] = await Promise.all([digest(a), digest(b)])
  let diff = 0
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i]
  return diff === 0
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

class LabError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

// ── Website ───────────────────────────────────────────────────────────────────

async function fetchPageText(url: string, maxChars: number): Promise<string> {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'KStoryBridgeSlateLab/1.0 (+https://kstorybridge.com)', Accept: 'text/html' },
    redirect: 'follow',
    signal: AbortSignal.timeout(9000),
  })
  // A redirect must not lead somewhere we would have refused to fetch directly.
  if (!normalizeCompanyUrl(response.url).ok) throw new Error('redirected_to_blocked_host')
  if (!response.ok) throw new Error(`site_status_${response.status}`)
  const type = response.headers.get('content-type') ?? ''
  if (!type.includes('html') && !type.includes('text')) throw new Error('site_not_html')
  const html = (await response.text()).slice(0, 600_000)
  return htmlToText(html, maxChars)
}

async function readWebsite(url: string): Promise<string> {
  const home = await fetchPageText(url, 7000)
  // Credits and team pages often live one click away; try the usual paths quietly.
  const origin = new URL(url).origin
  const extras = await Promise.all(
    ['/about', '/projects', '/work'].map(path => fetchPageText(`${origin}${path}`, 2500).catch(() => ''))
  )
  return [home, ...extras.filter(text => text.length > 200)].join('\n---\n').slice(0, 14000)
}

// ── OpenAI ────────────────────────────────────────────────────────────────────

interface Usage {
  [key: string]: number | string
}

const PROFILE_INSTRUCTIONS = `You research film and television companies for a rights-sales team.
Given a company's website text, work out who they are and what they have produced, then predict what kind of source material they would want to adapt NOW.
Use the people's and company's real credits. Prefer IMDb, Wikipedia, trade press (Deadline, Variety, The Hollywood Reporter) and the company's own site.
Search more than once: look up the company, and separately the credits of each named principal.
Only state a production if a source supports it. Every production MUST carry the "source_url" of the page that supports it; leave a production out if you have no URL for it. List every page you relied on in "sources". If you cannot verify credits, say so and lower your confidence. Never guess titles.
Reply with JSON only, in this shape:
{"company_name":"","company_type":"production company | studio | streamer | network | financier | talent/management | other","summary":"2-3 sentences",
"people":[{"name":"","role":""}],
"productions":[{"title":"","year":"","format":"film | TV series | limited series | animation | other","role":"produced | financed | distributed | developed","source_url":""}],
"inferred_interests":{"formats":[],"genres":[],"tones":[],"audiences":[],"notes":"what they seem to be buying now and why you think so"},
"confidence":"low | medium | high","confidence_reason":"","sources":[{"url":"","title":""}]}`

async function openai(path: string, body: unknown, timeoutMs: number) {
  const response = await fetch(`https://api.openai.com/v1/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300)
    throw new Error(`openai_${path.replace('/', '_')}_${response.status}: ${detail}`)
  }
  return response.json()
}

async function researchProfile(
  url: string,
  host: string,
  siteText: string,
  hint: string,
  usage: Usage
): Promise<{ profile: CompanyProfile; mode: 'web' | 'website_only'; model: string }> {
  const input = `Company website: ${url}\n${hint ? `Known details (from our own records): ${hint}\n` : ''}\nWEBSITE TEXT:\n${siteText || '(the site returned no readable text)'}`
  const failures: string[] = []

  for (const model of RESEARCH_MODELS) {
    try {
      const data = await openai(
        'responses',
        {
          model,
          tools: [{ type: 'web_search' }],
          include: ['web_search_call.action.sources'],
          instructions: PROFILE_INSTRUCTIONS,
          input,
        },
        110_000
      )
      // deno-lint-ignore no-explicit-any
      const outputs: any[] = Array.isArray(data.output) ? data.output : []
      const searches = outputs.filter(item => item.type === 'web_search_call').length
      const parts = outputs.filter(item => item.type === 'message').flatMap(item => item.content ?? [])
      // deno-lint-ignore no-explicit-any
      const text = parts.filter((part: any) => part.type === 'output_text').map((part: any) => part.text).join('\n')
      const cited = parts
        // deno-lint-ignore no-explicit-any
        .flatMap((part: any) => part.annotations ?? [])
        // deno-lint-ignore no-explicit-any
        .filter((annotation: any) => annotation.type === 'url_citation')
        // deno-lint-ignore no-explicit-any
        .map((annotation: any) => ({ url: annotation.url, title: annotation.title }))
      // Pages the search tool actually opened, as a fallback when the model lists none.
      const searched = outputs
        .filter(item => item.type === 'web_search_call')
        // deno-lint-ignore no-explicit-any
        .flatMap(item => (item.action?.sources ?? []) as any[])
        // deno-lint-ignore no-explicit-any
        .map((source: any) => ({ url: source.url, title: source.title ?? null }))
      // deno-lint-ignore no-explicit-any
      const raw = extractJsonObject(text) as any
      const listed = [...(Array.isArray(raw.sources) ? raw.sources : []), ...cited]
      raw.sources = listed.length > 0 ? listed : searched.slice(0, 10)
      const profile = sanitizeProfile(raw, host)
      profile.sources = profile.sources.filter(
        (source, index, all) => all.findIndex(other => other.url === source.url) === index
      )
      usage.research_model = model
      usage.research_web_searches = searches
      usage.research_input_tokens = data.usage?.input_tokens ?? 0
      usage.research_output_tokens = data.usage?.output_tokens ?? 0
      return { profile, mode: 'web', model }
    } catch (error) {
      failures.push(`${model}: ${String((error as Error).message).slice(0, 160)}`)
    }
  }

  // Web research unavailable: fall back to what the website itself says.
  console.error('[slate-lab] web research failed, using website only:', failures.join(' | '))
  const data = await openai(
    'chat/completions',
    {
      model: FALLBACK_PROFILE_MODEL,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: `${PROFILE_INSTRUCTIONS}\nYou cannot search the web in this run. Use ONLY the website text. List a production only if the website names it, with the website as its source. Confidence must be "low" unless the site lists clear credits.`,
        },
        { role: 'user', content: input },
      ],
    },
    60_000
  )
  usage.research_model = `${FALLBACK_PROFILE_MODEL} (no web)`
  usage.research_failures = failures.join(' | ').slice(0, 500)
  usage.research_input_tokens = data.usage?.prompt_tokens ?? 0
  usage.research_output_tokens = data.usage?.completion_tokens ?? 0
  const profile = sanitizeProfile(extractJsonObject(data.choices?.[0]?.message?.content ?? ''), host)
  return { profile, mode: 'website_only', model: `${FALLBACK_PROFILE_MODEL}-noweb` }
}

async function embed(text: string, usage: Usage): Promise<number[]> {
  const data = await openai('embeddings', { input: text, model: 'text-embedding-ada-002' }, 30_000)
  usage.embedding_tokens = data.usage?.total_tokens ?? 0
  return data.data[0].embedding
}

/**
 * Finds a company's own official website from its name and principals.
 * Returns null when no official site can be identified; it never guesses.
 */
async function findSite(body: Record<string, unknown>) {
  const company = typeof body.company === 'string' ? body.company.replace(/\s+/g, ' ').trim().slice(0, 120) : ''
  const principals = typeof body.principals === 'string' ? body.principals.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
  if (company.length < 2) throw new LabError(400, 'Company name is required.')
  const failures: string[] = []
  for (const model of RESEARCH_MODELS) {
    try {
      const data = await openai(
        'responses',
        {
          model,
          tools: [{ type: 'web_search' }],
          instructions:
            'Find the official website of a film/TV production company. It must be the company\'s OWN site (its own domain), not IMDb, Wikipedia, LinkedIn, social media, a parent studio, a talent agency or a news article. If the company has no site of its own, or you are not sure, answer null. Reply with JSON only: {"url": "https://..." or null, "confidence": "low|medium|high", "reason": "one sentence"}',
          input: `Company: ${company}\nPrincipal(s): ${principals || 'unknown'}`,
        },
        90_000
      )
      // deno-lint-ignore no-explicit-any
      const text = (Array.isArray(data.output) ? data.output : []).filter((item: any) => item.type === 'message')
        // deno-lint-ignore no-explicit-any
        .flatMap((item: any) => item.content ?? []).filter((part: any) => part.type === 'output_text')
        // deno-lint-ignore no-explicit-any
        .map((part: any) => part.text).join('\n')
      // deno-lint-ignore no-explicit-any
      const raw = extractJsonObject(text) as any
      const check = typeof raw.url === 'string' ? normalizeCompanyUrl(raw.url) : null
      const blocked = /(^|\.)(imdb\.com|wikipedia\.org|linkedin\.com|facebook\.com|instagram\.com|x\.com|twitter\.com|youtube\.com|tiktok\.com|deadline\.com|variety\.com|hollywoodreporter\.com)$/i
      const usable = check && check.ok === true && !blocked.test(check.host) ? check : null
      return {
        url: usable ? usable.url : null,
        confidence: typeof raw.confidence === 'string' ? raw.confidence.slice(0, 10) : 'low',
        reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 240) : '',
        model,
        input_tokens: data.usage?.input_tokens ?? 0,
        output_tokens: data.usage?.output_tokens ?? 0,
      }
    } catch (error) {
      failures.push(`${model}: ${String((error as Error).message).slice(0, 160)}`)
    }
  }
  throw new Error(`site_search_failed: ${failures.join(' | ')}`)
}

// ── Catalog and history ───────────────────────────────────────────────────────

const TITLE_COLUMNS =
  'title_id,slug,title_name_en,title_name_kr,tagline,synopsis,genre,content_format,tone,audience,comps,views,rating,chapters,completed,title_image'

async function findCandidates(db: Db, embedding: number[]): Promise<CandidateTitle[]> {
  const { data: matches, error } = await db.rpc('match_titles_by_embedding_optimized', {
    query_embedding: embedding,
    match_threshold: 0.2,
    match_count: CANDIDATE_POOL * 2,
  })
  if (error) throw new Error(`candidate_search_failed: ${error.message}`)
  const ids: string[] = (matches ?? []).map((row: { title_id: string }) => row.title_id)
  if (ids.length === 0) return []

  // Same visibility rule as the buyer-facing search: published priorities only.
  const { data: rows, error: titleError } = await db
    .from('titles').select(TITLE_COLUMNS).in('title_id', ids).in('priority', ['1', '2'])
  if (titleError) throw new Error(`candidate_load_failed: ${titleError.message}`)
  const byId = new Map((rows ?? []).map((row: CandidateTitle) => [row.title_id, row]))
  return ids
    .map(id => byId.get(id))
    .filter((row): row is CandidateTitle => Boolean(row))
    .slice(0, CANDIDATE_POOL)
}

async function loadLessons(db: Db): Promise<string[]> {
  const { data, error } = await db
    .from('slate_lab_lessons').select('lesson').eq('active', true).order('created_at', { ascending: true }).limit(30)
  if (error) throw new Error(`lessons_load_failed: ${error.message}`)
  return (data ?? []).map((row: { lesson: string }) => row.lesson)
}

/** Past judged companies, used as examples. `excludeUrl` keeps a replay from seeing its own answers. */
async function loadExamples(db: Db, excludeUrl: string | null): Promise<PastExample[]> {
  const { data: runs, error } = await db
    .from('slate_lab_runs')
    .select('id,source_url,company_name,mandate_text,slate_lab_recommendations(title_id,decision,decision_reason)')
    .is('replay_of', null).eq('status', 'complete')
    .order('created_at', { ascending: false }).limit(60)
  if (error) throw new Error(`examples_load_failed: ${error.message}`)

  // deno-lint-ignore no-explicit-any
  const usable = (runs ?? []).filter((run: any) =>
    run.source_url !== excludeUrl &&
    // deno-lint-ignore no-explicit-any
    (run.slate_lab_recommendations ?? []).some((rec: any) => rec.decision)
  ).slice(0, EXAMPLE_RUNS)
  // deno-lint-ignore no-explicit-any
  const titleIds = [...new Set(usable.flatMap((run: any) => run.slate_lab_recommendations.map((rec: any) => rec.title_id)))]
  if (titleIds.length === 0) return []
  const { data: titles } = await db.from('titles').select('title_id,title_name_en,title_name_kr').in('title_id', titleIds)
  const names = new Map(
    (titles ?? []).map((t: { title_id: string; title_name_en: string | null; title_name_kr: string | null }) =>
      [t.title_id, t.title_name_en || t.title_name_kr || 'Untitled'])
  )
  // deno-lint-ignore no-explicit-any
  return usable.map((run: any) => {
    // deno-lint-ignore no-explicit-any
    const pick = (decision: string) => run.slate_lab_recommendations.filter((rec: any) => rec.decision === decision)
      // deno-lint-ignore no-explicit-any
      .map((rec: any) => ({ title: names.get(rec.title_id) ?? 'Untitled', reason: rec.decision_reason }))
    return {
      company_name: run.company_name || run.source_url,
      interests: run.mandate_text || '',
      accepted: pick('accept'),
      rejected: pick('reject'),
    }
  })
}

async function rank(
  profile: CompanyProfile,
  candidates: CandidateTitle[],
  lessons: string[],
  examples: PastExample[],
  usage: Usage
) {
  if (candidates.length === 0) {
    return { recommendations: [], noFitNote: 'No catalog titles were close enough to this company to consider.' }
  }
  const prompt = buildRankingPrompt({ profile, candidates, lessons, examples })
  const data = await openai(
    'chat/completions',
    {
      model: RANK_MODEL,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }],
    },
    90_000
  )
  usage.rank_model = RANK_MODEL
  usage.rank_input_tokens = data.usage?.prompt_tokens ?? 0
  usage.rank_output_tokens = data.usage?.completion_tokens ?? 0
  return parseRanking(extractJsonObject(data.choices?.[0]?.message?.content ?? ''), candidates)
}

// ── Actions ───────────────────────────────────────────────────────────────────

async function loadRun(db: Db, runId: string) {
  const { data: run, error } = await db
    .from('slate_lab_runs')
    .select(`*, slate_lab_recommendations(*, titles(${TITLE_COLUMNS}))`)
    .eq('id', runId).maybeSingle()
  if (error) throw new Error(`run_load_failed: ${error.message}`)
  if (!run) throw new LabError(404, 'Run not found')
  run.slate_lab_recommendations.sort((a: { rank: number }, b: { rank: number }) => a.rank - b.rank)
  return run
}

async function saveRun(db: Db, row: Record<string, unknown>, recommendations: RankedRecommendation[]) {
  const { data: run, error } = await db.from('slate_lab_runs').insert(row).select('id').single()
  if (error) throw new Error(`run_save_failed: ${error.message}`)
  if (recommendations.length > 0) {
    const { error: recError } = await db
      .from('slate_lab_recommendations').insert(recommendations.map(rec => ({ ...rec, run_id: run.id })))
    if (recError) throw new Error(`recommendations_save_failed: ${recError.message}`)
  }
  return run.id as string
}

async function analyze(db: Db, adminUserId: string, body: Record<string, unknown>) {
  const check = normalizeCompanyUrl(body.url)
  if (check.ok === false) throw new LabError(400, check.error)
  const started = Date.now()
  const usage: Usage = {}

  let siteText = ''
  try {
    siteText = await readWebsite(check.url)
  } catch (error) {
    usage.site_error = String((error as Error).message).slice(0, 120)
  }

  const hint = typeof body.hint === 'string' ? body.hint.replace(/\s+/g, ' ').trim().slice(0, 300) : ''
  const { profile, mode, model } = await researchProfile(check.url, check.host, siteText, hint, usage)
  const mandateText = buildMandateText(profile)
  const [embedding, lessons, examples] = await Promise.all([
    embed(mandateText, usage), loadLessons(db), loadExamples(db, null),
  ])
  const candidates = await findCandidates(db, embedding)
  const ranked = await rank(profile, candidates, lessons, examples, usage)

  const runId = await saveRun(db, {
    created_by: adminUserId,
    source_url: check.url,
    company_name: profile.company_name,
    agent_version: `${SLATE_LAB_PROMPT_VERSION}|research:${model}|rank:${RANK_MODEL}`,
    profile,
    mandate_text: mandateText,
    candidate_count: candidates.length,
    lessons_used: lessons.length,
    examples_used: examples.length,
    no_fit_note: ranked.noFitNote || null,
    research_mode: mode,
    usage,
    duration_ms: Date.now() - started,
  }, ranked.recommendations)
  return { run: await loadRun(db, runId) }
}

async function replay(db: Db, adminUserId: string, body: Record<string, unknown>) {
  const original = await loadRun(db, String(body.run_id ?? ''))
  if (original.replay_of) throw new LabError(400, 'Replay the original run, not a replay.')
  const started = Date.now()
  const usage: Usage = {}
  const profile = original.profile as CompanyProfile
  const mandateText = original.mandate_text || buildMandateText(profile)
  const [embedding, lessons, examples] = await Promise.all([
    embed(mandateText, usage), loadLessons(db), loadExamples(db, original.source_url),
  ])
  const candidates = await findCandidates(db, embedding)
  const ranked = await rank(profile, candidates, lessons, examples, usage)

  const runId = await saveRun(db, {
    created_by: adminUserId,
    source_url: original.source_url,
    company_name: original.company_name,
    agent_version: `${SLATE_LAB_PROMPT_VERSION}|research:stored|rank:${RANK_MODEL}`,
    replay_of: original.id,
    profile,
    mandate_text: mandateText,
    candidate_count: candidates.length,
    lessons_used: lessons.length,
    examples_used: examples.length,
    no_fit_note: ranked.noFitNote || null,
    research_mode: original.research_mode,
    usage,
    duration_ms: Date.now() - started,
  }, ranked.recommendations)

  const known = new Map<string, 'accept' | 'reject'>(
    original.slate_lab_recommendations
      .filter((rec: { decision: string | null }) => rec.decision)
      .map((rec: { title_id: string; decision: 'accept' | 'reject' }) => [rec.title_id, rec.decision])
  )
  const originalTop = original.slate_lab_recommendations.map((rec: { title_id: string }) => rec.title_id)
  return {
    run: await loadRun(db, runId),
    comparison: {
      original: scoreReplay(originalTop, known),
      replay: scoreReplay(ranked.recommendations.map(rec => rec.title_id), known),
    },
  }
}

async function decide(db: Db, adminUserId: string, body: Record<string, unknown>) {
  const decision = body.decision
  if (decision !== 'accept' && decision !== 'reject' && decision !== null) {
    throw new LabError(400, 'Decision must be accept, reject or null.')
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
  const { data, error } = await db
    .from('slate_lab_recommendations')
    .update({
      decision,
      decision_reason: decision ? reason || null : null,
      decided_by: decision ? adminUserId : null,
      decided_at: decision ? new Date().toISOString() : null,
    })
    .eq('id', String(body.recommendation_id ?? '')).select('id,run_id,decision,decision_reason').maybeSingle()
  if (error) throw new Error(`decision_save_failed: ${error.message}`)
  if (!data) throw new LabError(404, 'Recommendation not found')
  return { recommendation: data }
}

async function overview(db: Db) {
  const { data: runs, error } = await db
    .from('slate_lab_runs')
    .select('id,created_at,source_url,company_name,agent_version,replay_of,research_mode,status,slate_lab_recommendations(title_id,rank,decision)')
    .eq('status', 'complete').order('created_at', { ascending: false }).limit(500)
  if (error) throw new Error(`overview_failed: ${error.message}`)
  // deno-lint-ignore no-explicit-any
  const scored: ScoredRun[] = (runs ?? []).map((run: any) => ({
    id: run.id, created_at: run.created_at, agent_version: run.agent_version, replay_of: run.replay_of,
    recommendations: run.slate_lab_recommendations,
  }))
  const { data: lessons } = await db.from('slate_lab_lessons').select('*').order('created_at', { ascending: true })
  return {
    // deno-lint-ignore no-explicit-any
    runs: (runs ?? []).filter((run: any) => !run.replay_of).slice(0, 300).map((run: any) => ({
      id: run.id, created_at: run.created_at, source_url: run.source_url, company_name: run.company_name,
      research_mode: run.research_mode,
      recommended: run.slate_lab_recommendations.length,
      // deno-lint-ignore no-explicit-any
      accepted: run.slate_lab_recommendations.filter((rec: any) => rec.decision === 'accept').length,
      // deno-lint-ignore no-explicit-any
      undecided: run.slate_lab_recommendations.filter((rec: any) => !rec.decision).length,
    })),
    stats: computeStats(scored),
    by_version: statsByVersion(scored),
    bar: evaluateBar(scored, DEFAULT_BAR),
    lessons: lessons ?? [],
    models: { research: RESEARCH_MODELS, rank: RANK_MODEL },
  }
}

async function lessonAdd(db: Db, adminUserId: string, body: Record<string, unknown>) {
  const lesson = typeof body.lesson === 'string' ? body.lesson.replace(/\s+/g, ' ').trim().slice(0, 400) : ''
  if (lesson.length < 8) throw new LabError(400, 'Write the lesson as a full sentence.')
  const { data, error } = await db
    .from('slate_lab_lessons').insert({ lesson, source: 'manual', active: true, created_by: adminUserId }).select('*').single()
  if (error) throw new Error(`lesson_save_failed: ${error.message}`)
  return { lesson: data }
}

async function lessonSet(db: Db, body: Record<string, unknown>) {
  const { data, error } = await db
    .from('slate_lab_lessons').update({ active: body.active === true })
    .eq('id', String(body.lesson_id ?? '')).select('*').maybeSingle()
  if (error) throw new Error(`lesson_update_failed: ${error.message}`)
  if (!data) throw new LabError(404, 'Lesson not found')
  return { lesson: data }
}

/** Proposes lessons from reject reasons. They are saved inactive for the admin to review. */
async function distill(db: Db, adminUserId: string) {
  const { data: rejected, error } = await db
    .from('slate_lab_recommendations')
    .select('decision_reason,rationale,titles(title_name_en,genre,content_format),slate_lab_runs(company_name,mandate_text)')
    .eq('decision', 'reject').not('decision_reason', 'is', null)
    .order('decided_at', { ascending: false }).limit(60)
  if (error) throw new Error(`distill_load_failed: ${error.message}`)
  if (!rejected || rejected.length < 3) throw new LabError(400, 'Need at least three rejections with a reason first.')
  const existing = await loadLessons(db)
  // deno-lint-ignore no-explicit-any
  const lines = rejected.map((row: any) =>
    `- For ${row.slate_lab_runs?.company_name ?? 'a company'}: rejected "${row.titles?.title_name_en ?? 'a title'}" (${row.titles?.content_format ?? '?'}; ${(row.titles?.genre ?? []).join('/')}). Reason: ${row.decision_reason}`)
  const data = await openai(
    'chat/completions',
    {
      model: RANK_MODEL,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'A producer rejected these title recommendations and said why. Write up to five short, general rules a recommender should follow in future. Each rule must be supported by at least two rejections, must not name a specific company, and must not repeat an existing rule. Reply with JSON: {"lessons":["..."]}. Return an empty list if no pattern repeats.',
        },
        { role: 'user', content: `EXISTING RULES:\n${existing.map(l => `- ${l}`).join('\n') || 'none'}\n\nREJECTIONS:\n${lines.join('\n')}` },
      ],
    },
    60_000
  )
  // deno-lint-ignore no-explicit-any
  const proposed: string[] = ((extractJsonObject(data.choices?.[0]?.message?.content ?? '') as any).lessons ?? [])
    .filter((lesson: unknown) => typeof lesson === 'string' && lesson.trim().length >= 8)
    .map((lesson: string) => lesson.replace(/\s+/g, ' ').trim().slice(0, 400)).slice(0, 5)
  if (proposed.length === 0) return { lessons: [] }
  const { data: saved, error: saveError } = await db
    .from('slate_lab_lessons')
    .insert(proposed.map(lesson => ({ lesson, source: 'derived', active: false, created_by: adminUserId }))).select('*')
  if (saveError) throw new Error(`lesson_save_failed: ${saveError.message}`)
  return { lessons: saved }
}

// ── Handler ───────────────────────────────────────────────────────────────────

serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const db = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    // Two ways in: a signed-in active admin (the page), or the private agent key
    // (batch runs and the dedicated agent). The key is limited to a fixed set of
    // actions and its work is attributed to a configured admin.
    let adminUserId: string
    const presentedKey = req.headers.get('x-slate-lab-key')
    if (presentedKey) {
      const agentKey = Deno.env.get('SLATE_LAB_AGENT_KEY') ?? ''
      const agentUserId = Deno.env.get('SLATE_LAB_AGENT_USER_ID') ?? ''
      if (agentKey.length < 32 || !agentUserId || !(await sameSecret(presentedKey, agentKey))) {
        return json({ error: 'Unauthorized' }, 401)
      }
      if (!AGENT_KEY_ACTIONS.has(String(body.action))) return json({ error: 'Action not allowed for this key' }, 403)
      adminUserId = agentUserId
    } else {
      const authorization = await authorizeActiveAdminRequest({
        authorization: req.headers.get('Authorization'),
        claimedAdminUserId: body.adminUserId,
        getAuthenticatedUserId: async token => {
          const { data: { user }, error } = await db.auth.getUser(token)
          return error || !user ? null : user.id
        },
        isActiveAdmin: async userId => {
          const { data, error } = await db.from('admin').select('id').eq('id', userId).eq('active', true).maybeSingle()
          if (error) throw new Error('active_admin_lookup_failed')
          return data?.id === userId
        },
      })
      if (authorization.authorized === false) return json({ error: authorization.error }, authorization.status)
      adminUserId = authorization.adminUserId
    }

    const needsAi = ['analyze', 'replay', 'distill', 'find_site'].includes(String(body.action))
    if (needsAi && !OPENAI_API_KEY) return json({ error: 'AI is not configured for this function.' }, 503)

    switch (body.action) {
      case 'find_site': return json(await findSite(body))
      case 'analyze': return json(await analyze(db, adminUserId, body))
      case 'replay': return json(await replay(db, adminUserId, body))
      case 'decide': return json(await decide(db, adminUserId, body))
      case 'run': return json({ run: await loadRun(db, String(body.run_id ?? '')) })
      case 'overview': return json(await overview(db))
      case 'lesson_add': return json(await lessonAdd(db, adminUserId, body))
      case 'lesson_set': return json(await lessonSet(db, body))
      case 'distill': return json(await distill(db, adminUserId))
      default: return json({ error: 'Unknown action' }, 400)
    }
  } catch (error) {
    if (error instanceof LabError) return json({ error: error.message }, error.status)
    console.error('[slate-lab] failed:', (error as Error).message)
    return json({ error: 'The analysis failed. Please try again.', detail: String((error as Error).message).slice(0, 200) }, 500)
  }
})
