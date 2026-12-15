import { z } from "zod";

const sectionIdSchema = z.string().min(1).max(80);
const templateLabelSchema = z.string().trim().min(1, "Укажите название шаблона.").max(80, "Название не должно превышать 80 символов.");

export const commentTemplateSchema = z.object({
  value: z.string().max(10_000, "Шаблон не должен превышать 10 000 символов."),
  label: templateLabelSchema.optional(),
  sectionId: sectionIdSchema.optional()
});

export const createCommentTemplateSchema = z.object({
  label: templateLabelSchema,
  sectionId: sectionIdSchema.default("other"),
  value: z.string().max(10_000, "Шаблон не должен превышать 10 000 символов.").default("")
});

export const createCommentTemplateSectionSchema = z.object({
  label: z.string().trim().min(1, "Укажите название раздела.").max(80, "Название не должно превышать 80 символов.")
});

export const builtInCommentTemplateTypeSchema = z.enum(["filter", "balancers", "bypasses", "ehw"]);
export const commentTemplateTypeSchema = z.union([
  builtInCommentTemplateTypeSchema,
  z.string().regex(/^custom-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
]);
