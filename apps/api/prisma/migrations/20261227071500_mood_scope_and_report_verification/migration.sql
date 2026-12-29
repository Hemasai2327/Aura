-- AlterTable
ALTER TABLE "EncryptedMoodEnvelope"
  ADD COLUMN "allowedRecipientIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "AbuseReport"
  ADD COLUMN "conversationId" TEXT,
  ADD COLUMN "verificationStatus" TEXT NOT NULL DEFAULT 'unverified_user_report',
  ADD COLUMN "expiresAt" TIMESTAMP(3);
