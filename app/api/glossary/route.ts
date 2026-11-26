import { NextRequest, NextResponse } from "next/server";
import { getSessionUserFromRequest } from "@/lib/auth";
import { canCreateIn, isReviewer, type BookKind } from "@/lib/permissions";
import { newTermStatus, validateTermInput } from "@/lib/glossary-rules";
import { buildPatch, dbData, isUniqueViolation, loadTypeValues, toClientTerm } from "@/lib/glossary-server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs"; // Prisma's pg driver adapter needs Node, not edge
export const dynamic = "force-dynamic"; // session-cookie-dependent response -- never let Vercel/Next cache this across users

const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });

export async function GET(request: NextRequest) {
  const user = await getSessionUserFromRequest(request);
  if (!user) return fail("unauthorized", 401);

  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q") || undefined;
  const orgParam = searchParams.get("organizationId");
  const orgId = orgParam ? Number.parseInt(orgParam, 10) : null;
  if (orgParam && Number.isNaN(orgId)) return fail("invalid_organization", 400);

  const reviewer = isReviewer(user);
  let orgFilter: Record<string, unknown> = {};
  if (reviewer) {
    if (orgId !== null) orgFilter = { organizationId: orgId };
  } else {
    const visible = await prisma.organization.findMany({
      where: { OR: [{ kind: { in: ["common", "reference"] } }, ...(user.organizationId ? [{ id: user.organizationId }] : [])] },
      select: { id: true },
    });
    const ids = visible.map((o) => o.id);
    if (orgId !== null && !ids.includes(orgId)) return fail("forbidden", 403);
    orgFilter = { organizationId: orgId !== null ? orgId : { in: ids } };
  }
  const status = reviewer ? searchParams.get("status") || undefined : undefined;

  const terms = await prisma.glossary.findMany({
    where: {
      ...orgFilter,
      status: reviewer ? status : { not: "rejected" }, // rejected terms are not used in translation
      ...(q
        ? {
            OR: [
              { korean: { contains: q, mode: "insensitive" } },
              { english: { contains: q, mode: "insensitive" } },
              { aliases: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    include: { organization: { select: { id: true, name: true, kind: true } } },
    orderBy: { korean: "asc" },
  });

  return NextResponse.json({ ok: true, terms: terms.map((t) => toClientTerm(t, user)) });
}

export async function POST(request: NextRequest) {
  const user = await getSessionUserFromRequest(request);
  if (!user) return fail("unauthorized", 401);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return fail("invalid_body", 400);

  const organizationId = body.organizationId;
  const book = Number.isInteger(organizationId)
    ? await prisma.organization.findUnique({ where: { id: organizationId } })
    : null;
  if (!book) return fail("organization_not_found", 404);
  if (!canCreateIn(user, { id: book.id, kind: book.kind as BookKind })) return fail("forbidden", 403);

  const korean = typeof body.korean === "string" ? body.korean.trim() : "";
  const patch = buildPatch(body);
  if (!korean || !patch.english) return fail("missing_fields", 400);
  const invalid = validateTermInput({ type: patch.type ?? "", description: patch.description }, await loadTypeValues());
  if (invalid) return fail(invalid, 400);

  const essential = book.kind === "common" ? true : isReviewer(user) && body.essential === true;

  const data = {
    english: patch.english,
    type: patch.type,
    aliases: patch.aliases ?? "",
    usageNote: patch.usageNote ?? "",
    description: patch.description ?? null,
    status: newTermStatus(user.role),
    essential,
    source: "user",
  };
  try {
    const term = await prisma.glossary.create({ data: { organizationId: book.id, korean, ...data } });
    return NextResponse.json({ ok: true, term: toClientTerm(term, user) }, { status: 201 });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // A hidden rejected term is revived instead of blocking the korean forever.
    const existing = await prisma.glossary.findUnique({ where: { organizationId_korean: { organizationId: book.id, korean } } });
    if (existing?.status !== "rejected") return fail("duplicate_korean", 409);
    const term = await prisma.glossary.update({ where: { id: existing.id }, data: dbData({ ...data, approvedSnapshot: null }) });
    return NextResponse.json({ ok: true, term: toClientTerm(term, user) }, { status: 201 });
  }
}
