import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { isPersonalDesktopMode } from "@/lib/auth/desktop-guard";
import { getEnv } from "@/lib/env";
import { LoginForm } from "@/components/LoginForm";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (isPersonalDesktopMode()) {
    redirect("/");
  }

  const user = await getCurrentUser();
  if (user) {
    redirect("/");
  }

  return (
    <div className="py-6">
      <LoginForm enableDemoAuth={getEnv().ENABLE_DEMO_AUTH} />
    </div>
  );
}
