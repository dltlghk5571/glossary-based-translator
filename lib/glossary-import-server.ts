// DB side of the glossary Excel import: loads one book's terms and executes
// ApplyPlans from lib/glossary-import.ts inside the caller's transaction.
import type { Prisma } from "./generated/prisma/client";
import { prisma } from "./prisma";
import { MAX_UPLOAD_BYTES, UploadFormatError, readUploadRows } from "./glossary-excel";
import {
  effectiveEssential,
  updateEssential,
  findSurfaceConflicts,
  planSurfaces,
  splitAliases,
  type ApplyPlan,
  type Decision,
  type ExistingTerm,
  type UploadRow,
} from "./glossary-import";
import { applyEdit } from "./glossary-rules";
import { dbData, loadTermScope } from "./glossary-server";
import { canUpload, isReviewer, type Actor } from "./permissions";

export type Tx = Prisma.TransactionClient;

// A 2,000-row apply is many sequential statements; the 5s default is too short.
export const APPLY_TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 };

export class SurfaceConflictError extends Error {
  surfaces: string[];
  constructor(surfaces: string[]) {
    super("surface_conflict");
    this.surfaces = surfaces;
  }
}

export class MissingDescriptionError extends Error {
  korean: string[];
  constructor(korean: string[]) {
    super("missing_description");
    this.korean = korean;
  }
}

// Only the target book's terms: other books may legitimately share korean/aliases.
export async function loadExistingTerms(organizationId: number, tx: Tx = prisma): Promise<ExistingTerm[]> {
  return tx.glossary.findMany({
    where: { organizationId },
    select: {
      id: true,
      korean: true,
      english: true,
      type: true,
      aliases: true,
      usageNote: true,
      description: true,
      status: true,
      essential: true,
    },
    orderBy: { korean: "asc" },
  });
}

export async function readUploadFromForm(form: FormData): Promise<UploadRow[]> {
  const file = form.get("file");
  if (!(file instanceof Blob)) throw new UploadFormatError("unreadable");
  if (file.size > MAX_UPLOAD_BYTES) throw new UploadFormatError("too_large");
  return readUploadRows(Buffer.from(await file.arrayBuffer()));
}

export function parseDecisions(raw: unknown): Record<string, Decision> {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    const out: Record<string, Decision> = {};
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed)) if (v === "replace" || v === "keep") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function parseDescriptions(raw: unknown): Record<string, string> {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    const out: Record<string, string> = {};
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

// Which book an upload lands in. The server decides: an org_reviewer always
// gets their own book (any form organizationId is ignored); reviewer/admin
// must name a common or org book.
export async function resolveUploadBook(
  user: Actor,
  form: FormData
): Promise<{ organizationId: number; kind: "common" | "org" } | { status: number; body: Record<string, unknown> }> {
  if (!canUpload(user)) return { status: 403, body: { ok: false, error: "forbidden" } };
  if (user.role === "org_reviewer") {
    if (user.organizationId === null) return { status: 400, body: { ok: false, error: "no_organization" } };
    return { organizationId: user.organizationId, kind: "org" };
  }
  const raw = form.get("organizationId");
  const id = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : null;
  if (id === null) return { status: 400, body: { ok: false, error: "organization_required" } };
  const book = await prisma.organization.findUnique({ where: { id }, select: { kind: true } });
  if (!book) return { status: 404, body: { ok: false, error: "organization_not_found" } };
  if (book.kind === "reference") return { status: 403, body: { ok: false, error: "forbidden" } };
  return { organizationId: id, kind: book.kind === "common" ? "common" : "org" };
}

// Runs inside the caller's transaction; throws SurfaceConflictError (so the
// transaction rolls back) if the result would give a surface form two terms
// in this book. Updates go through applyEdit so a non-reviewer's replacement
// snapshots the approved text and goes pending.
export async function executePlans(tx: Tx, plans: ApplyPlan[], organizationId: number, actorRole: string): Promise<void> {
  const book = await tx.organization.findUnique({ where: { id: organizationId }, select: { kind: true } });
  const bookKind = book?.kind === "common" ? "common" : "org";
  const reviewer = isReviewer({ role: actorRole, organizationId: null });
  const touched = new Set<string>();
  for (const plan of plans) {
    if (plan.kind === "skip") continue;
    planSurfaces(plan).forEach((s) => touched.add(s));
    for (const removal of plan.aliasRemovals) {
      const term = await loadTermScope(removal.termId, tx);
      if (!term || term.organizationId !== organizationId) continue;
      const aliases = splitAliases(term.aliases).filter((a) => a !== removal.surface).join(", ");
      // Same rule as any edit: a non-reviewer's change snapshots the approved text and goes pending.
      await tx.glossary.update({ where: { id: term.id }, data: dbData(applyEdit(term, { aliases }, actorRole)) });
    }
    if (plan.kind === "update") {
      const current = await loadTermScope(plan.existingId as number, tx);
      if (!current || current.organizationId !== organizationId) continue;
      const { status: _s, source, essential: _e, ...patch } = plan.data;
      const edit = applyEdit(current, patch, actorRole);
      const essential = updateEssential(plan.data.essential, bookKind, reviewer);
      await tx.glossary.update({ where: { id: current.id }, data: dbData({ ...edit, source, ...(essential === undefined ? {} : { essential }) }) });
    } else {
      await tx.glossary.create({
        data: { korean: plan.korean, ...plan.data, organizationId, essential: effectiveEssential(plan.data.essential, bookKind, reviewer) },
      });
    }
  }
  if (!touched.size) return;
  const conflicts = findSurfaceConflicts(await loadExistingTerms(organizationId, tx), touched);
  if (conflicts.length) throw new SurfaceConflictError(conflicts);
}

export function uploadErrorResponse(err: unknown): { status: number; body: Record<string, unknown> } | null {
  if (err instanceof UploadFormatError) return { status: 400, body: { ok: false, error: err.code } };
  if (err instanceof SurfaceConflictError) return { status: 409, body: { ok: false, error: "surface_conflict", surfaces: err.surfaces } };
  if (err instanceof MissingDescriptionError) return { status: 400, body: { ok: false, error: "missing_description", korean: err.korean } };
  return null;
}
