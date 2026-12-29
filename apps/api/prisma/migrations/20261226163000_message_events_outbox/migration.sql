-- AlterTable
ALTER TABLE "Conversation"
  ADD COLUMN "nextEventSeq" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "minRetainedEventSeq" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "MessageEnvelope"
  ADD COLUMN "requestFingerprint" TEXT,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "deletedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "MessageEvent" (
  "id" TEXT NOT NULL,
  "conversationId" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "clientMsgId" TEXT NOT NULL,
  "eventSeq" INTEGER NOT NULL,
  "eventType" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "senderUserId" TEXT NOT NULL,
  "senderDeviceId" TEXT NOT NULL,
  "cipherVersion" TEXT NOT NULL,
  "ciphertextB64" TEXT NOT NULL,
  "nonceB64" TEXT NOT NULL,
  "authTagB64" TEXT NOT NULL,
  "keyId" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "MessageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxEvent" (
  "id" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "conversationId" TEXT NOT NULL,
  "eventSeq" INTEGER NOT NULL,
  "eventType" TEXT NOT NULL,
  "payloadJson" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "publishedAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MessageEvent_conversationId_eventSeq_key" ON "MessageEvent"("conversationId", "eventSeq");

-- CreateIndex
CREATE INDEX "MessageEvent_conversationId_eventSeq_idx" ON "MessageEvent"("conversationId", "eventSeq");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxEvent_eventId_key" ON "OutboxEvent"("eventId");

-- CreateIndex
CREATE INDEX "OutboxEvent_status_nextAttemptAt_idx" ON "OutboxEvent"("status", "nextAttemptAt");

-- AddForeignKey
ALTER TABLE "MessageEvent" ADD CONSTRAINT "MessageEvent_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageEvent" ADD CONSTRAINT "MessageEvent_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "MessageEnvelope"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboxEvent" ADD CONSTRAINT "OutboxEvent_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
