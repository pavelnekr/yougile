import assert from "node:assert/strict";
import { actSummaryColumns, vbrMontageError } from "../src/modules/coordination/letter-xlsx.js";

test("ВБР сверяет монтаж во всех строках при выборе нескольких АВР", () => {
  const entry = (avrNumber: string, ...values: string[]) => ({
    avrNumber, workRows: values.map(value => actSummaryColumns.map(column => column === "Монтаж" ? value : ""))
  });
  const first = entry("10", "Группа А", " группа  А ");
  assert.equal(vbrMontageError([first, entry("11", "ГРУППА А")]), undefined);
  assert.match(vbrMontageError([first, entry("11", "Группа А", "Группа Б")]) ?? "", /группа б.*11/);
  assert.match(vbrMontageError([first, entry("11", "")]) ?? "", /Не заполнено.*11/);
  assert.equal(vbrMontageError([entry("10", "А", "Б")]), undefined);
});
import test from "node:test";
import { buildLetter, parseLetterSource } from "../src/modules/coordination/letter.js";

test("ВБР отбирает строки по классификации и статусу в одной строке", async () => {
  const { default: ExcelJS } = await import("exceljs");
  const { parseActWorkbook, VbrColumnsError, vbrColumns } = await import("../src/modules/coordination/letter-xlsx.js");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("2026 г");
  sheet.addRows([
    ["№", "ID УС", "Классификация оборудования", "Статус передачи оборуд-я в ДЦОА", "Оператор", "Город", "Адрес"],
    ["10", "001", "Прочее", "Передача не требуется", "ИП Филичева Н.С", "Владивосток", "ул. Жигура, д. 52 стр.2"],
    ["10", "001", "Основное оборудование", "Передача не требуется"],
    ["11", "002", "Основное оборудование", "Требуется"],
    ["11", "002", "Иное", "Передача не требуется"]
  ]);
  const parse = async () => parseActWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()), true);
  const [matched, unmatched] = await parse();
  assert.deepEqual(matched.vbrRows?.[0].slice(vbrColumns.indexOf("Оператор")), ["ИП Филичева Н.С", "Владивосток", "ул. Жигура, д. 52 стр.2"]);
  assert.deepEqual(matched.vbrRows?.map((row) => [row[vbrColumns.indexOf("Классификация оборудования")], row[vbrColumns.indexOf("Статус передачи оборуд-я в ДЦОА")]]), [
    ["Прочее", "Передача не требуется"], ["Основное оборудование", "Передача не требуется"]
  ]);
  assert.equal(unmatched.avrNumber, "11");
  assert.equal(unmatched.vbrRows?.length ?? 0, 0);
  sheet.getCell("D1").value = "";
  await assert.rejects(parse(), VbrColumnsError);
});

test("извлекает номер АВР, площадку, оборудование и шаги из HTML", () => {
  const html = `
    <p>Исх-123/456</p><p>ID: 00123 В случае необходимости</p>
    <table><tr><th>№</th><th>Наименование</th></tr><tr><td>1</td><td>Маршрутизатор &amp; модуль</td></tr></table>
    <table><tr><td>Этап работ</td><td>Регламентное время</td></tr><tr><td>Замена оборудования</td><td>30 мин.</td></tr></table>`;

  assert.deepEqual(parseLetterSource(html), {
    avrNumber: "456",
    site: "00123",
    equipment: [{ number: "1", name: "Маршрутизатор & модуль" }],
    steps: [{ step: "Замена оборудования", time: "30 мин." }]
  });
});

test("собирает тему и безопасно экранирует данные письма", () => {
  const result = buildLetter({
    avrNumber: "456",
    site: "00123",
    equipment: [{ number: "1", name: "Устройство <новое>" }],
    steps: [{ step: "Проверка & запуск", time: "30 мин." }]
  }, { region: "Москва", contractor: "ООО «Юстас»", workDate: "2026-10-25" });

  assert.equal(result.subject, "Согласование АВР №456 на УС ID00123, Москва");
  assert.match(result.body, /25\.10\.2026/);
  assert.match(result.body, /Устройство &lt;новое&gt;/);
  assert.match(result.body, /Проверка &amp; запуск/);
  assert.deepEqual(result.warnings, []);
});

test("uses editable act variables in the subject and safely escapes them in the body", () => {
  const result = buildLetter({
    avrNumber: "856", site: "4034", equipment: [], steps: []
  }, { region: "", contractor: "", workDate: "" }, {
    subject: "{{warranty}} / {{pgso}}",
    body: "<p>{{warranty}}</p><p>{{pgso}}</p>",
    variables: { warranty: "Гарантия & сервис", pgso: "<ПГСО>\nДоговор" }
  });

  assert.equal(result.subject, "Гарантия & сервис / <ПГСО> Договор");
  assert.equal(result.body, "<p>Гарантия &amp; сервис</p><p>&lt;ПГСО&gt;<br>Договор</p>");
});

test("substitutes the selected signer's name and authority details", () => {
  const result = buildLetter({
    avrNumber: "856", site: "4034", equipment: [], steps: []
  }, { region: "", contractor: "", workDate: "" }, {
    subject: "Подписант {{signerName}}",
    body: "<p>{{signerName}}, № {{signerPowerNumber}} от {{signerPowerDate}} г.</p>",
    variables: {
      warranty: "", pgso: "", activeSigner: 1,
      signers: [
        { name: "Первый подписант", powerNumber: "123", powerDate: "2025-03-15" },
        { name: "Второй подписант", powerNumber: "A&2", powerDate: "2026-05-04" }
      ]
    }
  });
  assert.equal(result.subject, "Подписант Второй подписант");
  assert.equal(result.body, "<p>Второй подписант, № A&amp;2 от 04.05.2026 г.</p>");
});

test("builds all three act letter variants from workbook rows requiring replacement", async () => {
  const { default: ExcelJS } = await import("exceljs");
  const { actReplacementStatus, parseActWorkbook, readActLetterRows, readActSummaryRows } = await import("../src/modules/coordination/letter-xlsx.js");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("АВР");
  sheet.addRows([
    ["№", "№ запроса", "ID УС", "Гарантия / ПГСО", "Наименование оборудования", "Замена не потребовалась",
      "SN демонтированного оборудования", "Наименование оборудования, предоставленного для замены", "S/N предоставленного для замены", "Тип оборудования"],
    ["1", "11", "101", "Гарантия", "Первое", "", "0001"],
    ["1", "11", "101", "Гарантия", "Первое", "", "0001", "Модуль <A>", "0002", " Блок  питания "],
    ["1", "11", "101", "Гарантия", "Первое", "", "0001", "Модуль <A>", "0002", " Блок  питания "],
    ["1", "11", "101", "Гарантия", "Первое", "", "0003"],
    ["1", "11", "101", "ПГСО", "Исключить", "Замена не потребовалась"],
    ["2", "22", "102", "пгсо", "Второе"],
    ["2", "22", "102", "пгсо", "Без замены", "Замена не потребовалась", "", "", "", "БП"],
    ["3", "33", "103", "Гарантия", "Третье"],
    ["3", "33", "103", "ПГСО", "Четвёртое"],
    ["4", "44", "104", "ПГСО", "Без замены", "Замена не потребовалась"],
    ["5", "55", "105", "", "Пятое"]
  ]);
  sheet.getCell("K1").value = "Дата проведения АВР (выезд на УС)";
  sheet.getCell("K7").value = new Date("2026-12-05T00:00:00Z");
  sheet.getCell("K9").value = "6.12.2026";
  sheet.getCell("K10").value = "06.12.2026 г.";
  const entries = await parseActWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));
  assert.equal(actReplacementStatus(entries[0].workRows), "partial");
  assert.equal(actReplacementStatus(entries[2].workRows), "full");
  assert.equal(actReplacementStatus(entries[3].workRows), "none");
  const template = {
    subject: "{{avrNumber}}",
    body: "<p>{{coverage}}</p>",
    variables: {
      warranty: "", pgso: "", pgsoContractNumber: "№ TEST / № 59",
      pgsoDate: "2026-12-08", warrantyDate: "2026-12-03"
    }
  };
  const render = (entry: typeof entries[number]) => {
    const rows = readActLetterRows(entry);
    assert.ok(rows.coverage);
    return buildLetter({
      avrNumber: entry.avrNumber, site: entry.siteNumber, equipment: [], steps: []
    }, entry, template, undefined, rows).body;
  };

  assert.equal(render(entries[0]), "<p>В рамках договора <strong>ГАРАНТИИ</strong> &nbsp;&nbsp;<strong>03.12.2026г.</strong> проведены АВР по запросу №<strong>1</strong> на УС <strong>101</strong>.</p>");
  assert.equal(render(entries[1]), "<p>В рамках договора № <strong>TEST / № 59</strong> &nbsp;&nbsp;<strong>05.12.2026г.</strong> проведены АВР по запросу №<strong>2</strong> на УС <strong>102</strong>.</p>");
  assert.equal(render(entries[2]), "<p>В рамках договора № <strong>TEST / № 59</strong> &nbsp;&nbsp;<strong>06.12.2026г.</strong> и договора <strong>ГАРАНТИИ</strong> &nbsp;&nbsp;<strong>03.12.2026г.</strong> проведены АВР по запросу №<strong>3</strong> на УС <strong>103</strong>.</p>");
  assert.doesNotMatch(render({ ...entries[1], workDate: "" }), /08\.12\.2026|05\.12\.2026/);
  assert.deepEqual(readActLetterRows(entries[0]).equipment, ["Первое"]);
  assert.deepEqual(readActLetterRows(entries[0]).equipmentRows, [
    ["Первое", "0001", "Модуль <A>", "0002"],
    ["Первое", "0003", "", ""]
  ]);
  const summaryRows = readActSummaryRows(entries[0]);
  assert.equal(summaryRows.length, 3);
  assert.ok(summaryRows[0].includes("Модуль <A>"));
  assert.ok(summaryRows[1].includes("0003"));
  assert.ok(summaryRows[2].includes("Замена не потребовалась"));
  const equipmentTable = buildLetter({
    avrNumber: "1", site: "101", equipment: [], steps: []
  }, entries[0], { ...template, body: "{{equipmentTable}}" }, undefined, readActLetterRows(entries[0])).body;
  assert.match(equipmentTable, /<td align="center">1<\/td><td>Первое<\/td><td>0001<\/td><td>Модуль &lt;A&gt;<\/td><td>0002<\/td>/);
  assert.doesNotMatch(equipmentTable, /Исключить/);
  const renderPowerSupply = (entry: typeof entries[number]) => buildLetter({
    avrNumber: entry.avrNumber, site: entry.siteNumber, equipment: [], steps: []
  }, entry, { ...template, body: "<p>Текст письма.</p><p>{{powerSupplyLocation}}</p>" }, undefined, readActLetterRows(entry)).body;
  assert.equal(renderPowerSupply(entries[0]), "<p>Текст письма.</p><p>Расположение БП смотрите в отчете по АВР.</p>");
  assert.equal(renderPowerSupply(entries[1]), "<p>Текст письма.</p>");
  assert.equal(readActLetterRows(entries[3]).rowCount, 0);
  assert.equal(readActLetterRows(entries[4]).coverage, undefined);
});

test("reads defective replacement equipment only for acts on the primary worksheet", async () => {
  const { default: ExcelJS } = await import("exceljs");
  const { parseActWorkbook, readActLetterRows } = await import("../src/modules/coordination/letter-xlsx.js");
  const workbook = new ExcelJS.Workbook();
  const main = workbook.addWorksheet("2026 г");
  main.addRows([
    ["№", "ID УС", "Наименование оборудования"],
    ["802", "001", "Основное оборудование"],
    ["802", "002", "Другая площадка"],
    ["803", "003", "АВР без неисправного ЗИП"]
  ]);
  const defective = workbook.addWorksheet("Получ-е для АВР неиспр ЗИП");
  defective.addRows([
    ["Перечень неисправного ЗИП"],
    ["№ АВР", "ID УС", "Наименование оборудования", "S/N НЕИСПРАВНОГО предоставленного для замены "],
    ["802", "001", "Модуль <A>", 7],
    ["802", "001", "Кабель & разъём", "Z-2"],
    ["802", "002", "Модуль другой площадки", "Z-3"],
    ["802", "", "Нельзя определить площадку", "Z-4"],
    ["804", "004", "АВР отсутствует на основном листе", "Z-5"]
  ]);
  defective.getCell("D3").numFmt = "0000";
  workbook.addWorksheet("Архив").addRows([["№", "ID УС"], ["805", "005"]]);

  const entries = await parseActWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));
  assert.deepEqual(entries.map(({ avrNumber, siteNumber }) => [avrNumber, siteNumber]),
    [["802", "001"], ["802", "002"], ["803", "003"]]);
  assert.equal(entries[0].workRows.length, 1);
  assert.deepEqual(readActLetterRows(entries[1]).defectiveEquipment, [{ name: "Модуль другой площадки", serial: "Z-3" }]);
  const render = (entry: typeof entries[number]) => buildLetter({
    avrNumber: entry.avrNumber, site: entry.siteNumber, equipment: [], steps: []
  }, entry, {
    subject: "{{avrNumber}}",
    body: "<p>Текст письма.</p><div>{{defectiveEquipment}}</div>"
  }, undefined, readActLetterRows(entry)).body;
  assert.equal(render(entries[0]), "<p>Текст письма.</p><div>В процессе проведения работ была выявлена неработоспособность полученного для АВР:<br>1 - Модуль &lt;A&gt; с SN 0007<br>2 - Кабель &amp; разъём с SN Z-2</div>");
  assert.equal(render(entries[2]), "<p>Текст письма.</p>");
});
