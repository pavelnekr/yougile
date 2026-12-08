import type { KeyboardEvent } from "react";

export function insertLetterLineBreak(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || !event.currentTarget.isContentEditable) return;

  const selection = event.currentTarget.ownerDocument.getSelection();
  const anchor = selection?.anchorNode;
  const element = anchor instanceof Element ? anchor : anchor?.parentElement;
  if (!element || !event.currentTarget.contains(element) || element.closest("li")) return;

  if (event.currentTarget.ownerDocument.execCommand("insertLineBreak")) event.preventDefault();
}
