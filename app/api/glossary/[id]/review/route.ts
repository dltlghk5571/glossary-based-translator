import { NextRequest, NextResponse } from "next/server";
import { getSessionUserFromRequest } from "@/lib/auth";
import { isReviewer } from "@/lib/permissions";
import { applyReview } from "@/lib/glossary-rules";
import { dbData, loadTermScope } from "@/lib/glossary-server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUserFromRequest(request);
  if (!user) return fail("unauthorized", 401);
  if (!isReviewer(user)) return fail("forbidden", 403);

  const id = Number.parseInt((await params).id, 10);
  if (Number.isNaN(id)) return fail("invalid term id", 400);

  const body = await request.json().catch(() => null);
  const action = body?.action;
  if (action !== "approve" && action !== "reject") return fail("invalid_action", 400);

  const current = await loadTermScope(id);
  if (!current) return fail("term not found", 404);
  if (current.status !== "pending") return fail("not_pending", 409);

  // Status in the where clause so two concurrent reviews can't both apply.
  const { count } = await prisma.glossary.updateMany({
    where: { id, status: "pending" },
    data: dbData({ ...applyReview(current, action) }),
  });
  if (count === 0) return fail("not_pending", 409);
  return NextResponse.json({ ok: true, term: await prisma.glossary.findUnique({ where: { id } }) });
}
