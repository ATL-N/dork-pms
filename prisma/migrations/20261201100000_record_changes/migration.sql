-- CreateTable
CREATE TABLE "RecordChange" (
    "id" TEXT NOT NULL,
    "farmId" TEXT NOT NULL,
    "flockId" TEXT,
    "recordType" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "changedById" TEXT NOT NULL,
    "recordDate" TIMESTAMP(3),
    "enteredAt" TIMESTAMP(3),
    "before" JSONB,
    "after" JSONB,
    "flags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecordChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RecordChange_farmId_createdAt_idx" ON "RecordChange"("farmId", "createdAt");

-- CreateIndex
CREATE INDEX "RecordChange_recordId_idx" ON "RecordChange"("recordId");

-- AddForeignKey
ALTER TABLE "RecordChange" ADD CONSTRAINT "RecordChange_farmId_fkey" FOREIGN KEY ("farmId") REFERENCES "Farm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecordChange" ADD CONSTRAINT "RecordChange_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

