// Tell Recall about upcoming tests so sessions prioritize that subject's study decks (works even when the Canvas
// cache is empty). Stored in the existing canvas_cache table under student_id = "tests_<userId>" — no migration.
// The session builder only uses entries due within the next 7 days; names must contain test/exam/quiz/final etc.
//
//   node scripts/set-upcoming-tests.mjs --list
//   node scripts/set-upcoming-tests.mjs --add "biology|Unit #3 Exam|2026-12-02"   (date = last day, Pacific time)
//   node scripts/set-upcoming-tests.mjs --add "math|Final Exam|2026-12-16" --add "spanish|Final Exam|2026-12-17"
//   node scripts/set-upcoming-tests.mjs --clear
// Default user is Hailey; pass --user <uuid> for another student. Dry run unless --apply is given.
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';

const HAILEY_ID = 'be5c10f0-adf1-4a14-90ba-19b16b250e14';
const args = process.argv.slice(2);
const val = (flag) => { const out = []; args.forEach((a, i) => { if (a === flag && args[i + 1]) out.push(args[i + 1]); }); return out; };
const APPLY = args.includes('--apply');
const userId = val('--user')[0] || HAILEY_ID;

const env = Object.fromEntries(
  readFileSync('.env.local', 'utf8').split('\n').filter((l) => l.includes('=') && !l.trim().startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^"|"$/g, '')])
);
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
const key = `tests_${userId}`;

// "2026-12-02" -> end of that day in Pacific time (UTC-8 in winter, UTC-7 in summer), as an ISO string
function endOfDayPacific(ymd) {
  const probe = new Date(`${ymd}T12:00:00Z`);
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', timeZoneName: 'shortOffset' }).formatToParts(probe).find((p) => p.type === 'timeZoneName').value; // e.g. GMT-8
  const hours = Number(offset.replace('GMT', '')) || -8;
  return new Date(Date.parse(`${ymd}T23:59:00Z`) - hours * 3600000).toISOString();
}

const { data: existing } = await sb.from('canvas_cache').select('data').eq('student_id', key).maybeSingle();
let tests = existing?.data?.tests || [];
if (args.includes('--list')) { console.log(tests.length ? tests : 'no manual tests set'); process.exit(0); }
if (args.includes('--clear')) tests = [];
for (const a of val('--add')) {
  const [subject, name, ymd] = a.split('|').map((s) => s.trim());
  if (!subject || !name || !/^\d{4}-\d{2}-\d{2}$/.test(ymd || '')) { console.error(`bad --add "${a}" (use subject|name|YYYY-MM-DD)`); process.exit(1); }
  tests = tests.filter((t) => !(t.subject === subject.toLowerCase() && t.name === name));
  tests.push({ subject: subject.toLowerCase(), name, dueAt: endOfDayPacific(ymd) });
}
console.log('tests to store:', tests);
if (!APPLY) { console.log('Dry run — nothing written. Re-run with --apply to save.'); process.exit(0); }
const { error } = await sb.from('canvas_cache').upsert({ student_id: key, data: { tests }, updated_at: new Date().toISOString() }, { onConflict: 'student_id' });
if (error) { console.error('FAILED:', error.message); process.exit(1); }
console.log(`Saved ${tests.length} test(s) for ${userId}.`);
