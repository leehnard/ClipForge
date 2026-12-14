export interface SqliteColumnMigration {
  table: string;
  column: string;
  alterSql: string;
}

/**
 * Canonical single-statement SQLite DDL statements for zero-touch database
 * bootstrap without requiring the Prisma CLI at runtime.
 */
export const SQLITE_BOOTSTRAP_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'CREATOR',
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);`,

  `CREATE TABLE IF NOT EXISTS "Project" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "referenceUrl" TEXT,
    "editingInstructions" TEXT,
    "targetPlatform" TEXT NOT NULL DEFAULT 'tiktok',
    "outputAspectRatio" TEXT NOT NULL DEFAULT '9:16',
    "editingStyle" TEXT NOT NULL DEFAULT 'dynamic',
    "defaultCaptionTheme" TEXT NOT NULL DEFAULT 'BOLD',
    "desiredClipCount" INTEGER NOT NULL DEFAULT 5,
    "transcriptionLanguage" TEXT,
    "autoRenderApproved" BOOLEAN NOT NULL DEFAULT false,
    "thumbnailKey" TEXT,
    "thumbnailUrl" TEXT,
    "ownershipConfirmed" BOOLEAN NOT NULL DEFAULT false,
    "ownershipConfirmedAt" DATETIME,
    "isDemoData" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Project_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);`,

  `CREATE TABLE IF NOT EXISTS "SourceVideo" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "originalFilename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileSizeBytes" BIGINT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "storageProvider" TEXT NOT NULL DEFAULT 'local',
    "sourceType" TEXT NOT NULL DEFAULT 'upload',
    "sourceUrl" TEXT,
    "thumbnailKey" TEXT,
    "sha256" TEXT,
    "durationSec" REAL,
    "width" INTEGER,
    "height" INTEGER,
    "fps" REAL,
    "videoCodec" TEXT,
    "audioCodec" TEXT,
    "audioSampleRate" INTEGER,
    "audioChannels" INTEGER,
    "extractedAudioKey" TEXT,
    "sidecarSubtitleKey" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SourceVideo_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);`,

  `CREATE TABLE IF NOT EXISTS "ProcessingJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "clipCandidateId" TEXT,
    "renderOutputId" TEXT,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "workerId" TEXT,
    "heartbeatAt" DATETIME,
    "nextRunAt" DATETIME,
    "idempotencyKey" TEXT NOT NULL,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "stageLabel" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "payload" JSONB,
    "result" JSONB,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "startedAt" DATETIME,
    "completedAt" DATETIME,
    "durationMs" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ProcessingJob_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);`,

  `CREATE TABLE IF NOT EXISTS "TranscriptSegment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "segmentIndex" INTEGER NOT NULL,
    "startSec" REAL NOT NULL,
    "endSec" REAL NOT NULL,
    "text" TEXT NOT NULL,
    "speaker" TEXT,
    "confidence" REAL,
    "wordsJson" JSONB,
    "provider" TEXT NOT NULL DEFAULT 'dev-local',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TranscriptSegment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);`,

  `CREATE TABLE IF NOT EXISTS "ClipCandidate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "startSec" REAL NOT NULL,
    "endSec" REAL NOT NULL,
    "durationSec" REAL NOT NULL,
    "transcriptExcerpt" TEXT NOT NULL,
    "selectionReason" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "confidenceScore" REAL,
    "rank" INTEGER,
    "tags" JSONB NOT NULL DEFAULT [],
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "suggestedAspectRatio" TEXT NOT NULL DEFAULT '9:16',
    "suggestedCropMode" TEXT NOT NULL DEFAULT 'AUTO',
    "suggestedCropJson" JSONB,
    "thumbnailKey" TEXT,
    "editPlanJson" JSONB,
    "qcStatus" TEXT,
    "qcNotesJson" JSONB,
    "approvedAt" DATETIME,
    "approvedByUserId" TEXT,
    "aiProvider" TEXT NOT NULL DEFAULT 'heuristic',
    "aiModel" TEXT,
    "isRecommendation" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ClipCandidate_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);`,

  `CREATE TABLE IF NOT EXISTS "ClipEdit" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "candidateId" TEXT NOT NULL,
    "startSec" REAL NOT NULL,
    "endSec" REAL NOT NULL,
    "titleText" TEXT NOT NULL,
    "captionSegmentsJson" JSONB,
    "captionTheme" TEXT NOT NULL DEFAULT 'CLEAN',
    "cropMode" TEXT NOT NULL DEFAULT 'AUTO',
    "customCropX" REAL,
    "customCropY" REAL,
    "customCropWidth" REAL,
    "customCropHeight" REAL,
    "aspectRatio" TEXT NOT NULL DEFAULT '9:16',
    "normalizeAudio" BOOLEAN NOT NULL DEFAULT true,
    "renderSettingsJson" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ClipEdit_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "ClipCandidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);`,

  `CREATE TABLE IF NOT EXISTS "RenderOutput" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "clipEditId" TEXT NOT NULL,
    "processingJobId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "idempotencyKey" TEXT NOT NULL,
    "title" TEXT,
    "aspectRatio" TEXT NOT NULL DEFAULT '9:16',
    "storageKey" TEXT,
    "storageProvider" TEXT NOT NULL DEFAULT 'local',
    "subtitleStorageKey" TEXT,
    "thumbnailKey" TEXT,
    "fileSizeBytes" BIGINT,
    "durationSec" REAL,
    "width" INTEGER,
    "height" INTEGER,
    "videoCodec" TEXT,
    "audioCodec" TEXT,
    "captionTheme" TEXT NOT NULL,
    "cropMode" TEXT NOT NULL,
    "normalizeAudio" BOOLEAN NOT NULL DEFAULT true,
    "qcStatus" TEXT,
    "qcReportJson" JSONB,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "renderDurationMs" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "RenderOutput_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RenderOutput_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "ClipCandidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RenderOutput_clipEditId_fkey" FOREIGN KEY ("clipEditId") REFERENCES "ClipEdit" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RenderOutput_processingJobId_fkey" FOREIGN KEY ("processingJobId") REFERENCES "ProcessingJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);`,

  `CREATE TABLE IF NOT EXISTS "AgentWorkflowRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "providerName" TEXT NOT NULL,
    "providerMode" TEXT NOT NULL,
    "editingInstructions" TEXT,
    "planJson" JSONB,
    "currentStage" TEXT NOT NULL DEFAULT 'Queued',
    "revisionCount" INTEGER NOT NULL DEFAULT 0,
    "maxRevisions" INTEGER NOT NULL DEFAULT 2,
    "errorMessage" TEXT,
    "startedAt" DATETIME,
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AgentWorkflowRun_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);`,

  `CREATE TABLE IF NOT EXISTS "AgentTask" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "agentRole" TEXT NOT NULL,
    "taskType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'IDLE',
    "dependsOnTaskIds" JSONB NOT NULL DEFAULT [],
    "processingJobId" TEXT,
    "providerName" TEXT,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "summary" TEXT,
    "latestActivity" TEXT,
    "inputJson" JSONB,
    "outputJson" JSONB,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 2,
    "startedAt" DATETIME,
    "completedAt" DATETIME,
    "durationMs" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AgentTask_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AgentTask_workflowRunId_fkey" FOREIGN KEY ("workflowRunId") REFERENCES "AgentWorkflowRun" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);`,

  `CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email");`,
  `CREATE INDEX IF NOT EXISTS "User_email_idx" ON "User"("email");`,
  `CREATE INDEX IF NOT EXISTS "Project_userId_createdAt_idx" ON "Project"("userId", "createdAt" DESC);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "SourceVideo_projectId_key" ON "SourceVideo"("projectId");`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ProcessingJob_idempotencyKey_key" ON "ProcessingJob"("idempotencyKey");`,
  `CREATE INDEX IF NOT EXISTS "ProcessingJob_projectId_createdAt_idx" ON "ProcessingJob"("projectId", "createdAt" DESC);`,
  `CREATE INDEX IF NOT EXISTS "ProcessingJob_status_type_idx" ON "ProcessingJob"("status", "type");`,
  `CREATE INDEX IF NOT EXISTS "TranscriptSegment_projectId_startSec_idx" ON "TranscriptSegment"("projectId", "startSec");`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "TranscriptSegment_projectId_segmentIndex_key" ON "TranscriptSegment"("projectId", "segmentIndex");`,
  `CREATE INDEX IF NOT EXISTS "ClipCandidate_projectId_score_idx" ON "ClipCandidate"("projectId", "score" DESC);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ClipEdit_candidateId_key" ON "ClipEdit"("candidateId");`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "RenderOutput_processingJobId_key" ON "RenderOutput"("processingJobId");`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "RenderOutput_idempotencyKey_key" ON "RenderOutput"("idempotencyKey");`,
  `CREATE INDEX IF NOT EXISTS "RenderOutput_projectId_createdAt_idx" ON "RenderOutput"("projectId", "createdAt" DESC);`,
  `CREATE INDEX IF NOT EXISTS "RenderOutput_candidateId_createdAt_idx" ON "RenderOutput"("candidateId", "createdAt" DESC);`,
  `CREATE INDEX IF NOT EXISTS "AgentWorkflowRun_projectId_createdAt_idx" ON "AgentWorkflowRun"("projectId", "createdAt" DESC);`,
  `CREATE INDEX IF NOT EXISTS "AgentTask_projectId_createdAt_idx" ON "AgentTask"("projectId", "createdAt" DESC);`,
  `CREATE INDEX IF NOT EXISTS "AgentTask_workflowRunId_createdAt_idx" ON "AgentTask"("workflowRunId", "createdAt" ASC);`,
];

export const SQLITE_COLUMN_MIGRATIONS: readonly SqliteColumnMigration[] = [
  {
    table: "Project",
    column: "transcriptionLanguage",
    alterSql: `ALTER TABLE "Project" ADD COLUMN "transcriptionLanguage" TEXT;`,
  },
  {
    table: "ProcessingJob",
    column: "workerId",
    alterSql: `ALTER TABLE "ProcessingJob" ADD COLUMN "workerId" TEXT;`,
  },
  {
    table: "ProcessingJob",
    column: "heartbeatAt",
    alterSql: `ALTER TABLE "ProcessingJob" ADD COLUMN "heartbeatAt" DATETIME;`,
  },
  {
    table: "ProcessingJob",
    column: "nextRunAt",
    alterSql: `ALTER TABLE "ProcessingJob" ADD COLUMN "nextRunAt" DATETIME;`,
  },
];

export const SQLITE_POST_MIGRATION_STATEMENTS: readonly string[] = [
  `CREATE INDEX IF NOT EXISTS "ProcessingJob_status_type_nextRunAt_createdAt_idx" ON "ProcessingJob"("status", "type", "nextRunAt", "createdAt" ASC);`,
];

export async function ensureSchemaColumns(client: {
  $queryRawUnsafe<T = unknown>(query: string): Promise<T>;
  $executeRawUnsafe(query: string): Promise<number>;
}): Promise<void> {
  const columnsByTable = new Map<string, Set<string>>();

  for (const migration of SQLITE_COLUMN_MIGRATIONS) {
    let existing = columnsByTable.get(migration.table);
    if (!existing) {
      const rows = await client.$queryRawUnsafe<Array<{ name: string }>>(
        `PRAGMA table_info("${migration.table}");`
      );
      existing = new Set(rows.map((r) => r.name));
      columnsByTable.set(migration.table, existing);
    }

    if (!existing.has(migration.column)) {
      await client.$executeRawUnsafe(migration.alterSql);
      existing.add(migration.column);
    }
  }
}
