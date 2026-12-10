import { ImportRowStatus, type ImportBatch, type ImportRow, type PrismaClient } from "@prisma/client";
import type { YougileClient } from "../../integrations/yougile/client.js";
import { normalizeEngineerName } from "../../lib/engineer-name.js";
import { getPlanSitesSnapshot, indexPlanTasksBySite } from "../sites/snapshot.js";
import { getAssignmentUsers } from "../users/service.js";
import type { ParsedPlan } from "./xlsx.js";

export const maxStoredImports = 10;
const importRetentionLockId = 847201563;

export function hasUncheckedImportSites(metadata: ImportBatch["metadata"]) {
  return Boolean(metadata && typeof metadata === "object" && "sitesUnchecked" in metadata && metadata.sitesUnchecked === true);
}

export async function savePlanImport(
  prisma: PrismaClient, yougile: YougileClient, plan: ParsedPlan,
  fileName: string, checksum: string, createdById: string | null,
  { skipSiteCheck = false }: { skipSiteCheck?: boolean } = {}
) {
  const taskBySiteId = skipSiteCheck ? null
    : indexPlanTasksBySite((await getPlanSitesSnapshot(prisma, { requireCurrentConfig: true })).items);
  const users = await getAssignmentUsers(yougile);

  const usersByName = new Map<string, (typeof users)[number][]>();
  for (const user of users) {
    const normalizedName = normalizeEngineerName(user.name);
    const matches = usersByName.get(normalizedName) ?? [];
    matches.push(user);
    usersByName.set(normalizedName, matches);
  }

  const rowCounts = new Map<string, number>();
  for (const row of plan.rows) {
    if (row.siteId) rowCounts.set(row.siteId, (rowCounts.get(row.siteId) ?? 0) + 1);
  }

  const rows = plan.rows.map((row) => {
    const duplicate = row.siteId ? (rowCounts.get(row.siteId) ?? 0) > 1 : false;
    const site = row.siteId ? taskBySiteId?.get(row.siteId) : undefined;
    const engineerMatches = row.engineerName
      ? usersByName.get(normalizeEngineerName(row.engineerName)) ?? []
      : [];
    const engineer = engineerMatches.length === 1 ? engineerMatches[0] : undefined;
    const status = !row.siteId || !row.engineerName
      ? ImportRowStatus.INVALID_ROW
      : duplicate
        ? ImportRowStatus.DUPLICATE_SITE
        : taskBySiteId && !site
          ? ImportRowStatus.SITE_NOT_FOUND
          : !engineer
            ? ImportRowStatus.ENGINEER_NOT_FOUND
            : ImportRowStatus.READY;
    return {
      ...row,
      engineerUserId: engineer?.id ?? null,
      yougileTaskId: site?.taskId ?? null,
      status,
      rawData: row.rawData
    };
  });

  const batch = await prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT pg_advisory_xact_lock(${importRetentionLockId})::text AS locked`;
    const createdBatch = await transaction.importBatch.create({
      data: {
        fileName: fileName.slice(0, 255),
        checksum,
        rowCount: rows.length,
        // Загрузивший: по нему считается статистика сотрудников в админке.
        createdById,
        metadata: {
          sheetName: plan.sheetName,
          importedAt: new Date().toISOString(),
          ...(skipSiteCheck ? { sitesUnchecked: true } : {})
        },
        rows: {
          create: rows.map((row) => ({
            rowNumber: row.rowNumber,
            siteId: row.siteId,
            address: row.address,
            engineerName: row.engineerName,
            engineerUserId: row.engineerUserId,
            yougileTaskId: row.yougileTaskId,
            status: row.status,
            rawData: row.rawData
          }))
        }
      }
    });
    const storedBatches = await transaction.importBatch.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, status: true }
    });
    const excessCount = Math.max(0, storedBatches.length - maxStoredImports);
    const expiredBatchIds = storedBatches
      .slice()
      .reverse()
      .slice(0, excessCount)
      .map((storedBatch) => storedBatch.id);
    if (expiredBatchIds.length > 0) {
      await transaction.importBatch.deleteMany({ where: { id: { in: expiredBatchIds } } });
    }
    return createdBatch;
  });
  return describePlanImport(batch, plan.sheetName, rows);
}

type PlanImportRow = Pick<ImportRow, "rowNumber" | "siteId" | "address" | "engineerName" | "engineerUserId" | "yougileTaskId" | "status">;

export function describePlanImport(batch: Pick<ImportBatch, "id" | "fileName" | "rowCount" | "metadata">, sheetName: string, rows: PlanImportRow[]) {
  return {
    importId: batch.id,
    fileName: batch.fileName,
    sheetName,
    rowCount: batch.rowCount,
    sitesUnchecked: hasUncheckedImportSites(batch.metadata),
    counts: {
      ready: rows.filter((row) => row.status === ImportRowStatus.READY).length,
      siteNotFound: rows.filter((row) => row.status === ImportRowStatus.SITE_NOT_FOUND).length,
      engineerNotFound: rows.filter((row) => Boolean(row.engineerName) && !row.engineerUserId).length,
      invalid: rows.filter((row) => row.status === ImportRowStatus.INVALID_ROW).length,
      duplicate: rows.filter((row) => row.status === ImportRowStatus.DUPLICATE_SITE).length
    },
    rows: rows.map((row) => ({
      rowNumber: row.rowNumber,
      siteId: row.siteId,
      address: row.address,
      engineerName: row.engineerName,
      engineerUserId: row.engineerUserId,
      yougileTaskId: row.yougileTaskId,
      status: row.status
    }))
  };
}
