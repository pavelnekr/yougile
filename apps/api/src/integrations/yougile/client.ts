import { createHash } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { config } from "../../config.js";
import { yougileActionDelayMs } from "../../lib/action-delay.js";

// Все task-list запросы процесса идут через общий интервал: проверка новых
// столбцов в конфигурации иначе могла пересечься со списком плана или АВР.
let taskListQueue: Promise<void> = Promise.resolve();
let lastTaskListResponseAt: number | null = null;
let taskListLogger: Pick<FastifyBaseLogger, "info"> | undefined;

export function setYougileTaskListLogger(logger: Pick<FastifyBaseLogger, "info">): void {
  taskListLogger = logger;
}

function readPageParameter(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function readRetryAfter(value: string | null): string | null {
  if (!value) return null;
  if (readPageParameter(value) !== null) return value;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toUTCString() === value ? value : null;
}

async function requestTaskList(fetchRequest: () => Promise<Response>): Promise<{ response: Response; gapMs: number | null }> {
  let release!: () => void;
  const turn = new Promise<void>((resolve) => { release = resolve; });
  const previous = taskListQueue;
  taskListQueue = previous.then(() => turn);
  await previous;

  try {
    const previousResponseAt = lastTaskListResponseAt;
    if (previousResponseAt !== null) {
      const nextRequestAt = previousResponseAt + yougileActionDelayMs;
      while (performance.now() < nextRequestAt) {
        await new Promise((resolve) => setTimeout(resolve, Math.ceil(nextRequestAt - performance.now())));
      }
    }
    const gapMs = previousResponseAt === null ? null : Math.floor(performance.now() - previousResponseAt);
    try {
      return { response: await fetchRequest(), gapMs };
    } finally {
      lastTaskListResponseAt = performance.now();
    }
  } finally {
    release();
  }
}

export class YougileApiError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly apiMessage?: string,
    readonly responsePreview?: string
  ) {
    super(message);
    this.name = "YougileApiError";
  }
}

function getApiErrorMessage(responseText: string): string | undefined {
  try {
    const value: unknown = JSON.parse(responseText);
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;

    const record = value as Record<string, unknown>;
    const message = [record.message, record.error, record.description]
      .find((candidate): candidate is string => typeof candidate === "string" && candidate.trim().length > 0);
    const cleanedMessage = message?.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 300);
    return cleanedMessage || undefined;
  } catch {
    return undefined;
  }
}

export type YougileClientOptions = {
  retryOnRateLimit?: boolean;
  onRateLimitRetry?: (retry: { attempt: number; maxAttempts: number; delayMs: number }) => void;
};

export class YougileClient {
  /**
   * Ключ кэша, производный от токена. Токены YouGile персональные, поэтому
   * один общий кэш на процесс отдавал бы данные одного сотрудника другому:
   * администратор прогревает список своим токеном, а оператор получает его же.
   * Хеш от самого токена делает ключ естественным — вызывающему коду не нужно
   * таскать userId вместе с клиентом.
   */
  readonly cacheKey: string;

  constructor(
    private readonly token: string,
    private readonly options: YougileClientOptions = {}
  ) {
    this.cacheKey = createHash("sha256").update(token).digest("hex").slice(0, 16);
  }

  async request(path: string, init: RequestInit = {}): Promise<unknown> {
    if (!this.token) {
      throw new Error("YouGile API token is missing");
    }

    const baseUrl = `${config.YOUGILE_API_URL.replace(/\/+$/, "")}/`;
    const relativePath = path.replace(/^\/+/, "");
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.token}`);
    headers.set("Accept", "application/json");

    let response: Response;
    let responseText: string;
    // Повтор только на 429 и только когда он разрешён. Предел нужен обязателен:
    // при залипшем 429 цикл ждал бы по минуте вечно, а воркер очереди с
    // concurrency: 1 остановил бы обработку всех операций. Десять минут ожидания
    // — разумный компромисс: YouGile сбрасывает счётчик быстрее, а зависание
    // недопустимо.
    const maxRateLimitRetries = 10;
    let rateLimitRetries = 0;
    const url = new URL(relativePath, baseUrl);
    const isTaskListRequest = relativePath.split("?", 1)[0] === "task-list";
    const taskListPage = isTaskListRequest ? {
      offset: readPageParameter(url.searchParams.get("offset")),
      limit: readPageParameter(url.searchParams.get("limit")),
      columnFiltered: url.searchParams.has("columnId")
    } : null;
    while (true) {
      const fetchRequest = () => fetch(url, {
        ...init,
        headers,
        signal: init.signal ?? AbortSignal.timeout(15_000)
      });
      if (taskListPage) {
        const page = await requestTaskList(fetchRequest);
        response = page.response;
        taskListLogger?.info({
          ...taskListPage,
          gapMs: page.gapMs,
          statusCode: response.status,
          retryAfter: readRetryAfter(response.headers.get("Retry-After"))
        }, "YouGile task-list response");
      } else {
        response = await fetchRequest();
      }
      responseText = await response.text();
      if (response.status !== 429 || !this.options.retryOnRateLimit) break;
      if (rateLimitRetries >= maxRateLimitRetries) {
        throw new YougileApiError(
          `YouGile kept rate limiting the request after ${maxRateLimitRetries} retries`,
          429,
          isTaskListRequest ? undefined : getApiErrorMessage(responseText),
          isTaskListRequest ? undefined : responseText.slice(0, 1000)
        );
      }
      rateLimitRetries += 1;
      const delayMs = 60_000;
      this.options.onRateLimitRetry?.({ attempt: rateLimitRetries, maxAttempts: maxRateLimitRetries, delayMs });
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    if (!response.ok) {
      throw new YougileApiError(
        `YouGile request failed with HTTP ${response.status}`,
        response.status,
        isTaskListRequest ? undefined : getApiErrorMessage(responseText),
        isTaskListRequest ? undefined : responseText.slice(0, 1000)
      );
    }

    if (!responseText) return undefined;

    try {
      return JSON.parse(responseText);
    } catch {
      throw new Error("YouGile returned an invalid JSON response");
    }
  }
}
