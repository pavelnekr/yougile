import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { encryptCoordinationCc, decryptCoordinationCc } from "../../integrations/yougile/token-crypto.js";
import { contractorOptions, contractorSchema } from "./schema.js";

export const ccDirectorySettingKey = "coordination:cc-directory";
const regions = ["ЦФО", "СЗФО", "СФО", "ЮФО", "ЮСКФО", "ДНР", "ЛНР", "ПФО", "УФО", "ДФО", "КРЫМ"] as const;
const recipients = z.array(z.string().trim().max(254).email()).max(15);

export const ccDirectorySchema = z.object({
  regions: z.record(z.enum(regions), recipients),
  contractors: z.record(contractorSchema, recipients)
});
type CcDirectory = z.infer<typeof ccDirectorySchema>;

export async function loadCcDirectory(prisma: PrismaClient, key = ccDirectorySettingKey): Promise<CcDirectory> {
  const setting = await prisma.appSetting.findUnique({ where: { key } });
  if (!setting) return { regions: {}, contractors: {} };
  return ccDirectorySchema.parse(JSON.parse(decryptCoordinationCc(z.string().parse(setting.value))));
}

export async function saveCcDirectory(prisma: PrismaClient, directory: CcDirectory, key = ccDirectorySettingKey) {
  const value = encryptCoordinationCc(JSON.stringify(directory));
  await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export function ccDirectoryFields(directory: CcDirectory) {
  return {
    regions: regions.map((name) => ({ name, emails: directory.regions[name] ?? [] })),
    contractors: contractorOptions.map((name) => ({ name, emails: directory.contractors[name] ?? [] }))
  };
}

export async function getSuggestedCc(prisma: PrismaClient, { region, contractor }: { region: string; contractor: string }, key = ccDirectorySettingKey): Promise<string[]> {
  const directory = await loadCcDirectory(prisma, key);
  const knownRegion = regions.find((name) => name === region);
  const knownContractor = contractorOptions.find((name) => name === contractor);
  return [...(knownRegion ? directory.regions[knownRegion] ?? [] : []), ...(knownContractor ? directory.contractors[knownContractor] ?? [] : [])];
}

export function mergeCcRecipients(to: readonly string[], cc: readonly string[]): string[] {
  const seen = new Set(to.map((address) => address.trim().toLowerCase()));
  return cc.map((address) => address.trim()).filter((address) => {
    const key = address.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
