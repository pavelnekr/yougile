import { z } from "zod";
import type { YougileClient } from "../../integrations/yougile/client.js";
import type { PortalColumn } from "../portal-config/schema.js";
import { getAssignmentUsers } from "../users/service.js";
import { extractSiteIdFromTaskTitle } from "./extract-site-id.js";

const taskSchema = z.object({
  id: z.string(),
  title: z.string(),
  columnId: z.string().nullable().optional(),
  assigned: z.array(z.string()).nullable().optional(),
  archived: z.boolean().nullable().optional(),
  deleted: z.boolean().nullable().optional(),
  completed: z.boolean().nullable().optional(),
  timestamp: z.number().nullable().optional()
});

const taskPageSchema = z.object({
  paging: z.object({
    offset: z.number().int().nonnegative(),
    next: z.boolean()
  }),
  content: z.array(taskSchema)
});

type YougileTask = z.infer<typeof taskSchema>;
type ColumnTask = YougileTask & { columnId: string };

export type PlannedSite = {
  taskId: string;
  siteNumber: string;
  title: string;
  assignedCount: number;
  completed: boolean;
  updatedAt: string | null;
};

export type AvrColumnSites = { id: string; name: string; sites: PlannedSite[] };
export type EngineerAssignmentSite = { siteNumber: string; title: string; source: string; columnName: string | null };
export type AvrSitesList = { columns: AvrColumnSites[]; items: PlannedSite[]; total: number; engineerAssignments: { userId: string; name: string; siteCount: number; sites: EngineerAssignmentSite[] }[] };

const pageSize = 1000;
const maxPages = 100;

async function fetchTasksByColumn(
  client: Pick<YougileClient, "request">,
  columnIds: Set<string>
): Promise<Map<string, YougileTask[]>> {
  const selectedTasks = new Map<string, ColumnTask>();
  const tasksByColumn = new Map<string, YougileTask[]>();
  let offset = 0;

  for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
    const query = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
    const response = await client.request(`task-list?${query.toString()}`);
    const { paging, content } = taskPageSchema.parse(response);

    for (const task of content) {
      if (task.columnId && columnIds.has(task.columnId) && !task.deleted && !task.archived) {
        selectedTasks.set(task.id, { ...task, columnId: task.columnId });
      } else {
        selectedTasks.delete(task.id);
      }
    }

    if (!paging.next) {
      for (const task of selectedTasks.values()) {
        const { columnId } = task;
        const tasks = tasksByColumn.get(columnId);
        if (tasks) tasks.push(task);
        else tasksByColumn.set(columnId, [task]);
      }
      return tasksByColumn;
    }

    const nextOffset = paging.offset + content.length;
    if (content.length === 0 || nextOffset <= offset) {
      throw new Error("YouGile task-list pagination did not advance");
    }
    offset = nextOffset;
  }

  throw new Error(`YouGile task-list exceeded the ${maxPages}-page safety limit`);
}

function toPlannedSites(tasks: YougileTask[], includeUnnumbered = false): PlannedSite[] {
  return tasks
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
    .sort((left, right) =>
      left.siteNumber.localeCompare(right.siteNumber, "ru", { numeric: true }) ||
      left.title.localeCompare(right.title, "ru")
    );
}

export async function fetchSiteLists(
  client: Pick<YougileClient, "cacheKey" | "request">,
  planColumnId: string,
  avrColumns: PortalColumn[]
): Promise<{ plannedSites: PlannedSite[]; avrData: AvrSitesList }> {
  const columnIds = new Set([planColumnId, ...avrColumns.map((column) => column.id)]);
  const tasksByColumn = await fetchTasksByColumn(client, columnIds);
  const plannedTasks = tasksByColumn.get(planColumnId) ?? [];
  const plannedSites = toPlannedSites(plannedTasks);
  const sitesByEngineer = new Map<string, EngineerAssignmentSite[]>();
  const countedTaskIds = new Set<string>();

  const addTaskAssignments = (task: YougileTask, siteNumber: string, source: string, columnName: string | null) => {
    if (countedTaskIds.has(task.id)) return;
    countedTaskIds.add(task.id);
    const site = { siteNumber, title: task.title, source, columnName };
    for (const userId of task.assigned ?? []) {
      const sites = sitesByEngineer.get(userId);
      if (sites) sites.push(site);
      else sitesByEngineer.set(userId, [site]);
    }
  };

  for (const task of plannedTasks) {
    const siteNumber = extractSiteIdFromTaskTitle(task.title);
    if (siteNumber) addTaskAssignments(task, siteNumber, "Фильтрация", null);
  }

  const columns = avrColumns.map((column) => {
    const tasks = tasksByColumn.get(column.id) ?? [];
    for (const task of tasks) {
      addTaskAssignments(task, extractSiteIdFromTaskTitle(task.title) ?? "", "АВР", column.name);
    }
    return { ...column, sites: toPlannedSites(tasks, true) };
  });

  const users = sitesByEngineer.size ? await getAssignmentUsers(client) : [];
  const namesById = new Map(users.map((user) => [user.id, user.name]));
  const engineerAssignments = [...sitesByEngineer].map(([userId, sites]) => ({
    userId,
    name: namesById.get(userId) ?? "Сотрудник не найден",
    siteCount: sites.length,
    sites
  })).sort((left, right) => right.siteCount - left.siteCount || left.name.localeCompare(right.name, "ru"));

  const items = columns.flatMap((column) => column.sites);
  return { plannedSites, avrData: { columns, items, total: items.length, engineerAssignments } };
}
