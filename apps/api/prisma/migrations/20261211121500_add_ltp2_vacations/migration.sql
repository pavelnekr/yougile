ALTER TABLE "PortalUser" ADD COLUMN "managerId" TEXT;

CREATE INDEX "PortalUser_managerId_idx" ON "PortalUser"("managerId");

ALTER TABLE "PortalUser"
    ADD CONSTRAINT "PortalUser_managerId_fkey"
    FOREIGN KEY ("managerId") REFERENCES "PortalUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "Ltp2Vacation" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Ltp2Vacation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Ltp2Vacation_date_order_check" CHECK ("startDate" <= "endDate"),
    CONSTRAINT "Ltp2Vacation_employeeId_fkey"
        FOREIGN KEY ("employeeId") REFERENCES "PortalUser"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "Ltp2Vacation_employeeId_startDate_endDate_key"
    ON "Ltp2Vacation"("employeeId", "startDate", "endDate");
