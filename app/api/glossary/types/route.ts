import { NextRequest, NextResponse } from "next/server";
import { getSessionUserFromRequest } from "@/lib/auth";
import { isReviewer } from "@/lib/permissions";
import { isUniqueViolation } from "@/lib/glossary-server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });

export async function GET(request: NextRequest) {
  if (!(await getSessionUserFromRequest(request))) return fail("unauthorized", 401);
  const types = await prisma.glossaryType.findMany({
    select: { value: true, label: true },
    orderBy: [{ sortOrder: "asc" }, { value: "asc" }],
  });
  return NextResponse.json({ ok: true, types });
}

export async function POST(request: NextRequest) {
  const user = await getSessionUserFromRequest(request);
  if (!user) return fail("unauthorized", 401);
  if (!isReviewer(user)) return fail("forbidden", 403);

  const body = await request.json().catch(() => null);
  const value = typeof body?.value === "string" ? body.value.trim() : "";
  const label = typeof body?.label === "string" ? body.label.trim() : "";
  if (!value || !label) return fail("missing_fields", 400);

  try {
    const max = await prisma.glossaryType.aggregate({ _max: { sortOrder: true } });
    const type = await prisma.glossaryType.create({ data: { value, label, sortOrder: (max._max.sortOrder ?? 0) + 1 } });
    return NextResponse.json({ ok: true, type: { value: type.value, label: type.label } }, { status: 201 });
  } catch (err) {
    if (isUniqueViolation(err)) return fail("duplicate_type", 409);
    throw err;
  }
}
