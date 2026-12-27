import { z } from "zod";

// Три подрядчика из формы n8n-воркфлоу. Список закрыт: тема и текст письма
// подставляют имя дословно, и свободный ввод плодил бы опечатки в письмах.
export const contractorOptions = [
  "ООО «Юстас»",
  "ФГУП «НПП Гамма»",
  "ООО «РТК-Сервис»"
] as const;

export const contractorSchema = z.enum(contractorOptions);

// Дата приходит из <input type="date"> значениями вида 2026-10-15.
const workDateSchema = z.string().trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Дата работ должна быть в формате ГГГГ-ММ-ДД.")
  .refine((value) => Number.isFinite(new Date(`${value}T00:00:00`).getTime()), "Укажите корректную дату работ.");

export const previewFieldsSchema = z.object({
  region: z.string().trim()
    .min(1, "Укажите регион.")
    .max(200, "Регион не должен превышать 200 символов."),
  contractor: contractorSchema,
  workDate: workDateSchema
});

const emailSchema = z.string().trim()
  .min(1, "Адрес не может быть пустым.")
  .max(254, "Адрес слишком длинный.")
  .email("Проверьте адрес электронной почты.");

export const equipmentReturnSendSchema = z.object({ recipient: emailSchema });

const actEmployeeSchema = z.object({
  name: z.string().trim().min(1, "Укажите имя сотрудника.").max(120),
  email: emailSchema,
  signature: z.string().trim().max(450000, "Подпись с изображениями превышает допустимый размер.").optional(),
  mailTemplate: z.string().trim().max(450000).optional(),
  mailTemplateFormat: z.enum(["text", "html"]).default("text")
});

export const actDefaultsSchema = z.object({
  employees: z.array(actEmployeeSchema.nullable()),
  activeEmployee: z.number().int().nonnegative().nullable()
}).refine(({ employees, activeEmployee }) => activeEmployee === null || Boolean(employees[activeEmployee]),
  "Заполните имя и email активного сотрудника.");

export type ActDefaults = z.infer<typeof actDefaultsSchema>;

// Письмо после предпросмотра: адресаты, тема и тело редактируются оператором до отправки.
// Тело — HTML (письмо формируется таблицами), поэтому верхняя граница щедрая,
// но ограничена, чтобы в одном запросе нельзя было перегрузить SMTP-сервер.
const letterSendFields = z.object({
  siteNumber: z.string().trim().min(1, "Не найден номер площадки для определения адресатов.").max(64).regex(/^\d+$/, "Номер площадки должен состоять из цифр."),
  recipients: z.array(emailSchema).min(1, "Укажите хотя бы одного адресата в поле «Кому».").max(50, "Можно указать не больше 50 адресатов.")
    .refine((items) => new Set(items.map((item) => item.toLowerCase())).size === items.length, "Адреса в поле «Кому» не должны повторяться."),
  cc: z.array(emailSchema).max(50, "Можно указать не больше 50 адресатов в копии.").default([])
    .refine((items) => new Set(items.map((item) => item.toLowerCase())).size === items.length, "Адреса в копии не должны повторяться."),
  subject: z.string().trim()
    .min(1, "Укажите тему письма.")
    .max(500, "Тема не должна превышать 500 символов."),
  body: z.string().trim()
    .min(1, "Текст письма пуст.")
    .max(750_000, "Текст письма не должен превышать 750 000 символов.")
});

export const savedActIdSchema = z.string().regex(/^[a-f0-9]{64}$/, "Выберите сохранённый АВР.");
export const actLetterDraftSchema = letterSendFields.pick({ subject: true, body: true });
export const actLetterAddressDraftSchema = z.object({
  to: z.string().max(3000),
  cc: z.string().max(3000)
});

function validateSeparateRecipientLists(value: { recipients: string[]; cc: string[] }, context: z.RefinementCtx) {
  const to = new Set(value.recipients.map((item) => item.toLowerCase()));
  if (value.cc.some((item) => to.has(item.toLowerCase()))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["cc"], message: "Один адрес не может одновременно находиться в полях «Кому» и «Копия»." });
  }
}

export const sendActLetterSchema = letterSendFields.extend({ actId: savedActIdSchema })
  .superRefine(validateSeparateRecipientLists);
export const sendReturnActMailSchema = letterSendFields.pick({ subject: true, body: true, recipients: true, cc: true })
  .superRefine(validateSeparateRecipientLists);
export const sendLetterSchema = letterSendFields.extend({
  directoryImportedAt: z.string().datetime("Обновите предпросмотр перед отправкой.")
}).superRefine(validateSeparateRecipientLists);

export const mailRecipientsSchema = z.object({
  recipients: z.array(emailSchema)
    .min(1, "Укажите хотя бы одного получателя.")
    .max(20, "Можно сохранить не больше 20 получателей.")
    .refine(
      (items) => new Set(items.map((item) => item.toLowerCase())).size === items.length,
      "Адреса получателей не должны повторяться."
    )
});

export const coordinationCcRecipientsSchema = z.object({
  recipients: z.array(emailSchema).max(20, "Можно добавить не больше 20 адресов в копию.")
    .refine((items) => new Set(items.map((item) => item.toLowerCase())).size === items.length, "Адреса в копии не должны повторяться.")
});

export const returnMailTemplateSchema = z.object({
  subject: z.string().trim().min(1, "Введите тему письма.").max(500)
    .regex(/^[^\r\n]+$/, "Тема письма должна быть в одну строку.")
    .default("Актирование АВР {{avrNumber}}, УС {{site}} возврат"),
  body: z.string().trim().min(1, "Введите текст письма.").max(450000),
  cc: coordinationCcRecipientsSchema.shape.recipients.default([])
});

const actLetterSignerSchema = z.object({
  name: z.string().trim().max(150),
  powerNumber: z.string().trim().max(150),
  powerDate: z.string().date("Укажите корректную дату доверенности.").or(z.literal("")).optional(),
  powerYear: z.string().trim().regex(/^\d{4}$/).or(z.literal("")).optional()
});

export const actLetterVariablesSchema = z.object({
  warranty: z.string().trim().max(2000),
  pgso: z.string().trim().max(2000),
  pgsoContractNumber: z.string().trim().max(150).optional(),
  pgsoDate: z.string().date().or(z.literal("")).optional(),
  warrantyDate: z.string().date().or(z.literal("")).optional(),
  signers: z.tuple([actLetterSignerSchema, actLetterSignerSchema]).optional(),
  activeSigner: z.union([z.literal(0), z.literal(1)]).optional()
});

export const letterTemplateSchema = z.object({
  subject: z.string().trim().min(1, "Шаблон темы письма не может быть пустым.").max(500),
  body: z.string().trim().min(1, "Шаблон письма не может быть пустым.").max(500_000, "Шаблон письма не должен превышать 500 000 символов.")
});

// Параметры SMTP раздела «Согласование/Оповещение». Живут в AppSetting и
// редактируются в «Конфигурации портала» → «Оповещения»; пустой host означает,
// что отправка отключена. Пароль в ответах API не возвращается, только флаг
// passwordSet; пустое поле при сохранении означает «оставить текущий пароль».
export const smtpSettingsSchema = z.object({
  host: z.string().trim().max(255, "Сервер не должен превышать 255 символов."),
  port: z.coerce.number()
    .int("Порт должен быть целым числом.")
    .min(1, "Порт должен быть от 1 до 65535.")
    .max(65535, "Порт должен быть от 1 до 65535."),
  user: z.string().trim().max(255, "Логин не должен превышать 255 символов."),
  password: z.string().max(255, "Пароль не должен превышать 255 символов."),
  from: z.string().trim().max(254, "Адрес отправителя слишком длинный.")
});

export type PreviewFields = z.infer<typeof previewFieldsSchema>;
export type SendLetter = z.infer<typeof sendLetterSchema>;
export type SmtpSettingsInput = z.infer<typeof smtpSettingsSchema>;
