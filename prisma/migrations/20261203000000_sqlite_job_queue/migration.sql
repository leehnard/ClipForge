-- AlterTable
ALTER TABLE "ProcessingJob" DROP COLUMN "bullJobId";
ALTER TABLE "ProcessingJob" ADD COLUMN "workerId" TEXT;
ALTER TABLE "ProcessingJob" ADD COLUMN "heartbeatAt" DATETIME;
ALTER TABLE "ProcessingJob" ADD COLUMN "nextRunAt" DATETIME;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ProcessingJob_status_type_nextRunAt_createdAt_idx"
  ON "ProcessingJob"("status", "type", "nextRunAt", "createdAt" ASC);
