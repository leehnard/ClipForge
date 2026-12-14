-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'CREATOR',
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Project" (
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
);

-- CreateTable
CREATE TABLE "SourceVideo" (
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
);

-- CreateTable
CREATE TABLE "ProcessingJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "clipCandidateId" TEXT,
    "renderOutputId" TEXT,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "bullJobId" TEXT,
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
);

-- CreateTable
CREATE TABLE "TranscriptSegment" (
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
);

-- CreateTable
CREATE TABLE "ClipCandidate" (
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
);

-- CreateTable
CREATE TABLE "ClipEdit" (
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
);

-- CreateTable
CREATE TABLE "RenderOutput" (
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
);

-- CreateTable
CREATE TABLE "AgentWorkflowRun" (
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
);

-- CreateTable
CREATE TABLE "AgentTask" (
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
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_email_idx" ON "User"("email");

-- CreateIndex
CREATE INDEX "Project_userId_createdAt_idx" ON "Project"("userId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "SourceVideo_projectId_key" ON "SourceVideo"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcessingJob_idempotencyKey_key" ON "ProcessingJob"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ProcessingJob_projectId_createdAt_idx" ON "ProcessingJob"("projectId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "ProcessingJob_status_type_idx" ON "ProcessingJob"("status", "type");

-- CreateIndex
CREATE INDEX "TranscriptSegment_projectId_startSec_idx" ON "TranscriptSegment"("projectId", "startSec");

-- CreateIndex
CREATE UNIQUE INDEX "TranscriptSegment_projectId_segmentIndex_key" ON "TranscriptSegment"("projectId", "segmentIndex");

-- CreateIndex
CREATE INDEX "ClipCandidate_projectId_score_idx" ON "ClipCandidate"("projectId", "score" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "ClipEdit_candidateId_key" ON "ClipEdit"("candidateId");

-- CreateIndex
CREATE UNIQUE INDEX "RenderOutput_processingJobId_key" ON "RenderOutput"("processingJobId");

-- CreateIndex
CREATE UNIQUE INDEX "RenderOutput_idempotencyKey_key" ON "RenderOutput"("idempotencyKey");

-- CreateIndex
CREATE INDEX "RenderOutput_projectId_createdAt_idx" ON "RenderOutput"("projectId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "RenderOutput_candidateId_createdAt_idx" ON "RenderOutput"("candidateId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AgentWorkflowRun_projectId_createdAt_idx" ON "AgentWorkflowRun"("projectId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AgentTask_projectId_createdAt_idx" ON "AgentTask"("projectId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AgentTask_workflowRunId_createdAt_idx" ON "AgentTask"("workflowRunId", "createdAt" ASC);
