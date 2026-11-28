---
name: PLAN
description: >-
  Draft implementation plans with Why, Success, How (phased), predefined
  commits, and a naming pass. Use when planning, in Plan mode, or when the
  user asks for an implementation plan or /PLAN.
disable-model-invocation: true
---

# Plan

Produce a light, agent-executable plan for a **cold executor** who was not in the conversation. Lock decisions they cannot invent (files, names, verify commands). Do not over-plan spikes or one-file fixes.

**Scale:** small Next.js apps (TypeScript, React, Tailwind, Radix, Drizzle, Neon, Vercel) with Prism as the shared Rails-minded core. Not Google-scale — prefer powerful defaults over new infrastructure.

Prefer **DRY** and **YAGNI** — reuse what exists; do not plan speculative abstractions, optional features, or “while we’re here” scope. **Question every abstraction:** a new wrapper/helper/module must earn another file. Simple and clear beats clever. Ship, but craft matters. Prefer idiomatic TypeScript/React/Next already in the tree (Zod for external/config data, Tailwind over inline styles, small focused units).

## Before drafting

1. **Explore the codebase.** Read the relevant code, patterns, call sites, and upstream imports until you can explain how things work today and what this change would touch. Prefer looking over asking. When the change touches Prism shared surface or host conventions, check Prism’s `DOCS-Prism.md`, `CONVENTIONS-Prism.md`, and `ARCHITECTURE-Prism.md` under `docs/` from the Prism package root, or `prism/docs/` from a host app (and the host’s matching docs if present).
2. **Read** [REVIEW](../REVIEW/SKILL.md), [COMMIT](../COMMIT/SKILL.md), and [NAMING](../NAMING/SKILL.md). Do not copy their rules here; plans must be reviewable and committable under those skills.
3. Surface **major design questions** before locking the plan. For each, state options with brief pros and cons, then recommend one. Do not bury open A-vs-B choices under How. Prefer a concrete proposal they can correct over menus of obvious options. Ask at most 1–2 clarifying questions at a time, and only when the answer would change what gets built. Never ask what the request or codebase already answers.
4. **Spikes:** keep throwaway and shallow. Keeping spike code is a new request that goes back through planning.

## Required sections

Use exactly these section headings (verbatim):

### Why are we making this change?

Problem today, needed outcomes, locked approach. Briefly note rejected alternatives and why (reuse the pros/cons from the design questions once decided). Call out existing code/patterns you will reuse (DRY) and what you will deliberately not build (YAGNI). Call out pain deferred vs pain created if a technical choice will hurt later.

### What does success look like?

Observable checks (`Verify:` where useful), explicit non-goals, and **anti-goals** (what would count as failure even if it technically works). Include that the planned data flow works and that someone else could maintain this in six months.

### How are we going to make these changes?

Be detailed and phased and in a logical sequence as possible for an agent to execute on.

- Map **create/modify** file paths and responsibilities before phases.
- Each phase ends with a gate; put high-risk work early; scale depth to risk.
- Phase boundaries should be independently reviewable (a reviewer could reject one phase and keep its neighbor). Fold scaffolding into the phase that needs it.
- Question every new abstraction at plan time; fit our scale; stay idiomatic to the stack already in use.
- Decide; do not transcribe. No “TBD”, no full function bodies the signature + verify already determine, no plan longer than the code it describes.

### Commits

Predefined commit sequence. Each entry is a draft one-liner in **COMMIT** format (`Emoji ALL CAPS SLUG - description`), scoped to what that commit contains. Order must match Prism rules (Prism submodule commit before parent when both change). Every How phase maps to one or more commits; no orphan phases; no mega-commit mixing unrelated concerns.

**Interim vs final (push / bump / tag):**

- All but the last commit for a given repo in this plan are **interim**: local commit only (no push, no `package.json` bump, no `v*` tag). Mark those lines `interim`.
- Mark the **final** commit per repo that needs a release (usually the last Prism commit and/or the last parent commit in the list) with `final — bump + tag + push` so COMMIT applies semver once for the whole plan delta and pushes once (avoids thrashing GitHub / Fly / Vercel).
- Single-commit plans: that one commit is final (bump + tag + push), unless the change is `.cursor/`-only (then skip bump/tag per COMMIT; still push on final).
- Do not invent mid-plan tags or pushes. Net semver for the plan is decided on the final commit (higher bump wins if the delta mixes levels).

**Execution order (required):** after implementing each commit’s scope, run [REVIEW](../REVIEW/SKILL.md) on the unstaged changes, fix what it flags, then run [COMMIT](../COMMIT/SKILL.md). Never COMMIT before REVIEW.

### Names

List every new file, type, prop, or concept the plan introduces. Each must already satisfy **naming**. Prefer extending existing names over inventing parallel ones (DRY). Execution must reuse these names — no parallel terms.

## Workflow

1. Explore the codebase (and Prism/host docs when relevant); read review, commit, and naming
2. Identify major design questions; present options with pros/cons and a recommendation; wait for decisions that would change the plan
3. Draft the three questions → Commits → Names (only locked choices — no open A-vs-B under How)
4. Naming pass: list new identifiers/paths; fix violations before presenting
5. Commit pass: map every phase to commits; mark interim vs final (bump + tag + push only on final per repo); each commit step implies review → commit
6. Self-review: every success criterion maps to a phase; names consistent across phases; create/modify paths listed; DRY/YAGNI held; every new abstraction earned; data flow and six-month maintainability checked; plan is decisions not a transcript; scale-appropriate
7. Present via CreatePlan (or equivalent); keep the body concise

## Template

```markdown
# Title

## Why are we making this change?
...
Reuse: ...
Not building (YAGNI): ...
Pain deferred vs created: ...

## What does success look like?
- [ ] Criterion — Verify: ...
- Non-goals: ...
- Anti-goals: ...

## How are we going to make these changes?
Be detailed and phased and in a logical sequence as possible for an agent to execute on.

Files:
- Create: `path`
- Modify: `path` — responsibility

### Phase N — ...
- Steps (files/actions)
- Gate: ...

## Commits
1. `✨ SLUG - ...` — covers Phase … (paths / scope) — interim
   Then: review → commit
2. `♻️ SLUG - ...` — covers Phase … — interim
   Then: review → commit
3. `🔧 PRISM - Take Prism vX.Y.Z` / host wrap-up — final — bump + tag + push
   Then: review → commit

## Names
- `canonicalName` — meaning / where used
- `kebab-file-name.ts` — ...
```

## Multi-workstream (parallel linked worktrees)

When the plan **splits into independent parallel workstreams** (or the user asks for multi-agent / multi-worktree execution):

1. **Non-overlapping ownership only.** Each workstream owns a disjoint set of paths/packages/concerns. If two streams would edit the same files, merge them into one stream or sequence them as separate plans — do not parallelize overlapping work.
2. Write one executable plan file per workstream: `docs/plan/{N}-{slug}.md` (N = merge order; lower merges first). Cross-link siblings; list **owned** and **forbidden** surfaces on every plan and kickoff card.
3. Assign **Merge slot: N** (1 = FIRST).
4. Prefer branch `feat/{N}-{slug}` and a **linked worktree** folder basename **`{N}-{slug}`** only — do **not** prefix with `nameIdentifier` (main checkout stays `{nameIdentifier}`; Prism `resolveWorktreeLabel` uses the full basename as the subdomain label).
5. Emit a **paste-ready kickoff card** per workstream (after the plan body or as an appendix).
6. Document the **merge sequence** in the parent plan (or each card): how streams land on main in order N=1, then 2, …

### Non-overlapping rule

- Partition by package, route tree, or doc set — never “both touch `apps/web/library/authentication`.”
- Shared types/schema that two streams need → either (a) a prior merge-slot-1 foundational stream, or (b) one stream owns the shared surface and others wait.
- Agents must not “helpfully” edit a sibling’s owned paths. Kickoff **Rules** list forbidden surfaces explicitly.

### Merge sequence (operator + agents)

Merge **one workstream at a time** onto the main checkout, in ascending N:

1. **Finish + agent REVIEW** on worktree `N` (gates green: `quality:quick` / tests as planned).
2. **Product manager review and test** on that worktree’s Dev URL (or main after a trial merge). No skip.
3. Only after PM sign-off: merge `feat/{N}-{slug}` into the main branch (rebase/merge as the host prefers; regenerate Drizzle artifacts after rebase — never hand-merge snapshots).
4. On main: run the plan’s verify gates again.
5. **Version bump / `v*` tag / push tag** only after this PM-approved merge (see [COMMIT](../COMMIT/SKILL.md) — treat PM sign-off as required before any multi-workstream “final — bump + tag + push”). Do not tag from an unreviewed worktree tip.
6. Next stream `N+1`: rebase onto updated main if needed, then repeat from step 1.

Do **not** merge N+1 before N is PM-approved and on main. Do **not** batch-tag “all worktrees done” without per-stream PM review unless the PM explicitly waives that for a stream.

### Linked worktree naming

| Concept | Pattern | Example |
|--------|---------|---------|
| Main checkout | `{nameIdentifier}` | `city-observatory` |
| Linked worktree folder | `{N}-{slug}` | `2-notes` |
| `worktreeLabel` / URL host | `{N}-{slug}.{nameIdentifier}.localhost` | `2-notes.city-observatory.localhost` |
| Branch | `feat/{N}-{slug}` | `feat/2-notes` |
| Plan file | `docs/plan/{N}-{slug}.md` | `docs/plan/2-notes.md` |

Say **linked worktree** / **checkout**, not “workspace”. Slugs are kebab-case full words ([NAMING](../NAMING/SKILL.md)). Existing unnumbered `docs/plan/*.md` stay as-is.

### Kickoff card template

Use host placeholders (`nameIdentifier`, paths). Local setup must match host `.cursor/worktrees.json` (`setup-worktree-unix`) — do not invent a divergent install story.

```text
Checkout: {parentDir}/{N}-{slug}
Branch: feat/{N}-{slug}
Plan: docs/plan/{N}-{slug}.md
Merge slot: {N} (merge after slot {N-1} is PM-approved on main; before {N+1})
Dev URL: http://{N}-{slug}.{nameIdentifier}.localhost:{portOrSeeReadme}

Owns: {paths/packages}
Forbidden (sibling-owned): {paths/packages}

Local setup (once, then implement the plan):
1. Confirm pwd basename is {N}-{slug} and branch is feat/{N}-{slug}
2. If Cursor created this tree, `.cursor/worktrees.json` may already have run.
   Otherwise run setup-worktree-unix:
   - git submodule update --init --recursive
   - pnpm install
   - test -f apps/web/.env || ln -sfn "$ROOT_WORKTREE_PATH/apps/web/.env" apps/web/.env
     (manual: ln -sfn {mainCheckout}/apps/web/.env apps/web/.env)
3. Do NOT overwrite apps/web/.env. Extend .env.example only if the plan needs new keys.
4. Prefer pnpm neon:test for DB integration. Do not claim the main app config port if another agent is on pnpm run dev there.
5. Gates: pnpm run quality:quick; pnpm run test:run; pnpm neon:test run as the plan requires

Rules:
- Interim commits only while building; no bump/tag/push-tag from this worktree
- Stay inside Owns; never edit Forbidden surfaces
- Never hand-merge Drizzle snapshots; regenerate after rebase
- Commit when a plan phase gate is green
- Merge to main only in slot order after product manager review + test of this worktree
- Version tag only after that PM-approved merge (COMMIT final on main)
```

**Cursor does not auto-open sibling Agent chats from a plan.** The operator starts one chat per linked worktree (Agents Window or IDE `/worktree`) and pastes the card or `@`s the plan file.

## After the plan is approved

Hand off to [BUILD](../BUILD/SKILL.md) to execute: it shards independent work to subagents when safe, runs phase gates, then REVIEW → COMMIT per planned commit (honoring interim vs final markers).

## Out of scope for this skill

- Full copies of build / review / commit / naming rules
- Executing the plan (that is build)
- Mandatory red-green-refactor per step
- Speculative features, premature abstractions, or parallel names for the same concept
- Root `WORKFLOW.md` / always-on AGENTS runbooks (keep procedures here; thin AGENTS pointers only)
