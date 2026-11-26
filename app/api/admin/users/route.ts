import { NextRequest, NextResponse } from "next/server";
import { generatePassword, getSessionUserFromRequest, hashPassword } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { validateMembership } from "@/lib/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic"; // session-cookie-dependent response -- never let Vercel/Next cache this across users

async function requireAdmin(request: NextRequest) {
  const user = await getSessionUserFromRequest(request);
  return user && user.role === "admin" ? user : null;
}

export async function GET(request: NextRequest) {
  if (!(await requireAdmin(request))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const users = await prisma.user.findMany({
    select: { id: true, username: true, role: true, suspended: true, createdAt: true, organizationId: true, organization: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json({ ok: true, users });
}

export async function POST(request: NextRequest) {
  if (!(await requireAdmin(request))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => ({}));
  const username = (body.username || "").trim();
  if (!username) {
    return NextResponse.json({ ok: false, error: "username is required" }, { status: 400 });
  }
  const role = String(body.role);
  const org = Number.isInteger(body.organizationId)
    ? await prisma.organization.findUnique({ where: { id: body.organizationId } })
    : null;
  const bad = validateMembership(role, org);
  if (bad) return NextResponse.json({ ok: false, error: bad }, { status: 400 });
  const password = (body.password || "").trim() || generatePassword();

  const existing = await prisma.user.findUnique({ where: { username } });
  if (existing) {
    return NextResponse.json({ ok: false, error: "username already exists" }, { status: 409 });
  }

  const user = await prisma.user.create({
    data: { username, role, organizationId: org && role.startsWith("org_") ? org.id : null, passwordHash: await hashPassword(password) },
    select: { id: true, username: true, role: true, organizationId: true, createdAt: true },
  });

  return NextResponse.json({ ok: true, user, password });
}
