import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  getSessionSize,
  selectFocusCards,
  orderByStarred,
  restrictToStarredDecks,
  courseSubject,
  testUrgencyBySubject,
  allocateSubjectSlots,
  rankStudyCards,
} from "../../lib/session-builder";
import { fetchAllRows } from "../../lib/fetch-all";

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "";

const memCache = new Map<string, { data: any; ts: number }>();

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const userId = searchParams.get("userId") || "";
  const mode = searchParams.get("mode") || "full";
  const subject = searchParams.get("subject") || "all";
  const topic = searchParams.get("topic") || "";
  const hasFocus = !!topic;

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );

  // Look up the user's Canvas student ID and subjects from their profile
  let canvasStudentId: string | null = null;
  let userSubjects: string[] = [];
  if (userId) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("canvas_student_id, subjects")
      .eq("id", userId)
      .single();
    canvasStudentId = profile?.canvas_student_id || null;
    userSubjects = profile?.subjects || [];
  }

  // 1. Get upcoming assignments and grades from Canvas cache (only if user has Canvas)
  const { data: cache } = canvasStudentId
    ? await supabase.from("canvas_cache").select("data").eq("student_id", canvasStudentId).single()
    : { data: null };

  const now = new Date();
  const weekFromNow = new Date(now.getTime() + 7 * 86400000);
  const upcomingAssignments: { name: string; dueAt: string; courseName: string; subject?: string }[] = [];
  const courseGrades: Record<string, number> = {};

  if (cache?.data) {
    for (const course of cache.data as any[]) {
      if (course.score != null) {
        const mapped = courseSubject(course.name || "");
        if (mapped) courseGrades[mapped] = course.score;
      }
      for (const a of course.assignments || []) {
        if (a.dueAt && a.status === "unsubmitted") {
          const dueDate = new Date(a.dueAt);
          if (dueDate >= now && dueDate <= weekFromNow) {
            upcomingAssignments.push({ name: a.name, dueAt: a.dueAt, courseName: course.name });
          }
        }
      }
    }
  }

  // 1b. Parent-entered upcoming tests (so test-aware prioritization works even when the Canvas cache is empty or
  // stale). Stored as a canvas_cache row keyed tests_<userId>: { tests: [{ subject, name, dueAt }] }.
  if (userId) {
    try {
      const { data: manual } = await supabase.from("canvas_cache").select("data").eq("student_id", `tests_${userId}`).maybeSingle();
      for (const t of (manual?.data as any)?.tests || []) {
        const due = t?.dueAt ? new Date(t.dueAt) : null;
        if (!due || isNaN(due.getTime()) || due < now || due > weekFromNow || !t.name || !t.subject) continue;
        upcomingAssignments.push({ name: t.name, dueAt: t.dueAt, courseName: String(t.subject), subject: String(t.subject).toLowerCase() });
      }
    } catch {
      // optional data: never let it break session building
    }
  }

  // 2. Get cards — filtered by user's subjects when subject=all
  // A single query returns at most 1000 rows, so page through the whole table (ordered by created_at then id so
  // paging is stable). Without this the newest decks silently never reach the student once the library is large.
  const buildCardQuery = () => {
    if (subject !== "all") {
      return supabase.from("cards").select("id, front, back, topic, answer_type, choices, deck_id, decks!inner(subject)").eq("decks.subject", subject).order("created_at").order("id");
    }
    if (userSubjects.length > 0) {
      return supabase.from("cards").select("id, front, back, topic, answer_type, choices, deck_id, decks!inner(subject)").in("decks.subject", userSubjects).order("created_at").order("id");
    }
    return supabase.from("cards").select("id, front, back, topic, answer_type, choices, deck_id, decks(subject)").order("created_at").order("id");
  };
  let fetchedCards: any[] = [];
  try {
    fetchedCards = await fetchAllRows<any>((from, to) => buildCardQuery().range(from, to));
  } catch {
    fetchedCards = [];
  }
  if (!fetchedCards || fetchedCards.length === 0) {
    return NextResponse.json({ cards: [], assignments: [], matchedTopics: [], dueCount: 0, unseenCount: 0, totalDue: 0 });
  }

  // 2b. Load FSRS state for this user
  const { data: reviews } = userId
    ? await supabase.from("card_reviews").select("card_id, next_review_at, reps").eq("user_id", userId)
    : { data: null };

  const reviewMap = new Map<string, { next_review_at: string; reps: number }>();
  if (reviews) {
    for (const r of reviews) {
      reviewMap.set(r.card_id, { next_review_at: r.next_review_at, reps: r.reps });
    }
  }

  // Load this user's starred decks (per-student study focus)
  const { data: starRows } = userId
    ? await supabase.from("deck_priorities").select("deck_id").eq("user_id", userId).eq("starred", true)
    : { data: null };
  const starredDeckIds = new Set<string>((starRows || []).map((r: any) => r.deck_id));

  // Subjects where this student only studies their starred decks (profiles.starred_only_subjects).
  // Queried on its own so a missing column (migration not yet run) cannot break the profile lookup above.
  let lockedSubjects = new Set<string>();
  if (userId) {
    const { data: scope, error: scopeErr } = await supabase
      .from("profiles")
      .select("starred_only_subjects")
      .eq("id", userId)
      .single();
    if (!scopeErr) lockedSubjects = new Set<string>(scope?.starred_only_subjects || []);
  }
  const cards: any[] = restrictToStarredDecks(fetchedCards as any, starredDeckIds, lockedSubjects);

  const nowStr = new Date().toISOString();
  const dueCards: any[] = [];
  const unseenCards: any[] = [];
  const notDueCards: any[] = [];

  for (const card of cards) {
    const review = reviewMap.get((card as any).id);
    if (!review) {
      unseenCards.push(card);
    } else if (review.next_review_at <= nowStr) {
      dueCards.push(card);
    } else {
      notDueCards.push(card);
    }
  }

  // 3. Match assignments to card topics — cached per day
  let matchedTopics: string[] = [];

  if (upcomingAssignments.length > 0) {
    const today = new Date().toISOString().split("T")[0];
    const cacheKey = `topics_${userId}_${today}`;

    // Check in-memory cache
    const cached = memCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 24 * 60 * 60 * 1000) {
      matchedTopics = cached.data;
    } else {
      // Check Supabase cache
      let fromDb = false;
      try {
        const { data: dbCache } = await supabase
          .from("canvas_cache")
          .select("data, updated_at")
          .eq("student_id", cacheKey)
          .single();

        if (dbCache?.data?.matchedTopics) {
          const age = Date.now() - new Date(dbCache.updated_at).getTime();
          if (age < 24 * 60 * 60 * 1000) {
            matchedTopics = dbCache.data.matchedTopics;
            memCache.set(cacheKey, { data: matchedTopics, ts: Date.now() });
            fromDb = true;
          }
        }
      } catch {}

      // Generate fresh with Claude (only if not cached and API key available)
      if (!fromDb && ANTHROPIC_API_KEY) {
        const allTopics = [...new Set(cards.map((c: any) => c.topic).filter(Boolean))];
        const assignmentList = upcomingAssignments.map((a, i) => `${i + 1}. "${a.name}" (${a.courseName})`).join("\n");
        const topicList = allTopics.join(", ");

        const prompt = `Match these upcoming school assignments to the most relevant flashcard topics.

Assignments due this week:
${assignmentList}

Available flashcard topics: ${topicList}

For each assignment, list which topics are relevant. Respond with ONLY a JSON array of matching topic strings (no duplicates):
["topic1", "topic2", ...]

Only include topics that directly relate to the assignments. If no topics match, return [].`;

        try {
          const response = await fetch("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-api-key": ANTHROPIC_API_KEY,
              "anthropic-version": "2023-06-01",
            },
            body: JSON.stringify({
              model: "claude-haiku-4-5-20251001",
              max_tokens: 300,
              messages: [{ role: "user", content: prompt }],
            }),
          });

          if (response.ok) {
            const data = await response.json();
            let text = data.content[0]?.text || "[]";
            text = text.replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();
            matchedTopics = JSON.parse(text);
          }
        } catch {}

        // Cache to memory + Supabase
        memCache.set(cacheKey, { data: matchedTopics, ts: Date.now() });
        try {
          await supabase.from("canvas_cache").upsert(
            { student_id: cacheKey, data: { matchedTopics }, updated_at: new Date().toISOString() },
            { onConflict: "student_id" }
          );
        } catch {}
      }
    }
  }

  // 4. Focused session — a topic drill skips subject diversity entirely
  if (hasFocus) {
    const focusSubject = subject !== "all" ? subject : null;
    const pool = orderByStarred(
      [
        ...selectFocusCards(dueCards as any, { subject: focusSubject, topic }),
        ...selectFocusCards(unseenCards as any, { subject: focusSubject, topic }),
        ...selectFocusCards(notDueCards as any, { subject: focusSubject, topic }),
      ],
      starredDeckIds
    );
    const sessionSize = getSessionSize(mode, hasFocus);
    const sessionCards = pool.slice(0, sessionSize);
    return NextResponse.json({
      cards: sessionCards,
      allCards: cards.slice(0, 100),
      assignments: upcomingAssignments.map((a) => ({ name: a.name, dueAt: a.dueAt })),
      matchedTopics,
      dueCount: dueCards.length,
      unseenCount: unseenCards.length,
      totalDue: pool.length,
    });
  }

  // 5. Build session — study materials first, test-aware, with subject diversity
  const sessionSize = getSessionSize(mode, hasFocus);
  const allAvailable = [...dueCards, ...unseenCards, ...notDueCards];

  // Rank every card: Canvas-matched topics first, then starred (study-material) decks, and within those
  // due cards, then new (never seen) cards, then cards scheduled for later. Ties are random.
  const ranked = rankStudyCards(allAvailable, { starredDeckIds, reviewMap, nowIso: nowStr, matchedTopics });

  // Subjects with a test / exam / quiz coming up get more weight and a bigger share of the session.
  const urgency = testUrgencyBySubject(upcomingAssignments, now);
  const allSubjects = [...new Set(cards.map((c: any) => c.decks?.subject).filter(Boolean))] as string[];
  const subjectSlots = allocateSubjectSlots(allSubjects, courseGrades, urgency, sessionSize);
  const prioritySlots = sessionSize - Object.values(subjectSlots).reduce((a, b) => a + b, 0);

  const sessionCards: any[] = [];
  const usedIds = new Set<string>();

  // Priority slots: subjects with an upcoming test first, then everything else, always in ranked order
  const urgentFirst = [
    ...ranked.filter((c: any) => (urgency[c.decks?.subject] ?? 1) > 1),
    ...ranked.filter((c: any) => (urgency[c.decks?.subject] ?? 1) <= 1),
  ];
  for (const card of urgentFirst) {
    if (sessionCards.length >= prioritySlots) break;
    sessionCards.push(card);
    usedIds.add(card.id);
  }

  // Reserved slots per subject — the neediest subjects (grade gap x test urgency) first, each taking its best-ranked cards
  const sortedSubjects = [...allSubjects].sort((a, b) => subjectSlots[b] - subjectSlots[a]);
  for (const subj of sortedSubjects) {
    const existingCount = sessionCards.filter((c: any) => c.decks?.subject === subj).length;
    const needed = (subjectSlots[subj] || 1) - existingCount;
    if (needed <= 0) continue;
    const subjectPool = ranked.filter((c: any) => c.decks?.subject === subj && !usedIds.has(c.id));
    for (let i = 0; i < Math.min(needed, subjectPool.length) && sessionCards.length < sessionSize; i++) {
      sessionCards.push(subjectPool[i]);
      usedIds.add(subjectPool[i].id);
    }
  }

  // Fill any remaining slots in ranked order
  for (const card of ranked) {
    if (sessionCards.length >= sessionSize) break;
    if (!usedIds.has(card.id)) {
      sessionCards.push(card);
      usedIds.add(card.id);
    }
  }

  sessionCards.sort(() => Math.random() - 0.5);

  const allCardsForDistractors = cards.slice(0, 100);

  return NextResponse.json({
    cards: sessionCards,
    allCards: allCardsForDistractors,
    assignments: upcomingAssignments.map((a) => ({ name: a.name, dueAt: a.dueAt })),
    matchedTopics,
    dueCount: dueCards.length,
    unseenCount: unseenCards.length,
    totalDue: cards.length,
  });
}
