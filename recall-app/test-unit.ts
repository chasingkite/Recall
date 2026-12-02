import {
  fsrsReview,
  getInitialFSRSState,
  checkAnswer,
  normalizeAnswer,
  actionToRating,
  isDue,
  getRetrievability,
  type FSRSState,
} from "./app/lib/spaced-repetition.ts";

import {
  DAILY_GOAL_CARDS,
  MASTERY_CELEBRATION_THRESHOLD,
  LEVEL_UP_THRESHOLD,
  LEVEL_UP_MIN_CARDS,
  DIFFICULTY_LEVELS,
} from "./app/lib/supabase/db-types.ts";

import {
  getSessionSize,
  selectFocusCards,
  orderByStarred,
  restrictToStarredDecks,
  courseSubject,
  testUrgencyBySubject,
  allocateSubjectSlots,
  rankStudyCards,
  type BuilderCard,
} from "./app/lib/session-builder.ts";

import { fetchAllRows } from "./app/lib/fetch-all.ts";

let passed = 0;
let failed = 0;

function assert(condition: boolean, name: string, detail?: string) {
  if (condition) {
    passed++;
    console.log(`  ✅ ${name}`);
  } else {
    failed++;
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

// ==================== FSRS Algorithm ====================
function testFSRS() {
  console.log("\n🧠 FSRS Algorithm");

  const initial = getInitialFSRSState();
  assert(initial.stability === 0, "Initial stability = 0");
  assert(initial.difficulty === 5.0, "Initial difficulty = 5.0");
  assert(initial.reps === 0, "Initial reps = 0");

  // First review — Good (3)
  const after1 = fsrsReview(initial, 3);
  assert(after1.stability > 0, `Stability > 0 after first review (${after1.stability.toFixed(2)})`);
  assert(after1.reps === 1, "Reps = 1");
  assert(after1.difficulty >= 1 && after1.difficulty <= 10, `Difficulty in range (${after1.difficulty.toFixed(2)})`);
  assert(after1.nextReviewAt > new Date(), "Next review is in the future");

  // First review — Again (1) should give lower stability
  const afterAgain = fsrsReview(initial, 1);
  assert(afterAgain.stability < after1.stability, `Again stability < Good stability (${afterAgain.stability.toFixed(2)} < ${after1.stability.toFixed(2)})`);

  // First review — Easy (4) should give higher stability
  const afterEasy = fsrsReview(initial, 4);
  assert(afterEasy.stability > after1.stability, `Easy stability > Good stability (${afterEasy.stability.toFixed(2)} > ${after1.stability.toFixed(2)})`);

  // Second review — Good after Good (immediate review = tiny increase, that's correct FSRS behavior)
  const after2 = fsrsReview(after1, 3);
  assert(after2.reps === 2, "Reps = 2");
  assert(after2.stability >= after1.stability, "Stability does not decrease on recall");

  // Forget — stability decreases
  const afterForget = fsrsReview(after1, 1);
  assert(afterForget.stability < after1.stability, "Stability decreases on forget");
  assert(afterForget.reps === 2, "Reps still increments on forget");

  // Difficulty mean-reverts toward 5.0
  const hard = fsrsReview(initial, 2);
  assert(hard.difficulty > 5.0, `Hard increases difficulty (${hard.difficulty.toFixed(2)})`);
  const easy = fsrsReview(initial, 4);
  assert(easy.difficulty < 5.0, `Easy decreases difficulty (${easy.difficulty.toFixed(2)})`);

  // Rating clamped to 1-4
  const clamped = fsrsReview(initial, 10);
  assert(clamped.reps === 1, "Out-of-range rating clamped, still works");

  // Stability clamped
  assert(after1.stability >= 0.1, "Stability >= 0.1");
  assert(after1.stability <= 36500, "Stability <= 36500");
}

// ==================== Answer Checking ====================
function testAnswerChecking() {
  console.log("\n✏️  Answer Checking");

  // Exact match
  let r = checkAnswer("hello", "hello");
  assert(r.correct === true && r.close === false, "Exact match");

  // Case insensitive
  r = checkAnswer("Hello", "hello");
  assert(r.correct === true, "Case insensitive");

  // Levenshtein distance 1
  r = checkAnswer("helo", "hello");
  assert(r.correct === true && r.close === true, "Levenshtein ≤1 = close");

  // Too different
  r = checkAnswer("goodbye", "hello");
  assert(r.correct === false, "Different answer = wrong");

  // Strips parenthetical explanations
  r = checkAnswer("x8", "x⁸ (add exponents)");
  assert(r.correct === true, "Strips parenthetical from correct answer");

  // MC answer parsing
  r = checkAnswer("congruent", "C) congruent (alternate interior angles)");
  assert(r.correct === true, "Extracts MC answer");

  // Unicode normalization
  r = checkAnswer("buenos dias", "buenos días");
  assert(r.correct === true, "Unicode accent normalization");

  // Superscript normalization
  r = checkAnswer("x2", "x²");
  assert(r.correct === true, "Superscript normalization");

  // Fuzzy matching — filler word tolerance
  r = checkAnswer("k times original perimeter", "k times the original perimeter");
  assert(r.correct === true, "Filler word 'the' ignored");

  r = checkAnswer("removal of waste products", "the removal of waste products");
  assert(r.correct === true, "Leading 'the' ignored");

  r = checkAnswer("nucleus controls cell activities", "the nucleus controls cell activities");
  assert(r.correct === true, "Article tolerance");

  r = checkAnswer("original perimeter times k", "k times the original perimeter");
  assert(r.correct === true, "Word order tolerance (same meaningful words)");

  // Still wrong when meaning is different
  r = checkAnswer("k times original area", "k times the original perimeter");
  assert(r.correct === false, "Different meaning still wrong (area vs perimeter)");

  // Empty answer
  r = checkAnswer("", "hello");
  assert(r.correct === false, "Empty answer = wrong");

  // Numeric answers are exact, not fuzzy
  r = checkAnswer("38", "37");
  assert(r.correct === false, "Numeric: 38 is not 37 (no Levenshtein for numbers)");

  r = checkAnswer("13.6", "13.7");
  assert(r.correct === false, "Numeric: 13.6 is not 13.7");

  r = checkAnswer("5/12", "5/13");
  assert(r.correct === false, "Numeric: 5/12 is not 5/13");

  r = checkAnswer("8", "8.0");
  assert(r.correct === true, "Numeric: 8 equals 8.0");

  r = checkAnswer("10/26", "5/13");
  assert(r.correct === true, "Numeric: unsimplified fraction equals simplified");

  r = checkAnswer("37°", "37");
  assert(r.correct === true, "Numeric: degree sign ignored");

  r = checkAnswer("-3", "3");
  assert(r.correct === false, "Numeric: sign matters");
}

// ==================== Normalize Answer ====================
function testNormalizeAnswer() {
  console.log("\n🔤 Normalize Answer");

  assert(normalizeAnswer("  Hello  ") === "hello", "Trims and lowercases");
  assert(normalizeAnswer("×") === "*", "× → *");
  assert(normalizeAnswer("÷") === "/", "÷ → /");
  assert(normalizeAnswer("−") === "-", "− → -");
  assert(normalizeAnswer("x²") === "x2", "² → 2");
  assert(normalizeAnswer("x^3") === "x3", "Removes ^");
  assert(normalizeAnswer("  multiple   spaces  ") === "multiple spaces", "Collapses spaces");
}

// ==================== Action to Rating ====================
function testActionToRating() {
  console.log("\n🎯 Action to Rating");

  assert(actionToRating(true, false, false) === 3, "Correct, no hint = Good (3)");
  assert(actionToRating(true, true, false) === 2, "Correct with hint = Hard (2)");
  assert(actionToRating(false, false, false) === 1, "Incorrect = Again (1)");
  assert(actionToRating(false, false, true) === 1, "Gave up = Again (1)");
  assert(actionToRating(false, true, true) === 1, "Gave up with hint = Again (1)");
}

// ==================== isDue / Retrievability ====================
function testDueAndRetrievability() {
  console.log("\n📅 isDue & Retrievability");

  const state = getInitialFSRSState();
  assert(isDue(state) === true, "New card is due (nextReviewAt = now)");

  const future: FSRSState = {
    ...state,
    nextReviewAt: new Date(Date.now() + 86400000),
    reps: 1,
    stability: 2.3,
  };
  assert(isDue(future) === false, "Card with future nextReviewAt is not due");

  const past: FSRSState = {
    ...state,
    nextReviewAt: new Date(Date.now() - 86400000),
    reps: 1,
    stability: 2.3,
  };
  assert(isDue(past) === true, "Card with past nextReviewAt is due");

  // Retrievability
  assert(getRetrievability(state) === 0, "New card (0 reps) has 0 retrievability");

  const reviewed: FSRSState = {
    ...state,
    reps: 1,
    stability: 10,
    lastReviewAt: new Date(),
  };
  const r = getRetrievability(reviewed);
  assert(r > 0.9, `Just-reviewed card has high retrievability (${r.toFixed(3)})`);

  const old: FSRSState = {
    ...state,
    reps: 1,
    stability: 1,
    lastReviewAt: new Date(Date.now() - 30 * 86400000),
  };
  const rOld = getRetrievability(old);
  assert(rOld < 0.5, `30-day-old card with stability=1 has low retrievability (${rOld.toFixed(3)})`);
}

// ==================== Constants ====================
function testConstants() {
  console.log("\n🔢 Constants");

  assert(DAILY_GOAL_CARDS === 20, "Daily goal = 20 cards");
  assert(MASTERY_CELEBRATION_THRESHOLD === 0.20, "Celebration threshold = 20%");
  assert(LEVEL_UP_THRESHOLD === 0.80, "Level up threshold = 80%");
  assert(LEVEL_UP_MIN_CARDS === 10, "Level up min cards = 10");
  assert(DIFFICULTY_LEVELS.length === 5, "5 difficulty levels");
  assert(DIFFICULTY_LEVELS[0].name === "Beginner", "Level 1 = Beginner");
  assert(DIFFICULTY_LEVELS[4].name === "Expert", "Level 5 = Expert");
}

// ==================== Daily Progress Accumulation ====================
function testDailyProgressAccumulation() {
  console.log("\n📊 Daily Progress Accumulation");

  // Simulate the accumulation logic from daily-progress API
  function accumulate(existing: { cards_reviewed: number; cards_correct: number; goal_met: boolean } | null, newReviewed: number, newCorrect: number) {
    const totalReviewed = (existing?.cards_reviewed || 0) + newReviewed;
    const totalCorrect = (existing?.cards_correct || 0) + newCorrect;
    const wasGoalMet = existing?.goal_met || false;
    const isGoalMet = totalCorrect >= 20;
    return { cards_reviewed: totalReviewed, cards_correct: totalCorrect, goal_met: isGoalMet, just_met_goal: isGoalMet && !wasGoalMet };
  }

  // Session 1: 10 correct out of 20
  const after1 = accumulate(null, 20, 10);
  assert(after1.cards_reviewed === 20, "Session 1: reviewed = 20");
  assert(after1.cards_correct === 10, "Session 1: correct = 10");
  assert(after1.goal_met === false, "Session 1: goal not met (10/20)");

  // Session 2: 1 correct out of 5
  const after2 = accumulate(after1, 5, 1);
  assert(after2.cards_reviewed === 25, "Session 2: reviewed = 25 (20+5)");
  assert(after2.cards_correct === 11, "Session 2: correct = 11 (10+1)");
  assert(after2.goal_met === false, "Session 2: goal not met (11/20)");

  // Session 3: 9 correct out of 10 — hits goal
  const after3 = accumulate(after2, 10, 9);
  assert(after3.cards_reviewed === 35, "Session 3: reviewed = 35");
  assert(after3.cards_correct === 20, "Session 3: correct = 20");
  assert(after3.goal_met === true, "Session 3: goal met!");
  assert(after3.just_met_goal === true, "Session 3: just_met_goal fires");

  // Session 4: goal already met — shouldn't re-fire
  const after4 = accumulate({ ...after3, goal_met: true }, 5, 5);
  assert(after4.cards_correct === 25, "Session 4: correct = 25");
  assert(after4.goal_met === true, "Session 4: still met");
  assert(after4.just_met_goal === false, "Session 4: just_met_goal does NOT re-fire");

  // Edge case: 0 correct
  const zeroSession = accumulate(after1, 5, 0);
  assert(zeroSession.cards_correct === 10, "Zero-correct session: stays at 10");

  // Edge case: null existing (first session)
  const first = accumulate(null, 5, 3);
  assert(first.cards_reviewed === 5, "First session from null: reviewed = 5");
  assert(first.cards_correct === 3, "First session from null: correct = 3");
}

// ==================== Session Save Guard ====================
function testSessionSaveGuard() {
  console.log("\n🛡️  Session Save Guard (prevent duplicate saves)");

  // Simulate the savingRef guard
  let savingRef = false;

  function saveSessionProgress(): boolean {
    if (savingRef) return false;
    savingRef = true;
    return true;
  }

  function resetForNewSession() {
    savingRef = false;
  }

  // First save should succeed
  assert(saveSessionProgress() === true, "First save succeeds");

  // Second save in same session should be blocked
  assert(saveSessionProgress() === false, "Duplicate save blocked");
  assert(saveSessionProgress() === false, "Third save also blocked");

  // After reset (new session), save should work again
  resetForNewSession();
  assert(saveSessionProgress() === true, "Save works after reset");
  assert(saveSessionProgress() === false, "Duplicate blocked again in new session");
}

// ==================== Session Answer Tracking ====================
function testSessionAnswerTracking() {
  console.log("\n📝 Session Answer Tracking");

  // Simulate sessionAnswers accumulation
  const sessionAnswers: { front: string; back: string; correct: boolean; topic: string; subject: string }[] = [];

  // Answer 5 cards: 3 correct, 2 wrong
  sessionAnswers.push({ front: "q1", back: "a1", correct: true, topic: "t1", subject: "spanish" });
  sessionAnswers.push({ front: "q2", back: "a2", correct: false, topic: "t1", subject: "spanish" });
  sessionAnswers.push({ front: "q3", back: "a3", correct: true, topic: "t2", subject: "biology" });
  sessionAnswers.push({ front: "q4", back: "a4", correct: true, topic: "t2", subject: "biology" });
  sessionAnswers.push({ front: "q5", back: "a5", correct: false, topic: "t1", subject: "spanish" });

  const totalAnswered = sessionAnswers.length;
  const totalCorrect = sessionAnswers.filter(a => a.correct).length;
  const accuracy = totalAnswered > 0 ? totalCorrect / totalAnswered : 0;

  assert(totalAnswered === 5, "5 answers tracked");
  assert(totalCorrect === 3, "3 correct counted");
  assert(accuracy === 0.6, "60% accuracy computed");

  // These values should be used for daily progress POST
  assert(totalAnswered === 5, "cardsReviewed sent to API = 5");
  assert(totalCorrect === 3, "cardsCorrect sent to API = 3");

  // Empty session
  const empty: typeof sessionAnswers = [];
  assert(empty.filter(a => a.correct).length === 0, "Empty session = 0 correct");
  assert(empty.length === 0, "Empty session = 0 reviewed");

  // All correct session
  const perfect = [
    { front: "q1", back: "a1", correct: true, topic: "t", subject: "s" },
    { front: "q2", back: "a2", correct: true, topic: "t", subject: "s" },
  ];
  assert(perfect.filter(a => a.correct).length === 2, "Perfect session = 2/2 correct");
}

function testSessionBuilder() {
  console.log("\n🎯 Session Builder");

  // getSessionSize
  assert(getSessionSize("quick5", false) === 5, "quick5 = 5 cards");
  assert(getSessionSize("full", false) === 20, "full = 20 cards");
  assert(getSessionSize("test", true) === 40, "test + focus = 40 cards");
  assert(getSessionSize("test", false) === 30, "test no focus = 30 cards");
  assert(getSessionSize("anything-else", false) === 20, "unknown mode defaults to 20");

  // selectFocusCards
  const cards: BuilderCard[] = [
    { id: "a", topic: "dilation_basics", deck_id: "d1", decks: { subject: "math" } },
    { id: "b", topic: "psat_factoring", deck_id: "d2", decks: { subject: "math" } },
    { id: "c", topic: "greetings", deck_id: "d3", decks: { subject: "spanish" } },
  ];
  // subject-only focus
  const mathOnly = selectFocusCards(cards, { subject: "math", topic: null });
  assert(mathOnly.length === 2, "focus subject=math keeps 2 math cards");
  assert(mathOnly.every((c) => c.decks?.subject === "math"), "no non-math cards leak in");
  // subject + topic focus
  const dilationOnly = selectFocusCards(cards, { subject: "math", topic: "dilation_basics" });
  assert(dilationOnly.length === 1 && dilationOnly[0].id === "a", "focus topic keeps only that topic");
  // no focus
  assert(selectFocusCards(cards, { subject: null, topic: null }).length === 3, "no focus keeps all");

  // orderByStarred
  const pool: BuilderCard[] = [
    { id: "x", topic: "t", deck_id: "plain", decks: { subject: "math" } },
    { id: "y", topic: "t", deck_id: "starred", decks: { subject: "math" } },
    { id: "z", topic: "t", deck_id: "plain", decks: { subject: "math" } },
  ];
  const ordered = orderByStarred(pool, new Set(["starred"]));
  assert(ordered[0].id === "y", "starred-deck card sorts first");
  assert(ordered.length === 3, "orderByStarred keeps all cards");
  assert(orderByStarred(pool, new Set()).map((c) => c.id).join("") === "xyz", "no stars = original order");

  // restrictToStarredDecks — "starred decks only" per subject
  const mixed: BuilderCard[] = [
    { id: "e1", topic: "t", deck_id: "omam", decks: { subject: "english" } },
    { id: "e2", topic: "t", deck_id: "sniper", decks: { subject: "english" } },
    { id: "e3", topic: "t", deck_id: "cask", decks: { subject: "english" } },
    { id: "m1", topic: "t", deck_id: "tangent", decks: { subject: "math" } },
    { id: "b1", topic: "t", deck_id: "eco", decks: { subject: "biology" } },
  ];
  const ids = (cs: BuilderCard[]) => cs.map((c) => c.id).join(",");
  const lockedEnglish = restrictToStarredDecks(mixed, new Set(["omam"]), new Set(["english"]));
  assert(ids(lockedEnglish) === "e1,m1,b1", "locked english keeps only the starred english deck; other subjects untouched");
  assert(ids(restrictToStarredDecks(mixed, new Set(["omam"]), new Set())) === ids(mixed), "no locked subjects = no filtering");
  assert(ids(restrictToStarredDecks(mixed, new Set(), new Set(["english"]))) === ids(mixed), "no starred decks = lock ignored");
  assert(
    ids(restrictToStarredDecks(mixed, new Set(["tangent"]), new Set(["english"]))) === ids(mixed),
    "lock is ignored when no starred deck has cards in that subject (never empties a subject)"
  );
  assert(
    ids(restrictToStarredDecks(mixed, new Set(["omam", "tangent"]), new Set(["english", "math"]))) === "e1,m1,b1",
    "multiple locked subjects each keep their starred decks"
  );
  const noDecks: BuilderCard[] = [{ id: "n1", topic: "t", deck_id: "orphan", decks: null }];
  assert(restrictToStarredDecks(noDecks, new Set(["omam"]), new Set(["english"])).length === 1, "cards without a subject are never dropped");
}

// ==================== Test-aware session building + paging ====================
async function testStudyFirst() {
  console.log("\n📚 Study materials first / test-aware sessions / paging");

  // courseSubject
  assert(courseSubject("Biology-Daniels") === "biology", "courseSubject maps Biology");
  assert(courseSubject("Int Math 2-Leung") === "math", "courseSubject maps Int Math 2");
  assert(courseSubject("Spanish 1-Fawson") === "spanish", "courseSubject maps Spanish");
  assert(courseSubject("5 THEATRE 1 26/27") === null, "courseSubject returns null for Theatre");

  // testUrgencyBySubject
  const now = new Date("2026-12-01T20:00:00Z");
  const inDays = (d: number) => new Date(now.getTime() + d * 86400000).toISOString();
  const u = testUrgencyBySubject(
    [
      { name: "Unit #3 Exam", dueAt: inDays(1), courseName: "Biology-Daniels" },
      { name: "Cycle 3 Basic Probability Quiz", dueAt: inDays(3), courseName: "Int Math 2-Leung" },
      { name: "Chapter 4 Test", dueAt: inDays(6), courseName: "English 1-Wakefield" },
      { name: "IXL Week 17", dueAt: inDays(1), courseName: "Int Math 2-Leung" },
      { name: "Unit Exam", dueAt: inDays(-3), courseName: "Spanish 1-Fawson" },
    ],
    now
  );
  assert(u.biology === 4, "test due in 1 day => urgency 4");
  assert(u.math === 3, "quiz due in 3 days => urgency 3 (non-test IXL ignored)");
  assert(u.english === 2, "test due in 6 days => urgency 2");
  assert(u.spanish === undefined, "past test is ignored");

  // allocateSubjectSlots
  const base = allocateSubjectSlots(["biology", "math"], { biology: 86, math: 89 }, {}, 20);
  const boosted = allocateSubjectSlots(["biology", "math"], { biology: 86, math: 89 }, { biology: 4 }, 20);
  assert(boosted.biology > base.biology, `test urgency gives biology more slots (${base.biology} -> ${boosted.biology})`);
  assert(boosted.biology + boosted.math <= 20, "reserved slots never exceed the session size");
  const tiny = allocateSubjectSlots(["a", "b", "c", "d"], {}, {}, 5);
  assert(Object.values(tiny).every((n) => n >= 1), "every subject keeps at least 1 slot");

  // rankStudyCards
  const mk = (id: string, deck: string, topic: string | null = null): BuilderCard => ({ id, topic, deck_id: deck, decks: { subject: "biology" } });
  const cards = [
    mk("plain-unseen", "other"),
    mk("star-later", "star"),
    mk("star-unseen", "star"),
    mk("star-due", "star"),
    mk("plain-due", "other"),
    mk("topic-plain-later", "other", "membrane"),
  ];
  const reviewMap = new Map<string, { next_review_at: string }>([
    ["star-later", { next_review_at: "2099-01-01T00:00:00Z" }],
    ["star-due", { next_review_at: "2000-01-01T00:00:00Z" }],
    ["plain-due", { next_review_at: "2000-01-01T00:00:00Z" }],
    ["topic-plain-later", { next_review_at: "2099-01-01T00:00:00Z" }],
  ]);
  const ranked = rankStudyCards(cards, { starredDeckIds: new Set(["star"]), reviewMap, nowIso: "2026-12-02T00:00:00Z", matchedTopics: ["membrane"], rand: () => 0.5 });
  const ids = ranked.map((c) => c.id);
  assert(ids[0] === "topic-plain-later", "a card whose topic matches an upcoming assignment comes first", ids.join(","));
  assert(ids.indexOf("star-later") > ids.indexOf("star-due") && ids.indexOf("star-later") > ids.indexOf("star-unseen"), "starred later cards come after starred due and new cards");
  assert(ids.indexOf("star-later") < ids.indexOf("plain-due"), "starred study-material cards outrank non-starred due cards");
  assert(ids.indexOf("plain-due") < ids.indexOf("plain-unseen"), "non-starred: due before new");

  // a new starred deck is not starved by a big due backlog in another starred deck
  const backlog: BuilderCard[] = Array.from({ length: 30 }, (_, i) => ({ id: `old-${i}`, topic: null, deck_id: "oldstar", decks: { subject: "biology" } }));
  const fresh: BuilderCard[] = Array.from({ length: 10 }, (_, i) => ({ id: `new-${i}`, topic: null, deck_id: "newstar", decks: { subject: "biology" } }));
  const dueMap = new Map<string, { next_review_at: string }>(backlog.map((c) => [c.id, { next_review_at: "2000-01-01T00:00:00Z" }]));
  let newInTop10 = 0;
  for (let t = 0; t < 200; t++) {
    const top = rankStudyCards([...backlog, ...fresh], { starredDeckIds: new Set(["oldstar", "newstar"]), reviewMap: dueMap, nowIso: "2026-12-02T00:00:00Z" }).slice(0, 10);
    newInTop10 += top.filter((c) => c.id.startsWith("new-")).length;
  }
  assert(newInTop10 / 200 >= 1.5, `new starred cards mix into the top 10 despite an older due backlog (avg ${(newInTop10 / 200).toFixed(1)} of 10)`);

  // fetchAllRows: pages past a 1000-row cap
  const rows = Array.from({ length: 2300 }, (_, i) => ({ id: i }));
  let calls = 0;
  const page = async (from: number, to: number) => { calls++; return { data: rows.slice(from, to + 1), error: null }; };
  const all = await fetchAllRows(page, 1000);
  assert(all.length === 2300, "fetchAllRows returns every row across pages", `got ${all.length}`);
  assert(all[2299].id === 2299 && new Set(all.map((r) => r.id)).size === 2300, "no rows skipped or duplicated");
  assert(calls === 3, `uses 3 requests for 2300 rows (${calls})`);
  const exact = await fetchAllRows(async (from, to) => ({ data: rows.slice(0, 1000).slice(from, to + 1), error: null }), 1000);
  assert(exact.length === 1000, "a full last page stops once an empty page comes back");
  let threw = false;
  try { await fetchAllRows(async () => ({ data: null, error: { message: "boom" } })); } catch { threw = true; }
  assert(threw, "fetchAllRows throws on a query error");
}

// ==================== MAIN ====================
console.log("🧪 Recall — Pure Logic Unit Tests");
console.log("==========================================");

testFSRS();
testAnswerChecking();
testNormalizeAnswer();
testActionToRating();
testDueAndRetrievability();
testConstants();
testDailyProgressAccumulation();
testSessionSaveGuard();
testSessionAnswerTracking();
testSessionBuilder();
await testStudyFirst();

console.log("\n==========================================");
console.log(`Results: ${passed} passed, ${failed} failed out of ${passed + failed}`);
if (failed > 0) process.exit(1);
else console.log("\n🎉 All tests passed!");
