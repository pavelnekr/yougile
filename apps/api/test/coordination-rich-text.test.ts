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
const { buildEquipmentReturnAct, equipmentReturnActToHtml, replaceReturnDocumentBody, validateEquipmentReturnDocx } = await import("../src/modules/coordination/equipment-return.js");
const { buildLetterFromDocx, embedMailImages, loadLetterTemplate, sanitizeLetterTemplateBody } = await import("../src/modules/coordination/service.js");

test("сохраняет ручные переносы и пустые абзацы из таблицы Word в письме АВР", async () => {
  const docx = new JSZip();
  docx.file("word/document.xml", `
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body><w:tbl><w:tr>
        <w:tc>
          <w:p><w:r><w:t>Линия &lt;LAN&gt;</w:t><w:br/><w:t>Линия WAN</w:t></w:r></w:p>
          <w:p/>
          <w:p><w:r><w:t>Резерв LAN</w:t></w:r></w:p>
          <w:p><w:r><w:t>Резерв WAN</w:t></w:r></w:p>
        </w:tc>
        <w:tc><w:p><w:r><w:t>20 мин.</w:t><w:br/><w:t>на этап</w:t></w:r></w:p></w:tc>
      </w:tr></w:tbl></w:body>
    </w:document>`);

  const letter = await buildLetterFromDocx(await docx.generateAsync({ type: "nodebuffer" }), {
    region: "Москва", contractor: "Подрядчик", workDate: "2026-10-25"
  });

  assert.equal(letter.extracted.stepsCount, 1);
  assert.match(letter.body, /Линия &lt;LAN&gt;<br>Линия WAN<br><br>Резерв LAN<br>Резерв WAN/);
  assert.match(letter.body, /20 мин\.<br>на этап/);
});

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
  const returnEquipment = [{ name: "Источник электропитания", serial: "100822", receivedDate: "", transferActNumber: "" }];
  const buffer = await buildEquipmentReturnAct({ region: "ФО", siteNumber: "001", avrNumber: "2", returnEquipment }, settings);
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file("word/document.xml")!.async("string");
  const links = await zip.file("word/_rels/document.xml.rels")!.async("string");
  assert.match(xml, /Источник электропитания<\/w:t><w:br\s*\/><w:t[^>]*>SN 100822<\/w:t>/);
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

test("return document text edits preserve the Word package and validate as an upload", async () => {
  const buffer = await buildEquipmentReturnAct({ region: "ФО", siteNumber: "001", avrNumber: "2", returnEquipment: [] }, settings);
  const editorHtml = await equipmentReturnActToHtml(buffer);
  assert.match(editorHtml, /<table>/);
  const updated = await replaceReturnDocumentBody(buffer, `<p>Новый первый абзац</p>${editorHtml.replace("Вводная часть", "Уточнённая вводная часть")}`);
  assert.ok(updated);
  const preview = await validateEquipmentReturnDocx(updated, 4 * 1024 * 1024);
  assert.match(preview, /Новый первый абзац[\s\S]*Уточнённая вводная часть/);
  assert.match(preview, /<table>/);
  const zip = await JSZip.loadAsync(updated);
  assert.ok(zip.file("word/media/act-rich-2.png"));
  const resaved = await replaceReturnDocumentBody(updated, preview);
  assert.ok(resaved);
  const savedZip = await JSZip.loadAsync(resaved);
  const relationships = await savedZip.file("word/_rels/document.xml.rels")!.async("string");
  const ids = [...relationships.matchAll(/\bId="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  await assert.rejects(validateEquipmentReturnDocx(updated, 128));
  await assert.rejects(validateEquipmentReturnDocx(Buffer.from("invalid document"), 4 * 1024 * 1024));
});

test("return document formatting survives DOCX export and is visible in the preview", async () => {
  const buffer = await buildEquipmentReturnAct({ region: "ФО", siteNumber: "001", avrNumber: "2", returnEquipment: [] }, settings);
  const updated = await replaceReturnDocumentBody(buffer,
    '<p style="text-align:right"><span style="font-family:Arial;font-size:18pt;color:#123456;background-color:#fff09a"><b><i><u><s>Вводная</s></u></i></b></span> часть</p>' +
    '<ul><li>Первая строка</li><li>Вторая строка</li></ul><table><tr><td>Ячейка</td></tr></table>');
  assert.ok(updated);
  const zip = await JSZip.loadAsync(updated);
  const xml = await zip.file("word/document.xml")!.async("string");
  assert.match(xml, /<w:jc w:val="right"/);
  assert.match(xml, /<w:rFonts[^>]+w:ascii="Arial"/);
  assert.match(xml, /<w:sz w:val="36"/);
  assert.match(xml, /<w:b w:val="1".*<w:i w:val="1".*<w:u w:val="single".*<w:strike w:val="1"/s);
  assert.match(xml, /<w:shd[^>]+w:fill="fff09a"/);
  const editor = await equipmentReturnActToHtml(updated);
  assert.match(editor, /text-align:right/);
  assert.match(editor, /text-decoration:underline line-through/);
  assert.match(editor, /font-size:18pt/);
  assert.match(editor, /<ul>.*Первая строка.*Вторая строка/s);
  assert.match(editor, /<table>.*Ячейка/s);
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
