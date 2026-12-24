ALTER TABLE "PortalSession" ADD COLUMN "rememberMe" BOOLEAN NOT NULL DEFAULT false;

UPDATE "PortalSession"
SET "rememberMe" = true,
    "expiresAt" = LEAST("expiresAt", "lastSeenAt" + INTERVAL '5 days')
WHERE "expiresAt" > "createdAt" + INTERVAL '1 day';
