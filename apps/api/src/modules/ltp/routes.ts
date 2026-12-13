import type { FastifyInstance } from "fastify";
import { Prisma, type PortalWorkspace, type PrismaClient } from "@prisma/client";
import { createHmac } from "node:crypto";
import ExcelJS from "exceljs";
import { z } from "zod";
import { config } from "../../config.js";
import { decryptMetabaseSecret } from "../../integrations/yougile/token-crypto.js";
import { requireWorkspaceAccess } from "../auth/service.js";
import { getDapsDatabase } from "../daps/database.js";
import { fetchNetboxCollection, findNetboxSite, getNetboxApiSettings, type NetboxSiteSummary } from "../daps/netbox.js";
import { BlocksLogUploadError, readBlocksLogZip } from "./blocks-log-upload.js";

const columns = ["siteCode", "eventTs", "filterIp", "localIp", "localPort", "remoteIp", "remotePort", "objectId", "behaviour", "type", "protocol", "extractedSNI"] as const;
const maxBlocksLogRows = 100_000;
const rowSchema = z.object(Object.fromEntries(columns.map((key) => [key, z.string().max(4000)])) as Record<typeof columns[number], z.ZodString>);
const shiftDateSchema = z.string().date();
const filledTapRow = Prisma.sql`CONCAT_WS('', event_date, area, device, alert, tt, control, actions) ~ '[^[:space:]]'`;
const filledSzrRow = Prisma.sql`(
  CONCAT_WS('', alert_time, resource, notification_time, processing_time, reason) ~ '[^[:space:]]'
  OR notification = 'Нет' OR management_call = 'Нет'
)`;
const filledAsbiRow = Prisma.sql`CONCAT_WS('', tt, priority, description, status, responsible_unit) ~ '[^[:space:]]'`;
const asbiPrioritySql = Prisma.sql`REPLACE(UPPER(REGEXP_REPLACE(priority, '^[[:space:]]+|[[:space:]]+$', '', 'g')), 'Р', 'P')`;

function normalizeAsbiPriority(value: string) {
  return value.trim().toUpperCase().replace("Р", "P");
}

function parseCsvLine(line: string) {
  const result: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]!;
    if (char === '"' && quoted && line[i + 1] === '"') { cell += '"'; i += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { result.push(cell.trim()); cell = ""; }
    else cell += char;
  }
  result.push(cell.trim());
  return result;
}

function parseCsv(text: string): Record<string, string>[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) throw new Error("В CSV нет строк с данными.");
  const headers = parseCsvLine(lines[0]!).map((value) => value.replace(/^"|"$/g, ""));
  if (!headers.includes("protocol") || !headers.includes("extractedSNI")) throw new Error("В CSV не найдены столбцы protocol и extractedSNI.");
  return lines.slice(1).map((line) => {
    const values = parseCsvLine(line);
    return Object.fromEntries(headers.map((header, index) => [header, (values[index] ?? "").replace(/\\/g, "")]));
  });
}

export async function registerLtpRoutes(app: FastifyInstance, prisma: PrismaClient) {
  const readAccess = requireWorkspaceAccess("LTP" as PortalWorkspace);
  const writeAccess = requireWorkspaceAccess("LTP" as PortalWorkspace, true);
  const database = () => getDapsDatabase(prisma);

  app.get<{ Querystring: { site?: string } }>("/api/ltp/netbox/site-devices", { preHandler: readAccess }, async (request, reply) => {
    const siteCode = z.string().trim().min(1).max(100).safeParse(request.query.site);
    if (!siteCode.success) return reply.code(400).send({ error: "Введите номер площадки." });
    const settings = await getNetboxApiSettings(prisma);
    if (!settings.tokenConfigured) return reply.code(503).send({ error: "Для NetBox не настроен API-токен. Обратитесь к администратору." });
    const apiBase = new URL("/api/dcim/", settings.url);
    const headers = { Authorization: `${settings.tokenType} ${settings.token}`, Accept: "application/json" };
    try {
      let site = await findNetboxSite(apiBase, siteCode.data, headers);
      if (!site) {
        const searchUrl = new URL("sites/", apiBase);
        searchUrl.searchParams.set("q", siteCode.data);
        searchUrl.searchParams.set("limit", "1000");
        const sites = await fetchNetboxCollection<NetboxSiteSummary>(searchUrl, headers);
        site = sites.find((candidate) => candidate.slug === siteCode.data || candidate.name.trim() === siteCode.data);
      }
      if (!site) return { found: false, devices: [] };

      const devicesUrl = new URL("devices/", apiBase);
      devicesUrl.searchParams.set("site_id", String(site.id));
      devicesUrl.searchParams.set("limit", "1000");
      const devices = await fetchNetboxCollection<{ name?: string | null }>(devicesUrl, headers);
      const names = [...new Set(devices.map((device) => device.name?.trim()).filter((name): name is string => Boolean(name)))];
      names.sort((left, right) => left.localeCompare(right, "ru", { numeric: true, sensitivity: "base" }));
      return { found: true, site: site.name, devices: names };
    } catch (error) {
      request.log.warn({ err: error, siteCode: siteCode.data }, "Could not load NetBox devices for LTP TAP row");
      return reply.code(502).send({ error: error instanceof Error ? error.message : "Не удалось загрузить устройства из NetBox." });
    }
  });

  app.get("/api/ltp/shift-summary", { preHandler: readAccess }, async (request, reply) => {
    const query = z.object({
      page: z.coerce.number().int().min(1).max(100_000).default(1),
      from: shiftDateSchema.optional(),
      to: shiftDateSchema.optional(),
      shift: z.enum(["1", "2", "3", "4"]).optional(),
      supervisor: z.string().trim().max(200).optional(),
      order: z.enum(["newest", "oldest"]).default("newest")
    }).refine(({ from, to }) => !from || !to || from <= to, {
      message: "Дата начала периода должна быть раньше даты окончания или совпадать с ней."
    }).safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "Проверьте параметры фильтрации и период отчёта." });

    const { page, from, to, shift, supervisor, order } = query.data;
    const pageSize = 50;
    const conditions = [Prisma.sql`date IS NOT NULL`];
    if (from) conditions.push(Prisma.sql`date >= ${from}::date`);
    if (to) conditions.push(Prisma.sql`date < (${to}::date + 1)`);
    if (shift) conditions.push(Prisma.sql`shift_num::text = ${shift}`);
    if (supervisor) conditions.push(Prisma.sql`STRPOS(LOWER(fio), LOWER(${supervisor})) > 0`);
    const direction = order === "oldest" ? Prisma.sql`ASC` : Prisma.sql`DESC`;

    try {
      const db = await database();
      const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        WITH selected_reports AS (
          SELECT * FROM ltp_1.shift_report
          WHERE ${Prisma.join(conditions, " AND ")}
          ORDER BY date ${direction}
          LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}
        )
        SELECT TO_CHAR(date, 'YYYY-MM-DD') AS date, shift_num, fio,
          tap_all, tap_influence,
          (SELECT COUNT(*) FROM ltp_1.tap_1 WHERE tap_1.date = shift_report.date::date AND ${filledTapRow}) AS tap_control,
          szr_all, szr_compl,
          (SELECT COUNT(*) FROM ltp_1.szr_2 WHERE szr_2.date = shift_report.date::date AND ${filledSzrRow}) AS szr_not_compl,
          asbi_all, asbi_counts.p1 AS asbi_p1, asbi_counts.p2 AS asbi_p2, asbi_drop_traffic_all, asbi_drop_traffic_compl,
          asbi_counts.total AS asbi_not_compl_p1_p2, naumen_long_tt, events, politics, bz, errors
        FROM selected_reports AS shift_report
        CROSS JOIN LATERAL (
          SELECT COUNT(*) AS total,
            COUNT(*) FILTER (WHERE ${asbiPrioritySql} = 'P1') AS p1,
            COUNT(*) FILTER (WHERE ${asbiPrioritySql} = 'P2') AS p2
          FROM ltp_1.asbi_3
          WHERE asbi_3.date = shift_report.date::date AND ${filledAsbiRow}
        ) AS asbi_counts
        ORDER BY shift_report.date ${direction}
      `);
      return {
        rows: rows.slice(0, pageSize).map((row) => Object.fromEntries(
          Object.entries(row).map(([key, value]) => [key, value == null ? null : String(value)])
        )),
        hasNextPage: rows.length > pageSize
      };
    } catch (error) {
      request.log.error({ err: error }, "Could not load LTP shift summary");
      return reply.code(503).send({ error: "Не удалось загрузить сводный отчет по смене." });
    }
  });

  app.get("/api/ltp/shift-report/supervisors", { preHandler: readAccess }, async (request, reply) => {
    try {
      const db = await database();
      const rows = await db.$queryRaw<{ name: string }[]>(Prisma.sql`
        SELECT DISTINCT supervising_department AS name
        FROM public."Team Mapping"
        WHERE position = 'Старший_смены'
          AND NULLIF(BTRIM(supervising_department), '') IS NOT NULL
        ORDER BY name
      `);
      return { supervisors: rows.map((row) => row.name) };
    } catch (error) {
      request.log.error({ err: error }, "Could not load LTP shift supervisors");
      return reply.code(503).send({ error: "Не удалось загрузить список старших смены из PostgreSQL DAPS." });
    }
  });

  app.get<{ Querystring: { date?: string } }>("/api/ltp/shift-report", { preHandler: readAccess }, async (request, reply) => {
    const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
      const parsed = new Date(`${value}T00:00:00.000Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    }).safeParse(request.query.date);
    if (!date.success) return reply.code(400).send({ error: "Укажите корректную дату." });

    try {
      const db = await database();
      const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT shift_num, fio, tap_all, tap_influence,
          szr_all, szr_compl, asbi_all,
          asbi_drop_traffic_all, asbi_drop_traffic_compl,
          naumen_long_tt, events, politics, bz, errors
        FROM ltp_1.shift_report
        WHERE date::date = ${date.data}::date
        LIMIT 1
      `);
      const errorRows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT tt, type, situation, error, correct_solution, is_in_bz, action
        FROM ltp_1.errors_8
        WHERE date = ${date.data}::date
        ORDER BY id
      `);
      const tapRows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT TO_CHAR(event_date, 'YYYY-MM-DD') AS event_date, area, device, alert, tt, control, actions
        FROM ltp_1.tap_1
        WHERE date = ${date.data}::date AND ${filledTapRow}
        ORDER BY id
      `);
      const szrRows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT alert_time, resource, TO_CHAR(notification_time, 'HH24:MI') AS notification_time,
          notification, management_call, TO_CHAR(processing_time, 'HH24:MI') AS processing_time, reason
        FROM ltp_1.szr_2
        WHERE date = ${date.data}::date AND ${filledSzrRow}
        ORDER BY id
      `);
      const asbiRows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT tt, priority, description, status, responsible_unit
        FROM ltp_1.asbi_3
        WHERE date = ${date.data}::date AND ${filledAsbiRow}
        ORDER BY id
      `);
      const naumenRows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT tt, responsible, time_in_work, reason, last_action, next_action
        FROM ltp_1.naumen_4
        WHERE date = ${date.data}::date
        ORDER BY id
      `);
      const importantEventRows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT event_time, event_name, what_happened, todo_control, deadline, tt_link
        FROM ltp_1.events_5
        WHERE date = ${date.data}::date
        ORDER BY id
      `);
      const politicsRows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT time, scope, policy, basis, control
        FROM ltp_1.politics_6
        WHERE date = ${date.data}::date
        ORDER BY id
      `);
      const bzRows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT section, change_type, what_changed, attention
        FROM ltp_1.bz_7
        WHERE date = ${date.data}::date
        ORDER BY id
      `);
      const row = rows[0];
      if (!row && !errorRows.length && !tapRows.length && !szrRows.length && !asbiRows.length && !naumenRows.length && !importantEventRows.length && !politicsRows.length && !bzRows.length) return { found: false };
      const numeric = (value: unknown) => {
        const parsed = Number(value ?? 0);
        return Number.isFinite(parsed) ? parsed : 0;
      };
      const asbiEntries = asbiRows.map((entry) => ({
        tt: String(entry.tt ?? ""),
        priority: normalizeAsbiPriority(String(entry.priority ?? "")),
        description: String(entry.description ?? ""),
        status: String(entry.status ?? ""),
        responsibleUnit: String(entry.responsible_unit ?? "")
      }));
      return {
        found: true,
        shiftNumber: String(row?.shift_num ?? "1"),
        supervisor: String(row?.fio ?? ""),
        metrics: {
          tapAll: numeric(row?.tap_all), tapInfluence: numeric(row?.tap_influence), tapControl: tapRows.length,
          szrAll: numeric(row?.szr_all), szrCompl: numeric(row?.szr_compl), szrNotCompl: szrRows.length,
          asbiAll: numeric(row?.asbi_all), asbiP1: asbiEntries.filter(({ priority }) => priority === "P1").length,
          asbiP2: asbiEntries.filter(({ priority }) => priority === "P2").length,
          asbiDropTrafficAll: numeric(row?.asbi_drop_traffic_all), asbiDropTrafficCompl: numeric(row?.asbi_drop_traffic_compl),
          asbiNotComplP1P2: asbiEntries.length, naumenLongTt: row ? numeric(row.naumen_long_tt) : naumenRows.length,
          events: row ? numeric(row.events) : importantEventRows.length, politics: row ? numeric(row.politics) : politicsRows.length, bz: row ? numeric(row.bz) : bzRows.length, errors: errorRows.length || numeric(row?.errors)
        },
        errorRows: errorRows.map((entry) => ({
          tt: String(entry.tt ?? ""),
          type: String(entry.type ?? ""),
          situation: String(entry.situation ?? ""),
          question: String(entry.error ?? ""),
          solution: String(entry.correct_solution ?? ""),
          inBz: String(entry.is_in_bz ?? "Нет"),
          action: String(entry.action ?? "")
        })),
        tapRows: tapRows.map((entry) => ({
          eventDate: String(entry.event_date ?? ""),
          area: String(entry.area ?? ""),
          device: String(entry.device ?? ""),
          alert: String(entry.alert ?? ""),
          tt: String(entry.tt ?? ""),
          control: String(entry.control ?? ""),
          actions: String(entry.actions ?? "")
        })),
        szrRows: szrRows.map((entry) => ({
          alertTime: String(entry.alert_time ?? ""),
          resource: String(entry.resource ?? ""),
          notifyTime: String(entry.notification_time ?? ""),
          notification: String(entry.notification ?? "Да"),
          managementCall: String(entry.management_call ?? "Да"),
          processTime: String(entry.processing_time ?? ""),
          reason: String(entry.reason ?? "")
        })),
        asbiRows: asbiEntries,
        naumenRows: naumenRows.map((entry) => ({
          tt: String(entry.tt ?? ""),
          responsible: String(entry.responsible ?? ""),
          timeInWork: String(entry.time_in_work ?? ""),
          reason: String(entry.reason ?? ""),
          lastAction: String(entry.last_action ?? ""),
          nextAction: String(entry.next_action ?? "")
        })),
        importantEventRows: importantEventRows.map((entry) => ({
          eventTime: String(entry.event_time ?? ""),
          eventName: String(entry.event_name ?? ""),
          whatHappened: String(entry.what_happened ?? ""),
          todoControl: String(entry.todo_control ?? ""),
          deadline: String(entry.deadline ?? ""),
          ttLink: String(entry.tt_link ?? "")
        })),
        politicsRows: politicsRows.map((entry) => ({
          time: String(entry.time ?? ""),
          scope: String(entry.scope ?? ""),
          policy: String(entry.policy ?? ""),
          basis: String(entry.basis ?? ""),
          control: String(entry.control ?? "Да")
        })),
        bzRows: bzRows.map((entry) => ({
          section: String(entry.section ?? ""),
          changeType: String(entry.change_type ?? "Новая"),
          whatChanged: String(entry.what_changed ?? ""),
          attention: String(entry.attention ?? "")
        }))
      };
    } catch (error) {
      request.log.error({ err: error }, "Could not load LTP shift report");
      return reply.code(503).send({ error: "Не удалось загрузить сводку из PostgreSQL DAPS." });
    }
  });

  app.post<{ Body: unknown }>("/api/ltp/shift-report", { preHandler: writeAccess }, async (request, reply) => {
    const count = z.number().int().min(0).max(1_000_000);
    const parsed = z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
        const parsed = new Date(`${value}T00:00:00.000Z`);
        return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
      }, "Укажите корректную дату смены."),
      shiftNumber: z.enum(["1", "2", "3", "4"]),
      supervisor: z.string().trim().min(1).max(200),
      tapAll: count,
      tapInfluence: count,
      tapControl: count.optional(),
      szrAll: count,
      szrCompl: count,
      szrNotCompl: count.optional(),
      asbiAll: count,
      asbiP1: count.optional(),
      asbiP2: count.optional(),
      asbiDropTrafficAll: count,
      asbiDropTrafficCompl: count,
      asbiNotComplP1P2: count.optional(),
      naumenLongTt: count,
      events: count,
      politics: count,
      bz: count,
      errors: count,
      errorRows: z.array(z.object({
        tt: z.string().trim().max(55),
        type: z.string().trim().max(150),
        situation: z.string().max(10000),
        question: z.string().max(10000),
        solution: z.string().max(10000),
        inBz: z.enum(["Да", "Нет"]),
        action: z.string().max(10000)
      })).max(500).default([]),
      tapRows: z.array(z.object({
        eventDate: z.string().max(10).refine((value) => {
          if (!value) return true;
          if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
          const parsed = new Date(`${value}T00:00:00.000Z`);
          return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
        }),
        area: z.string().trim().max(55),
        device: z.string().trim().max(55),
        alert: z.string().max(10000),
        tt: z.string().trim().max(55),
        control: z.string().max(10000),
        actions: z.string().max(10000)
      })).max(500).default([]).transform((rows) => rows.filter((row) => Object.values(row).some((value) => value.trim()))),
      szrRows: z.array(z.object({
        alertTime: z.string().max(55),
        resource: z.string().trim().max(255),
        notifyTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).or(z.literal("")),
        notification: z.enum(["Да", "Нет"]),
        managementCall: z.enum(["Да", "Нет"]),
        processTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).or(z.literal("")),
        reason: z.string().max(10000)
      })).max(500).default([]).transform((rows) => rows.filter((row) =>
        [row.alertTime, row.resource, row.notifyTime, row.processTime, row.reason].some((value) => value.trim())
        || row.notification === "Нет" || row.managementCall === "Нет"
      )),
      asbiRows: z.array(z.object({
        tt: z.string().trim().max(55),
        priority: z.string().trim().max(55).transform(normalizeAsbiPriority),
        description: z.string().max(10000),
        status: z.string().max(10000),
        responsibleUnit: z.string().max(10000)
      })).max(500).default([])
        .transform((rows) => rows.filter((row) => Object.values(row).some((value) => value.trim())))
        .refine((rows) => rows.every(({ priority }) => priority === "P1" || priority === "P2"), "Для каждой заполненной ТТ АСБИ выберите приоритет P1 или P2."),
      naumenRows: z.array(z.object({
        tt: z.string().trim().max(55),
        responsible: z.string().trim().max(255),
        timeInWork: z.string().max(55),
        reason: z.string().max(10000),
        lastAction: z.string().max(10000),
        nextAction: z.string().max(10000)
      })).max(500).default([]),
      importantEventRows: z.array(z.object({
        eventTime: z.string().max(55),
        eventName: z.string().trim().max(255),
        whatHappened: z.string().max(10000),
        todoControl: z.string().max(10000),
        deadline: z.string().max(255),
        ttLink: z.string().max(10000)
      })).max(500).default([]),
      politicsRows: z.array(z.object({
        time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).or(z.literal("")),
        scope: z.string().trim().max(255),
        policy: z.string().max(10000),
        basis: z.string().max(10000),
        control: z.enum(["Да", "Нет"])
      })).max(500).default([]),
      bzRows: z.array(z.object({
        section: z.string().trim().max(255),
        changeType: z.enum(["Новая", "Изменение", "Дополнение", "Исправление"]),
        whatChanged: z.string().max(10000),
        attention: z.string().max(10000)
      })).max(500).default([])
    }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Проверьте данные передачи смены." });

    const data = parsed.data;
    try {
      const db = await database();
      await db.$transaction(async (tx) => {
        // The destination table has no ID default or sequence, so serialize
        // portal writes while assigning explicit IDs.
        await tx.$executeRaw`DO $lock$ BEGIN PERFORM pg_advisory_xact_lock(832114750, 1); END $lock$`;
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO ltp_1.shift_report (
          date, shift_num, fio, tap_all, tap_influence, tap_control,
          szr_all, szr_compl, szr_not_compl, asbi_all, asbi_p1, asbi_p2,
          asbi_drop_traffic_all, asbi_drop_traffic_compl, asbi_not_compl_p1_p2,
          naumen_long_tt, events, politics, bz, errors
          ) VALUES (
          ${data.date}::date, ${data.shiftNumber}, ${data.supervisor},
          ${data.tapAll}, ${data.tapInfluence}, ${data.tapRows.length},
          ${data.szrAll}, ${data.szrCompl}, ${data.szrRows.length},
          ${data.asbiAll}, ${data.asbiRows.filter(({ priority }) => priority === "P1").length},
          ${data.asbiRows.filter(({ priority }) => priority === "P2").length},
          ${data.asbiDropTrafficAll}, ${data.asbiDropTrafficCompl}, ${data.asbiRows.length},
          ${data.naumenLongTt}, ${String(data.events)}, ${String(data.politics)}, ${String(data.bz)}, ${String(data.errorRows.length || data.errors)}
          )
          ON CONFLICT (date) DO UPDATE SET
          shift_num = EXCLUDED.shift_num,
          fio = EXCLUDED.fio,
          tap_all = EXCLUDED.tap_all,
          tap_influence = EXCLUDED.tap_influence,
          tap_control = EXCLUDED.tap_control,
          szr_all = EXCLUDED.szr_all,
          szr_compl = EXCLUDED.szr_compl,
          szr_not_compl = EXCLUDED.szr_not_compl,
          asbi_all = EXCLUDED.asbi_all,
          asbi_p1 = EXCLUDED.asbi_p1,
          asbi_p2 = EXCLUDED.asbi_p2,
          asbi_drop_traffic_all = EXCLUDED.asbi_drop_traffic_all,
          asbi_drop_traffic_compl = EXCLUDED.asbi_drop_traffic_compl,
          asbi_not_compl_p1_p2 = EXCLUDED.asbi_not_compl_p1_p2,
          naumen_long_tt = EXCLUDED.naumen_long_tt,
          events = EXCLUDED.events,
          politics = EXCLUDED.politics,
          bz = EXCLUDED.bz,
            errors = EXCLUDED.errors
        `);

        await tx.$executeRaw(Prisma.sql`DELETE FROM ltp_1.errors_8 WHERE date = ${data.date}::date`);
        if (data.errorRows.length) {
          const idRows = await tx.$queryRaw<{ next_id: bigint }[]>(Prisma.sql`
            SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM ltp_1.errors_8
          `);
          let nextId = idRows[0]?.next_id ?? 1n;
          for (const row of data.errorRows) {
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO ltp_1.errors_8 (id, date, tt, type, situation, error, correct_solution, is_in_bz, action)
              VALUES (
                ${nextId}, ${data.date}::date, ${row.tt || null}, ${row.type || null},
                ${row.situation || null}, ${row.question || null}, ${row.solution || null},
                ${row.inBz}, ${row.action || null}
              )
            `);
            nextId += 1n;
          }
        }

        await tx.$executeRaw(Prisma.sql`DELETE FROM ltp_1.tap_1 WHERE date = ${data.date}::date`);
        if (data.tapRows.length) {
          const idRows = await tx.$queryRaw<{ next_id: bigint }[]>(Prisma.sql`
            SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM ltp_1.tap_1
          `);
          let nextId = idRows[0]?.next_id ?? 1n;
          for (const row of data.tapRows) {
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO ltp_1.tap_1 (id, date, event_date, area, device, alert, tt, control, actions)
              VALUES (
                ${nextId}, ${data.date}::date, ${row.eventDate || null}::date,
                ${row.area || null}, ${row.device || null}, ${row.alert || null}, ${row.tt || null},
                ${row.control || null}, ${row.actions || null}
              )
            `);
            nextId += 1n;
          }
        }

        await tx.$executeRaw(Prisma.sql`DELETE FROM ltp_1.szr_2 WHERE date = ${data.date}::date`);
        if (data.szrRows.length) {
          const idRows = await tx.$queryRaw<{ next_id: bigint }[]>(Prisma.sql`
            SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM ltp_1.szr_2
          `);
          let nextId = idRows[0]?.next_id ?? 1n;
          for (const row of data.szrRows) {
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO ltp_1.szr_2 (id, date, alert_time, resource, notification_time, notification, management_call, processing_time, reason)
              VALUES (
                ${nextId}, ${data.date}::date, ${row.alertTime || null}, ${row.resource || null},
                ${row.notifyTime || null}::time, ${row.notification}, ${row.managementCall},
                ${row.processTime || null}::time, ${row.reason || null}
              )
            `);
            nextId += 1n;
          }
        }

        await tx.$executeRaw(Prisma.sql`DELETE FROM ltp_1.asbi_3 WHERE date = ${data.date}::date`);
        if (data.asbiRows.length) {
          const idRows = await tx.$queryRaw<{ next_id: bigint }[]>(Prisma.sql`
            SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM ltp_1.asbi_3
          `);
          let nextId = idRows[0]?.next_id ?? 1n;
          for (const row of data.asbiRows) {
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO ltp_1.asbi_3 (id, date, tt, priority, description, status, responsible_unit)
              VALUES (
                ${nextId}, ${data.date}::date, ${row.tt || null}, ${row.priority || null},
                ${row.description || null}, ${row.status || null}, ${row.responsibleUnit || null}
              )
            `);
            nextId += 1n;
          }
        }

        await tx.$executeRaw(Prisma.sql`DELETE FROM ltp_1.naumen_4 WHERE date = ${data.date}::date`);
        if (data.naumenRows.length) {
          const idRows = await tx.$queryRaw<{ next_id: bigint }[]>(Prisma.sql`
            SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM ltp_1.naumen_4
          `);
          let nextId = idRows[0]?.next_id ?? 1n;
          for (const row of data.naumenRows) {
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO ltp_1.naumen_4 (id, date, tt, responsible, time_in_work, reason, last_action, next_action)
              VALUES (
                ${nextId}, ${data.date}::date, ${row.tt || null}, ${row.responsible || null},
                ${row.timeInWork || null}, ${row.reason || null}, ${row.lastAction || null}, ${row.nextAction || null}
              )
            `);
            nextId += 1n;
          }
        }

        await tx.$executeRaw(Prisma.sql`DELETE FROM ltp_1.events_5 WHERE date = ${data.date}::date`);
        if (data.importantEventRows.length) {
          const idRows = await tx.$queryRaw<{ next_id: bigint }[]>(Prisma.sql`
            SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM ltp_1.events_5
          `);
          let nextId = idRows[0]?.next_id ?? 1n;
          for (const event of data.importantEventRows) {
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO ltp_1.events_5 (id, date, event_time, event_name, what_happened, todo_control, deadline, tt_link)
              VALUES (
                ${nextId}, ${data.date}::date, ${event.eventTime || null}, ${event.eventName || null},
                ${event.whatHappened || null}, ${event.todoControl || null}, ${event.deadline || null}, ${event.ttLink || null}
              )
            `);
            nextId += 1n;
          }
        }

        await tx.$executeRaw(Prisma.sql`DELETE FROM ltp_1.politics_6 WHERE date = ${data.date}::date`);
        if (data.politicsRows.length) {
          const idRows = await tx.$queryRaw<{ next_id: bigint }[]>(Prisma.sql`
            SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM ltp_1.politics_6
          `);
          let nextId = idRows[0]?.next_id ?? 1n;
          for (const item of data.politicsRows) {
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO ltp_1.politics_6 (id, date, time, scope, policy, basis, control)
              VALUES (
                ${nextId}, ${data.date}::date, ${item.time || null}, ${item.scope || null},
                ${item.policy || null}, ${item.basis || null}, ${item.control}
              )
            `);
            nextId += 1n;
          }
        }

        await tx.$executeRaw(Prisma.sql`DELETE FROM ltp_1.bz_7 WHERE date = ${data.date}::date`);
        if (data.bzRows.length) {
          const idRows = await tx.$queryRaw<{ next_id: bigint }[]>(Prisma.sql`
            SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM ltp_1.bz_7
          `);
          let nextId = idRows[0]?.next_id ?? 1n;
          for (const item of data.bzRows) {
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO ltp_1.bz_7 (id, date, section, change_type, what_changed, attention)
              VALUES (
                ${nextId}, ${data.date}::date, ${item.section || null}, ${item.changeType},
                ${item.whatChanged || null}, ${item.attention || null}
              )
            `);
            nextId += 1n;
          }
        }
      });
      return { saved: true };
    } catch (error) {
      request.log.error({ err: error, actor: request.sessionUser?.login }, "Could not save LTP shift report");
      return reply.code(503).send({ error: "Не удалось сохранить передачу смены. Проверьте подключение DAPS и доступ к таблицам разделов." });
    }
  });

  app.get("/api/ltp/metabase-token", { preHandler: readAccess }, async (_request, reply) => {
    const setting = await prisma.appSetting.findUnique({ where: { key: "portal-config:ltp-metabase" } });
    const value = setting?.value && typeof setting.value === "object" && !Array.isArray(setting.value)
      ? setting.value as Record<string, unknown> : {};
    const encryptedToken = typeof value.encryptedToken === "string" ? value.encryptedToken : "";
    const metabaseSecret = encryptedToken ? decryptMetabaseSecret(encryptedToken) : config.METABASE_SECRET_KEY;
    if (!metabaseSecret) return reply.code(503).send({ error: "Metabase не настроен в конфигурации портала." });
    const instanceUrl = typeof value.instanceUrl === "string" ? value.instanceUrl : config.METABASE_INSTANCE_URL;
    const dashboardId = typeof value.dashboardId === "number" && Number.isInteger(value.dashboardId) && value.dashboardId > 0
      ? value.dashboardId : config.METABASE_DASHBOARD_ID;
    const base64url = (value: string) => Buffer.from(value).toString("base64url");
    const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const payload = base64url(JSON.stringify({
      resource: { dashboard: dashboardId },
      params: {},
      exp: Math.floor(Date.now() / 1000) + 10 * 60
    }));
    const unsignedToken = `${header}.${payload}`;
    const signature = createHmac("sha256", metabaseSecret).update(unsignedToken).digest("base64url");
    reply.header("Cache-Control", "no-store");
    return { token: `${unsignedToken}.${signature}`, instanceUrl };
  });

  app.post("/api/ltp/resources/import", { preHandler: writeAccess }, async (request, reply) => {
    if (!request.isMultipart()) return reply.code(406).send({ error: "Загрузите XLSX-файл." });
    try {
      const upload = await request.file();
      if (!upload || !upload.filename.toLocaleLowerCase("ru").endsWith(".xlsx")) return reply.code(400).send({ error: "Поддерживаются файлы XLSX." });
      const buffer = await upload.toBuffer();
      if (buffer.byteLength > config.UPLOAD_MAX_BYTES) return reply.code(413).send({ error: "Файл слишком большой." });
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
      const sheet = workbook.worksheets[0];
      if (!sheet || sheet.rowCount < 2) return reply.code(400).send({ error: "В XLSX нет строк справочника." });
      const headers = sheet.getRow(1).values as (string | null | undefined)[];
      const resourceColumn = headers.findIndex((value) => String(value ?? "").trim() === "Ресурс");
      const sniColumn = headers.findIndex((value) => String(value ?? "").trim() === "SNI");
      if (resourceColumn < 1 || sniColumn < 1) return reply.code(400).send({ error: "В первой строке XLSX должны быть столбцы «Ресурс» и «SNI»." });
      const entries: { resource: string; sni: string }[] = [];
      sheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const resource = String(row.getCell(resourceColumn).text ?? "").trim();
        const sni = String(row.getCell(sniColumn).text ?? "").trim();
        if (resource || sni) entries.push({ resource, sni });
      });
      if (!entries.length) return reply.code(400).send({ error: "В XLSX нет заполненных строк." });
      if (entries.length > 100_000) return reply.code(413).send({ error: "В файле больше 100 000 строк." });
      const invalidRow = entries.findIndex((entry) => !entry.resource || !entry.sni);
      if (invalidRow >= 0) return reply.code(400).send({ error: `Заполните ресурс и SNI во всех строках (ошибка около строки ${invalidRow + 2}).` });
      const db = await database();
      await db.$transaction(async (tx) => {
        // Полная замена справочника должна сбрасывать и sequence ID,
        // чтобы новая загрузка начиналась с первого значения.
        await tx.$executeRaw`TRUNCATE TABLE ltp_1.resources RESTART IDENTITY`;
        const [idColumn] = await tx.$queryRaw<{ generates_id: boolean }[]>`
          SELECT atthasdef OR attidentity <> '' AS generates_id
          FROM pg_catalog.pg_attribute
          WHERE attrelid = 'ltp_1.resources'::regclass AND attname = 'id' AND NOT attisdropped
        `;
        for (let offset = 0; offset < entries.length; offset += 500) {
          const batch = entries.slice(offset, offset + 500);
          if (idColumn?.generates_id) {
            const values = Prisma.join(batch.map((entry) => Prisma.sql`(${entry.resource}, ${entry.sni})`));
            await tx.$executeRaw(Prisma.sql`INSERT INTO ltp_1.resources (resource, sni) VALUES ${values}`);
          } else {
            const values = Prisma.join(batch.map((entry, index) => Prisma.sql`(${offset + index + 1}, ${entry.resource}, ${entry.sni})`));
            await tx.$executeRaw(Prisma.sql`INSERT INTO ltp_1.resources (id, resource, sni) VALUES ${values}`);
          }
        }
      });
      return { imported: entries.length };
    } catch (error) {
      request.log.error({ err: error }, "Could not replace LTP resources from XLSX");
      return reply.code(400).send({ error: "Не удалось обновить справочник. Проверьте структуру XLSX и подключение PostgreSQL." });
    }
  });

  app.post("/api/ltp/blocks-log/process", { preHandler: writeAccess }, async (request, reply) => {
    if (!request.isMultipart()) return reply.code(406).send({ error: "Загрузите CSV-файл или ZIP-архив." });
    try {
      const upload = await request.file();
      if (!upload) return reply.code(400).send({ error: "Выберите файл отчёта." });
      const filename = upload.filename.toLowerCase();
      const isZip = filename.endsWith(".zip");
      if (!isZip && !filename.endsWith(".csv")) return reply.code(400).send({ error: "Поддерживаются файлы CSV и ZIP." });
      const buffer = await upload.toBuffer();
      if (upload.file.truncated || buffer.byteLength > config.UPLOAD_MAX_BYTES) return reply.code(413).send({ error: "Файл слишком большой." });
      const csv = isZip ? await readBlocksLogZip(buffer, config.UPLOAD_MAX_BYTES) : buffer;
      const records = parseCsv(csv.toString("utf8"));
      if (records.length > maxBlocksLogRows) return reply.code(413).send({ error: "В файле больше 100 000 строк." });
      const uniqueRows = new Map<string, z.infer<typeof rowSchema>>();
      for (const record of records) {
        const row = Object.fromEntries(columns.map((key) => [key, record[key] ?? ""]));
        const parsed = rowSchema.safeParse(row);
        if (!parsed.success) return reply.code(400).send({ error: "В CSV есть поле длиннее 4000 символов." });
        uniqueRows.set(JSON.stringify(parsed.data), parsed.data);
      }
      return { rows: [...uniqueRows.values()] };
    } catch (error) {
      if (error instanceof app.multipartErrors.RequestFileTooLargeError) {
        return reply.code(413).send({ error: "Файл слишком большой." });
      }
      request.log.error({ err: error }, "Could not process LTP blocks log report");
      if (error instanceof BlocksLogUploadError) return reply.code(error.statusCode).send({ error: error.message });
      const message = error instanceof Error && error.message.startsWith("В CSV") ? error.message : "Не удалось обработать CSV. Проверьте формат файла.";
      return reply.code(400).send({ error: message });
    }
  });

  // JSON can escape file content and repeats every column name for each row.
  const rowJsonOverhead = columns.reduce((bytes, key) => bytes + key.length + 6, 0) + 2;
  app.post<{ Body: { rows?: unknown; resource?: string } }>("/api/ltp/blocks-log/export", {
    preHandler: readAccess,
    bodyLimit: 6 * config.UPLOAD_MAX_BYTES + maxBlocksLogRows * rowJsonOverhead + 1024
  }, async (request, reply) => {
    const parsed = z.object({ resource: z.string().max(120), rows: z.array(rowSchema).max(maxBlocksLogRows) }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Данные для выгрузки некорректны." });
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Журнал блокировок");
    sheet.addRow(["Код сайта", "Время события", "Filter IP", "Local IP", "Local Port", "Remote IP", "Remote Port", "Object ID", "Behaviour", "Тип", "Протокол", "SNI"]);
    for (const row of parsed.data.rows) sheet.addRow(columns.map((key) => row[key]));
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    const buffer = await workbook.xlsx.writeBuffer();
    const filename = `Журнал_блокировок_1ЛТП_${parsed.data.resource.replace(/[^\p{L}\p{N}_.-]+/gu, "_")}.xlsx`;
    reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    reply.header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    return reply.send(Buffer.from(buffer));
  });
}
