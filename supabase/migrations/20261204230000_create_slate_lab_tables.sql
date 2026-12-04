-- Migration: 20261204230000_create_slate_lab_tables.sql
--
-- Description:
-- Tables for the admin-only "Slate Lab": an internal tool where an admin enters a
-- company website, an agent infers what that company would want to adapt, the
-- agent recommends catalog titles, and the admin accepts or rejects each one.
-- The decisions are the training and evaluation record for the recommender.
--
-- Risk Level: LOW
-- Destructive: NO (additive only; no existing object is changed)
-- Affected Tables (all new):
-- - public.slate_lab_runs
-- - public.slate_lab_recommendations
-- - public.slate_lab_lessons
-- Backup Required: NO
--
-- Access: Row Level Security is enabled with NO policies, so anon and
-- authenticated roles cannot read or write these tables. All access goes
-- through the `slate-lab` edge function, which verifies an active admin and
-- uses the service role.
--
-- Rollback Procedure:
--   DROP TABLE IF EXISTS public.slate_lab_recommendations;
--   DROP TABLE IF EXISTS public.slate_lab_lessons;
--   DROP TABLE IF EXISTS public.slate_lab_runs;
-- (Only these new tables; dropping them loses the recorded decisions.)

CREATE TABLE IF NOT EXISTS public.slate_lab_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  source_url text NOT NULL,
  company_name text,
  status text NOT NULL DEFAULT 'complete' CHECK (status IN ('complete', 'failed')),
  agent_version text NOT NULL,
  -- Replays re-run the recommender on a stored profile to compare versions.
  replay_of uuid REFERENCES public.slate_lab_runs(id) ON DELETE CASCADE,
  profile jsonb NOT NULL DEFAULT '{}'::jsonb,
  mandate_text text,
  candidate_count integer NOT NULL DEFAULT 0,
  lessons_used integer NOT NULL DEFAULT 0,
  examples_used integer NOT NULL DEFAULT 0,
  no_fit_note text,
  -- 'web' when credits were researched on the web, 'website_only' when only the site itself was read.
  research_mode text,
  usage jsonb NOT NULL DEFAULT '{}'::jsonb,
  cost_estimate_usd numeric(10, 5),
  duration_ms integer,
  error text
);

CREATE INDEX IF NOT EXISTS idx_slate_lab_runs_created_at ON public.slate_lab_runs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_slate_lab_runs_replay_of ON public.slate_lab_runs (replay_of);

CREATE TABLE IF NOT EXISTS public.slate_lab_recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.slate_lab_runs(id) ON DELETE CASCADE,
  title_id uuid NOT NULL REFERENCES public.titles(title_id) ON DELETE CASCADE,
  rank integer NOT NULL CHECK (rank >= 1),
  fit_score integer NOT NULL CHECK (fit_score BETWEEN 0 AND 100),
  rationale text NOT NULL,
  gaps text,
  decision text CHECK (decision IN ('accept', 'reject')),
  decision_reason text,
  decided_by uuid,
  decided_at timestamptz,
  UNIQUE (run_id, title_id),
  UNIQUE (run_id, rank)
);

CREATE INDEX IF NOT EXISTS idx_slate_lab_recommendations_run ON public.slate_lab_recommendations (run_id);
CREATE INDEX IF NOT EXISTS idx_slate_lab_recommendations_title ON public.slate_lab_recommendations (title_id);

CREATE TABLE IF NOT EXISTS public.slate_lab_lessons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  lesson text NOT NULL,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'derived')),
  -- Derived lessons start inactive; an admin turns them on after reading them.
  active boolean NOT NULL DEFAULT false
);

ALTER TABLE public.slate_lab_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.slate_lab_recommendations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.slate_lab_lessons ENABLE ROW LEVEL SECURITY;

-- No policies on purpose: only the service role (via the slate-lab function) has access.
REVOKE ALL ON public.slate_lab_runs FROM anon, authenticated;
REVOKE ALL ON public.slate_lab_recommendations FROM anon, authenticated;
REVOKE ALL ON public.slate_lab_lessons FROM anon, authenticated;

COMMENT ON TABLE public.slate_lab_runs IS 'Slate Lab: one analysis of a company website and the inferred buying profile. Admin-only via the slate-lab edge function.';
COMMENT ON TABLE public.slate_lab_recommendations IS 'Slate Lab: titles recommended for a run and the admin accept/reject decision on each.';
COMMENT ON TABLE public.slate_lab_lessons IS 'Slate Lab: rules the recommender follows, written by an admin or derived from reject reasons.';
