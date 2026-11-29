import { z } from "zod";
import { YougileClient } from "../../integrations/yougile/client.js";
import { getPlanColumn } from "../portal-config/service.js";
import { getAssignmentUsers } from "../users/service.js";
import type { PortalColumn } from "../portal-config/schema.js";
import { extractSiteIdFromTaskTitle } from "./extract-site-id.js";

const taskSchema = z.object({
  id: z.string(),
  title: z.string(),
  assigned: z.array(z.string()).nullable().optional(),
  archived: z.boolean().nullable().optional(),
  deleted: z.boolean().nullable().optional(),
  completed: z.boolean().nullable().optional(),
  timestamp: z.number().nullable().optional()
});

const taskPageSchema = z.object({
  paging: z.object({
    count: z.number(),
    limit: z.number(),
    offset: z.number(),
    next: z.boolean()
  }),
  content: z.array(taskSchema)
});

export type PlannedSite = {
  taskId: string;
  siteNumber: string;
  title: string;
  assignedCount: number;
  completed: boolean;
  updatedAt: string | null;
};

const pageSize = 1000;
const maxPages = 100;
const cacheDurationMs = 30_000;

// Кэши ключуются по YougileClient.cacheKey — хешу токена. Токены YouGile
// персональные: без привязки к токену администратор прогрел бы кэш своим
// токеном, а оператор получил бы чужие данные. Один файл на процесс при этом
// сохраняется, меняется только ключ записи.
type CacheEntry<T> = { data: T | null; expiresAt: number; pending: Promise<T> | null };
const plannedTasksCache = new Map<string, CacheEntry<YougileTask[]>>();

type YougileTask = z.infer<typeof taskSchema>;

// Обход страниц task-list нужен и списку площадок, и подсчёту по столбцам АВР,
// поэтому пагинация живёт в одной функции, а колонка задаётся параметром.
async function fetchColumnTasks(client: YougileClient, columnId: string): Promise<YougileTask[]> {
  const tasks: YougileTask[] = [];
  let offset = 0;

  for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
    const query = new URLSearchParams({
      columnId,
      limit: String(pageSize),
      offset: String(offset)
    });
    const response = await client.request(`task-list?${query.toString()}`);
    const parsed = taskPageSchema.safeParse(response);

    if (!parsed.success) {
      throw new Error("YouGile returned an unexpected task-list response");
    }

    tasks.push(...parsed.data.content);
    offset = parsed.data.paging.offset + parsed.data.content.length;

    if (!parsed.data.paging.next) break;
    if (parsed.data.content.length === 0) {
      throw new Error("YouGile task-list pagination returned an empty page");
    }
    if (pageNumber === maxPages - 1) {
      throw new Error(`YouGile task-list exceeded the ${maxPages}-page safety limit`);
    }
  }

  return tasks;
}

// Для обычного списка площадок требуется распознанный номер в заголовке.
// Список АВР включает все активные задачи столбцов, даже если номер не распознан.
function toPlannedSites(tasks: YougileTask[], includeUnnumbered = false): PlannedSite[] {
  return tasks
    .filter((task) => !task.deleted && !task.archived)
    .flatMap((task) => {
      const siteNumber = extractSiteIdFromTaskTitle(task.title);
      if (!siteNumber && !includeUnnumbered) return [];

      return [{
        taskId: task.id,
        siteNumber: siteNumber ?? "",
        title: task.title,
        assignedCount: task.assigned?.length ?? 0,
        completed: task.completed ?? false,
        updatedAt: task.timestamp ? new Date(task.timestamp).toISOString() : null
      }];
    })
    .sort((left, right) => {
      const numberDifference = Number(left.siteNumber) - Number(right.siteNumber);
      return numberDifference || left.title.localeCompare(right.title, "ru");
    });
}

async function getPlannedTasks(
  client: YougileClient,
  options: { forceRefresh?: boolean } = {}
): Promise<YougileTask[]> {
  // Ключ включает ID столбца плана: смена колонки в конфигурации меняет
  // источник данных, и старая запись не должна отдаваться.
  const columnId = getPlanColumn().id;
  const key = `${client.cacheKey}|${columnId}`;
  const entry = plannedTasksCache.get(key) ?? { data: null, expiresAt: 0, pending: null };
  plannedTasksCache.set(key, entry);

  if (!options.forceRefresh && entry.data && Date.now() < entry.expiresAt) return entry.data;
  if (entry.pending) return entry.pending;

  const pending = fetchColumnTasks(client, columnId);
  entry.pending = pending;
  try {
    const tasks = await pending;
    entry.data = tasks;
    entry.expiresAt = Date.now() + cacheDurationMs;
    return tasks;
  } finally {
    entry.pending = null;
  }
}

export async function getPlannedSites(
  client: YougileClient,
  options: { forceRefresh?: boolean } = {}
): Promise<PlannedSite[]> {
  return toPlannedSites(await getPlannedTasks(client, options));
}

// Смена столбца плана в конфигурации делает накопленный кэш устаревшим:
// в нём лежат задачи из старой колонки. Вызывается из модуля portal-config
// сразу после сохранения нового значения. Чистим все записи сразу: ключ теперь
// включает ID колонки, но хранить устаревшие записи других токенов незачем.
export function invalidateSitesCache(): void {
  plannedTasksCache.clear();
}

// Только кэш, без обращения к YouGile: используется, когда идёт операция и
// перечитывать задачи нельзя. Просроченная запись не считается пустой — это
// последнее известное состояние, и оно лучше лишнего запроса к YouGile.
export function peekPlannedSites(client: YougileClient): PlannedSite[] | null {
  const key = `${client.cacheKey}|${getPlanColumn().id}`;
  const tasks = plannedTasksCache.get(key)?.data;
  return tasks ? toPlannedSites(tasks) : null;
}

export type AvrColumnSites = { id: string; name: string; sites: PlannedSite[] };
export type EngineerAssignmentSite = { siteNumber: string; title: string; source: string; columnName: string | null };
export type AvrSitesList = { columns: AvrColumnSites[]; items: PlannedSite[]; total: number; engineerAssignments: { userId: string; name: string; siteCount: number; sites: EngineerAssignmentSite[] }[] };

// Площадки по столбцам АВР из «Конфигурации портала». Кэш ключуется и по
// токену (см. plannedSitesCache), и по полному списку столбцов: как только
// администратор поменял ID, прежний результат по старым колонкам становится
// невалидным и не отдаётся.
const avrSitesDurationMs = 2 * 60_000;
const avrSitesCache = new Map<string, CacheEntry<AvrSitesList>>();

export async function getAvrSites(
  client: YougileClient,
  columns: PortalColumn[],
  options: { forceRefresh?: boolean } = {}
): Promise<AvrSitesList> {
  const key = `${client.cacheKey}|${columns.map((column) => `${column.id}:${column.name}`).join("|")}`;
  const entry = avrSitesCache.get(key) ?? { data: null, expiresAt: 0, pending: null };
  avrSitesCache.set(key, entry);

  if (!options.forceRefresh && entry.data && Date.now() < entry.expiresAt) return entry.data;
  if (entry.pending) return entry.pending;

  // Столбцы обходим последовательно; общий интервал task-list задаёт YougileClient.
  const pending = (async (): Promise<AvrSitesList> => {
    const items: AvrColumnSites[] = [];
    const sitesByEngineer = new Map<string, EngineerAssignmentSite[]>();
    const countedTaskIds = new Set<string>();
    const addTaskAssignments = (task: YougileTask, source: string, columnName: string | null) => {
      const assignedSite: EngineerAssignmentSite = {
        siteNumber: extractSiteIdFromTaskTitle(task.title) ?? "",
        title: task.title,
        source,
        columnName
      };
      task.assigned?.forEach((userId) => sitesByEngineer.set(userId, [...(sitesByEngineer.get(userId) ?? []), assignedSite]));
    };
    // Добавляем задачи основной колонки плана (панель «Площадки в фильтрации»)
    // к задачам АВР для общего списка назначений.
    const plannedTasks = await getPlannedTasks(client);
    for (const task of plannedTasks) {
      if (task.deleted || task.archived || !extractSiteIdFromTaskTitle(task.title)) continue;
      countedTaskIds.add(task.id);
      addTaskAssignments(task, "Фильтрация", null);
    }
    for (const column of columns) {
      const tasks = await fetchColumnTasks(client, column.id);
      for (const task of tasks) {
        if (!task.deleted && !task.archived && !countedTaskIds.has(task.id)) {
          countedTaskIds.add(task.id);
          addTaskAssignments(task, "АВР", column.name);
        }
      }
      items.push({ id: column.id, name: column.name, sites: toPlannedSites(tasks, true) });
    }
    const users = sitesByEngineer.size ? await getAssignmentUsers(client) : [];
    const namesById = new Map(users.map((user) => [user.id, user.name]));
    const engineerAssignments = [...sitesByEngineer].map(([userId, assignedSites]) => ({
      userId,
      name: namesById.get(userId) ?? "Сотрудник не найден",
      siteCount: assignedSites.length,
      sites: assignedSites
    })).sort((left, right) => right.siteCount - left.siteCount || left.name.localeCompare(right.name, "ru"));
    return {
      columns: items,
      // Единая таблица: площадки идут столбцом за столбцом в порядке конфигурации.
      items: items.flatMap((item) => item.sites),
      total: items.reduce((sum, item) => sum + item.sites.length, 0),
      engineerAssignments
    };
  })();

  entry.pending = pending;
  try {
    const data = await pending;
    entry.data = data;
    entry.expiresAt = Date.now() + avrSitesDurationMs;
    return data;
  } finally {
    entry.pending = null;
  }
}

// Смена списка столбцов АВР в конфигурации: прежний кэш считал по старым ID.
// Вызывается из модуля portal-config сразу после сохранения нового списка.
export function invalidateAvrSitesCache(): void {
  avrSitesCache.clear();
}

// Только кэш столбцов АВР, без обращения к YouGile (см. peekPlannedSites).
export function peekAvrSites(client: YougileClient, columns: PortalColumn[]): AvrSitesList | null {
  const key = `${client.cacheKey}|${columns.map((column) => `${column.id}:${column.name}`).join("|")}`;
  return avrSitesCache.get(key)?.data ?? null;
}
