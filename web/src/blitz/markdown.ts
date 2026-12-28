/**
 * An unfinished answer as it will look once the rest is here, so that no raw ** or half of a table shows up for a moment.
 * Marks that are still open are closed, and a table's row waits until all of it has come.
 */
export function settled(text: string): string {
  // Inside a code block everything is plain text.
  if ((text.match(/^ {0,3}```/gm) ?? []).length % 2 === 1) return text;
  const lines = text.split("\n");
  const line = lines.pop()!;
  const isRow = (row: string | undefined) => /^\s*\|/.test(row ?? "");
  if (isRow(line) || (!line && isRow(lines.at(-1)))) {
    let top = lines.length;
    while (isRow(lines[top - 1])) top--;
    // Until the line under the headings is here, it isn't a table yet.
    return lines.slice(0, /^[\s:|-]+$/.test(lines[top + 1] ?? "") ? undefined : top).join("\n");
  }
  const before = lines.map((whole) => `${whole}\n`).join("");
  // The start of a heading, list, quote or rule, which could still turn the line above into a heading.
  if (/^\s*(#{1,6}|[-+*=_]+|\d{1,3}[.)]?|>)?\s*$/.test(line)) return before;

  const open = line
    .replace(/<[a-z/ ]{0,5}$/i, "")
    .replace(/!?\[([^\]]*)(\](\([^)]*)?)?$/, "$1")
    .replace(/[*_~`]+$/, "");
  const plain = open.replace(/^\s*[-+*]\s/, "");
  const code = (plain.match(/`/g) ?? []).length % 2 === 1;
  if (code) return `${before}${open}\``;
  const words = plain.replace(/`[^`]*`/g, "");
  const bold = (words.match(/\*\*/g) ?? []).length % 2 === 1;
  const slanted = (words.replace(/\*\*/g, "").match(/(?<=\S)\*|\*(?=\S)/g) ?? []).length % 2 === 1;
  const end = open.trimEnd();
  return before + end + (slanted ? "*" : "") + (bold ? "**" : "");
}

interface Node { type: string; value?: string; children?: Node[] }

/** A score such as 20-17 or 20 - 17 gets a dash that no line can break at. Dates and seasons stay as they are. */
const tidyText = (text: string) =>
  text
    .replace(/(?<!\d|-|\d ?[-–/] ?)(\d{1,3}) [-–] (\d{1,3})(?!\d| ?[-–/] ?\d)/g, "$1\u2060–\u2060$2")
    .replace(/(?<![\d-]|\d[-/])(\d{1,3})[-–](\d{1,3})(?![\d]|[-/]\d)/g, "$1\u2060–\u2060$2");

/** A remark plugin. Works on the parsed text, so addresses and code stay as they are. */
export function tidy() {
  const walk = (node: Node) => {
    if (node.type === "text") node.value = tidyText(node.value!);
    // A model may still write a line break as HTML, which would show up as text.
    if (node.type === "html" && /^<br\s*\/?>$/i.test(node.value!)) Object.assign(node, { type: "text", value: ", " });
    node.children?.forEach(walk);
  };
  return walk;
}
