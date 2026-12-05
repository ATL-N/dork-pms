-- CreateEnum
CREATE TYPE "MortalityStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "MortalityRecord" ADD COLUMN     "flags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "latitude" DOUBLE PRECISION,
ADD COLUMN     "longitude" DOUBLE PRECISION,
ADD COLUMN     "reviewNote" TEXT,
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedById" TEXT,
ADD COLUMN     "status" "MortalityStatus" NOT NULL DEFAULT 'APPROVED';

-- CreateTable
CREATE TABLE "MortalityPhoto" (
    "id" TEXT NOT NULL,
    "mortalityRecordId" TEXT NOT NULL,
    "farmId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "dHash" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "duplicateOfId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MortalityPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Headcount" (
    "id" TEXT NOT NULL,
    "flockId" TEXT NOT NULL,
    "countedById" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "countedBirds" INTEGER NOT NULL,
    "expectedBirds" INTEGER NOT NULL,
    "difference" INTEGER NOT NULL,
    "applied" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Headcount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MortalityPhoto_farmId_idx" ON "MortalityPhoto"("farmId");

-- CreateIndex
CREATE INDEX "MortalityPhoto_sha256_idx" ON "MortalityPhoto"("sha256");

-- CreateIndex
CREATE INDEX "Headcount_flockId_date_idx" ON "Headcount"("flockId", "date");

-- CreateIndex
CREATE INDEX "MortalityRecord_flockId_date_idx" ON "MortalityRecord"("flockId", "date");

-- CreateIndex
CREATE INDEX "MortalityRecord_status_idx" ON "MortalityRecord"("status");

-- AddForeignKey
ALTER TABLE "MortalityRecord" ADD CONSTRAINT "MortalityRecord_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MortalityPhoto" ADD CONSTRAINT "MortalityPhoto_mortalityRecordId_fkey" FOREIGN KEY ("mortalityRecordId") REFERENCES "MortalityRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Headcount" ADD CONSTRAINT "Headcount_flockId_fkey" FOREIGN KEY ("flockId") REFERENCES "Flock"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Headcount" ADD CONSTRAINT "Headcount_countedById_fkey" FOREIGN KEY ("countedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
