import { ImportRowStatus, OperationItemStatus, OperationStatus, OperationType, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { YougileApiError, YougileClient } from "../../integrations/yougile/client.js";
import type { OperationJob } from "../../jobs/queue.js";
import { delayBetweenYougileActions } from "../../lib/action-delay.js";
import { normalizeEngineerName } from "../../lib/engineer-name.js";
import { describeError } from "../../lib/error-details.js";
import { hasUncheckedImportSites } from "../imports/plan.js";
import { getPlanColumn } from "../portal-config/service.js";
import { getPlanSitesSnapshot, indexPlanTasksBySite } from "../sites/snapshot.js";
import { getAssignmentUsers } from "../users/service.js";
import { AssignmentValidationError, maxSitesPerOperation, readTask, tooManySitesError } from "./service.js";

export const importRemovalSchema = z.object({
  rowNumbers: z.array(z.number().int().positive()).min(1).max(maxSitesPerOperation, tooManySitesError("строк XLSX"))
    .refine((rows) => new Set(rows).size === rows.length, "В плане выбраны повторяющиеся строки.")
});

export type ImportRemovalInput = z.infer<typeof importRemovalSchema>;

function isRequestTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "TimeoutError" ||
    error.name === "AbortError" && /timeout|timed out|aborted/i.test(error.message) ||
    /operation was aborted due to timeout|request timed out/i.test(error.message);
}

function isActivePlanSite(task: Awaited<ReturnType<typeof readTask>>, siteId: string): boolean {
  return task.columnId === getPlanColumn().id && !task.archived && !task.deleted &&
    task.title.match(/^(\d+)/)?.[1] === siteId;
}

async function readRemovalTask(client: YougileClient, taskId: string) {
  try {
    return await readTask(client, taskId);
  } catch (error) {
    if (error instanceof YougileApiError && error.statusCode === 404) return null;
    throw error;
  }
}

export async function prepareImportRemoval(
  client: YougileClient,
  prisma: PrismaClient,
  importId: string,
  rowNumbers: number[],
  options: { preview?: boolean } = {}
) {
  const batch = await prisma.importBatch.findUnique({
    where: { id: importId },
    include: {
      rows: {
        where: { rowNumber: { in: rowNumbers } },
        orderBy: { rowNumber: "asc" }
      }
    }
  });
  if (!batch) throw new AssignmentValidationError("Загрузка XLSX не найдена. Выберите файл из аудита или загрузите его ещё раз.");
  if (batch.rows.length !== rowNumbers.length) {
    throw new AssignmentValidationError("Часть строк не относится к выбранному файлу XLSX.");
  }

  const employees = await getAssignmentUsers(client);
  const usersById = new Map(employees.map((user) => [user.id, user]));
  const taskBySite = hasUncheckedImportSites(batch.metadata)
    ? indexPlanTasksBySite((await getPlanSitesSnapshot(prisma, { requireCurrentConfig: true })).items)
    : null;
  const siteIds = new Set<string>();
  const items = [];
  const excludedRows = [];

  for (const row of batch.rows) {
    if (
      row.status !== ImportRowStatus.READY ||
      !row.siteId ||
      !row.engineerName ||
      !row.engineerUserId ||
      (!row.yougileTaskId && !taskBySite)
    ) {
      throw new AssignmentValidationError(`Строка ${row.rowNumber}: площадка или инженер не сопоставлены с YouGile.`);
    }
    if (siteIds.has(row.siteId)) {
      throw new AssignmentValidationError(`Площадка ${row.siteId} указана в XLSX более одного раза.`);
    }
    siteIds.add(row.siteId);

    const user = usersById.get(row.engineerUserId);
    if (!user || normalizeEngineerName(user.name) !== normalizeEngineerName(row.engineerName)) {
      throw new AssignmentValidationError(`Инженер из строки ${row.rowNumber} больше не найден в YouGile. Загрузите XLSX ещё раз.`);
    }

    const taskId = taskBySite ? taskBySite.get(row.siteId)?.taskId : row.yougileTaskId;
    const task = taskId ? await readRemovalTask(client, taskId) : null;
    if (!taskId || !task || !isActivePlanSite(task, row.siteId)) {
      const reason = !taskId ? "Площадка не найдена в активном плане YouGile."
        : task ? "Задача вышла из активного плана YouGile или её номер изменился."
          : "YouGile не вернул задачу по сохранённому ID.";
      if (options.preview) {
        excludedRows.push({
          importId: batch.id, fileName: batch.fileName, rowNumber: row.rowNumber, siteId: row.siteId,
          reason
        });
        continue;
      }
      throw new AssignmentValidationError(`«${batch.fileName}», строка ${row.rowNumber}, площадка ${row.siteId}: ${reason} Повторите предпросмотр.`);
    }

    const assignedUserIds = task.assigned ?? [];
    items.push({
      rowNumber: row.rowNumber,
      importRowId: row.id,
      siteId: row.siteId,
      address: row.address,
      taskId,
      title: task.title,
      engineerName: user.name,
      userId: user.id,
      assignedUserIds,
      willRemove: assignedUserIds.includes(user.id),
      assignedEngineerNames: assignedUserIds.map((id) =>
        employees.find((employee) => employee.id === id)?.name ?? "Сотрудник не найден"
      ),
      remainingEngineerNames: assignedUserIds
        .filter((id) => id !== user.id)
        .map((id) => employees.find((employee) => employee.id === id)?.name ?? "Сотрудник не найден")
    });
  }

  return { batchId: batch.id, fileName: batch.fileName, items, excludedRows };
}

export async function processRemovalOperation(
  prisma: PrismaClient,
  client: YougileClient,
  { operationId }: OperationJob
) {
  const operation = await prisma.operation.findUnique({
    where: { id: operationId },
    include: { items: { orderBy: { sortOrder: "asc" } } }
  });
  if (!operation || operation.type !== OperationType.REMOVE) {
    throw new Error(`Removal operation ${operationId} was not found`);
  }
  if (operation.status === OperationStatus.SUCCEEDED || operation.status === OperationStatus.PARTIAL) return;

  const started = await prisma.operation.updateMany({
    where: { id: operationId, status: OperationStatus.QUEUED },
    data: { status: OperationStatus.RUNNING, startedAt: new Date() }
  });
  if (!started.count) return;

  for (const item of operation.items) {
    const currentOperation = await prisma.operation.findUnique({ where: { id: operationId }, select: { status: true } });
    if (currentOperation?.status === OperationStatus.CANCELLED) break;
    if (item.status === OperationItemStatus.SUCCEEDED || item.status === OperationItemStatus.SKIPPED) continue;

      const taskIdValue = item.beforeData && typeof item.beforeData === "object" &&
        !Array.isArray(item.beforeData) && "taskId" in item.beforeData
        ? item.beforeData.taskId
        : null;
      const engineerName = item.beforeData && typeof item.beforeData === "object" &&
        !Array.isArray(item.beforeData) && "engineerName" in item.beforeData &&
        typeof item.beforeData.engineerName === "string"
        ? item.beforeData.engineerName
        : "";
      const userId = item.requestedUserId;
      let status: OperationItemStatus = OperationItemStatus.FAILED;
      let beforeData: object | undefined;
      let afterData: object | undefined;
      let errorMessage: string | undefined;

      try {
        if (typeof taskIdValue !== "string" || !userId) {
          throw new Error("В операции отсутствуют данные задачи или инженера.");
        }

        const task = await readTask(client, taskIdValue);
        if (!isActivePlanSite(task, item.siteId)) {
          throw new Error("Задача вышла из активного плана YouGile или её номер изменился.");
        }

        const assigned = task.assigned ?? [];
        beforeData = { taskId: task.id, title: task.title, assignedUserIds: assigned, engineerName, removedUserId: userId };
        const nextAssigned = assigned.filter((assignedUserId) => assignedUserId !== userId);
        if (nextAssigned.length === assigned.length) {
          status = OperationItemStatus.SKIPPED;
          afterData = { taskId: task.id, title: task.title, assignedUserIds: assigned, removed: false };
        } else {
          // При снятии инженера вместе с ним передаём completed: false — статус
          // работ «не выполнена», как это было в n8n (узел «Снять инженера»).
          try {
            await client.request(`tasks/${encodeURIComponent(task.id)}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ assigned: nextAssigned, completed: false })
            });
            status = OperationItemStatus.SUCCEEDED;
            afterData = { taskId: task.id, title: task.title, assignedUserIds: nextAssigned, completed: false, removed: true };
          } catch (error) {
            // YouGile could apply the PUT while its response times out. Read the
            // task again before reporting failure so a completed removal is not
            // shown as failed (and later repeated unnecessarily).
            if (!isRequestTimeout(error)) throw error;
            const currentTask = await readTask(client, task.id);
            const currentAssigned = currentTask.assigned ?? [];
            if (currentAssigned.includes(userId)) throw error;
            status = OperationItemStatus.SUCCEEDED;
            afterData = {
              taskId: currentTask.id,
              title: currentTask.title,
              assignedUserIds: currentAssigned,
              completed: currentTask.completed ?? false,
              removed: true,
              responseTimedOut: true
            };
          }
          // Пауза 4 секунды перед снятием инженера со следующей площадки —
          // записи идут строго по очереди, как и в остальных операциях.
          await delayBetweenYougileActions();
        }
      } catch (error) {
        status = OperationItemStatus.FAILED;
        errorMessage = error instanceof Error
          ? `Не удалось снять инженера с площадки ${item.siteId}: ${error.message}`
          : `Не удалось снять инженера с площадки ${item.siteId}.`;
        afterData = { ...(afterData ?? {}), error: describeError(error) };
        console.error("Removal item failed", {
          operationId,
          siteId: item.siteId,
          error: error instanceof Error ? error.message : "Unknown error"
        });
      }

      await prisma.operationItem.update({
        where: { id: item.id },
        data: {
          status,
          attempts: { increment: 1 },
          beforeData,
          afterData,
          errorMessage,
          completedAt: new Date()
        }
      });

    await prisma.operation.update({
      where: { id: operationId },
      data: {
        completed: { increment: 1 },
        ...(status === OperationItemStatus.FAILED ? { failed: { increment: 1 } } : {}),
        message: "Снятие инженеров выполняется."
      }
    });
  }

  const results = await prisma.operationItem.findMany({ where: { operationId } });
  const failed = results.filter((item) => item.status === OperationItemStatus.FAILED).length;
  const completed = results.filter((item) =>
    item.status === OperationItemStatus.SUCCEEDED ||
    item.status === OperationItemStatus.SKIPPED ||
    item.status === OperationItemStatus.FAILED
  ).length;
  const status = failed === 0
    ? OperationStatus.SUCCEEDED
    : failed === completed
      ? OperationStatus.FAILED
      : OperationStatus.PARTIAL;

  await prisma.operation.updateMany({
    where: { id: operationId, status: OperationStatus.RUNNING },
    data: {
      status,
      completed,
      failed,
      message: failed === 0
        ? "Снятие инженеров по XLSX завершено."
        : `Не удалось снять инженеров с площадок: ${failed} из ${operation.total}.`,
      finishedAt: new Date()
    }
  });
}
