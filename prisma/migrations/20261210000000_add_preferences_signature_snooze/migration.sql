-- AlterTable
ALTER TABLE "User" ADD COLUMN "preferences" TEXT;

-- AlterTable
ALTER TABLE "MailAccount" ADD COLUMN "signature" TEXT;

-- AlterTable
ALTER TABLE "Message" ADD COLUMN "snoozedUntil" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Message_snoozedUntil_idx" ON "Message"("snoozedUntil");
