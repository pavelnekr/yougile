// Поддерживаем жирный текст и подписи ссылок. В адресе допускаются пары скобок.
const markupPattern = /\*\*([\s\S]+?)\*\*|\[([^[\]\r\n]+)\]\((https?:\/\/(?:[^\s()<>\\]|\([^\s()<>\\]*\))+)\)/gi;

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export type YougileCommentMessage = {
  text: string;
  textHtml?: string;
};

export function renderCommentForYougile(comment: string): YougileCommentMessage {
  let text = "";
  let html = "";
  let cursor = 0;
  let formatted = false;

  for (const match of comment.matchAll(markupPattern)) {
    const [source, bold, label, address] = match;
    const before = comment.slice(cursor, match.index);
    text += before;
    html += escapeHtml(before);
    cursor = match.index! + source.length;

    if (bold !== undefined) {
      text += bold;
      html += `<b>${escapeHtml(bold)}</b>`;
      formatted = true;
      continue;
    }

    try {
      const url = new URL(address);
      text += label;
      html += `<a href="${escapeHtml(url.href)}">${escapeHtml(label)}</a>`;
      formatted = true;
    } catch {
      text += source;
      html += escapeHtml(source);
    }
  }

  if (!formatted) return { text: comment };
  const rest = comment.slice(cursor);
  html += escapeHtml(rest);
  return {
    text: text + rest,
    textHtml: `<p>${html.replace(/\r?\n/g, "<br/>")}</p>`
  };
}
