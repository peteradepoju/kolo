import { strength } from "./crypto";
import type { Entry } from "./items";
import { ageDays } from "./items";
import { hostOf, SECRET_FIELD } from "./model";

// The password health report. All of it is worked out on this device from items that are already
// decrypted in memory; the only part that asks anything of the outside world is the breach check,
// which is opt-in and never sends a password (see hibp.ts).

export type Problem = "weak" | "reused" | "old" | "breached";

export interface Finding {
  id: string;
  title: string;
  where: string;            // the site or service, for "go and change it there"
  url?: string;
  problems: Problem[];
  strength: number;
  days: number | null;
  sharedWith?: string[];    // the other items using this same password
  breaches?: number;
}

export interface Report {
  findings: Finding[];
  checked: number;
  score: number;            // 0–100, the share of passwords with nothing wrong
  counts: Record<Problem, number>;
}

/** The items that have a password worth judging. */
export function secretsOf(entries: Entry[]): { e: Entry; field: string; value: string }[] {
  const out: { e: Entry; field: string; value: string }[] = [];
  for (const e of entries) {
    if (e.item.skipHealth) continue;
    const field = SECRET_FIELD[e.item.kind];
    if (field !== "password") continue;              // cards and IDs can't be "weak"
    const value = e.item.fields[field] ?? "";
    if (value) out.push({ e, field, value });
  }
  return out;
}

export function buildReport(entries: Entry[], opts: { ageMonths: number; breaches?: Map<string, number> } = { ageMonths: 12 }): Report {
  const secrets = secretsOf(entries);
  const byValue = new Map<string, string[]>();
  for (const s of secrets) {
    const list = byValue.get(s.value) ?? [];
    list.push(s.e.item.title || "Untitled");
    byValue.set(s.value, list);
  }
  const maxDays = opts.ageMonths > 0 ? opts.ageMonths * 30 : Infinity;
  const findings: Finding[] = [];
  const counts: Record<Problem, number> = { weak: 0, reused: 0, old: 0, breached: 0 };

  for (const s of secrets) {
    const problems: Problem[] = [];
    const st = strength(s.value);
    if (st <= 1) problems.push("weak");
    const shared = (byValue.get(s.value) ?? []).filter(t => t !== (s.e.item.title || "Untitled"));
    if ((byValue.get(s.value)?.length ?? 0) > 1) problems.push("reused");
    const days = ageDays(s.e.item);
    if (days !== null && days > maxDays) problems.push("old");
    const breaches = opts.breaches?.get(s.value);
    if (breaches && breaches > 0) problems.push("breached");
    if (!problems.length) continue;
    for (const p of problems) counts[p]++;
    findings.push({
      id: s.e.id,
      title: s.e.item.title || "Untitled",
      where: s.e.item.fields.url ? hostOf(s.e.item.fields.url) : (s.e.item.fields.username ?? ""),
      url: s.e.item.fields.url,
      problems,
      strength: st,
      days,
      sharedWith: shared.length ? shared : undefined,
      breaches,
    });
  }

  // Worst first: breached, then weak, then reused, then merely old.
  const weight = (f: Finding) => (f.problems.includes("breached") ? 0 : f.problems.includes("weak") ? 1 : f.problems.includes("reused") ? 2 : 3);
  findings.sort((a, b) => weight(a) - weight(b) || b.problems.length - a.problems.length || a.title.localeCompare(b.title));

  const clean = secrets.length - findings.length;
  return { findings, checked: secrets.length, score: secrets.length ? Math.round((clean / secrets.length) * 100) : 100, counts };
}

export const PROBLEM_LABEL: Record<Problem, string> = {
  breached: "In a known breach",
  weak: "Too easy to guess",
  reused: "Used more than once",
  old: "Getting old",
};
