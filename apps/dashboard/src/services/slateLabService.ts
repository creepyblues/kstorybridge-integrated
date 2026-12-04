/**
 * Client for the admin-only `slate-lab` edge function.
 * Every call carries the signed-in admin's id; the function verifies it server-side.
 */
import { supabase } from '@/lib/supabase';

export type Decision = 'accept' | 'reject' | null;

export interface SlateLabTitle {
  title_id: string;
  slug: string | null;
  title_name_en: string | null;
  title_name_kr: string | null;
  tagline: string | null;
  synopsis: string | null;
  genre: string[] | null;
  content_format: string | null;
  tone: string | null;
  audience: string | null;
  comps: string[] | null;
  views: number | null;
  rating: number | null;
  chapters: number | null;
  completed: boolean | null;
  title_image: string | null;
}

export interface SlateLabRecommendation {
  id: string;
  run_id: string;
  title_id: string;
  rank: number;
  fit_score: number;
  rationale: string;
  gaps: string | null;
  decision: Decision;
  decision_reason: string | null;
  titles: SlateLabTitle | null;
}

export interface SlateLabProfile {
  company_name: string;
  company_type: string;
  summary: string;
  people: Array<{ name: string; role?: string | null }>;
  productions: Array<{
    title: string;
    year?: string | null;
    format?: string | null;
    role?: string | null;
    source_url?: string | null;
  }>;
  inferred_interests: {
    formats: string[];
    genres: string[];
    tones: string[];
    audiences: string[];
    notes: string;
  };
  confidence: 'low' | 'medium' | 'high';
  confidence_reason: string;
  sources: Array<{ url: string; title?: string | null }>;
}

export interface SlateLabRun {
  id: string;
  created_at: string;
  source_url: string;
  company_name: string | null;
  agent_version: string;
  replay_of: string | null;
  profile: SlateLabProfile;
  candidate_count: number;
  lessons_used: number;
  examples_used: number;
  no_fit_note: string | null;
  research_mode: 'web' | 'website_only' | null;
  duration_ms: number | null;
  slate_lab_recommendations: SlateLabRecommendation[];
}

export interface SlateLabStats {
  runs: number;
  fully_judged_runs: number;
  decisions: number;
  accepts: number;
  accept_rate: number | null;
  avg_accepted_in_top5: number | null;
  hit_rate_top3: number | null;
  empty_rate: number | null;
}

export interface SlateLabLesson {
  id: string;
  lesson: string;
  source: 'manual' | 'derived';
  active: boolean;
}

export interface SlateLabOverview {
  runs: Array<{
    id: string;
    created_at: string;
    source_url: string;
    company_name: string | null;
    research_mode: string | null;
    recommended: number;
    accepted: number;
    undecided: number;
  }>;
  stats: SlateLabStats;
  by_version: Array<{ agent_version: string } & SlateLabStats>;
  bar: {
    bar: { window: number; min_avg_accepted_in_top5: number; min_hit_rate_top3: number };
    runs_counted: number;
    enough_runs: boolean;
    met: boolean;
    stats: SlateLabStats;
  };
  lessons: SlateLabLesson[];
  models: { research: string[]; rank: string };
}

export interface ReplayScore {
  top_k: number;
  known_accepted_in_top5: number;
  known_rejected_in_top5: number;
  unjudged_in_top5: number;
  recall_of_known_accepts: number | null;
}

async function call<T>(adminUserId: string, action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke('slate-lab', {
    body: { action, adminUserId, ...payload },
  });
  if (error) {
    // The function returns a readable message in the response body on failure.
    let message = error.message;
    try {
      const body = await (error as { context?: Response }).context?.json();
      if (body?.error) message = body.error;
    } catch {
      // keep the transport message
    }
    throw new Error(message);
  }
  return data as T;
}

export const slateLabService = {
  overview: (adminUserId: string) => call<SlateLabOverview>(adminUserId, 'overview'),
  analyze: (adminUserId: string, url: string) => call<{ run: SlateLabRun }>(adminUserId, 'analyze', { url }),
  run: (adminUserId: string, runId: string) => call<{ run: SlateLabRun }>(adminUserId, 'run', { run_id: runId }),
  decide: (adminUserId: string, recommendationId: string, decision: Decision, reason: string) =>
    call<{ recommendation: { id: string; decision: Decision; decision_reason: string | null } }>(
      adminUserId,
      'decide',
      { recommendation_id: recommendationId, decision, reason }
    ),
  replay: (adminUserId: string, runId: string) =>
    call<{ run: SlateLabRun; comparison: { original: ReplayScore; replay: ReplayScore } }>(
      adminUserId,
      'replay',
      { run_id: runId }
    ),
  addLesson: (adminUserId: string, lesson: string) =>
    call<{ lesson: SlateLabLesson }>(adminUserId, 'lesson_add', { lesson }),
  setLesson: (adminUserId: string, lessonId: string, active: boolean) =>
    call<{ lesson: SlateLabLesson }>(adminUserId, 'lesson_set', { lesson_id: lessonId, active }),
  distill: (adminUserId: string) => call<{ lessons: SlateLabLesson[] }>(adminUserId, 'distill'),
};
