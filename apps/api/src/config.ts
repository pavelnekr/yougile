import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().url().default("http://localhost:5173"),
  DATABASE_URL: z.string().min(1),
  PRODUCTION_CALENDAR_DATABASE_URL: z.string().default(""),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  // Ключ самостоятельной регистрации в портале. Пустое значение не ломает старт
  // API: регистрация просто отключается (см. isRegistrationKeyEnabled).
  REGISTRATION_KEY: z.string().default(""),
  YOUGILE_API_URL: z.string().url(),
  // NetBox REST API подключается только с сервера. Токен задаётся в окружении
  // API и никогда не передаётся браузеру.
  NETBOX_API_URL: z.string().url().default("http://localhost:8000"),
  NETBOX_API_TOKEN: z.string().trim().default(""),
  NETBOX_API_TOKEN_TYPE: z.enum(["Bearer", "Token"]).default("Bearer"),
  // Ключ подписи короткоживущих токенов встроенных дашбордов Metabase.
  METABASE_SECRET_KEY: z.string().trim().default(""),
  METABASE_INSTANCE_URL: z.string().url().default("https://metabase.dcoa.ru"),
  METABASE_DASHBOARD_ID: z.coerce.number().int().positive().default(72),
  YOUGILE_TOKEN_ENCRYPTION_KEY: z.string().regex(/^(?:[a-fA-F0-9]{64})?$/, "YOUGILE_TOKEN_ENCRYPTION_KEY must be 64 hexadecimal characters").default(""),
  // Значение по умолчанию — нейтральный пример: реальный ID колонки живёт в .env
  // (не коммитится) или в «Конфигурация портала» (таблица AppSetting). Чужой ID
  // в репозиторий не кладём.
  YOUGILE_PLAN_COLUMN_ID: z.string().uuid().default("11111111-1111-4111-8111-111111111111"),
  UPLOAD_MAX_BYTES: z.coerce.number().int().positive().default(10 * 1024 * 1024),
  // SMTP раздела «Согласование/Оповещение». Все значения необязательные: портал
  // стартует и работает без почты, предпросмотр письма доступен, а отправка
  // отдаёт понятную ошибку «SMTP не настроен» (см. modules/coordination).
  // Незащищённый порт (25/587) не требует отдельной переменной: nodemailer
  // сам предлагает STARTTLS, а 465 включает TLS сразу.
  SMTP_HOST: z.string().trim().default(""),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_USER: z.string().default(""),
  SMTP_PASSWORD: z.string().default(""),
  // От кого письмо. Пустое значение — берётся SMTP_USER.
  SMTP_FROM: z.string().trim().default(""),
  // Фоновая проверка DSN выключена, пока не задан отдельный почтовый ящик.
  MAIL_DELIVERY_IMAP_HOST: z.string().trim().default(""),
  MAIL_DELIVERY_IMAP_PORT: z.coerce.number().int().positive().default(993),
  MAIL_DELIVERY_IMAP_USER: z.string().trim().default(""),
  MAIL_DELIVERY_IMAP_PASSWORD: z.string().default(""),
  MAIL_DELIVERY_IMAP_MAILBOX: z.string().trim().min(1).default("INBOX"),
  MAIL_DELIVERY_RETURN_PATH: z.string().trim().refine(value => !value || z.string().email().safeParse(value).success, "Некорректный адрес для DSN").default("")
});

export const config = envSchema.parse(process.env);
