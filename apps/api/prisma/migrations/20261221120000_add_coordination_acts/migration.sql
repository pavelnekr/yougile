CREATE TABLE "CoordinationAct" (
    "id" TEXT NOT NULL,
    "summaryCiphertext" TEXT NOT NULL,
    "workbookCiphertext" TEXT NOT NULL,
    "actSentAt" TIMESTAMP(3),
    "letterSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CoordinationAct_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CoordinationAct_createdAt_id_idx" ON "CoordinationAct"("createdAt", "id");
