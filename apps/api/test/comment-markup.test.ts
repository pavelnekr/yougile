import assert from "node:assert/strict";
import test from "node:test";
import { renderCommentForYougile } from "../src/lib/comment-markup.js";

test("обычный комментарий передаётся без HTML", () => {
  assert.deepEqual(renderCommentForYougile("План работ готов"), { text: "План работ готов" });
});

test("жирная разметка сохраняет чистый текст и экранирует HTML", () => {
  assert.deepEqual(renderCommentForYougile("**Важно**: <проверить> & подтвердить"), {
    text: "Важно: <проверить> & подтвердить",
    textHtml: "<p><b>Важно</b>: &lt;проверить&gt; &amp; подтвердить</p>"
  });
});

test("незакрытая разметка остаётся без изменений", () => {
  assert.deepEqual(renderCommentForYougile("Текст **без конца"), { text: "Текст **без конца" });
});

test("подпись ссылки, жирный текст и перенос строки передаются вместе", () => {
  assert.deepEqual(renderCommentForYougile("**Важно**\n[Инструкция <1>](https://example.com/guide(v2)?a=1&b=2)"), {
    text: "Важно\nИнструкция <1>",
    textHtml: '<p><b>Важно</b><br/><a href="https://example.com/guide(v2)?a=1&amp;b=2">Инструкция &lt;1&gt;</a></p>'
  });
});

test("недопустимые адреса и незавершённые ссылки остаются текстом", () => {
  const comment = "[Ссылка](javascript:alert(1)) [Плохой адрес](https://%) [Незакрытая](https://example.com";
  assert.deepEqual(renderCommentForYougile(comment), { text: comment });
});

test("кавычки в адресе не разрывают HTML-атрибут", () => {
  assert.deepEqual(renderCommentForYougile('[Ссылка](https://example.com/"title")'), {
    text: "Ссылка",
    textHtml: '<p><a href="https://example.com/%22title%22">Ссылка</a></p>'
  });
});

test("ссылка распознаётся с экранированными внешними скобками", () => {
  assert.deepEqual(renderCommentForYougile("[Статья]\\(https://example.com/page#section(v2)\\)"), {
    text: "Статья",
    textHtml: '<p><a href="https://example.com/page#section(v2)">Статья</a></p>'
  });
});

test("сохраняется скобка в якоре Confluence при вставке адреса на отдельной строке", () => {
  const address = "https://confluence.example.com/pages/viewpage.action?pageId=123&spaceKey=SPC#id-NetFlow(%D1%82%D0%B5%D1%81%D1%82)";
  assert.deepEqual(renderCommentForYougile("См. [статью]\n(" + address), {
    text: "См. статью",
    textHtml: '<p>См. <a href="' + address.replace("&", "&amp;") + '">статью</a></p>'
  });
});
