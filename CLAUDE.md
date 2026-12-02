# Recall

Spaced repetition study app for the family — admin (Hien) studies English/French, students (Hailey, Connor) study their own subjects. Built with Next.js 16, React 19, Supabase, and the FSRS algorithm.

## Quick Start

```bash
cd recall-app
yarn install    # uses npm.apple.com registry (see .npmrc override in memory)
yarn dev        # starts Next.js dev server
```

Hosted on Vercel at chasingkite.com.

## Project Structure

All source lives under `recall-app/`. This is a single Next.js app (not a monorepo).

```
recall-app/
├── app/
│   ├── page.tsx              # Main SPA shell — tabbed UI, role-based tabs
│   ├── login/page.tsx        # Google OAuth via Supabase
│   ├── auth/callback/route.ts
│   ├── components/
│   │   ├── StudyTab.tsx      # Core study (start → sheet → studying → done)
│   │   ├── DashboardTab.tsx  # Student Canvas assignments dashboard
│   │   ├── ProgressTab.tsx   # Study stats + mastery bars + LearningLadder
│   │   ├── RewardsTab.tsx    # Points economy + reward shop + parent gate
│   │   ├── AdminTab.tsx      # Admin panel — import, audit, manage users
│   │   ├── AdminDashboard.tsx # Family dashboard — per-student grades, streaks, mastery
│   │   ├── ImportDeck.tsx    # CSV/TSV/Anki import → AI enrichment → Supabase
│   │   ├── ImageToCards.tsx  # Photo/PDF → Claude Vision → flashcards
│   │   ├── CardAuditor.tsx   # Browse/edit/delete + rule-based audit + AI Fix All
│   │   ├── StudySheet.tsx    # AI-generated pre-quiz review sheet
│   │   ├── GapAnalysis.tsx   # Post-session weak topic analysis
│   │   ├── LearningLadder.tsx # Per-topic L1-L5 progression
│   │   ├── StreakBadge.tsx   # Streak display with freeze count
│   │   ├── MemoryScoreWidget.tsx # FSRS retrievability % with daily trend
│   │   ├── CelebrationModal.tsx  # Confetti overlay on 20%+ memory improvement
│   │   ├── CardView.tsx      # Reusable card display (MC, T/F, type, fill-blank)
│   │   └── study/            # AudioButton, FlashCard, StudyTimer, etc.
│   ├── api/
│   │   ├── smart-session/    # FSRS-aware session builder + Canvas topic matching + focus/Test Mode/star ordering
│   │   ├── card-review/      # FSRS v5 review recording + memory score
│   │   ├── daily-progress/   # Daily goal tracking (goal met at 20 cards REVIEWED, not correct)
│   │   ├── streaks/          # Streak data (current, longest, freezes)
│   │   ├── topic-levels/     # Learning ladder progression (L1-L5)
│   │   ├── deck-priorities/  # Per-student starred decks (list/star/unstar)
│   │   ├── points/           # Points economy (earn, redeem, approve/deny)
│   │   ├── enrich/           # Claude Haiku — 5 enrichment fields per card
│   │   ├── score-explanation/ # AI scoring for explain-back answers
│   │   ├── study-sheet/      # AI pre-quiz study sheet generation
│   │   ├── gap-analysis/     # AI post-session weak topic analysis
│   │   ├── image-to-cards/   # Claude Vision — extract cards from photos/PDFs
│   │   ├── audit/            # Rule-based card quality scan
│   │   ├── audit-fix/        # AI-suggested card fixes
│   │   ├── audit-correctness/ # AI fact-checking for imported cards
│   │   ├── assign-topics/    # AI topic categorization
│   │   ├── push/subscribe/   # Save/delete Web Push subscriptions
│   │   ├── push/send/        # Send push notifications via web-push
│   │   ├── cron/daily-reminder/ # Vercel Cron — study reminders
│   │   ├── cron/canvas-sync/    # GitHub Actions — pre-cache Canvas data
│   │   ├── cron/topic-match/    # GitHub Actions — AI assignment→topic matching
│   │   ├── cron/assign-topics/  # GitHub Actions — auto-tag untopiced cards
│   │   ├── canvas/           # Direct Canvas API proxy
│   │   ├── canvas-sync/      # Cached Canvas data (1-hour TTL)
│   │   └── seed/             # DB seeding endpoint
│   └── lib/
│       ├── spaced-repetition.ts # FSRS + answer checking (Levenshtein, normalization)
│       ├── session-builder.ts   # Pure session helpers: getSessionSize, selectFocusCards, orderByStarred (unit-tested)
│       ├── sample-cards.ts      # StudyCard type + sample data (MAX_SESSION_SIZE = 20)
│       ├── study-stats.ts       # localStorage stats (legacy)
│       ├── push-notifications.ts # Client-side push subscribe/unsubscribe
│       ├── push.ts              # Lazy web-push VAPID config (getWebPush) — build-safe
│       ├── points.ts            # Client-side points API wrapper
│       └── supabase/            # client.ts (browser), server.ts (SSR), service.ts (lazy service-role), db-types.ts
├── middleware.ts             # Auth guard — redirects unauthenticated to /login
├── public/sw.js              # Service worker — push event handler
├── vercel.json               # Vercel Cron config
└── public/math/              # SVG images for math card visuals
```

## Cron Jobs

| Job | Schedule | Runner | What it does |
|-----|----------|--------|-------------|
| Daily reminder | `0 0 * * *` (midnight UTC) | Vercel Cron | Push notifications for daily goal + streak-at-risk |
| Canvas sync | `0 6 * * *` (6 AM UTC) | GitHub Actions | Pre-fetch Canvas grades + assignments for all students |
| Topic match | `5 6 * * *` | GitHub Actions | AI matches upcoming assignments to card topics |
| Assign topics | `10 6 * * *` | GitHub Actions | Auto-tag cards missing topics |

All cron endpoints require `Authorization: Bearer CRON_SECRET`. GitHub Actions workflow: `.github/workflows/daily-crons.yml`.

## Tech Stack

- **Next.js 16** + **React 19** + **TypeScript** + **Tailwind CSS v4** (PWA)
- **Supabase**: PostgreSQL + Google OAuth + RLS
- **FSRS v5**: Per-card stability, difficulty, retrievability tracking
- **Claude Haiku** (`claude-haiku-4-5-20251001`): Enrichment, scoring, study sheets, gap analysis, audit fixes, image-to-cards
- **Canvas LMS API**: Grade syncing and assignment tracking (per-user via `profiles.canvas_student_id`)
- **Package manager**: yarn 1.x (`.npmrc` overrides registry to public npm)

## Key Env Vars (in .env.local)

- `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` — Supabase connection
- `ANTHROPIC_API_KEY` — Claude API for all AI features
- `CANVAS_API_TOKEN` — Canvas LMS bearer token

## Database (Supabase)

Key tables:
- `profiles` — user accounts (role, canvas_student_id, subjects[])
- `decks` — card collections (name, subject, shared, created_by)
- `cards` — flashcards (front, back, answer_type, choices[], topic, enrichment fields)
- `card_reviews` — FSRS state per user per card (stability, difficulty, next_review_at)
- `study_sessions` — per-session tracking (cards_reviewed, cards_correct, topics[], subjects[])
- `daily_progress` — daily goal tracking (cards_reviewed, goal_met)
- `memory_scores` — daily retrievability averages and improvement %
- `streaks` — current/longest streak, freeze count
- `points_ledger` / `points_transactions` / `redemptions` — points economy
- `canvas_cache` — cached Canvas API responses (1-hour TTL)
- `topic_levels` — per-topic L1-L5 progression
- `deck_priorities` — per-student starred decks (user_id, deck_id, starred); admin-managed, boosts a deck's cards in that student's sessions
- `push_subscriptions` — Web Push subscription storage

### Migration
`recall-app/supabase-migration.sql` — creates all engagement tables, indexes, and RLS policies. Run in Supabase SQL Editor.

## Study Materials (~/Documents/StudyMaterials/)

```
StudyMaterials/
├── CardDecks/             — 13 CSV card decks (math, english, PSAT, PE, spanish)
├── Worksheets/            — generated print-ready worksheets (scripts/generate-*.mjs write here)
├── IM2/                   — Integrated Math 2: chapter PDFs, Class Canvas/ (teacher files), Math_Ch2_TestPrep/
├── PE9/                   — PE chapter answer docs
├── Math/                  — Algebra 1/2, Geometry, Integrated Math textbooks + IXL_Lessons/
├── English/               — Of Mice and Men worksheets + CliffsNotes, vocab and SAT-writing books
├── Science/               — Biology and Chemistry books
├── Spanish/               — Spanish books
├── History/               — World History
└── Test Prep/             — SAT/PSAT/AP books + PSAT_Practice/
```

## Architecture Notes

- **SPA with tab navigation**: Single `page.tsx` renders all tabs client-side. No Next.js routing beyond login/auth.
- **Per-user data**: All tabs (Study, Progress, Dashboard) use the logged-in user's UUID. Canvas integration only activates for users with `canvas_student_id` set in profiles. Admin users without Canvas get FSRS-only card selection. Subjects shown in Progress tab are pulled from `profiles.subjects[]`, not hardcoded.
- **Admin vs Student views**: Role-based. Admin sees AdminDashboard + AdminTab + StudyTab + ProgressTab. Students see DashboardTab + StudyTab + ProgressTab + RewardsTab.
- **Study flow**: Start → card quiz (6 answer types incl. explain-back) → FSRS update → wrong card re-queue → done screen with gap analysis. Study sheet loads in background, available via collapsible "Notes" button during quiz.
- **Smart sessions**: FSRS-aware card selection. For Canvas-linked users, prioritized by upcoming assignments with Claude topic matching (cached daily). Grade-weighted: subjects with lower grades (gap from 93% A threshold) get more cards per session. For non-Canvas users, pure FSRS scheduling with subject balancing.
- **Study materials first / test-aware sessions**: cards are ranked (`rankStudyCards` in `session-builder.ts`): Canvas-matched topics, then starred (study) decks with due and never-seen cards mixed together, then the rest. A subject with a test/exam/quiz due within ~7 days (from the Canvas cache, or parent-entered via `node scripts/set-upcoming-tests.mjs --add "subject|name|YYYY-MM-DD" --apply`, stored in `canvas_cache` as `tests_<userId>`) gets extra slots (`allocateSubjectSlots`). The card fetch pages through all rows (`fetchAllRows`) because one query returns at most 1000 rows — without paging the newest decks silently never reach the student.
- **Study steering (Focus picker + Test Mode + deck-starring)**: StudyTab start screen has a Focus picker (subject + topic) and a size choice — Quick (5) / Full (20, the default) / Test Mode (30, or 40 with a topic focus). A focused session skips subject-diversity balancing and drills only the chosen subject/topic. Admins star decks per student in AdminDashboard (`deck_priorities`); starred-deck cards are ordered first in that student's sessions. Selection logic is the pure, unit-tested `app/lib/session-builder.ts`. Replaced the old temporary profile-subjects hack.
- **Daily goal / streak**: goal is met at 20 cards **reviewed** (not correct) — `daily-progress` uses `cards_reviewed >= 20`. Change was forward-only (no backfill of historical `goal_met`).
- **Dashboard (student)**: iOS-native style (white cards on #f2f2f7 bg, shadow-only, no borders). Shows: needs attention (overdue), upcoming tests (auto-detect + manual add), due this week, grades (3-col grid), daily goal. All assignments have "Done" button to dismiss (persisted in canvas_cache). Overdue capped at 14 days.
- **Answer checking**: Fuzzy matching — strips filler words (the, a, an, is...), word-order tolerance (80% word overlap), Levenshtein ≤2 after stripping.
- **Card import**: CSV/image → preview → AI enrich (batches of 3) → dedup → save.
- **Points economy**: Earn from sessions (10)/daily goal (50)/accuracy/streaks/memory improvement → spend on rewards → parent approval gate. All server-side via SUPABASE_SERVICE_ROLE_KEY.
- **Learning ladder**: Per-topic L1-L5 progression, level up at ≥80% accuracy on 10+ cards.
- **Session save guard**: `savingRef` prevents duplicate API calls on session complete. `sessionAnswers` array is source of truth for counts (not React state).
- **IMPORTANT — no module-scope env-dependent init in routes**: Next.js 16's build (Turbopack) evaluates each route module during "collect configuration" and prerenders pages. Do NOT instantiate env-dependent clients at module scope in `app/api/**/route.ts` — it throws when env is absent during that pass and fails the Vercel build. Use the lazy helpers: `supabaseService` from `app/lib/supabase/service.ts` (Proxy; `createClient` fires on first use) and `getWebPush()` from `app/lib/push.ts`. The browser client (`app/lib/supabase/client.ts`) is already lazy (inside a function). Create any new client/SDK inside the handler, never as a module-scope `const`.

## Testing

```bash
cd recall-app
node --experimental-strip-types test-unit.ts    # 98 pure logic tests (FSRS, answer checking, accumulation, save guard, session-builder)
node test-integration.mjs                        # 47 API integration tests (creates/cleans test user; needs dev server on :3001)
node_modules/.bin/tsc --noEmit                   # TypeScript type check
```

Always run all three before committing. NOTE: none of these exercise the production build — build-time failures (config collection, prerendering) only surface via `yarn build` (Vercel), so run that for any build/deploy issue.

## Design System

- **iOS native style**: white cards on `#f2f2f7` background, `rounded-[12px]`, `shadow-[0_1px_3px_rgba(0,0,0,0.08)]`, no visible borders
- **System colors**: `#007aff` (blue/links), `#34c759` (green/done), `#ff9500` (orange/warning), `#5856d6` (purple/tests)
- **Typography**: `text-[15px]` body, `text-[13px]` secondary, `text-[11px]` tertiary, `font-bold` for numbers
- **Interactions**: `active:opacity-50` for taps (not scale transforms)

## Card Design Rules

See `recall-app/CLAUDE.md` for detailed flashcard design principles (atomic principle, retrieval prompts, math two-layer framework, enrichment field guidelines, subject-specific rules).
