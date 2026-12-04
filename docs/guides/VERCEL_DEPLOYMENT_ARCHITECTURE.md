# Vercel Deployment Architecture

**Last Updated**: 2026-12-01 (staging correction below; the rest of the document dates from 2025-12-17)

> ## ⚠️ Correction (verified 2026-12-01): staging deploys automatically from `v2`
>
> Sections of this document that describe `dashboard-staging` and `creator-staging` as
> **manual deploy only** (`"v2": false`, "Manual via `vercel` CLI") are out of date.
>
> **Current behaviour**
>
> | Event | What deploys |
> |---|---|
> | Push to a PR/feature branch | Preview deployments of `kstorybridge-website`, `kstorybridge-dashboard` and `creator` on `*.vercel.app`. No staging or production host changes. |
> | Push or merge to `v2` | **Automatic** deployment of `dashboard-staging` and `creator-staging` (dashboard-staging.kstorybridge.com, creator-staging.kstorybridge.com). The website does **not** deploy from `v2` and has no staging project. |
> | Push or merge to `main` | **Automatic** production deployment of `kstorybridge-website`, `kstorybridge-dashboard` and `creator`. Assume **all three** are rebuilt and redeployed: selective skipping by the turbo-ignore step is not dependable (see below). |
>
> So merging a PR into `v2` **is** the staging deployment; there is no separate manual step.
> A manual `vercel --prod` against a staging project is still possible but is not required.
>
> **Evidence (read-only, 2026-12-01)**
>
> - Vercel project settings: `dashboard-staging` and `creator-staging` have Production Branch
>   `v2`, Git deployments enabled, and no Ignored Build Step command. `kstorybridge-dashboard`
>   and `kstorybridge-website` have Production Branch `main` and the ignore step
>   `cd ../.. && bash scripts/vercel-ignore-turbo.sh`.
> - Repository: `apps/dashboard/vercel.json` and `apps/creator/vercel.json` set
>   `git.deploymentEnabled.v2: true` (changed in commit `89859678`); `apps/website/vercel.json`
>   sets `v2: false`.
> - GitHub deployment records, 2026-09-05: merges into `v2` at `82386d79`, `e9b77380` and
>   `5a32a248` were each followed within about two minutes by `vercel[bot]` deployments of both
>   staging projects.
>
> **Selective builds are not dependable (observed 2026-12-02)**
>
> The production projects have the ignore-build step `scripts/vercel-ignore-turbo.sh`
> configured, and other parts of this document describe it as skipping apps whose inputs did
> not change. Do not plan a release around that. In the two production merges on 2026-12-02,
> GitHub deployment records show a new successful production deployment for **all three**
> projects each time:
>
> | Merge commit on `main` | What the merge changed | Projects redeployed |
> |---|---|---|
> | `368c6d66` (PR #166) | `apps/website`, `apps/dashboard`, one script | website, dashboard **and creator** |
> | `c455296e` (PR #167) | only `supabase/functions` and `scripts/reports`; no app or package code | website, dashboard **and creator** |
>
> The rebuilt outputs were functionally unchanged where the source was unchanged, so nothing
> broke, but every merge to `main` should be treated as a production redeploy of all three apps.
> Why the ignore step did not skip was not investigated; whether it ever skips is unverified.
>
> **Things to know about staging**
>
> - Staging hosts are classified as internal analytics traffic by hostname and do not collect
>   analytics, so they cannot be used to verify external traffic classification.
> - Website changes can only be exercised before production on the PR's preview URL.

This document provides a complete reference for the KStoryBridge Vercel deployment architecture, including the mapping of app directories to Vercel projects and how deployment control works.

---

## Table of Contents

1. [Overview](#overview)
2. [6 Vercel Projects ↔ 4 App Directories Mapping](#6-vercel-projects--4-app-directories-mapping)
3. [How One App Controls Multiple Projects](#how-one-app-controls-multiple-projects)
4. [Complete Vercel Project Configuration](#complete-vercel-project-configuration)
5. [Deployment Control via git.deploymentEnabled](#deployment-control-via-gitdeploymentenabled)
6. [FAQ](#faq)

---

## Overview

The KStoryBridge monorepo uses a **6 Vercel projects, 4 app directories** architecture where:

- **4 app directories** in the monorepo (`apps/dashboard`, `apps/creator`, `apps/dashboard-next`, `apps/website`)
- **6 separate Vercel projects** (3 production + 3 staging)
- **Each app directory controls 1-2 Vercel projects** through a single `vercel.json` file

This architecture allows for:
- ✅ Separate staging and production deployments
- ✅ Automatic staging deployments from `v2` (see correction above)
- ✅ Automatic production deployments with selective builds
- ✅ Branch-based deployment control (v2 = staging, main = production)

---

## 6 Vercel Projects ↔ 4 App Directories Mapping

### Complete Mapping Table

| App Directory | Vercel Project (Production) | Vercel Project (Staging) | vercel.json Location | Domains |
|---------------|----------------------------|-------------------------|---------------------|---------|
| **apps/dashboard** | `kstorybridge-dashboard` | `dashboard-staging` | `apps/dashboard/vercel.json` | dashboard.kstorybridge.com<br>dashboard-staging.kstorybridge.com |
| **apps/creator** | `creator` | `creator-staging` | `apps/creator/vercel.json` | creator.kstorybridge.com<br>creator-staging.kstorybridge.com |
| **apps/dashboard-next** | `dashboard-next` | N/A | `apps/dashboard-next/vercel.json` | dashboard-next.kstorybridge.com (TBD) |
| **apps/website** | `kstorybridge-website` | N/A | `apps/website/vercel.json` | kstorybridge.com |

### Key Insights

1. **Dashboard and Creator apps each control TWO Vercel projects**:
   - One production project (auto-deploy on main branch)
   - One staging project (manual deploy only)

2. **Dashboard-next and Website control ONE Vercel project each**:
   - Dashboard-next: Development version (manual deploy for both branches)
   - Website: Production only (no separate staging project)

3. **One vercel.json file, multiple projects**:
   - Each app has a single `vercel.json` file
   - Both production and staging projects read the same file
   - Deployment behavior differs based on branch configuration

---

## How One App Controls Multiple Projects

### The Mechanism

Each app directory's `vercel.json` file is read by BOTH production and staging Vercel projects. The `git.deploymentEnabled` object uses **branch names as keys** to control deployment behavior.

### Example: apps/dashboard/vercel.json

```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,    // Controls dashboard-staging behavior
      "main": true    // Controls kstorybridge-dashboard behavior
    }
  }
}
```

**How It Works:**

1. **dashboard-staging Vercel project**:
   - Configured to deploy from `v2` branch
   - Reads `apps/dashboard/vercel.json`
   - Checks `deploymentEnabled.v2` → sees `false`
   - **Result**: Auto-deploy DISABLED (manual deployment required)

2. **kstorybridge-dashboard Vercel project**:
   - Configured to deploy from `main` branch
   - Reads `apps/dashboard/vercel.json`
   - Checks `deploymentEnabled.main` → sees `true`
   - **Result**: Auto-deploy ENABLED (deploys automatically on push to main)

### Example: apps/creator/vercel.json

```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,    // Controls creator-staging behavior
      "main": true    // Controls creator (production) behavior
    }
  }
}
```

Same mechanism as dashboard - one file controls two projects.

### Example: apps/dashboard-next/vercel.json

```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,    // Manual only on v2 branch
      "main": false   // Manual only on main branch (not production-ready yet)
    }
  }
}
```

Both branches require manual deployment because dashboard-next is still under development.

---

## Complete Vercel Project Configuration

### Production Projects (Auto-Deploy on main)

| Vercel Project | App Directory | Branch | Auto-Deploy | Domain | Selective Build |
|----------------|---------------|--------|-------------|---------|----------------|
| `kstorybridge-dashboard` | `apps/dashboard` | main | ✅ Yes | dashboard.kstorybridge.com | ✅ turbo-ignore |
| `creator` | `apps/creator` | main | ✅ Yes | creator.kstorybridge.com | ✅ turbo-ignore |
| `kstorybridge-website` | `apps/website` | main | ✅ Yes | kstorybridge.com | ✅ turbo-ignore |

### Staging Projects (Manual Deploy Only)

| Vercel Project | App Directory | Branch | Auto-Deploy | Domain | Deployment Method |
|----------------|---------------|--------|-------------|---------|-------------------|
| `dashboard-staging` | `apps/dashboard` | v2 | ❌ No | dashboard-staging.kstorybridge.com | Manual via `vercel` CLI |
| `creator-staging` | `apps/creator` | v2 | ❌ No | creator-staging.kstorybridge.com | Manual via `vercel` CLI |

#### Required Vercel Dashboard Settings for Staging Projects

All Override toggles must be **ON** for these settings:

| Setting | dashboard-staging | creator-staging |
|---------|-------------------|-----------------|
| **Root Directory** | `apps/dashboard` | `apps/creator` |
| **Framework Preset** | Vite | Vite |
| **Build Command** | `npm run build` (Override ON) | `npm run build` (Override ON) |
| **Output Directory** | `dist` (Override ON) | `dist` (Override ON) |
| **Install Command** | `npm install` (Override ON) | `npm install` (Override ON) |
| **Dev Command** | `npm run dev` (Override ON) | `npm run dev` (Override ON) |
| **Ignored Build Step** | `Automatic` | `Automatic` |
| **Production Branch** | `v2` | `v2` |

> **Note**: Staging projects do NOT use turbo-ignore. Since auto-deploy is disabled via `vercel.json`, you manually control when builds happen.

#### Deploy Command for Staging (from monorepo root)

```bash
# Dashboard staging
cd /Users/sungholee/code/kstorybridge
vercel link --project dashboard-staging --yes
vercel --prod

# Creator staging
cd /Users/sungholee/code/kstorybridge
vercel link --project creator-staging --yes
vercel --prod
```

> **Important**: Deploy from monorepo ROOT, not from `apps/dashboard`. See [MANUAL_DEPLOYMENT_GUIDE.md](../../MANUAL_DEPLOYMENT_GUIDE.md) for details.

### Development Projects (Manual Deploy Only)

| Vercel Project | App Directory | Branch | Auto-Deploy | Domain | Status |
|----------------|---------------|--------|-------------|---------|--------|
| `dashboard-next` | `apps/dashboard-next` | main | ❌ No | dashboard-next.kstorybridge.com (TBD) | Under development |

---

## Deployment Control via git.deploymentEnabled

### Configuration Syntax

```json
{
  "git": {
    "deploymentEnabled": {
      "<branch-name>": true | false
    }
  }
}
```

- **Key**: Git branch name (e.g., `"v2"`, `"main"`, `"staging"`)
- **Value**: `true` (auto-deploy) or `false` (manual deploy only)

### How Vercel Reads This Configuration

1. **On every push** to any branch, Vercel checks if the branch has a configuration key
2. **If key exists**: Uses the value to determine deployment behavior
3. **If key missing**: Defaults to `true` (auto-deploy enabled)

**Example:**
```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,
      "main": true
    }
  }
}
```

- Push to `v2` branch → Auto-deploy disabled (manual only)
- Push to `main` branch → Auto-deploy enabled (automatic)
- Push to `feature-branch` → Auto-deploy enabled (no key = default true)

### Production Configuration (All Apps)

**apps/dashboard/vercel.json:**
```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,
      "main": true
    }
  }
}
```

**apps/creator/vercel.json:**
```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,
      "main": true
    }
  }
}
```

**apps/dashboard-next/vercel.json:**
```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,
      "main": false
    }
  }
}
```

**apps/website/vercel.json:**
```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,
      "main": true
    }
  }
}
```

---

## Critical Vercel Project Settings Checklist

### ⚠️ IMPORTANT: Two-Level Configuration Required

For proper deployment behavior, you need **BOTH** configurations:

1. **`vercel.json` file** (in app directory) - Controls branch-based deployment enablement
2. **Vercel Dashboard "Production Branch" setting** (per project) - Controls which Git branch the project monitors

**Both must be configured correctly** or auto-deploy may not work as expected.

### Common Misconfiguration Issue

**Problem**: Staging projects auto-deploy when merging to `main` branch

**Root Cause**: Staging projects have "Production Branch" set to `main` instead of `v2` in Vercel Dashboard

**Symptoms**:
- Staging deployments trigger on every main branch merge/push
- Intended manual-only staging projects deploy automatically
- Unnecessary build minutes consumed

**Solution**: Update "Production Branch" setting in Vercel Dashboard (see checklist below)

### Configuration Checklist

#### Staging Projects (Manual Deploy Only)

**Vercel Dashboard Settings**:

| Vercel Project | Production Branch | Location in Dashboard |
|----------------|-------------------|----------------------|
| `dashboard-staging` | **v2** ✅ | Settings → Git → Production Branch |
| `creator-staging` | **v2** ✅ | Settings → Git → Production Branch |

**vercel.json Settings** (already correct):
```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,    // ✅ Manual only
      "main": true
    }
  }
}
```

#### Production Projects (Auto-Deploy Enabled)

**Vercel Dashboard Settings**:

| Vercel Project | Production Branch | Location in Dashboard |
|----------------|-------------------|----------------------|
| `kstorybridge-dashboard` | **main** ✅ | Settings → Git → Production Branch |
| `creator` | **main** ✅ | Settings → Git → Production Branch |
| `kstorybridge-website` | **main** ✅ | Settings → Git → Production Branch |

**vercel.json Settings** (already correct):
```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,
      "main": true    // ✅ Auto-deploy enabled
    }
  }
}
```

#### Development Projects (Manual Deploy Only)

**Vercel Dashboard Settings**:

| Vercel Project | Production Branch | Location in Dashboard |
|----------------|-------------------|----------------------|
| `dashboard-next` | **main** ✅ | Settings → Git → Production Branch |

**vercel.json Settings** (already correct):
```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,
      "main": false   // ✅ Manual only (not production-ready)
    }
  }
}
```

### How to Verify Settings

**Check via Vercel Dashboard**:
1. Go to https://vercel.com/[your-team]/[project-name]
2. Navigate to **Settings → Git**
3. Find **"Production Branch"** setting
4. Verify it matches the checklist above

**Check via Vercel CLI**:
```bash
# List all projects and their settings
vercel project ls

# Inspect specific project
vercel inspect [project-name]
```

### How to Fix Misconfiguration

**If staging projects are auto-deploying on main branch**:

1. **Log into Vercel Dashboard**: https://vercel.com
2. **For dashboard-staging project**:
   - Go to Settings → Git
   - Change "Production Branch" from `main` to `v2`
   - Click "Save"
3. **For creator-staging project**:
   - Go to Settings → Git
   - Change "Production Branch" from `main` to `v2`
   - Click "Save"
4. **Verify the fix**:
   - Make a small test commit and push to `main`
   - Confirm staging projects do NOT auto-deploy
   - Confirm production projects DO auto-deploy (if changed)

### Understanding the Two-Level System

**Level 1: Vercel Dashboard "Production Branch"**
- Determines **which Git branch** the Vercel project monitors
- When a push happens to this branch, Vercel checks if it should deploy
- Example: If set to `main`, Vercel only checks `main` branch pushes

**Level 2: vercel.json "git.deploymentEnabled"**
- Determines **whether to auto-deploy** when the monitored branch updates
- Uses branch name as key (e.g., `"main": true`, `"v2": false`)
- Only checked when the branch from Level 1 receives a push

**Example Flow - Staging Project (dashboard-staging)**:
1. You push to `main` branch
2. Vercel checks: Is `main` the "Production Branch" for this project?
   - If **"Production Branch" = `v2`** ✅ → STOP (ignore main branch push)
   - If **"Production Branch" = `main`** ❌ → Continue to step 3
3. Vercel reads `vercel.json`: What is `deploymentEnabled.main`?
   - If `true` → Deploy
   - If `false` → Don't deploy (but this is wrong - we wanted to ignore main entirely)

**The Problem**: If staging projects have "Production Branch" = `main`, they'll check `deploymentEnabled.main = true` and deploy, even though they should only deploy from `v2` branch.

**The Solution**: Set "Production Branch" = `v2` for staging projects, so they ignore `main` branch pushes entirely.

### Post-Configuration Verification

After updating settings, verify correct behavior:

```bash
# Test 1: Push to v2 branch
git checkout v2
git commit --allow-empty -m "test: verify v2 doesn't auto-deploy"
git push origin v2
# Expected: NO auto-deploy for any project

# Test 2: Push to main branch (with change to dashboard)
git checkout main
# Make a small change to apps/dashboard/
git add apps/dashboard/
git commit -m "test: verify selective deploy"
git push origin main
# Expected:
# ✅ kstorybridge-dashboard deploys (changed)
# ❌ creator does NOT deploy (unchanged)
# ❌ dashboard-staging does NOT deploy (v2 branch only)
# ❌ creator-staging does NOT deploy (v2 branch only)
```

---

## FAQ

### Q: Why are staging projects auto-deploying when I merge to main?

**A:** This is a **Vercel Dashboard configuration issue**, not a code issue. Your staging projects likely have their "Production Branch" setting configured as `main` instead of `v2` in the Vercel Dashboard.

**How to fix**:
1. Go to Vercel Dashboard → Settings → Git for each staging project
2. Change "Production Branch" from `main` to `v2`
3. Save changes

See the [Critical Vercel Project Settings Checklist](#critical-vercel-project-settings-checklist) section above for complete instructions.

### Q: Why 6 Vercel projects for 4 apps?

**A:** Each production app has TWO Vercel projects: one for staging (v2 branch), one for production (main branch). This allows separate staging and production deployments with different deployment controls.

- `apps/dashboard` → `dashboard-staging` (staging) + `kstorybridge-dashboard` (production)
- `apps/creator` → `creator-staging` (staging) + `creator` (production)
- `apps/dashboard-next` → `dashboard-next` (development only)
- `apps/website` → `kstorybridge-website` (production only)

### Q: How does one vercel.json file control two Vercel projects?

**A:** The `git.deploymentEnabled` object has **branch-name keys**. Each Vercel project has a **"Production Branch" setting** in Vercel Dashboard that determines which Git branch it monitors. When that branch receives a push, Vercel reads the corresponding key from `vercel.json`:

- `dashboard-staging` has "Production Branch" = `v2` → reads `deploymentEnabled.v2`
- `kstorybridge-dashboard` has "Production Branch" = `main` → reads `deploymentEnabled.main`

**Both configurations must be correct** for proper deployment behavior.

### Q: What happens if I push to v2 branch?

**A:** NONE of the projects auto-deploy (all have `"v2": false`). You must manually deploy using:

```bash
cd apps/dashboard  # or apps/creator
vercel              # Deploy to staging
```

### Q: What happens if I merge to main branch?

**A:** Only apps that changed will deploy (detected by `turbo-ignore` wrapper script):

- ✅ `kstorybridge-dashboard` (if dashboard app changed)
- ✅ `creator` (if creator app changed)
- ✅ `kstorybridge-website` (if website app changed)
- ❌ `dashboard-staging` (auto-deploy disabled)
- ❌ `creator-staging` (auto-deploy disabled)
- ❌ `dashboard-next` (manual only, still in development)

### Q: Can I have different vercel.json settings for staging vs production?

**A:** No. Both projects read the SAME file from your app directory. However, you can use **branch-based keys** in `git.deploymentEnabled` to differentiate behavior:

```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,    // Staging behavior
      "main": true    // Production behavior
    }
  }
}
```

### Q: How do I manually deploy to staging?

**A:**

```bash
# Deploy dashboard to staging
cd apps/dashboard
vercel

# Deploy creator to staging
cd apps/creator
vercel
```

See [MANUAL_DEPLOYMENT_GUIDE.md](../../MANUAL_DEPLOYMENT_GUIDE.md) for complete workflow.

### Q: How does selective deployment work on production?

**A:** All production projects use the enhanced wrapper script in Vercel's "Ignored Build Step":

```bash
cd ../.. && bash scripts/vercel-ignore-turbo.sh
```

This script:
1. Detects which app changed using Turborepo's dependency graph
2. Only builds if the app or its dependencies changed
3. Skips build if nothing changed (saves build minutes)

See [Root CLAUDE.md - Turborepo Build System](../../CLAUDE.md#turborepo-build-system) for details.

### Q: Why is dashboard-next set to manual for both v2 and main?

**A:** Dashboard-next is the next-generation buyer dashboard (v2.0) still under development. It's not production-ready yet, so both branches require manual deployment to prevent accidental production releases.

When ready for production:
1. Change `apps/dashboard-next/vercel.json` to `"main": true`
2. Commit and push to main
3. Dashboard-next will auto-deploy on future main branch changes

### Q: What if I want to auto-deploy on a feature branch?

**A:** Add the branch name to `git.deploymentEnabled`:

```json
{
  "git": {
    "deploymentEnabled": {
      "v2": false,
      "main": true,
      "feature-xyz": true  // Auto-deploy this feature branch
    }
  }
}
```

**Warning**: Feature branch deployments count against your Vercel deployment quota.

---

## Related Documentation

- **[Root CLAUDE.md](../../CLAUDE.md)** - Monorepo overview, quick start, Turborepo setup
- **[MANUAL_DEPLOYMENT_GUIDE.md](../../MANUAL_DEPLOYMENT_GUIDE.md)** - Step-by-step manual deployment workflow
- **[GIT_DEPLOYMENT_STRUCTURE.md](./GIT_DEPLOYMENT_STRUCTURE.md)** - Complete deployment configuration reference
- **[DEPLOYMENT_STRATEGY.md](./DEPLOYMENT_STRATEGY.md)** - ⚠️ DEPRECATED (legacy workflow)
- **[TURBOREPO_VERCEL_SETUP.md](./TURBOREPO_VERCEL_SETUP.md)** - ⚠️ LEGACY REFERENCE (old turbo-ignore setup)

---

**Last Updated**: 2025-12-17
**Architecture Version**: Hybrid Deployment Model (Manual Staging + Auto Production)
