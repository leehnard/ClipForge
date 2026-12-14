"use client";

import React from "react";
import { X } from "lucide-react";
import { UploadVideoForm } from "./UploadVideoForm";

interface CreateProjectModalProps {
  open: boolean;
  maxUploadSizeMb: number;
  onClose: () => void;
  onCreated: (projectId: string) => void;
}

export function CreateProjectModal({
  open,
  maxUploadSizeMb,
  onClose,
  onCreated,
}: CreateProjectModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-project-title"
    >
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-[#121722]">
        <div className="mb-4 flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
          <div>
            <h2
              id="create-project-title"
              className="text-lg font-bold text-slate-900 dark:text-white"
            >
              New ClipForge Project
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Upload a local video you own to extract audio, transcribe, and discover 9:16 highlight clips.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <UploadVideoForm
          allowCreateFields
          maxUploadSizeMb={maxUploadSizeMb}
          onCancel={onClose}
          onCompleted={onCreated}
        />
      </div>
    </div>
  );
}
