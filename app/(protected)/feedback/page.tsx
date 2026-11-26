import { cookies } from "next/headers";
import { COOKIE_NAME, getSessionUser } from "@/lib/auth";
import { isReviewer } from "@/lib/permissions";
import FeedbackClient from "@/components/FeedbackClient";

export default async function FeedbackPage() {
  const cookieStore = await cookies();
  const user = await getSessionUser(cookieStore.get(COOKIE_NAME)?.value);
  return <FeedbackClient showList={isReviewer(user)} />;
}
