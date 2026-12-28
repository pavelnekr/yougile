import type { PrismaClient } from "@prisma/client";
import { actDefaultsSchema, returnMailTemplateSchema, type ActDefaults } from "./schema.js";
import { sanitizeLetterTemplateBody } from "./service.js";
import { escapeHtml } from "./letter.js";

const settingKeys = { acts: "coordination:acts:defaults", approval: "coordination:approval:defaults" } as const;
type Scenario = keyof typeof settingKeys;
const returnMailTemplateKey = "coordination:acts:return-mail-template";
const returnMailParagraphs = [
  "Добрый день!",
  "По итогам проведённых АВР направляем акт возврата оборудования.",
  "Уважаемые коллеги, убедительная просьба использовать при ответе опцию «ответить всем»"
];
const defaultReturnMailBody = returnMailParagraphs.map((paragraph) => `<p>${paragraph}</p>`).join("");
const defaultReturnMailTemplate = returnMailTemplateSchema.parse({ body: defaultReturnMailBody });

function stripDefaultIntroduction(html: string) {
  let remainder = html.trim();
  for (const paragraph of returnMailParagraphs) {
    const block = /^<(p|div)(?:\s[^>]*)?>(.*?)<\/\1>\s*/is.exec(remainder);
    const line = /^[^<]+(?:(?:<br\s*\/?\s*>\s*)+|$)/i.exec(remainder);
    const prefix = block?.[0] ?? line?.[0];
    if (!prefix || prefix.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim().replace(/\.$/, "") !== paragraph.replace(/\.$/, "")) {
      return html;
    }
    remainder = remainder.slice(prefix.length);
  }
  return remainder;
}

function sanitizeTemplates({ employees, activeEmployee }: ActDefaults) {
  return {
    employees: employees.map((employee) => {
      if (!employee) return null;
      const { name, email, signature, mailTemplate = "", mailTemplateFormat } = employee;
      const legacyHtml = mailTemplateFormat === "html" ? mailTemplate : escapeHtml(mailTemplate).replace(/\r?\n/g, "<br>");
      return { name, email, signature: sanitizeLetterTemplateBody(signature ?? stripDefaultIntroduction(legacyHtml), true) };
    }),
    activeEmployee
  };
}

export async function loadActDefaults(prisma: PrismaClient, scenario: Scenario = "acts"): Promise<ReturnType<typeof sanitizeTemplates>> {
  const stored = await prisma.appSetting.findUnique({ where: { key: settingKeys[scenario] } });
  const parsed = actDefaultsSchema.safeParse(stored?.value);
  return parsed.success ? sanitizeTemplates(parsed.data) : { employees: [null, null], activeEmployee: null };
}

export async function saveActDefaults(prisma: PrismaClient, settings: ActDefaults, scenario: Scenario = "acts") {
  const value = sanitizeTemplates(settings);
  const settingKey = settingKeys[scenario];
  await prisma.appSetting.upsert({
    where: { key: settingKey },
    create: { key: settingKey, value },
    update: { value }
  });
  return value;
}

export async function loadActRecipient(prisma: PrismaClient, scenario: Scenario = "acts") {
  const { activeEmployee, employees } = await loadActDefaults(prisma, scenario);
  return activeEmployee === null ? null : employees[activeEmployee];
}

export async function loadReturnMailTemplate(prisma: PrismaClient) {
  const stored = await prisma.appSetting.findUnique({ where: { key: returnMailTemplateKey } });
  const value = typeof stored?.value === "string" ? { body: stored.value } : stored?.value;
  const parsed = returnMailTemplateSchema.safeParse(value);
  if (!parsed.success) return defaultReturnMailTemplate;
  return { ...parsed.data, body: sanitizeLetterTemplateBody(parsed.data.body, true) || defaultReturnMailBody };
}

export async function saveReturnMailTemplate(prisma: PrismaClient, value: ReturnType<typeof returnMailTemplateSchema.parse>) {
  await prisma.appSetting.upsert({
    where: { key: returnMailTemplateKey },
    create: { key: returnMailTemplateKey, value },
    update: { value }
  });
}
