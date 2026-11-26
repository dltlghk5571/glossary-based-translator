import { cookies } from "next/headers";
import { COOKIE_NAME, getSessionUser } from "@/lib/auth";
import { isReviewer } from "@/lib/permissions";
import GlossaryClient from "@/components/GlossaryClient";

export default async function GlossaryPage() {
  const cookieStore = await cookies();
  const user = await getSessionUser(cookieStore.get(COOKIE_NAME)?.value);
  return <GlossaryClient canEdit={isReviewer(user)} />;
}
