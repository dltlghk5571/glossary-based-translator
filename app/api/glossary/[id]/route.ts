import { NextRequest, NextResponse } from "next/server";
import { getSessionUserFromRequest } from "@/lib/auth";
import { canSetEssential, canWriteTerm } from "@/lib/permissions";
import { applyEdit, validateTermInput } from "@/lib/glossary-rules";
import { buildPatch, dbData, isNotFound, isUniqueViolation, loadTermScope, loadTypeValues, toClientTerm } from "@/lib/glossary-server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs"; // Prisma's pg driver adapter needs Node, not edge
export const dynamic = "force-dynamic"; // session-cookie-dependent response -- never let Vercel/Next cache this across users

const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const user = await getSessionUserFromRequest(request);
  if (!user) return fail("unauthorized", 401);

  const id = Number.parseInt((await params).id, 10);
  if (Number.isNaN(id)) return fail("invalid term id", 400);

  const current = await loadTermScope(id);
  if (!current) return fail("term not found", 404);
  if (!canWriteTerm(user, current)) return fail("forbidden", 403);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return fail("invalid_body", 400);

  const patch = buildPatch(body);
  const merged = { ...current, ...patch };
  if (!merged.english.trim()) return fail("missing_fields", 400);
  const essentialChange = canSetEssential(user) && current.bookKind !== "common" && typeof body.essential === "boolean";
  if (Object.keys(patch).length === 0 && !essentialChange) return fail("empty_patch", 400);
  const invalid = validateTermInput({ type: merged.type, description: merged.description }, await loadTypeValues());
  if (invalid) return fail(invalid, 400);

  // No field edits (essential-only change): skip applyEdit so status/snapshot stay put.
  const data: Record<string, unknown> = Object.keys(patch).length ? { ...applyEdit(current, patch, user.role) } : {};
  if (current.bookKind === "common") data.essential = true;
  else if (canSetEssential(user) && typeof body.essential === "boolean") data.essential = body.essential;

  try {
    const term = await prisma.glossary.update({ where: { id }, data: dbData(data) });
    return NextResponse.json({ ok: true, term: toClientTerm(term, user) });
  } catch (err) {
    if (isUniqueViolation(err)) return fail("duplicate_korean", 409);
    if (isNotFound(err)) return fail("term not found", 404);
    throw err;
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const user = await getSessionUserFromRequest(request);
  if (!user) return fail("unauthorized", 401);

  const id = Number.parseInt((await params).id, 10);
  if (Number.isNaN(id)) return fail("invalid term id", 400);

  const current = await loadTermScope(id);
  if (!current) return fail("term not found", 404);
  if (!canWriteTerm(user, current)) return fail("forbidden", 403);

  try {
    await prisma.glossary.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch {
    return fail("term not found", 404);
  }
}
