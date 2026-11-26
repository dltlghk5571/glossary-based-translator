import { NextRequest, NextResponse } from "next/server";
import { getSessionUserFromRequest } from "@/lib/auth";
import { isReviewer } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic"; // session-cookie-dependent response

const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });

export async function POST(request: NextRequest) {
  const user = await getSessionUserFromRequest(request);
  if (!user) return fail("unauthorized", 401);

  const body = await request.json().catch(() => null);
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (message.length < 1 || message.length > 2000) return fail("invalid_message", 400);

  await prisma.feedback.create({ data: { userId: user.id, message } });
  return NextResponse.json({ ok: true }, { status: 201 });
}

export async function GET(request: NextRequest) {
  const user = await getSessionUserFromRequest(request);
  if (!user) return fail("unauthorized", 401);
  if (!isReviewer(user)) return fail("forbidden", 403);

  const rows = await prisma.feedback.findMany({
    orderBy: { createdAt: "desc" },
    include: { user: { select: { username: true } } },
  });
  return NextResponse.json({
    ok: true,
    feedback: rows.map((f) => ({ id: f.id, message: f.message, createdAt: f.createdAt, username: f.user.username })),
  });
}
