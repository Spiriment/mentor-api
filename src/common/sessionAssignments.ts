/**
 * Assignments in `next` that weren't in `previous` (compared trimmed, case-insensitive, and
 * a lightly reworded line counts as the same), so
 * saving notes again or editing the summary doesn't notify the mentee a second time.
 */
export function newAssignments(previous: unknown, next: unknown): string[] {
  const clean = (list: unknown) =>
    (Array.isArray(list) ? list : []).filter((a): a is string => typeof a === 'string').map((a) => a.trim()).filter(Boolean);
  const previousList = clean(previous);
  const before = new Set(previousList.map((a) => a.toLowerCase()));
  const seen = new Set<string>();
  return clean(next).filter((a) => {
    const key = a.toLowerCase();
    if (before.has(key) || seen.has(key)) return false;
    // A lightly reworded one (a typo fix) isn't new either
    if (previousList.some((p) => textSimilarity(p, a) >= REWORD_SIMILARITY)) return false;
    seen.add(key);
    return true;
  });
}

/** Push/in-app text for new assignments, e.g. 'Daniel gave you an assignment: "Read John 3"' */
export function assignmentNotificationText(mentorFirstName: string, added: string[]) {
  const who = mentorFirstName.trim() || 'Your mentor';
  if (added.length === 1) {
    const text = added[0].length > 90 ? `${added[0].slice(0, 87).trimEnd()}…` : added[0];
    return { title: 'New assignment', body: `${who} gave you an assignment: "${text}"` };
  }
  return { title: 'New assignments', body: `${who} gave you ${added.length} new assignments` };
}

/** The mentor's list as saved: trimmed, blanks and repeats (case-insensitive) left out */
export function cleanAssignments(list: unknown): string[] {
  const seen = new Set<string>();
  return (Array.isArray(list) ? list : [])
    .filter((a): a is string => typeof a === 'string')
    .map((a) => a.trim())
    .filter((a) => {
      const key = a.toLowerCase();
      if (!a || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export type AssignmentRowRef = { id: string; text: string; position: number };

export type AssignmentSyncPlan = {
  /** Rows kept, with their place (and text, when the mentor reworded it) */
  keep: { id: string; text: string; position: number }[];
  create: { text: string; position: number }[];
  remove: string[];
};

/** How alike two lines are, 0 to 1 (edit distance, ignoring case and spacing) */
export function textSimilarity(a: string, b: string): number {
  const x = a.toLowerCase().replace(/\s+/g, ' ').trim();
  const y = b.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!x.length && !y.length) return 1;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}

/** A reworded line at least this alike keeps its item (a typo fix shouldn't untick it) */
const REWORD_SIMILARITY = 0.75;

/**
 * Lines up the mentor's saved list with the mentee's tracked items, so ticking stays put when
 * the mentor edits the list: the same text (any case) keeps its item, and so does a lightly
 * reworded line (closest pairs first). Anything else is new or removed, so a new line never
 * inherits another one's tick.
 */
export function planAssignmentSync(saved: unknown, rows: AssignmentRowRef[]): AssignmentSyncPlan {
  const list = cleanAssignments(saved);
  const unused = new Map(rows.map((r) => [r.id, r]));
  const matched: (AssignmentRowRef | undefined)[] = list.map((text) => {
    const row = [...unused.values()].find((r) => r.text.trim().toLowerCase() === text.toLowerCase());
    if (row) unused.delete(row.id);
    return row;
  });

  const pairs: { position: number; row: AssignmentRowRef; score: number }[] = [];
  list.forEach((text, position) => {
    if (matched[position]) return;
    for (const row of unused.values()) {
      const score = textSimilarity(text, row.text);
      if (score >= REWORD_SIMILARITY) pairs.push({ position, row, score });
    }
  });
  pairs.sort((a, b) => b.score - a.score);
  for (const { position, row } of pairs) {
    if (matched[position] || !unused.has(row.id)) continue;
    unused.delete(row.id);
    matched[position] = row;
  }

  const plan: AssignmentSyncPlan = { keep: [], create: [], remove: [...unused.keys()] };
  list.forEach((text, position) => {
    const row = matched[position];
    if (row) plan.keep.push({ id: row.id, text, position });
    else plan.create.push({ text, position });
  });
  return plan;
}

/** Longest reflection a mentee can write on an assignment */
export const MAX_ASSIGNMENT_REFLECTION = 1000;

/** Open assignments from sessions older than this aren't listed on the mentee's Home */
export const OPEN_ASSIGNMENT_DAYS = 30;

/** Days after an assignment is given before the mentee gets one reminder about it */
export const ASSIGNMENT_NUDGE_AFTER_DAYS = 3;

/** Push/in-app text reminding a mentee of assignments still open */
export function assignmentNudgeText(mentorFirstName: string, openCount: number) {
  const who = mentorFirstName.trim() || 'your mentor';
  return {
    title: openCount === 1 ? 'An assignment is waiting' : 'Assignments are waiting',
    body:
      openCount === 1
        ? `You have an assignment from ${who} still open. Tap to check it off when it's done.`
        : `You have ${openCount} assignments from ${who} still open. Tap to check them off when they're done.`,
  };
}

/** Push/in-app text telling the mentor a mentee finished an assignment */
export function assignmentCompletedText(menteeFirstName: string, text: string) {
  const who = menteeFirstName.trim() || 'Your mentee';
  const short = text.length > 90 ? `${text.slice(0, 87).trimEnd()}…` : text;
  return { title: 'Assignment done', body: `${who} finished "${short}"` };
}
