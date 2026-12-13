CREATE TABLE "Ltp2VacationAllowance" (
    "employeeId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "days" INTEGER NOT NULL,

    CONSTRAINT "Ltp2VacationAllowance_pkey" PRIMARY KEY ("employeeId", "year"),
    CONSTRAINT "Ltp2VacationAllowance_year_check" CHECK ("year" BETWEEN 1900 AND 9999),
    CONSTRAINT "Ltp2VacationAllowance_days_check" CHECK ("days" BETWEEN 0 AND 366),
    CONSTRAINT "Ltp2VacationAllowance_employeeId_fkey"
        FOREIGN KEY ("employeeId") REFERENCES "PortalUser"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
