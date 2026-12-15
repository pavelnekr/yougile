import { Fragment, type ReactNode } from "react";

// Разметка предпросмотра соответствует формату отправки в API.
const markupPattern = /\*\*([\s\S]+?)\*\*|\[([^[\]\r\n]+)\][ \t\r\n]*\\?\((?:(https?:\/\/(?:[^\s()<>\\]|\([^\s()<>\\]*\))+)\\?\)|(https?:\/\/[^\s()<>\\]+#[^\s()<>\\]*\([^\s()<>\\]+\))(?=\s|$))/gi;

export function renderCommentMarkup(text: string): ReactNode {
  const parts: ReactNode[] = [];
  let cursor = 0;

  for (const match of text.matchAll(markupPattern)) {
    const [source, bold, label, address, confluenceAddress] = match;
    parts.push(text.slice(cursor, match.index));
    cursor = match.index! + source.length;

    if (bold !== undefined) {
      parts.push(<strong key={match.index}>{bold}</strong>);
      continue;
    }

    try {
      const url = new URL(address ?? confluenceAddress);
      parts.push(<a key={match.index} href={url.href} target="_blank" rel="noopener noreferrer">{label}</a>);
    } catch {
      parts.push(source);
    }
  }

  parts.push(text.slice(cursor));
  return <Fragment>{parts}</Fragment>;
}
