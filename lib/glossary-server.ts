import { Prisma } from "./generated/prisma/client";
import { prisma } from "./prisma";
import type { Actor, BookKind, TermScope } from "./permissions";
import { isReviewer } from "./permissions";
import type { Snapshot, Status, TermState } from "./glossary-rules";

type Tx = Prisma.TransactionClient | typeof prisma;

export async function loadTypeValues(tx: Tx = prisma): Promise<string[]> {
  return (await tx.glossaryType.findMany({ select: { value: true } })).map((t) => t.value);
}

export async function loadTypes(tx: Tx = prisma): Promise<{ value: string; label: string }[]> {
  return tx.glossaryType.findMany({ select: { value: true, label: true }, orderBy: { sortOrder: "asc" } });
}

export async function loadTermScope(
  id: number,
  tx: Tx = prisma,
): Promise<(TermState & TermScope & { id: number; korean: string }) | null> {
  const t = await tx.glossary.findUnique({ where: { id }, include: { organization: { select: { kind: true } } } });
  if (!t) return null;
  return {
    id: t.id,
    korean: t.korean,
    english: t.english,
    type: t.type,
    aliases: t.aliases,
    usageNote: t.usageNote,
    description: t.description,
    status: t.status as Status,
    essential: t.essential,
    approvedSnapshot: (t.approvedSnapshot as Snapshot | null) ?? null,
    organizationId: t.organizationId,
    bookKind: t.organization.kind as BookKind,
  };
}

export function toClientTerm<T extends { status?: unknown; approvedSnapshot?: unknown }>(term: T, actor: Actor) {
  if (isReviewer(actor)) return term;
  const { status: _s, approvedSnapshot: _a, ...rest } = term;
  return rest;
}

// approvedSnapshot: null must be written as DbNull for a Json? column.
export function dbData(data: Record<string, unknown>): Prisma.GlossaryUncheckedUpdateInput {
  const out = { ...data };
  if ("approvedSnapshot" in out && out.approvedSnapshot === null) out.approvedSnapshot = Prisma.DbNull;
  return out as Prisma.GlossaryUncheckedUpdateInput;
}

export function isUniqueViolation(err: unknown): boolean {
  return !!err && typeof err === "object" && "code" in err && err.code === "P2002";
}

export function isNotFound(err: unknown): boolean {
  return !!err && typeof err === "object" && "code" in err && err.code === "P2025";
}

// Only string Snapshot fields survive (trimmed); description may also be null.
export function buildPatch(body: Record<string, unknown>): Partial<Snapshot> {
  const patch: Record<string, string | null> = {};
  for (const f of ["english", "type", "aliases", "usageNote", "description"] as const) {
    const v = body[f];
    if (typeof v === "string") patch[f] = v.trim();
    else if (f === "description" && v === null) patch[f] = null;
  }
  return patch as Partial<Snapshot>;
}
