import type { PrismaClient } from "@prisma/client";
import { config } from "../../config.js";
import { decryptNetboxApiToken } from "../../integrations/yougile/token-crypto.js";

export const netboxSettingKey = "netbox:api-settings";
export const defaultNetboxBypassRoles = ["Комбинированный байпас", "Пассивный байпас"];

export function normalizeNetboxBypassRoles(value: unknown): string[] {
  if (!Array.isArray(value)) return defaultNetboxBypassRoles;
  const roles = [...new Set(value.filter((role): role is string => typeof role === "string").map((role) => role.trim()).filter(Boolean))];
  return roles.length ? roles : defaultNetboxBypassRoles;
}

export type NetboxApiSettings = {
  url: string;
  token: string;
  tokenType: "Bearer" | "Token";
  tokenConfigured: boolean;
  bypassRoles: string[];
};

export async function getNetboxApiSettings(prisma: PrismaClient): Promise<NetboxApiSettings> {
  const setting = await prisma.appSetting.findUnique({ where: { key: netboxSettingKey } });
  const value = setting?.value && typeof setting.value === "object" && !Array.isArray(setting.value)
    ? setting.value as Record<string, unknown> : {};
  const encryptedToken = typeof value.encryptedToken === "string" ? value.encryptedToken : "";
  const token = encryptedToken ? decryptNetboxApiToken(encryptedToken) : config.NETBOX_API_TOKEN;
  const tokenType = value.tokenType === "Token" ? "Token" : value.tokenType === "Bearer" ? "Bearer" : config.NETBOX_API_TOKEN_TYPE;
  return {
    url: typeof value.url === "string" ? value.url : config.NETBOX_API_URL,
    token,
    tokenType,
    tokenConfigured: Boolean(token),
    bypassRoles: normalizeNetboxBypassRoles(value.bypassRoles)
  };
}

type NetboxCollectionResponse<T> = { results?: T[]; next?: string | null };

export async function fetchNetboxCollection<T>(initialUrl: URL, headers: Record<string, string>): Promise<T[]> {
  const results: T[] = [];
  const visited = new Set<string>();
  let nextUrl: URL | null = initialUrl;
  while (nextUrl) {
    if (visited.has(nextUrl.href)) throw new Error("NetBox вернул повторную ссылку на страницу.");
    visited.add(nextUrl.href);
    const response = await fetch(nextUrl, { headers, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error("Не удалось прочитать объекты площадки из NetBox.");
    const page = await response.json() as NetboxCollectionResponse<T>;
    results.push(...(page.results ?? []));
    if (!page.next) nextUrl = null;
    else {
      const candidate: URL = new URL(page.next, nextUrl);
      if (candidate.origin !== initialUrl.origin) throw new Error("NetBox вернул ссылку на другой сервер.");
      nextUrl = candidate;
    }
  }
  return results;
}

export type NetboxSiteSummary = { id: number; name: string; slug: string };
export async function findNetboxSite(apiBase: URL, slug: string, headers: Record<string, string>): Promise<NetboxSiteSummary | undefined> {
  const url = new URL("sites/", apiBase);
  url.searchParams.set("slug", slug);
  return (await fetchNetboxCollection<NetboxSiteSummary>(url, headers)).find((site) => site.slug === slug);
}
