// Slate Lab: pure logic for the admin-only recommender trainer.
//
// An admin enters a company website. The agent builds a profile of the company,
// recommends catalog titles, and the admin accepts or rejects each one. Those
// decisions feed the next runs (as examples and lessons) and are the score.
//
// Everything here is side-effect free so it can be unit-tested with Node.

export const SLATE_LAB_PROMPT_VERSION = 'p3'
export const MAX_RECOMMENDATIONS = 6
export const TOP_K = 5

// ── URL safety ────────────────────────────────────────────────────────────────

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^\[/, // any IPv6 literal
]

export type UrlCheck = { ok: true; url: string; host: string } | { ok: false; error: string }

/** Accepts only public http(s) URLs. Adds https:// when the scheme is missing. */
export function normalizeCompanyUrl(input: unknown): UrlCheck {
  if (typeof input !== 'string' || !input.trim()) return { ok: false, error: 'Enter a website address.' }
  const raw = input.trim()
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    return { ok: false, error: 'That does not look like a website address.' }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Only http and https addresses are supported.' }
  }
  const host = parsed.hostname.toLowerCase()
  if (!host.includes('.') || /^\d+(\.\d+){3}$/.test(host) || PRIVATE_HOST_PATTERNS.some(p => p.test(host))) {
    return { ok: false, error: 'Enter a public company website.' }
  }
  if (parsed.username || parsed.password) return { ok: false, error: 'Addresses with credentials are not supported.' }
  parsed.hash = ''
  return { ok: true, url: parsed.toString(), host }
}

// ── Website text ──────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** Reduces an HTML page to readable text for the model. */
export function htmlToText(html: string, maxChars = 9000): string {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ''
  const description =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)?.[1] ??
    html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i)?.[1] ??
    ''
  const body = html
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|section|article|tr|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
  const decode = (text: string) =>
    text
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match)
  const clean = (text: string) =>
    decode(text)
      .split('\n')
      .map(line => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n')
  const parts = [
    title && `PAGE TITLE: ${clean(title)}`,
    description && `META DESCRIPTION: ${clean(description)}`,
    clean(body),
  ].filter(Boolean)
  return parts.join('\n').slice(0, maxChars)
}

// ── Profile ───────────────────────────────────────────────────────────────────

export interface CompanyProduction {
  title: string
  year?: string | null
  format?: string | null
  role?: string | null
  source_url?: string | null
}

export interface CompanyProfile {
  company_name: string
  company_type: string
  summary: string
  people: Array<{ name: string; role?: string | null }>
  productions: CompanyProduction[]
  inferred_interests: {
    formats: string[]
    genres: string[]
    tones: string[]
    audiences: string[]
    notes: string
  }
  confidence: 'low' | 'medium' | 'high'
  confidence_reason: string
  sources: Array<{ url: string; title?: string | null }>
}

const asString = (value: unknown, max = 600): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
const asStringList = (value: unknown, maxItems = 12): string[] =>
  Array.isArray(value) ? value.map(item => asString(item, 80)).filter(Boolean).slice(0, maxItems) : []
const asHttpUrl = (value: unknown): string | null => {
  const text = asString(value, 500)
  return /^https?:\/\//i.test(text) ? text : null
}

/** Coerces whatever the model returned into a safe, bounded profile. */
export function sanitizeProfile(raw: unknown, fallbackName: string): CompanyProfile {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const interests = (data.inferred_interests && typeof data.inferred_interests === 'object'
    ? data.inferred_interests
    : {}) as Record<string, unknown>
  const confidence = asString(data.confidence, 10).toLowerCase()
  return {
    company_name: asString(data.company_name, 120) || fallbackName,
    company_type: asString(data.company_type, 80) || 'unknown',
    summary: asString(data.summary, 900),
    people: (Array.isArray(data.people) ? data.people : [])
      .map(item => {
        const person = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
        return { name: asString(person.name, 80), role: asString(person.role, 80) || null }
      })
      .filter(person => person.name)
      .slice(0, 10),
    productions: (Array.isArray(data.productions) ? data.productions : [])
      .map(item => {
        const production = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
        return {
          title: asString(production.title, 120),
          year: asString(production.year, 12) || null,
          format: asString(production.format, 40) || null,
          role: asString(production.role, 60) || null,
          source_url: asHttpUrl(production.source_url),
        }
      })
      .filter(production => production.title)
      .slice(0, 20),
    inferred_interests: {
      formats: asStringList(interests.formats),
      genres: asStringList(interests.genres),
      tones: asStringList(interests.tones),
      audiences: asStringList(interests.audiences),
      notes: asString(interests.notes, 600),
    },
    confidence: confidence === 'high' || confidence === 'medium' ? confidence : 'low',
    confidence_reason: asString(data.confidence_reason, 300),
    sources: (Array.isArray(data.sources) ? data.sources : [])
      .map(item => {
        const source = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
        const url = asHttpUrl(source.url)
        return url ? { url, title: asString(source.title, 160) || null } : null
      })
      .filter((source): source is { url: string; title: string | null } => source !== null)
      .slice(0, 15),
  }
}

/** The text that is embedded to find candidate titles. */
export function buildMandateText(profile: CompanyProfile): string {
  const interests = profile.inferred_interests
  const lines = [
    `${profile.company_name} (${profile.company_type}) is looking for source material to adapt.`,
    interests.formats.length ? `Formats: ${interests.formats.join(', ')}.` : '',
    interests.genres.length ? `Genres: ${interests.genres.join(', ')}.` : '',
    interests.tones.length ? `Tone: ${interests.tones.join(', ')}.` : '',
    interests.audiences.length ? `Audience: ${interests.audiences.join(', ')}.` : '',
    profile.productions.length
      ? `Past work: ${profile.productions.slice(0, 8).map(p => p.title).join(', ')}.`
      : '',
    interests.notes,
  ]
  return lines.filter(Boolean).join(' ').slice(0, 1800)
}

export function extractJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]
  const candidate = (fenced ?? text).trim()
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end <= start) throw new Error('model_returned_no_json')
  return JSON.parse(candidate.slice(start, end + 1))
}

// ── Candidates and recommendations ────────────────────────────────────────────

export interface CandidateTitle {
  title_id: string
  slug: string | null
  title_name_en: string | null
  title_name_kr: string | null
  tagline: string | null
  synopsis: string | null
  genre: string[] | null
  content_format: string | null
  tone: string | null
  audience: string | null
  comps: string[] | null
  views: number | null
  rating: number | null
  chapters: number | null
  completed: boolean | null
  rights_available?: string[] | string | null
  similarity?: number
}

const short = (value: string | null | undefined, max: number) =>
  (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/** One compact catalog line per candidate. Facts only come from these fields. */
export function formatCandidate(candidate: CandidateTitle, index: number): string {
  const name = short(candidate.title_name_en || candidate.title_name_kr, 90) || 'Untitled'
  const facts = [
    candidate.content_format && `format ${candidate.content_format}`,
    candidate.genre?.length && `genre ${candidate.genre.slice(0, 5).join('/')}`,
    candidate.tone && `tone ${short(candidate.tone, 60)}`,
    candidate.audience && `audience ${short(candidate.audience, 60)}`,
    candidate.comps?.length && `comps ${candidate.comps.slice(0, 4).join('; ')}`,
    typeof candidate.views === 'number' && candidate.views > 0 && `views ${candidate.views}`,
    typeof candidate.rating === 'number' && candidate.rating > 0 && `rating ${candidate.rating}`,
    typeof candidate.chapters === 'number' && candidate.chapters > 0 && `chapters ${candidate.chapters}`,
    candidate.completed === true && 'completed',
  ].filter(Boolean)
  const premise = short(candidate.tagline, 160) || short(candidate.synopsis, 260)
  return `[C${index + 1}] ${name} — ${facts.join(', ')}. ${premise}`
}

export interface PastExample {
  company_name: string
  interests: string
  accepted: Array<{ title: string; reason?: string | null }>
  rejected: Array<{ title: string; reason?: string | null }>
}

export function formatExamples(examples: PastExample[]): string {
  if (examples.length === 0) return 'None yet.'
  return examples
    .map(example => {
      const list = (items: PastExample['accepted']) =>
        items.length
          ? items.map(item => `${item.title}${item.reason ? ` (${short(item.reason, 140)})` : ''}`).join('; ')
          : 'none'
      return `- ${example.company_name} — wanted: ${short(example.interests, 260)}\n  ACCEPTED: ${list(example.accepted)}\n  REJECTED: ${list(example.rejected)}`
    })
    .join('\n')
}

export function buildRankingPrompt(input: {
  profile: CompanyProfile
  candidates: CandidateTitle[]
  lessons: string[]
  examples: PastExample[]
}): { system: string; user: string } {
  const system = [
    'You are a development executive at KStoryBridge choosing Korean source material (webtoons, web novels) to pitch to one specific company for screen adaptation.',
    'A senior producer will accept or reject each pick. Choose only titles you would be prepared to defend to them.',
    'Rules:',
    `- Recommend at most ${MAX_RECOMMENDATIONS} titles, best first. Recommend FEWER, or none, if the catalog does not fit. Never pad the list.`,
    '- Use only the candidates listed. Put the candidate code (such as C3) in the "code" field only. In "rationale" and "gaps" always use the title\'s name, never a code.',
    '- Every factual statement about a title must come from its catalog line. Do not invent plot, numbers, awards, rights or availability.',
    '- "rationale" explains why this company in particular would want it, tied to what they make. One or two sentences.',
    '- "gaps" states honestly where THIS title is a weak fit for THIS company: genre, tone, scale, audience or format mismatch against what they make. Do not write generic remarks that apply to any adaptation (such as "a webtoon needs adapting"). Use an empty string only if there is no real weakness.',
    '- "fit_score" is 0 to 100: 80+ means you would lead a pitch with it; under 50 means do not include it.',
    '- Follow the lessons and learn from the past decisions shown. They come from the producer who will judge you.',
    'Reply with JSON only: {"recommendations":[{"code":"C1","fit_score":0,"rationale":"","gaps":""}],"no_fit_note":""}',
    '"no_fit_note" is a short explanation when you recommend fewer than three titles, otherwise an empty string.',
  ].join('\n')

  const { profile } = input
  const user = [
    `COMPANY: ${profile.company_name} (${profile.company_type})`,
    `SUMMARY: ${profile.summary || 'n/a'}`,
    `PAST WORK: ${profile.productions.map(p => `${p.title}${p.format ? ` [${p.format}]` : ''}${p.year ? ` ${p.year}` : ''}`).join('; ') || 'unknown'}`,
    `WHAT THEY LIKELY WANT NOW: formats ${profile.inferred_interests.formats.join(', ') || '?'}; genres ${profile.inferred_interests.genres.join(', ') || '?'}; tone ${profile.inferred_interests.tones.join(', ') || '?'}; audience ${profile.inferred_interests.audiences.join(', ') || '?'}. ${profile.inferred_interests.notes}`,
    `CONFIDENCE IN THIS PROFILE: ${profile.confidence}. ${profile.confidence_reason}`,
    '',
    'LESSONS FROM THE PRODUCER:',
    input.lessons.length ? input.lessons.map(lesson => `- ${lesson}`).join('\n') : 'None yet.',
    '',
    'PAST DECISIONS BY THE PRODUCER:',
    formatExamples(input.examples),
    '',
    'CANDIDATE TITLES:',
    input.candidates.map(formatCandidate).join('\n'),
  ].join('\n')

  return { system, user }
}

const GENERIC_GAP =
  /^(the |its )?(webtoon |web novel )?format (may|might|could|will) (require|need)[^.]*\.?$/i

/** Replaces any candidate code the model left in prose (C5) with the title's name. */
export function namesForCodes(text: string, candidates: CandidateTitle[]): string {
  return text.replace(/\bC(\d{1,2})\b/g, (match, digits) => {
    const candidate = candidates[Number(digits) - 1]
    const name = candidate && (candidate.title_name_en || candidate.title_name_kr)
    return name ? `"${name}"` : match
  })
}

export interface RankedRecommendation {
  title_id: string
  rank: number
  fit_score: number
  rationale: string
  gaps: string
}

/**
 * Validates the model's picks: unknown codes and duplicates are dropped, weak
 * picks are dropped, and the list is capped and re-ranked by score.
 */
export function parseRanking(
  raw: unknown,
  candidates: CandidateTitle[]
): { recommendations: RankedRecommendation[]; noFitNote: string } {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const seen = new Set<string>()
  const picks: Array<Omit<RankedRecommendation, 'rank'>> = []
  for (const item of Array.isArray(data.recommendations) ? data.recommendations : []) {
    const pick = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const match = asString(pick.code, 12).match(/^C(\d+)$/i)
    if (!match) continue
    const candidate = candidates[Number(match[1]) - 1]
    if (!candidate || seen.has(candidate.title_id)) continue
    const score = Math.round(Number(pick.fit_score))
    if (!Number.isFinite(score) || score < 50) continue
    const rationale = namesForCodes(asString(pick.rationale, 500), candidates)
    if (!rationale) continue
    const gaps = namesForCodes(asString(pick.gaps, 400), candidates)
    seen.add(candidate.title_id)
    picks.push({
      title_id: candidate.title_id,
      fit_score: Math.min(100, score),
      rationale,
      // A remark that would apply to any adaptation tells the reviewer nothing.
      gaps: GENERIC_GAP.test(gaps) ? '' : gaps,
    })
  }
  picks.sort((a, b) => b.fit_score - a.fit_score)
  return {
    recommendations: picks.slice(0, MAX_RECOMMENDATIONS).map((pick, index) => ({ ...pick, rank: index + 1 })),
    noFitNote: asString(data.no_fit_note, 400),
  }
}

// ── Scoring ───────────────────────────────────────────────────────────────────

export interface ScoredRun {
  id: string
  created_at: string
  agent_version: string
  replay_of: string | null
  recommendations: Array<{ title_id: string; rank: number; decision: 'accept' | 'reject' | null }>
}

export interface LabStats {
  runs: number
  fully_judged_runs: number
  decisions: number
  accepts: number
  accept_rate: number | null
  /** Average number of accepted titles among the top five, over fully judged runs. */
  avg_accepted_in_top5: number | null
  /** Share of fully judged runs with at least one accepted title in the top three. */
  hit_rate_top3: number | null
  /** Share of fully judged runs where nothing was accepted. */
  empty_rate: number | null
}

const isFullyJudged = (run: ScoredRun) =>
  run.recommendations.length > 0 && run.recommendations.every(r => r.decision !== null)

export function computeStats(runs: ScoredRun[]): LabStats {
  const live = runs.filter(run => run.replay_of === null)
  const judged = live.filter(isFullyJudged)
  const allDecisions = live.flatMap(run => run.recommendations.filter(r => r.decision !== null))
  const accepts = allDecisions.filter(r => r.decision === 'accept').length
  const ratio = (num: number, den: number) => (den === 0 ? null : Math.round((num / den) * 1000) / 1000)
  const acceptedTop5 = judged.map(
    run => run.recommendations.filter(r => r.rank <= TOP_K && r.decision === 'accept').length
  )
  return {
    runs: live.length,
    fully_judged_runs: judged.length,
    decisions: allDecisions.length,
    accepts,
    accept_rate: ratio(accepts, allDecisions.length),
    avg_accepted_in_top5: judged.length
      ? Math.round((acceptedTop5.reduce((a, b) => a + b, 0) / judged.length) * 100) / 100
      : null,
    hit_rate_top3: ratio(
      judged.filter(run => run.recommendations.some(r => r.rank <= 3 && r.decision === 'accept')).length,
      judged.length
    ),
    empty_rate: ratio(
      judged.filter(run => run.recommendations.every(r => r.decision !== 'accept')).length,
      judged.length
    ),
  }
}

export interface ProductionBar {
  window: number
  min_avg_accepted_in_top5: number
  min_hit_rate_top3: number
}

export const DEFAULT_BAR: ProductionBar = { window: 20, min_avg_accepted_in_top5: 3, min_hit_rate_top3: 0.9 }

/** Checks the most recent fully judged live runs against the production bar. */
export function evaluateBar(runs: ScoredRun[], bar: ProductionBar = DEFAULT_BAR) {
  const recent = runs
    .filter(run => run.replay_of === null && isFullyJudged(run))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, bar.window)
  const stats = computeStats(recent)
  const enough = recent.length >= bar.window
  const met =
    enough &&
    (stats.avg_accepted_in_top5 ?? 0) >= bar.min_avg_accepted_in_top5 &&
    (stats.hit_rate_top3 ?? 0) >= bar.min_hit_rate_top3
  return { bar, runs_counted: recent.length, enough_runs: enough, met, stats }
}

export function statsByVersion(runs: ScoredRun[]): Array<{ agent_version: string } & LabStats> {
  const versions = [...new Set(runs.filter(r => r.replay_of === null).map(run => run.agent_version))]
  return versions.map(version => ({
    agent_version: version,
    ...computeStats(runs.filter(run => run.agent_version === version)),
  }))
}

/**
 * Scores a replay against decisions the admin already made for the same
 * company. Only titles that were judged before can be scored; the rest are
 * reported as unjudged rather than guessed.
 */
export function scoreReplay(
  replayTitleIdsInRankOrder: string[],
  knownDecisions: Map<string, 'accept' | 'reject'>
) {
  const top = replayTitleIdsInRankOrder.slice(0, TOP_K)
  const accepted = top.filter(id => knownDecisions.get(id) === 'accept').length
  const rejected = top.filter(id => knownDecisions.get(id) === 'reject').length
  const unjudged = top.length - accepted - rejected
  const knownAccepts = [...knownDecisions.values()].filter(d => d === 'accept').length
  return {
    top_k: top.length,
    known_accepted_in_top5: accepted,
    known_rejected_in_top5: rejected,
    unjudged_in_top5: unjudged,
    /** Of the titles the admin accepted for this company, how many the replay surfaced in its top five. */
    recall_of_known_accepts: knownAccepts === 0 ? null : Math.round((accepted / knownAccepts) * 1000) / 1000,
  }
}
