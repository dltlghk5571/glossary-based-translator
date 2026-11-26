import { NextRequest, NextResponse } from "next/server";
import { getSessionUserFromRequest } from "@/lib/auth";
import { isReviewer } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs"; // Prisma's pg driver adapter needs Node, not edge
export const dynamic = "force-dynamic"; // session-cookie-dependent response -- never let Vercel/Next cache this across users

const BASE_COLUMNS = ["korean", "english", "type", "aliases", "usageNote", "status", "essential", "source", "lastContext", "description", "category"] as const;

function csvEscape(value: unknown): string {
  const s = value == null ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function POST(request: NextRequest) {
  const user = await getSessionUserFromRequest(request);
  if (!user) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });

  const reviewer = isReviewer(user);
  const columns = ["organization", ...BASE_COLUMNS.filter((c) => reviewer || (c !== "status" && c !== "essential"))];
  const terms = await prisma.glossary.findMany({
    where: reviewer
      ? {}
      : { status: { not: "rejected" }, organization: { OR: [{ kind: { in: ["common", "reference"] } }, ...(user.organizationId ? [{ id: user.organizationId }] : [])] } },
    include: { organization: { select: { name: true } } },
    orderBy: [{ organizationId: "asc" }, { korean: "asc" }],
  });

  const lines = [columns.join(",")];
  for (const term of terms) {
    const row: Record<string, unknown> = { ...term, organization: term.organization.name };
    lines.push(columns.map((col) => csvEscape(row[col])).join(","));
  }

  return new NextResponse(lines.join("\n"), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="glossary_export.csv"',
    },
  });
}
