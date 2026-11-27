// Pure decision logic for the glossary Excel upload and the suggestion box.
// No runtime imports of sibling lib/ files: `node --test` loads this file
// directly and can't resolve Next's extensionless imports.

export type TypeOption = { value: string; label: string };

export type UploadRow = {
  rowNumber: number;
  korean: string;
  english: string;
  type: string;
  aliases: string;
  usageNote: string;
  description: string;
  essential: boolean; // the file's 필수 cell; effectiveEssential decides what is stored
};

// `type` is normalized to a DB type value; originalType is what the cell said.
export type NormalizedRow = UploadRow & { originalType: string };

export type ExistingTerm = {
  id: number;
  korean: string;
  english: string;
  type: string;
  aliases: string;
  usageNote: string;
  description: string | null;
  status: string;
  essential: boolean;
};

export type Collision = {
  termId: number;
  termKorean: string;
  surface: string;
  kind: "same_term" | "surface";
  canReplace: boolean;
};

export type ProblemReason = "missing_korean" | "missing_english" | "missing_type" | "duplicate_in_file";

export type UploadPreview = {
  newRows: NormalizedRow[];
  overlaps: { row: NormalizedRow; collisions: Collision[] }[];
  problems: { rowNumber: number; korean: string; reasons: ProblemReason[] }[];
  skippedExamples: number; // untouched template example rows, shown so nothing vanishes silently
};

export const TEMPLATE_EXAMPLES: readonly UploadRow[] = [
  { rowNumber: 0, korean: "총학생회", english: "Undergraduate Student Council", type: "기구", aliases: "총학", usageNote: "공식 기구명으로만 사용", description: "", essential: false },
  { rowNumber: 0, korean: "회칙", english: "Constitution", type: "규정", aliases: "", usageNote: "", description: "", essential: false },
  { rowNumber: 0, korean: "회장", english: "President", type: "직책", aliases: "", usageNote: "", description: "", essential: false },
];

// What is stored: the common book is all essential; in an org book only a
// reviewer/admin's 필수 mark counts (org_reviewers cannot set essential).
export function effectiveEssential(rowEssential: boolean, bookKind: "common" | "org", reviewer: boolean): boolean {
  return bookKind === "common" || (reviewer && rowEssential);
}

// On an existing term only a reviewer/admin may change essential; undefined = leave it.
export function updateEssential(rowEssential: boolean, bookKind: "common" | "org", reviewer: boolean): boolean | undefined {
  return reviewer ? effectiveEssential(rowEssential, bookKind, reviewer) : undefined;
}

export type CompareField = "english" | "type" | "aliases" | "usageNote" | "essential";
type Comparable = { english: string; type: string; aliases: string; usageNote: string; essential?: boolean };

// What a replace would change. Blank text never replaces (same rule as the
// server); essential counts only when the incoming row carries it (Excel, not suggestions).
export function changedFields(incoming: Comparable, term: ExistingTerm): CompareField[] {
  const text = (["english", "type", "aliases", "usageNote"] as const).filter((k) => incoming[k] && incoming[k] !== (term[k] ?? ""));
  return incoming.essential !== undefined && incoming.essential !== term.essential ? [...text, "essential"] : [...text];
}

// Blank -> null (a problem); label or value -> value; anything else -> "Internal".
export function normalizeType(input: string, types: TypeOption[]): string | null {
  const s = input.replace(/\s+/g, "");
  if (!s) return null;
  const found = types.find((t) => t.label.replace(/\s+/g, "") === s || t.value === s);
  return found ? found.value : "Internal";
}

// Same separators as glossary_manager.split_aliases (Python), so both sides agree.
export function splitAliases(s: string): string[] {
  return s
    .split(/[,|]/)
    .map((a) => a.trim())
    .filter(Boolean);
}

function surfacesOf(t: { korean: string; aliases: string }): string[] {
  return [t.korean.trim(), ...splitAliases(t.aliases)].filter(Boolean);
}

export function collisionKey(c: Collision): string {
  return `${c.termId}:${c.surface}`;
}

export function findCollisions(row: NormalizedRow, existing: ExistingTerm[]): Collision[] {
  const collisions: Collision[] = [];
  const rowSurfaces = surfacesOf(row);
  for (const t of existing) {
    if (t.korean === row.korean) {
      collisions.push({ termId: t.id, termKorean: t.korean, surface: t.korean, kind: "same_term", canReplace: true });
      continue;
    }
    const theirs = new Set(surfacesOf(t));
    for (const surface of rowSurfaces) {
      if (theirs.has(surface)) {
        collisions.push({ termId: t.id, termKorean: t.korean, surface, kind: "surface", canReplace: surface !== t.korean });
      }
    }
  }
  return collisions;
}

export function restrictEssential(collisions: Collision[], existing: ExistingTerm[], isReviewer: boolean): Collision[] {
  if (isReviewer) return collisions;
  const essential = new Set(existing.filter((t) => t.essential).map((t) => t.id));
  return collisions.map((c) => (essential.has(c.termId) ? { ...c, canReplace: false } : c));
}

function isBlank(r: UploadRow): boolean {
  return !r.korean && !r.english && !r.type && !r.aliases && !r.usageNote && !r.description;
}

// Only an exact, untouched copy of an example row counts -- a real 회장/President
// with any other field filled in is a genuine term.
function isExample(r: UploadRow): boolean {
  return TEMPLATE_EXAMPLES.some(
    (e) =>
      e.korean === r.korean && e.english === r.english && e.type === r.type && e.aliases === r.aliases && e.usageNote === r.usageNote && e.description === r.description && e.essential === r.essential
  );
}

export function classifyUpload(rows: UploadRow[], existing: ExistingTerm[], types: TypeOption[]): UploadPreview {
  const nonBlank = rows.filter((r) => !isBlank(r));
  const kept = nonBlank.filter((r) => !isExample(r));

  // Which rows share a surface form with another row in the same file.
  const surfaceRows = new Map<string, Set<number>>();
  kept.forEach((r, i) => {
    for (const s of surfacesOf(r)) {
      if (!surfaceRows.has(s)) surfaceRows.set(s, new Set());
      surfaceRows.get(s)!.add(i);
    }
  });
  const duplicated = new Set<number>();
  for (const idxs of surfaceRows.values()) {
    if (idxs.size > 1) idxs.forEach((i) => duplicated.add(i));
  }

  const preview: UploadPreview = { newRows: [], overlaps: [], problems: [], skippedExamples: nonBlank.length - kept.length };
  kept.forEach((r, i) => {
    const reasons: ProblemReason[] = [];
    if (!r.korean) reasons.push("missing_korean");
    if (!r.english) reasons.push("missing_english");
    const type = normalizeType(r.type, types);
    if (type === null) reasons.push("missing_type");
    if (duplicated.has(i)) reasons.push("duplicate_in_file");
    if (reasons.length) {
      preview.problems.push({ rowNumber: r.rowNumber, korean: r.korean, reasons });
      return;
    }
    const normalized: NormalizedRow = { ...r, type: type as string, originalType: r.type };
    const collisions = findCollisions(normalized, existing);
    if (collisions.length) preview.overlaps.push({ row: normalized, collisions });
    else preview.newRows.push(normalized);
  });
  return preview;
}

export type Decision = "keep" | "replace";
type PlanStatus = "approved" | "pending" | "rejected";

export type ApplyPlan =
  | { kind: "skip" }
  | {
      kind: "create" | "update";
      existingId?: number;
      korean: string;
      data: {
        english: string;
        type: string;
        aliases?: string;
        usageNote?: string;
        description?: string;
        status: PlanStatus;
        source: string;
        essential: boolean; // raw file value; executePlans applies effectiveEssential
      };
      aliasRemovals: { termId: number; surface: string }[];
    };

// Fill Internal rows' descriptions from the client (keyed by korean); report
// the Korean terms that are still Internal with no description.
export function applyDescriptions(
  rows: NormalizedRow[],
  descriptions: Record<string, string>
): { rows: NormalizedRow[]; missing: string[] } {
  const out = rows.map((r) => {
    const d = typeof descriptions[r.korean] === "string" ? descriptions[r.korean].trim() : "";
    return r.description.trim() || !d ? r : { ...r, description: d };
  });
  return { rows: out, missing: out.filter((r) => r.type === "Internal" && !r.description.trim()).map((r) => r.korean) };
}

// Missing decisions, and "replace" where the collision can't be replaced, mean "keep".
export function planApply(
  row: NormalizedRow,
  collisions: Collision[],
  decisions: Record<string, Decision>,
  source: string,
  status: PlanStatus
): ApplyPlan {
  const wantsReplace = (c: Collision) => c.canReplace && decisions[collisionKey(c)] === "replace";
  let existingId: number | undefined;
  let aliases = splitAliases(row.aliases);
  const aliasRemovals: { termId: number; surface: string }[] = [];

  for (const c of collisions) {
    if (c.kind === "same_term") {
      if (!wantsReplace(c)) return { kind: "skip" };
      existingId = c.termId;
    } else if (c.surface === row.korean) {
      if (!wantsReplace(c)) return { kind: "skip" };
      aliasRemovals.push({ termId: c.termId, surface: c.surface });
    } else if (wantsReplace(c)) {
      aliasRemovals.push({ termId: c.termId, surface: c.surface });
    } else {
      aliases = aliases.filter((a) => a !== c.surface);
    }
  }

  const data: Extract<ApplyPlan, { kind: "create" | "update" }>["data"] = { english: row.english, type: row.type, status, source, essential: row.essential };
  if (aliases.length) data.aliases = aliases.join(", ");
  if (row.usageNote) data.usageNote = row.usageNote;
  if (row.description) data.description = row.description;

  return existingId === undefined
    ? { kind: "create", korean: row.korean, data, aliasRemovals }
    : { kind: "update", existingId, korean: row.korean, data, aliasRemovals };
}

// Surfaces in `onlySurfaces` claimed by more than one term. Scoped so that
// conflicts already present in legacy data never block an unrelated upload.
export function findSurfaceConflicts(terms: { korean: string; aliases: string }[], onlySurfaces: Set<string>): string[] {
  const counts = new Map<string, number>();
  for (const t of terms) {
    for (const s of new Set(surfacesOf(t))) {
      if (onlySurfaces.has(s)) counts.set(s, (counts.get(s) || 0) + 1);
    }
  }
  return [...counts].filter(([, n]) => n > 1).map(([s]) => s);
}

// Every surface form an apply plan writes, for the post-apply conflict check.
export function planSurfaces(plan: ApplyPlan): string[] {
  if (plan.kind === "skip") return [];
  return [plan.korean, ...splitAliases(plan.data.aliases || "")];
}
