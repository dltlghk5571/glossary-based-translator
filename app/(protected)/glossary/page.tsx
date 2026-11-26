import { cookies } from "next/headers";
import { COOKIE_NAME, getSessionUser } from "@/lib/auth";
import GlossaryClient from "@/components/GlossaryClient";

export default async function GlossaryPage() {
  const cookieStore = await cookies();
  const user = await getSessionUser(cookieStore.get(COOKIE_NAME)?.value);
  return <GlossaryClient actor={{ role: user?.role ?? "", organizationId: user?.organizationId ?? null }} />;
}
