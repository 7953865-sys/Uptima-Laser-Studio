// A small Markdown reader for release notes (the update window): headings, paragraphs, numbered and bulleted
// lists (an indented line continues the item above it), **bold**, *italic*, `code` and links. It builds plain data,
// never HTML, so nothing in the notes can run; the UI draws it (`Markdown` in ui/Markdown.tsx).
// Pure: tested with an esbuild script.

export type Inline =
  | { t: "text"; s: string }
  | { t: "b"; c: Inline[] }
  | { t: "i"; c: Inline[] }
  | { t: "code"; s: string }
  | { t: "link"; href: string; c: Inline[] };

export type Block =
  | { t: "h"; level: number; c: Inline[] }
  | { t: "p"; c: Inline[] }
  | { t: "ol" | "ul"; items: Inline[][] }
  | { t: "hr" };

/** Text with **bold**, *italic* / _italic_, `code`, [links](https://…) and bare https:// links. */
export function inline(s: string): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => { if (text) { out.push({ t: "text", s: text }); text = ""; } };
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    let m: RegExpMatchArray | null;
    if ((m = rest.match(/^`([^`]+)`/))) {
      flush(); out.push({ t: "code", s: m[1] }); i += m[0].length;
    } else if ((m = rest.match(/^\*\*(.+?)\*\*/)) || (m = rest.match(/^__(.+?)__/))) {
      flush(); out.push({ t: "b", c: inline(m[1]) }); i += m[0].length;
    } else if ((m = rest.match(/^\*([^*\s][^*]*?)\*/)) || (/[\s(]$|^$/.test(s.slice(0, i)) && (m = rest.match(/^_([^_\s][^_]*?)_(?![A-Za-z0-9])/)))) {
      flush(); out.push({ t: "i", c: inline(m[1]) }); i += m[0].length;
    } else if ((m = rest.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/))) {
      flush(); out.push({ t: "link", href: m[2], c: inline(m[1]) }); i += m[0].length;
    } else if ((m = rest.match(/^https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/))) {
      flush(); out.push({ t: "link", href: m[0], c: [{ t: "text", s: m[0] }] }); i += m[0].length;
    } else {
      text += s[i]; i++;
    }
  }
  flush();
  return out;
}

/** Markdown text → blocks. */
export function parseMarkdown(md: string): Block[] {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: { t: "ol" | "ul"; items: string[] } | null = null;
  const endPara = () => { if (para.length) { blocks.push({ t: "p", c: inline(para.join(" ")) }); para = []; } };
  const endList = () => { if (list) { blocks.push({ t: list.t, items: list.items.map(inline) }); list = null; } };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) { endPara(); endList(); continue; }
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      endPara(); endList(); blocks.push({ t: "h", level: m[1].length, c: inline(m[2].replace(/\s+#+$/, "")) }); continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { endPara(); endList(); blocks.push({ t: "hr" }); continue; }
    const ol = line.match(/^\s{0,3}\d+[.)]\s+(.*)$/), ul = line.match(/^\s{0,3}[-*+]\s+(.*)$/);
    if (ol || ul) {
      endPara();
      const t = ol ? "ol" : "ul";
      if (list && list.t !== t) endList();
      if (!list) list = { t, items: [] };
      list.items.push((ol ?? ul)![1]);
      continue;
    }
    // an indented line right after a list item continues it
    if (list && /^\s+\S/.test(raw)) { list.items[list.items.length - 1] += " " + line.trim(); continue; }
    endList();
    para.push(line.trim());
  }
  endPara();
  endList();
  return blocks;
}
