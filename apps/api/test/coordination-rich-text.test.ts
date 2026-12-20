import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import Fastify from "fastify";
import JSZip from "jszip";
process.env.DATABASE_URL ??= "postgresql://localhost/test";
process.env.REDIS_URL ??= "redis://localhost:6379";
process.env.JWT_SECRET ??= "test-only-secret-for-rich-text-tests";
process.env.YOUGILE_API_URL ??= "https://example.test";

const { registerCoordinationRoutes } = await import("../src/modules/coordination/routes.js");
const { buildEquipmentReturnAct } = await import("../src/modules/coordination/equipment-return.js");
const { embedMailImages, loadLetterTemplate, sanitizeLetterTemplateBody } = await import("../src/modules/coordination/service.js");

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=";
const html = '<h2 style="text-align:center;color:#123456;background-color:#eeffee;position:fixed">Заголовок</h2>' +
  '<p><strong>Текст</strong><a href="https://example.test/">Ссылка</a><a href="jav&#97;script:alert(1)">опасно</a></p>' +
  '<table onclick="bad()"><tr><td>Ячейка</td></tr></table><img src="' + png + '" onerror="bad()">' +
  '<img src="data:image/svg+xml;base64,abc"><iframe src="https://example.test/">frame</iframe><script>bad()</script>';
const expectedSafe = /<h2 style="text-align:center;color:#123456;background-color:#eeffee">Заголовок/;
const unsafe = /javascript|onclick|onerror|position:|iframe|<script|bad\(\)|image\/svg/i;
const path = "/api/coordination/acts/equipment-return-template";
const settings = {
  numberFormat: "{{region}}-{{site}}/{{avrNumber}}-В",
  paragraphs: ["Заголовок", "Текст", "Текст", "Текст", "Текст"],
  formattedParagraphs: [html, "<div><em>Вводная часть</em></div>", "<div><strong>Список оборудования</strong></div>", "<ol><li>Первый</li><li>Второй</li></ol>", ""]
};

test("rich text sanitizer preserves formatting and removes executable content", () => {
  const safe = sanitizeLetterTemplateBody(html, true);
  assert.match(safe, expectedSafe);
  assert.match(safe, /<table>/);
  assert.match(safe, /data:image\/png;base64,/);
  assert.match(safe, /href="https:\/\/example.test\/"/);
  assert.doesNotMatch(safe, unsafe);
});

test("equipment return form validates, persists sanitized HTML and renders preview", async (t) => {
  let stored: { value: unknown } | undefined;
  const prisma = {
    appSetting: {
      async upsert({ create }: { create: { value: unknown } }) { stored = create; },
      async findUnique() { return stored; }
    }
  } as unknown as PrismaClient;
  const server = Fastify();
  t.after(() => server.close());
  server.addHook("preHandler", async (request) => {
    request.sessionUser = { id: "test", login: "test", role: "ADMIN", workspaces: ["COORDINATION"] } as typeof request.sessionUser;
  });
  await registerCoordinationRoutes(server, prisma);
  const response = await server.inject({ method: "PUT", url: path, payload: settings });
  assert.equal(response.statusCode, 200, response.body);
  const get = await server.inject({ method: "GET", url: path });
  assert.equal(get.statusCode, 200, get.body);
  const { formattedParagraphs } = get.json();
  assert.deepEqual(stored?.value, response.json());
  assert.match(formattedParagraphs[0], expectedSafe);
  assert.doesNotMatch(formattedParagraphs[0], unsafe);

  const preview = await server.inject({ method: "POST", url: path + "/preview", payload: get.json() });
  assert.equal(preview.statusCode, 200, preview.body);
  assert.match(preview.json().html, expectedSafe);
  assert.doesNotMatch(preview.json().html, unsafe);
  assert.doesNotMatch(preview.json().html, /ActSection/);
  assert.match(preview.json().html, /<em>Вводная часть<\/em>/);
  assert.match(preview.json().html, /<strong>Список оборудования<\/strong>/);

  const old = await server.inject({ method: "PUT", url: path, payload: {
    numberFormat: settings.numberFormat, paragraphs: settings.paragraphs
  } });
  assert.equal(old.statusCode, 200, old.body);
  assert.deepEqual(old.json().paragraphs, settings.paragraphs);
});

test("DOCX contains a native table, hyperlink and embedded image", async () => {
  const buffer = await buildEquipmentReturnAct({ region: "ФО", siteNumber: "001", avrNumber: "2", returnEquipment: [] }, settings);
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file("word/document.xml")!.async("string");
  const links = await zip.file("word/_rels/document.xml.rels")!.async("string");
  assert.match(xml, /<w:jc w:val="center"/);
  assert.match(xml, /<w:shd[^>]+w:fill="eeffee"/);
  assert.match(xml, /<w:hyperlink r:id="rIdActRich1"/);
  assert.match(xml, /<w:tbl>.*Ячейка/s);
  assert.match(await zip.file("word/numbering.xml")!.async("string"), /w:numFmt w:val="decimal"/);
  assert.match(xml, /<w:numPr>.*Первый/s);
  assert.match(xml, /<a:blip r:embed="rIdActRich2"/);
  assert.match(links, /Target="https:\/\/example.test\/"/);
  assert.ok(zip.file("word/media/act-rich-2.png"));
  assert.doesNotMatch(xml, unsafe);
});

test("approval template stores sanitized formatting and prepares inline attachments", async (t) => {
  let stored: { value: unknown } | undefined;
  const prisma = {
    appSetting: {
      async upsert({ create }: { create: { value: unknown } }) { stored = create; },
      async findUnique() { return stored; }
    }
  } as unknown as PrismaClient;
  const server = Fastify();
  t.after(() => server.close());
  server.addHook("preHandler", async (request) => {
    request.sessionUser = { id: "test", login: "test", role: "ADMIN", workspaces: ["COORDINATION"] } as typeof request.sessionUser;
  });
  await registerCoordinationRoutes(server, prisma);
  const response = await server.inject({
    method: "PUT", url: "/api/coordination/template", payload: {
      subject: "АВР {{avrNumber}}",
      body: html + '<p>{{equipmentList}}</p>'
    }
  });
  assert.equal(response.statusCode, 200, response.body);
  const saved = await loadLetterTemplate(prisma);
  assert.deepEqual(stored?.value, saved);
  assert.match(saved.body, expectedSafe);
  assert.match(saved.body, /\{\{equipmentList\}\}/);
  assert.doesNotMatch(saved.body, unsafe);
  const inline = embedMailImages(saved.body);
  assert.match(inline.body, /src="cid:/);
  assert.equal(inline.attachments.length, 1);
  assert.equal(inline.attachments[0].contentType, "image/png");
});
