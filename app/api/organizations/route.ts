import { NextRequest, NextResponse } from "next/server";
import { getSessionUserFromRequest } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  if (!(await getSessionUserFromRequest(request))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const organizations = await prisma.organization.findMany({
    select: { id: true, code: true, name: true, kind: true },
    orderBy: { code: "asc" },
  });
  return NextResponse.json({ ok: true, organizations });
}
