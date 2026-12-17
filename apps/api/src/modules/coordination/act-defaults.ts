import type { PrismaClient } from "@prisma/client";
import { actDefaultsSchema, type ActDefaults } from "./schema.js";
import { sanitizeLetterTemplateBody } from "./service.js";

const settingKey = "coordination:acts:defaults";

function sanitizeEmployeeTemplate(employee: ActDefaults["employees"][number]) {
  if (!employee || employee.mailTemplateFormat !== "html") return employee;
  return { ...employee, mailTemplate: sanitizeLetterTemplateBody(employee.mailTemplate, true) };
}

function sanitizeTemplates({ employees, activeEmployee }: ActDefaults): ActDefaults {
  return { employees: [sanitizeEmployeeTemplate(employees[0]), sanitizeEmployeeTemplate(employees[1])], activeEmployee };
}

export async function loadActDefaults(prisma: PrismaClient): Promise<ActDefaults> {
  const stored = await prisma.appSetting.findUnique({ where: { key: settingKey } });
  const parsed = actDefaultsSchema.safeParse(stored?.value);
  return parsed.success ? sanitizeTemplates(parsed.data) : { employees: [null, null], activeEmployee: null };
}

export async function saveActDefaults(prisma: PrismaClient, settings: ActDefaults) {
  const value = sanitizeTemplates(settings);
  await prisma.appSetting.upsert({
    where: { key: settingKey },
    create: { key: settingKey, value },
    update: { value }
  });
  return value;
}

export async function loadActRecipient(prisma: PrismaClient) {
  const { activeEmployee, employees } = await loadActDefaults(prisma);
  return activeEmployee === null ? null : employees[activeEmployee];
}
