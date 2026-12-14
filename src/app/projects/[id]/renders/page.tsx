import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { loadProjectDetailPayload } from "@/lib/project-queries";
import { RenderOutputsClient } from "@/components/RenderOutputsClient";

export const dynamic = "force-dynamic";

export default async function RenderOutputsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const { id } = await params;
  const payload = await loadProjectDetailPayload(id, user.id);
  if (!payload) {
    notFound();
  }

  return (
    <RenderOutputsClient
      initialProject={payload.project}
      initialRenders={payload.renders}
    />
  );
}
