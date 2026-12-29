import type { Prisma, PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { z } from "zod";
import { decryptYougileToken, decryptPortalColumnId, encryptPortalColumnId, YougileTokenEncryptionKeyError } from "../../integrations/yougile/token-crypto.js";
import { YougileApiError, YougileClient } from "../../integrations/yougile/client.js";
import { getYougileActivity, isYougileBusy } from "../../lib/yougile-activity.js";
import { recordLog } from "../logs/service.js";
import { getPlanColumn, loadAvrColumns } from "../portal-config/service.js";
import { fetchSiteLists, type AvrSitesList, type PlannedSite } from "./service.js";

const planSnapshotKey = "sites:plan-snapshot";
const avrSnapshotKey = "sites:avr-snapshot";
export const siteSnapshotAdminKey = "sites:snapshot-admin-id";
const refreshIntervalMs = 2 * 60_000;
const refreshFailureCooldownMs = 60_000;

const siteSchema = z.object({
  taskId: z.string(),
  siteNumber: z.string(),
  title: z.string(),
  assignedCount: z.number(),
  completed: z.boolean(),
  updatedAt: z.string().nullable()
});
const planSnapshotSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  columnSignature: z.string(),
  sourceAdminId: z.string(),
  items: z.array(siteSchema)
});
const avrDataSchema = z.object({
  columns: z.array(z.object({ id: z.string(), name: z.string(), sites: z.array(siteSchema) })),
  items: z.array(siteSchema),
  total: z.number(),
  engineerAssignments: z.array(z.object({
    userId: z.string(),
    name: z.string(),
    siteCount: z.number(),
    sites: z.array(z.object({ siteNumber: z.string(), title: z.string(), source: z.string(), columnName: z.string().nullable() })).default([])
  })).default([])
});
const avrSnapshotSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  columnsSignature: z.string(),
  sourceAdminId: z.string(),
  data: avrDataSchema
});

type StoredPlanSnapshot = z.infer<typeof planSnapshotSchema>;
type StoredAvrSnapshot = z.infer<typeof avrSnapshotSchema>;

let refreshPromise: Promise<void> | null = null;
let lastRefreshFailedAt = 0;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let stopRequested = false;
let lastBusyLogAt = -Infinity;
const refreshLogAction = "YOUGILE_SITE_SNAPSHOT_REFRESH";

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function planColumnSignature(columnId = getPlanColumn().id): string {
  return hash(columnId);
}

function avrColumnsSignature(columns: { id: string; name: string }[]): string {
  return hash(columns.map(({ id, name }) => [id, name]));
}

function decodeAvrSnapshot(snapshot: StoredAvrSnapshot): StoredAvrSnapshot {
  return {
    ...snapshot,
    data: {
      ...snapshot.data,
      columns: snapshot.data.columns.map((column) => ({
        ...column,
        id: column.id.startsWith("v1:") ? decryptPortalColumnId(column.id, "avr") : column.id
      }))
    }
  };
}

function encodeAvrSnapshot(snapshot: StoredAvrSnapshot): StoredAvrSnapshot {
  return {
    ...snapshot,
    data: {
      ...snapshot.data,
      columns: snapshot.data.columns.map((column) => ({
        ...column,
        id: encryptPortalColumnId(column.id, "avr")
      }))
    }
  };
}

async function findSnapshotAdmin(prisma: PrismaClient) {
  const [ownerSetting, legacyOwnerSetting] = await Promise.all([
    prisma.appSetting.findUnique({ where: { key: siteSnapshotAdminKey } }),
    prisma.appSetting.findUnique({ where: { key: "sites:avr-snapshot-admin-id" } })
  ]);
  const ownerId = typeof ownerSetting?.value === "string"
    ? ownerSetting.value
    : typeof legacyOwnerSetting?.value === "string" ? legacyOwnerSetting.value : null;
  const where = {
    role: "ADMIN" as const,
    active: true,
    yougileTokenEncrypted: { not: null }
  };

  if (ownerId) {
    const owner = await prisma.portalUser.findFirst({
      where: { ...where, id: ownerId },
      select: { id: true, login: true, yougileTokenEncrypted: true }
    });
    if (owner?.yougileTokenEncrypted) return owner;
  }

  return prisma.portalUser.findFirst({
    where,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, login: true, yougileTokenEncrypted: true }
  });
}

async function performRefresh(
  prisma: PrismaClient,
  diagnostics: { stage: string; sourceAdminLogin?: string; avrColumnCount?: number },
  startedAt: number
): Promise<void> {
  const [columns, admin] = await Promise.all([loadAvrColumns(prisma), findSnapshotAdmin(prisma)]);
  diagnostics.avrColumnCount = columns.length;
  diagnostics.stage = "проверка активных операций YouGile";
  const activity = await getYougileActivity(prisma);
  if (activity) {
    if (Date.now() - lastBusyLogAt >= refreshIntervalMs) {
      lastBusyLogAt = Date.now();
      const operation = activity.operation;
      void recordLog(prisma, {
        action: refreshLogAction,
        message: operation
          ? `Обновление статистики YouGile отложено. Операция ${operation.type} в статусе ${operation.status}.`
          : "Обновление статистики YouGile отложено до завершения проверки работ.",
        entityId: operation?.id,
        request: operation ? {
          ...operation,
          createdAt: operation.createdAt.toISOString(),
          startedAt: operation.startedAt?.toISOString()
        } : activity
      });
    }
    return;
  }
  lastBusyLogAt = -Infinity;

  if (!admin?.yougileTokenEncrypted) {
    diagnostics.stage = "нет активного администратора с настроенным токеном YouGile";
    throw new Error("Нет активного администратора с настроенным токеном YouGile для снимков площадок.");
  }

  diagnostics.sourceAdminLogin = admin.login;
  diagnostics.stage = "расшифровка токена администратора";
  let rateLimitLogged = false;
  const client = new YougileClient(decryptYougileToken(admin.yougileTokenEncrypted, admin.id), {
    retryOnRateLimit: true,
    onRateLimitRetry: (retry) => {
      if (rateLimitLogged) return;
      rateLimitLogged = true;
      void recordLog(prisma, {
        level: "WARN",
        action: refreshLogAction,
        message: `YouGile ограничил частоту запросов. Повтор через ${retry.delayMs / 1000} с, до ${retry.maxAttempts} попыток на запрос.`,
        status: 429,
        durationMs: Date.now() - startedAt,
        request: { ...diagnostics, ...retry }
      });
    }
  });
  const planColumnId = getPlanColumn().id;
  diagnostics.stage = "загрузка площадок и назначений из YouGile";
  const { plannedSites, avrData } = await fetchSiteLists(client, planColumnId, columns);
  diagnostics.stage = "подготовка снимков к сохранению";
  const updatedAt = new Date().toISOString();
  const plan: StoredPlanSnapshot = {
    version: 1,
    updatedAt,
    columnSignature: planColumnSignature(planColumnId),
    sourceAdminId: admin.id,
    items: plannedSites
  };
  const avr = encodeAvrSnapshot({
    version: 1,
    updatedAt,
    columnsSignature: avrColumnsSignature(columns),
    sourceAdminId: admin.id,
    data: avrData
  });
  const planValue = plan as unknown as Prisma.InputJsonValue;
  const avrValue = avr as unknown as Prisma.InputJsonValue;

  diagnostics.stage = "сохранение снимков в PostgreSQL";
  await prisma.$transaction([
    prisma.appSetting.upsert({
      where: { key: planSnapshotKey },
      create: { key: planSnapshotKey, value: planValue },
      update: { value: planValue }
    }),
    prisma.appSetting.upsert({
      where: { key: avrSnapshotKey },
      create: { key: avrSnapshotKey, value: avrValue },
      update: { value: avrValue }
    })
  ]);
  void recordLog(prisma, {
    action: refreshLogAction,
    message: `Статистика YouGile обновлена. Площадок в плане: ${plannedSites.length}, в АВР: ${avrData.total}, инженеров с назначениями: ${avrData.engineerAssignments.length}.`,
    durationMs: Date.now() - startedAt,
    request: { updatedAt, sourceAdminLogin: admin.login, avrColumnCount: columns.length }
  });
}

export function refreshSiteSnapshots(prisma: PrismaClient): Promise<void> {
  if (refreshPromise) return refreshPromise;
  const startedAt = Date.now();
  const diagnostics = { stage: "чтение настроек столбцов и выбор администратора" };
  const slowRefreshTimer = setTimeout(() => {
    void recordLog(prisma, {
      level: "WARN",
      action: refreshLogAction,
      message: `Статистика YouGile обновляется дольше двух минут. Текущий этап: ${diagnostics.stage}.`,
      durationMs: Date.now() - startedAt,
      request: { ...diagnostics }
    });
  }, refreshIntervalMs);
  slowRefreshTimer.unref();
  refreshPromise = performRefresh(prisma, diagnostics, startedAt)
    .then(() => { lastRefreshFailedAt = 0; }, (error: unknown) => {
      lastRefreshFailedAt = Date.now();
      const status = error instanceof YougileApiError ? error.statusCode : undefined;
      const reason = status === 429 ? "YouGile продолжает ограничивать запросы после повторных попыток"
        : status === 401 ? "YouGile отклонил токен администратора"
        : status === 403 ? "YouGile отказал в доступе"
        : status ? `YouGile ответил HTTP ${status}`
        : error instanceof YougileTokenEncryptionKeyError ? "на сервере не настроен ключ шифрования"
        : error instanceof Error && error.name === "TimeoutError" ? "истекло время ожидания ответа"
        : null;
      void recordLog(prisma, {
        level: "ERROR",
        action: refreshLogAction,
        message: `Статистика YouGile не обновилась. Этап: ${diagnostics.stage}.${reason ? ` Причина: ${reason}.` : ""}`,
        status,
        durationMs: lastRefreshFailedAt - startedAt,
        request: { ...diagnostics, errorType: error instanceof Error ? error.name : undefined }
      });
      throw error;
    })
    .finally(() => {
      clearTimeout(slowRefreshTimer);
      refreshPromise = null;
    });
  return refreshPromise;
}

async function readPlanSnapshot(prisma: PrismaClient): Promise<StoredPlanSnapshot | null> {
  const setting = await prisma.appSetting.findUnique({ where: { key: planSnapshotKey } });
  const parsed = planSnapshotSchema.safeParse(setting?.value);
  return parsed.success ? parsed.data : null;
}

async function readAvrSnapshot(prisma: PrismaClient): Promise<StoredAvrSnapshot | null> {
  const setting = await prisma.appSetting.findUnique({ where: { key: avrSnapshotKey } });
  const parsed = avrSnapshotSchema.safeParse(setting?.value);
  return parsed.success ? decodeAvrSnapshot(parsed.data) : null;
}

function refreshIsAllowed(): boolean {
  return Date.now() - lastRefreshFailedAt >= refreshFailureCooldownMs;
}

export function indexPlanTasksBySite(sites: PlannedSite[]) {
  const index = new Map<string, PlannedSite>();
  for (const site of sites) {
    if (!index.has(site.siteNumber)) index.set(site.siteNumber, site);
  }
  return index;
}

export async function getPlanSitesSnapshot(
  prisma: PrismaClient,
  options: { requireCurrentConfig?: boolean } = {}
): Promise<{ items: PlannedSite[]; updatedAt: string; refreshing: boolean }> {
  let snapshot = await readPlanSnapshot(prisma);
  if (!snapshot && await isYougileBusy(prisma)) {
    return { items: [], updatedAt: new Date().toISOString(), refreshing: true };
  }
  const current = snapshot?.columnSignature === planColumnSignature();
  const expired = !snapshot || Date.now() - Date.parse(snapshot.updatedAt) >= refreshIntervalMs;
  if (!current || expired) {
    if (!refreshPromise && refreshIsAllowed()) void refreshSiteSnapshots(prisma).catch(() => undefined);
    if (!snapshot) {
      if (!refreshPromise && !refreshIsAllowed()) throw new Error("Общий снимок плана пока недоступен.");
      await refreshSiteSnapshots(prisma);
      snapshot = await readPlanSnapshot(prisma);
    }
  }
  if (options.requireCurrentConfig && snapshot?.columnSignature !== planColumnSignature()) {
    if (refreshPromise) await refreshSiteSnapshots(prisma);
    snapshot = await readPlanSnapshot(prisma);
    if (snapshot?.columnSignature !== planColumnSignature()) {
      throw new Error("Снимок плана обновляется после изменения конфигурации. Повторите запрос позже.");
    }
  }
  if (!snapshot) throw new Error("Общий снимок плана ещё не сформирован.");
  return { items: snapshot.items, updatedAt: snapshot.updatedAt, refreshing: Boolean(refreshPromise) };
}

export async function getAvrSitesSnapshot(
  prisma: PrismaClient,
  columns: { id: string; name: string }[],
  options: { requireCurrentConfig?: boolean } = {}
): Promise<{ data: AvrSitesList; updatedAt: string | null; refreshing: boolean }> {
  let snapshot = await readAvrSnapshot(prisma);
  if (!snapshot && await isYougileBusy(prisma)) {
    return {
      data: { columns: columns.map((column) => ({ ...column, sites: [] })), items: [], total: 0, engineerAssignments: [] },
      updatedAt: null,
      refreshing: true
    };
  }
  const current = snapshot?.columnsSignature === avrColumnsSignature(columns);
  const expired = !snapshot || Date.now() - Date.parse(snapshot.updatedAt) >= refreshIntervalMs;
  if (!current || expired) {
    if (!refreshPromise && refreshIsAllowed()) void refreshSiteSnapshots(prisma).catch(() => undefined);
    if (!snapshot) {
      if (!refreshPromise && !refreshIsAllowed()) throw new Error("Общий снимок АВР пока недоступен.");
      await refreshSiteSnapshots(prisma);
      snapshot = await readAvrSnapshot(prisma);
    }
  }
  if (options.requireCurrentConfig && snapshot?.columnsSignature !== avrColumnsSignature(columns)) {
    if (refreshPromise) await refreshSiteSnapshots(prisma);
    snapshot = await readAvrSnapshot(prisma);
    if (snapshot?.columnsSignature !== avrColumnsSignature(columns)) {
      throw new Error("Снимок АВР обновляется после изменения конфигурации. Повторите запрос позже.");
    }
  }
  if (!snapshot) throw new Error("Общий снимок АВР ещё не сформирован.");
  return { data: snapshot.data, updatedAt: snapshot.updatedAt, refreshing: Boolean(refreshPromise) };
}

export function startSiteSnapshotRefresh(prisma: PrismaClient, onError: (error: unknown) => void): () => void {
  stopRequested = false;
  const refresh = async () => {
    try {
      await refreshSiteSnapshots(prisma);
    } catch (error) {
      onError(error);
    } finally {
      if (!stopRequested) refreshTimer = setTimeout(refresh, refreshIntervalMs);
    }
  };
  void refresh();
  return () => {
    stopRequested = true;
    if (refreshTimer) clearTimeout(refreshTimer);
  };
}
