// Creates <slug>_reviewer / <slug>_user accounts (code when slug is unset) for every kind=org organization
// and prints their credentials as CSV on stdout (progress goes to stderr):
//   npx tsx scripts/create-org-accounts.ts > org-accounts.csv
// Existing usernames are left untouched, so re-running is safe.
import "dotenv/config";
import { PrismaClient } from "../lib/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { generatePassword, hashPassword } from "../lib/auth";

const csv = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

async function main() {
  const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
  const prisma = new PrismaClient({ adapter });
  const orgs = await prisma.organization.findMany({ where: { kind: "org" }, orderBy: { code: "asc" } });
  console.log("기구,아이디,권한,비밀번호");
  let created = 0;
  for (const org of orgs) {
    for (const role of ["org_reviewer", "org_user"] as const) {
      const username = `${org.slug ?? org.code}_${role.slice(4)}`;
      let pw = "(기존 계정, 변경 안 함)";
      if (!(await prisma.user.findUnique({ where: { username } }))) {
        pw = generatePassword();
        await prisma.user.create({
          data: { username, passwordHash: await hashPassword(pw), role, organizationId: org.id },
        });
        created++;
      }
      console.log([org.name, username, role, pw].map(csv).join(","));
    }
  }
  console.error(`orgs: ${orgs.length}, accounts created: ${created}`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
