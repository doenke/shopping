/**
 * The Markdown notes are written in: headings, lists, checkboxes, quotes, code, bold, italic, strike-through
 * and links. Read into plain data (the app turns it into elements), so nothing in a note can become HTML.
 */

export type MdInline =
  { type: 'text' | 'code'; text: string } | { type: 'bold' | 'italic' | 'strike'; children: MdInline[] } | { type: 'link'; url: string; children: MdInline[] };

export interface MdListItem {
  /** 0 = outermost. */
  depth: number;
  /** "•" (null) or its number. */
  number: number | null;
  /** Checkbox: ticked or not; undefined for a plain item. */
  checked?: boolean;
  /** The line in the text (for ticking the box). */
  line: number;
  children: MdInline[];
}

export type MdBlock =
  | { type: 'heading'; level: 1 | 2 | 3; children: MdInline[] }
  | { type: 'paragraph' | 'quote'; lines: MdInline[][] }
  | { type: 'list'; items: MdListItem[] }
  | { type: 'code'; text: string }
  | { type: 'rule' };

const INLINE =
  /`([^`]+)`|\*\*(\S(?:.*?\S)?)\*\*|~~(\S(?:.*?\S)?)~~|\[([^\]]+)\]\(((?:https?:\/\/|mailto:|tel:)[^\s)]+)\)|(https?:\/\/[^\s<>]*[^\s<>.,;:!?)\]}'"*])|\*([^\s*](?:[^*]*[^\s*])?)\*|(?<![\p{L}\p{N}_])_([^\s_](?:[^_]*[^\s_])?)_(?![\p{L}\p{N}_])/u;

export function parseInline(text: string): MdInline[] {
  const out: MdInline[] = [];
  let rest = text;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) break;
    if (m.index) out.push({ type: 'text', text: rest.slice(0, m.index) });
    const [, code, bold, strike, label, url, bare, star, under] = m;
    if (code !== undefined) out.push({ type: 'code', text: code });
    else if (bold !== undefined) out.push({ type: 'bold', children: parseInline(bold) });
    else if (strike !== undefined) out.push({ type: 'strike', children: parseInline(strike) });
    else if (url !== undefined) out.push({ type: 'link', url, children: [{ type: 'text', text: label! }] });
    else if (bare !== undefined) out.push({ type: 'link', url: bare, children: [{ type: 'text', text: bare }] });
    else out.push({ type: 'italic', children: parseInline((star ?? under)!) });
    rest = rest.slice(m.index + m[0].length);
  }
  if (rest) out.push({ type: 'text', text: rest });
  return out;
}

const ITEM = /^(\s*)(?:[-*+]|(\d{1,3})[.)])\s+(?:\[([ xX])\](?:\s+|$))?(.*)$/;

export function parseMarkdown(text: string): MdBlock[] {
  const lines = text.split(/\r?\n/);
  const out: MdBlock[] = [];
  const last = () => out[out.length - 1];
  /** An empty line ends a paragraph, quote or list. */
  let gap = true;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!;
    if (!line.trim()) {
      gap = true;
      continue;
    }
    const fresh = gap;
    gap = false;
    if (/^\s*```/.test(line)) {
      const end = lines.findIndex((l, i) => i > n && /^\s*```\s*$/.test(l));
      const until = end < 0 ? lines.length : end;
      out.push({ type: 'code', text: lines.slice(n + 1, until).join('\n') });
      n = until;
      gap = true;
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push({ type: 'rule' });
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      out.push({ type: 'heading', level: Math.min(heading[1]!.length, 3) as 1 | 2 | 3, children: parseInline(heading[2]!) });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const [, indent, number, box, body] = item;
      const entry: MdListItem = {
        depth: Math.min(Math.floor(indent!.replace(/\t/g, '  ').length / 2), 4),
        number: number ? Number(number) : null,
        ...(box !== undefined ? { checked: box !== ' ' } : {}),
        line: n,
        children: parseInline(body!),
      };
      const list = last();
      if (list?.type === 'list') list.items.push(entry);
      else out.push({ type: 'list', items: [entry] });
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    const type = quote ? 'quote' : 'paragraph';
    const children = parseInline(quote ? quote[1]! : line);
    const block = last();
    if (!fresh && block?.type === type) block.lines.push(children);
    else out.push({ type, lines: [children] });
  }
  return out;
}

/** Ticks or unticks the checkbox in this line. */
export function toggleCheckbox(text: string, line: number): string {
  const lines = text.split('\n');
  const l = lines[line];
  if (l === undefined) return text;
  lines[line] = l.replace(/^(\s*(?:[-*+]|\d{1,3}[.)])\s+\[)([ xX])(\])/, (_, a: string, box: string, b: string) => `${a}${box === ' ' ? 'x' : ' '}${b}`);
  return lines.join('\n');
}

const plain = (parts: MdInline[]): string => parts.map((p) => ('text' in p ? p.text : plain(p.children))).join('');

/** The text without the signs, on one line – for cards and search results. */
export function markdownExcerpt(text: string | null, max = 160): string {
  if (!text) return '';
  const parts = parseMarkdown(text).map((b) => {
    if (b.type === 'heading') return plain(b.children);
    if (b.type === 'list') return b.items.map((i) => `${i.checked === undefined ? '' : i.checked ? '☑ ' : '☐ '}${plain(i.children)}`).join(' · ');
    if (b.type === 'code') return b.text.replace(/\s+/g, ' ');
    return b.type === 'rule' ? '' : b.lines.map(plain).join(' ');
  });
  const line = parts.filter(Boolean).join(' – ');
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}
