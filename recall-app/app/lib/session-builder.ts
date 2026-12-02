export type SessionMode = "quick5" | "full" | "test";

/** Minimal card shape the builder needs. */
export interface BuilderCard {
  id: string;
  topic: string | null;
  deck_id: string;
  decks: { subject: string } | null;
}

/**
 * Session size by mode. Test Mode returns a larger set — 40 when a topic
 * focus is active (a deep single-topic drill), 30 when unfocused.
 */
export function getSessionSize(mode: string, hasFocus: boolean): number {
  if (mode === "quick5") return 5;
  if (mode === "test") return hasFocus ? 40 : 30;
  return 20; // "full" and any unknown mode
}

/** Keep only cards matching the given subject and/or topic. Null filters are ignored. */
export function selectFocusCards<T extends BuilderCard>(
  cards: T[],
  focus: { subject?: string | null; topic?: string | null }
): T[] {
  return cards.filter((c) => {
    if (focus.subject && c.decks?.subject !== focus.subject) return false;
    if (focus.topic && c.topic !== focus.topic) return false;
    return true;
  });
}

/** Stable-partition so cards from starred decks come first; order within each group is preserved. */
export function orderByStarred<T extends BuilderCard>(cards: T[], starredDeckIds: Set<string>): T[] {
  if (starredDeckIds.size === 0) return cards;
  const starred = cards.filter((c) => starredDeckIds.has(c.deck_id));
  const rest = cards.filter((c) => !starredDeckIds.has(c.deck_id));
  return [...starred, ...rest];
}

/** Map a Canvas course name to a Recall subject; null when the course has no card subject. */
export function courseSubject(courseName: string): string | null {
  const name = (courseName || "").toLowerCase();
  if (name.includes("math")) return "math";
  if (name.includes("english")) return "english";
  if (name.includes("spanish")) return "spanish";
  if (name.includes("bio")) return "biology";
  if (name.includes("pe") || name.includes("physical")) return "pe";
  return null;
}

const TEST_WORDS = /\b(test|exam|quiz|final|midterm|assessment|cba)\b/i;

/**
 * How urgently each subject needs test prep, from the student's upcoming Canvas assignments. Only
 * assignments whose names look like a test/exam/quiz/final count. A subject with a test due within
 * ~1.5 days gets 4, within ~3.5 days 3, within ~7.5 days 2; everything else is 1 (and is omitted).
 */
export function testUrgencyBySubject(
  assignments: { name: string; dueAt: string; courseName: string; subject?: string }[],
  now: Date
): Record<string, number> {
  const urgency: Record<string, number> = {};
  for (const a of assignments) {
    if (!TEST_WORDS.test(a.name)) continue;
    const subject = a.subject ?? courseSubject(a.courseName);
    if (!subject) continue;
    const days = (new Date(a.dueAt).getTime() - now.getTime()) / 86400000;
    if (days < -0.5) continue;
    const m = days <= 1.5 ? 4 : days <= 3.5 ? 3 : days <= 7.5 ? 2 : 1;
    if (m > 1) urgency[subject] = Math.max(urgency[subject] ?? 1, m);
  }
  return urgency;
}

/**
 * Reserved card slots per subject. Weight = (gap from an A) x test urgency, with a floor of 1 slot per
 * subject. When any subject has a test coming up, a larger share of the session (85% vs 60%) is reserved
 * so the test subject cannot be crowded out by random picks.
 */
export function allocateSubjectSlots(
  subjects: string[],
  grades: Record<string, number | undefined>,
  urgency: Record<string, number>,
  sessionSize: number,
  aThreshold = 93
): Record<string, number> {
  const weights: Record<string, number> = {};
  let total = 0;
  for (const s of subjects) {
    const g = grades[s];
    const gap = g != null ? Math.max(0, aThreshold - g) : 5;
    weights[s] = Math.max(1, gap) * (urgency[s] ?? 1);
    total += weights[s];
  }
  const anyUrgent = subjects.some((s) => (urgency[s] ?? 1) > 1);
  const reservedTotal = Math.min(Math.floor(sessionSize * (anyUrgent ? 0.85 : 0.6)), sessionSize - 2);
  const slots: Record<string, number> = {};
  for (const s of subjects) slots[s] = total > 0 ? Math.max(1, Math.round((weights[s] / total) * reservedTotal)) : 1;
  return slots;
}

/**
 * Order cards so study material comes first: lower rank = earlier. Within the same rank the order is random.
 * Rank = (0 if the card's topic matches an upcoming assignment, else 6) + (0 if its deck is starred, else 3) + base,
 * where base is 0 for due cards, 2 for cards scheduled later, and for never-seen cards 0 in a starred deck (new
 * study material is mixed in WITH due reviews, so a freshly added study deck is not starved behind a backlog of
 * reviews from older decks) or 1 in an unstarred deck.
 * So: starred (due + new, mixed), then starred later, then unstarred due, unstarred new, unstarred later.
 */
export function rankStudyCards<T extends BuilderCard>(
  cards: T[],
  opts: {
    starredDeckIds: Set<string>;
    reviewMap: Map<string, { next_review_at: string }>;
    nowIso: string;
    matchedTopics?: string[];
    rand?: () => number;
  }
): T[] {
  const rand = opts.rand ?? Math.random;
  const topics = new Set(opts.matchedTopics ?? []);
  const scored = cards.map((c) => {
    const review = opts.reviewMap.get(c.id);
    const starred = opts.starredDeckIds.has(c.deck_id);
    const base = review ? (review.next_review_at <= opts.nowIso ? 0 : 2) : starred ? 0 : 1;
    const rank = (c.topic && topics.has(c.topic) ? 0 : 6) + (starred ? 0 : 3) + base;
    return { c, rank, r: rand() };
  });
  scored.sort((a, b) => a.rank - b.rank || a.r - b.r);
  return scored.map((s) => s.c);
}

/**
 * For each "locked" subject, keep only cards from the student's starred decks. Other subjects
 * are untouched. A lock is ignored (that subject keeps all its cards) when the student has no
 * starred deck with cards in that subject, so a lock can never empty a subject.
 */
export function restrictToStarredDecks<T extends BuilderCard>(
  cards: T[],
  starredDeckIds: Set<string>,
  lockedSubjects: Set<string>
): T[] {
  if (lockedSubjects.size === 0 || starredDeckIds.size === 0) return cards;
  const effective = new Set(
    [...lockedSubjects].filter((subj) =>
      cards.some((c) => c.decks?.subject === subj && starredDeckIds.has(c.deck_id))
    )
  );
  if (effective.size === 0) return cards;
  return cards.filter((c) => {
    const subj = c.decks?.subject;
    return !subj || !effective.has(subj) || starredDeckIds.has(c.deck_id);
  });
}
