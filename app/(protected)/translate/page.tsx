import { cookies } from "next/headers";
import { COOKIE_NAME, getSessionUser } from "@/lib/auth";
import { canAddFromTranslation } from "@/lib/permissions";
import TranslateClient from "@/components/TranslateClient";

export default async function TranslatePage() {
  const cookieStore = await cookies();
  const user = await getSessionUser(cookieStore.get(COOKIE_NAME)?.value);
  const canRegister = !!user && canAddFromTranslation({ role: user.role, organizationId: user.organizationId });
  return <TranslateClient canRegister={canRegister} ownOrganizationId={user?.organizationId ?? null} />;
}
