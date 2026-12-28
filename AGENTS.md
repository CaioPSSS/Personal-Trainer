<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Development State (2026-12-28)

### Current Milestone
- Multi-Sport Training Gaps, Travel/Pause & Deterministic Return Ramp: `TrainingGap` model + `ScheduleStatus.excused` migration (`20261228000000_training_gaps_and_return_ramp`), hybrid 1C welcome-back detector (>= 7d) + preventive `"Pausar / Viagem"` modal, pure `ReturnRamp` engine governing strength load/sets/RPE caps (with anti-regression Phase 1 → Phase 2 & `Math.min` anti-double-discount vs `isDeload`), readiness score ACWR/illness overrides, Streak Freeze across excused days, `.ics` omission & scheduler blocking on active pauses, Strategy B gap-aware AI periodization across all 4 coaches + `sanitizeRunningPlanForReturnRamp`, and unified `currentWeek` calculation between Home and `/strength`.

### Implemented & Hardened Systems
1. **Database Schema & Migrations (`prisma/`)**:
   - Evolved [`prisma/schema.prisma`](file:///c:/Users/souza/Personal-Trainer/prisma/schema.prisma) with `UserRole` (`owner`/`member`), `AppUser` (`email` unique, `passwordHash`), `AthleteProfile.userId`, `AiRunLog.athleteProfileId`, and `cuid()` defaults on `AthleteProfile`/`RunningProfile`/`StravaIntegration`.
   - Added SQL migrations under [`prisma/migrations/`](file:///c:/Users/souza/Personal-Trainer/prisma/migrations/20261128000000_multi_user_isolation/migration.sql), [`package.json`](file:///c:/Users/souza/Personal-Trainer/package.json) `prisma generate && next build` pipeline scripts, and complete [`.env.example`](file:///c:/Users/souza/Personal-Trainer/.env.example) documentation.

2. **Multi-User Security, Auth & Tenant Isolation**:
   - [`lib/auth.ts`](file:///c:/Users/souza/Personal-Trainer/lib/auth.ts) & [`lib/user-context.ts`](file:///c:/Users/souza/Personal-Trainer/lib/user-context.ts): `scrypt` password hashing, `v2` user-bound HMAC session cookies, per-user `v2` `.ics` feed tokens (`resolveCalendarFeedAthleteId`), fail-closed `resolveRequestTenant` / `resolveServerComponentTenant`, owner bootstrap (`/api/auth/setup-owner`), and owner user management (`/api/users` + [`SettingsClient.tsx`](file:///c:/Users/souza/Personal-Trainer/app/components/SettingsClient.tsx)).
   - [`lib/integrations/metabolic-tracker.ts`](file:///c:/Users/souza/Personal-Trainer/lib/integrations/metabolic-tracker.ts) & [`app/api/integrations/metabolic/route.ts`](file:///c:/Users/souza/Personal-Trainer/app/api/integrations/metabolic/route.ts): strict HTTPS/IP SSRF allowlist (`redirect: 'error'`) and Sync v2 (`schemaVersion: 2`, `syncMode: 'replace_daily_total'`, `x-user-email`, `grossCaloriesBurned` / `netCaloriesBurned`, and `clearIfEmpty` on empty days during 14-day reconciliation).

3. **Calorie Calibration & Multi-Sport Fidelity**:
   - [`lib/calories/strength-calories.ts`](file:///c:/Users/souza/Personal-Trainer/lib/calories/strength-calories.ts), [`lib/calories/crosstraining-calories.ts`](file:///c:/Users/souza/Personal-Trainer/lib/calories/crosstraining-calories.ts), [`lib/calories/running-calories.ts`](file:///c:/Users/souza/Personal-Trainer/lib/calories/running-calories.ts), [`lib/strava/client.ts`](file:///c:/Users/souza/Personal-Trainer/lib/strava/client.ts): `netCalories` + `restingCalories` reporting, compound-upper classification fix (`Puxada Frontal`), angled-sled leverage scaling (`0.5x`), bounded active duration, CrossFit duty-cycle calibration without double-RPE inflation, ignoring running power `kilojoules` as `kcal`, and same-day multi-template strength preservation in [`app/api/workout/today/route.ts`](file:///c:/Users/souza/Personal-Trainer/app/api/workout/today/route.ts).

3. **AI Safety, Prompt Hygiene & Hybrid Context**:
   - [`lib/ai/safety-filter.ts`](file:///c:/Users/souza/Personal-Trainer/lib/ai/safety-filter.ts): deterministic joint-restriction contraindication checks, equipment filtering, swap filtering, and post-generation plan sanitization (`sanitizePlanPrescriptions`).
   - [`lib/ai/prompts.ts`](file:///c:/Users/souza/Personal-Trainer/lib/ai/prompts.ts) & [`lib/ai/running-prompts.ts`](file:///c:/Users/souza/Personal-Trainer/lib/ai/running-prompts.ts): untrusted data delimiters (`wrapUntrustedData`), dynamic equipment catalog (`buildEquipmentCatalogPrompt`), dynamic session duration volume scaling, removal of SmartFit/lifestyle biases, and [`lib/ai/hybrid-context.ts`](file:///c:/Users/souza/Personal-Trainer/lib/ai/hybrid-context.ts) cross-sport + readiness context + 3-entry `CoachBrainEntry` temporal decay.
   - [`app/api/coach/assistant/route.ts`](file:///c:/Users/souza/Personal-Trainer/app/api/coach/assistant/route.ts): auto-generated `AssistantAlert` readiness monitoring (`GET` / `PATCH resolve_alert`), safety-filtered swap fallbacks, permanent mesocycle swap updates, and explicit `source`/`usedFallback` telemetry flags.

4. **Sports Science, Scheduling, UX & Accessibility**:
   - [`lib/analytics/hypertrophy-analytics.ts`](file:///c:/Users/souza/Personal-Trainer/lib/analytics/hypertrophy-analytics.ts) & [`lib/progression/load-calculator.ts`](file:///c:/Users/souza/Personal-Trainer/lib/progression/load-calculator.ts): fractional secondary muscle sets (`0.5x` -> `effectiveSets`), historical `computeStreakMetrics`, `filterQualifyingPerformanceRuns` for VDOT/Riegel predictions, and multi-set rep drop-off load consolidation guard.
   - [`lib/scheduling/calendar-skip.ts`](file:///c:/Users/souza/Personal-Trainer/lib/scheduling/calendar-skip.ts), [`lib/scheduling/multi-sport-radar.ts`](file:///c:/Users/souza/Personal-Trainer/lib/scheduling/multi-sport-radar.ts), [`lib/scheduling/strength-scheduler.ts`](file:///c:/Users/souza/Personal-Trainer/lib/scheduling/strength-scheduler.ts), [`lib/running/reconcile.ts`](file:///c:/Users/souza/Personal-Trainer/lib/running/reconcile.ts): transactional scheduling, collision-aware skip/unskip restoration, batch Strava reconciliation, live conflict radar (`POST /api/schedule/rebalance`), and enriched `.ics` running segments/HR zones (`app/api/calendar/ics/route.ts`).
   - UI polish across [`SettingsClient.tsx`](file:///c:/Users/souza/Personal-Trainer/app/components/SettingsClient.tsx) (editable profile/equipment/restrictions/metabolic URL), [`HypertrophyDailyTracker.tsx`](file:///c:/Users/souza/Personal-Trainer/app/components/HypertrophyDailyTracker.tsx) (template-matched drafts, readiness banner, extra exercise, editable duration), [`ExecutiveDashboard.tsx`](file:///c:/Users/souza/Personal-Trainer/app/components/ExecutiveDashboard.tsx), [`CoachInsights.tsx`](file:///c:/Users/souza/Personal-Trainer/app/components/CoachInsights.tsx), [`HealthDisclaimer.tsx`](file:///c:/Users/souza/Personal-Trainer/app/components/HealthDisclaimer.tsx), [`app/(main)/running/page.tsx`](file:///c:/Users/souza/Personal-Trainer/app/(main)/running/page.tsx), and modal ARIA/keyboard accessibility.

### Verification Notes
- Schema offline check: `npx prisma validate` & `npx prisma generate` (with localhost placeholder Postgres URLs) -> exit 0.
- Typecheck: `npx tsc --noEmit` -> 0 errors.
- Linter: `npm run lint` -> 0 errors / 0 warnings.
- Unit tests: `npx tsx --test` -> 140/140 tests passing.
