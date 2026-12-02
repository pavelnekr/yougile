import assert from "node:assert/strict";
import test from "node:test";
import { fetchSiteLists } from "../src/modules/sites/service.js";

test("filtered task lists refresh plan and AVR, including engineer totals", async () => {
  const firstPage = [
    { id: "plan", columnId: "plan-column", title: "00160 План", assigned: ["engineer"] },
    ...Array.from({ length: 999 }, (_, i) => ({ id: `other-${i}`, columnId: "plan-column", title: "Без номера" }))
  ];
  const secondPage = [
    ...Array.from({ length: 598 }, (_, i) => ({ id: `page-two-${i}`, columnId: "plan-column", title: "Без номера" })),
    { id: "deleted", columnId: "plan-column", title: "12346 Удалена", deleted: true },
    { id: "plan-only", columnId: "plan-column", title: "Без номера" }
  ];
  const avrPage = [
    { id: "avr", columnId: "avr-column", title: "00161 Площадка", assigned: ["engineer"] },
    { id: "avr-only", columnId: "avr-column", title: "Без номера" },
    { id: "archived", columnId: "avr-column", title: "12345 Архив", archived: true }
  ];
  const requests: string[] = [];
  const client = {
    cacheKey: "site-lists-pagination",
    async request(path: string) {
      requests.push(path);
      switch (path) {
        case "task-list?columnId=plan-column&limit=1000&offset=0":
          return { paging: { offset: 0, next: true }, content: firstPage };
        case "task-list?columnId=plan-column&limit=1000&offset=1000":
          return { paging: { offset: 1000, next: false }, content: secondPage };
        case "task-list?columnId=empty&limit=1000&offset=0":
          return { paging: { offset: 0, next: false }, content: [] };
        case "task-list?columnId=avr-column&limit=1000&offset=0":
          return { paging: { offset: 0, next: false }, content: avrPage };
        case "users?limit=1000&offset=0":
          return {
            paging: { offset: 0, count: 1, limit: 1000, next: false },
            content: [{ id: "engineer", realName: "Инженер" }]
          };
        default:
          throw new Error(`Unexpected request: ${path}`);
      }
    }
  };

  const result = await fetchSiteLists(client, "plan-column", [
    { id: "empty", name: "Пустой столбец" },
    { id: "avr-column", name: "Дежурный АВР" }
  ]);
  assert.deepEqual(requests, [
    "task-list?columnId=plan-column&limit=1000&offset=0",
    "task-list?columnId=plan-column&limit=1000&offset=1000",
    "task-list?columnId=empty&limit=1000&offset=0",
    "task-list?columnId=avr-column&limit=1000&offset=0",
    "users?limit=1000&offset=0"
  ]);
  assert.deepEqual(result.plannedSites.map((site) => site.siteNumber), ["00160"]);
  assert.deepEqual(result.avrData.columns.map((column) => [column.id, column.sites.length]), [
    ["empty", 0], ["avr-column", 2]
  ]);
  assert.deepEqual(result.avrData.items.map((site) => site.siteNumber), ["", "00161"]);
  assert.equal(result.avrData.total, 2);
  assert.deepEqual(result.avrData.engineerAssignments, [{
    userId: "engineer",
    name: "Инженер",
    siteCount: 2,
    sites: [
      { siteNumber: "00160", title: "00160 План", source: "Фильтрация", columnName: null },
      { siteNumber: "00161", title: "00161 Площадка", source: "АВР", columnName: "Дежурный АВР" }
    ]
  }]);
});

test("an incomplete pagination rejects the refresh", async () => {
  const client = {
    cacheKey: "site-lists-incomplete",
    async request() {
      return { paging: { offset: 0, next: true }, content: [] };
    }
  };

  await assert.rejects(fetchSiteLists(client, "plan-column", []), /pagination did not advance/);
});
