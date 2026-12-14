"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { UploadVideoForm } from "./UploadVideoForm";

export function NewProjectClient({
  maxUploadSizeMb,
}: {
  maxUploadSizeMb: number;
}) {
  const router = useRouter();

  return (
    <UploadVideoForm
      allowCreateFields
      maxUploadSizeMb={maxUploadSizeMb}
      onCancel={() => router.push("/")}
      onCompleted={(projectId) => {
        router.push(`/projects/${projectId}`);
        router.refresh();
      }}
    />
  );
}
