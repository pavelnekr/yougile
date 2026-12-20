const tags = new Set("p div br h1 h2 h3 h4 h5 h6 b strong i em u s strike del span font a img ul ol li blockquote hr table caption thead tbody tfoot tr th td sub sup".split(" "));
const discarded = new Set("script style iframe object embed svg math template noscript head".split(" "));
const attributes: Record<string, Record<string, RegExp>> = {
  a: { href: /^(?:https?:\/\/|mailto:)[^\s]+$/i },
  img: {
    src: /^(?:https:\/\/[^\s]+|data:image\/(?:png|jpeg|gif);base64,[a-z\d+/]+={0,2})$/i,
    alt: /^[\s\S]*$/,
    height: /^[1-9]\d{0,3}$/,
    width: /^[1-9]\d{0,3}$/
  },
  font: { face: /^[\w "'-]+(?:,\s*[\w "'-]+)*$/, size: /^[1-7]$/, color: /^(?:#[\da-f]{3,6}|[a-z]{1,20})$/i },
  table: { border: /^\d{1,2}$/, cellpadding: /^\d{1,2}$/, cellspacing: /^\d{1,2}$/ },
  td: { align: /^(?:left|center|right)$/i, colspan: /^[1-9]\d?$/, rowspan: /^[1-9]\d?$/ },
  th: { align: /^(?:left|center|right)$/i, colspan: /^[1-9]\d?$/, rowspan: /^[1-9]\d?$/ }
};

const color = /^(?:#[\da-f]{3}|#[\da-f]{6}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|[a-z]{1,20})$/i;
const styles: Record<string, RegExp> = {
  color,
  "background-color": color,
  "font-size": /^\d+(?:\.\d+)?(?:pt|px|em|rem|%)$/i,
  "font-family": attributes.font.face,
  "font-weight": /^(?:normal|bold|[1-9]00)$/i,
  "font-style": /^(?:normal|italic|oblique)$/i,
  "text-decoration": /^(?:underline|line-through)(?: (?:underline|line-through))?$/i,
  "text-align": /^(?:left|center|right|justify)$/i,
  "margin-left": /^\d{1,3}(?:\.\d+)?(?:pt|px|em)$/i,
  "padding-left": /^\d{1,3}(?:\.\d+)?(?:pt|px|em)$/i
};

export function sanitizeEditorHtml(html: string, allowSectionBreaks = false, allowImages = true) {
  const input = document.createElement("template");
  input.innerHTML = html;
  const output = document.createElement("template");

  const append = (node: Node, parent: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.appendChild(document.createTextNode(node.textContent ?? ""));
      return;
    }
    if (!(node instanceof Element) || node.namespaceURI !== "http://www.w3.org/1999/xhtml") return;
    const tag = node.localName;
    if (discarded.has(tag) || (tag === "img" && !allowImages)) return;
    if (!tags.has(tag)) {
      for (const child of node.childNodes) append(child, parent);
      return;
    }
    const clean = document.createElement(tag);
    for (const [name, pattern] of Object.entries(attributes[tag] ?? {})) {
      const value = node.getAttribute(name)?.trim();
      if (value && !value.includes("{{") && pattern.test(value) && value.length <= 350000) clean.setAttribute(name, value);
    }
    if (tag === "img" && !clean.hasAttribute("src")) return;
    const tableStyles: Record<string, RegExp> = {
      width: /^\d{1,4}(?:px|%)$/,
      border: /^1px solid (?:#[a-f\d]{3,6}|rgb\(\s*\d{1,3},\s*\d{1,3},\s*\d{1,3}\))$/i,
      "border-collapse": /^collapse$/
    };
    const allowedStyles = ["table", "td", "th"].includes(tag) ? { ...styles, ...tableStyles } : styles;
    const css = node.getAttribute("style") ?? "";
    for (const declaration of css.split(";")) {
      const [property, value] = declaration.split(":").map((part) => part.trim());
      const name = property.toLowerCase();
      if (value && Object.prototype.hasOwnProperty.call(allowedStyles, name) && allowedStyles[name].test(value)) clean.style.setProperty(name, value);
    }
    if (allowSectionBreaks && tag === "div" && node.hasAttribute("data-act-break")) {
      clean.setAttribute("data-act-break", "");
      clean.contentEditable = "false";
      clean.textContent = "———";
    } else {
      for (const child of node.childNodes) append(child, clean);
    }
    parent.appendChild(clean);
  };
  for (const node of input.content.childNodes) append(node, output.content);
  return output.innerHTML;
}
