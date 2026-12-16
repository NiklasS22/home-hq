import { Fragment, type MouseEvent, type ReactNode } from 'react';

/**
 * Small Markdown subset for the in-repo guides: headings, paragraphs, lists (nested, task items), fenced code,
 * tables, blockquotes, GitHub callouts (`> [!NOTE]`), rules and inline code/bold/italic/links.
 * Everything renders through React text nodes, never as HTML, so the source cannot inject markup.
 */
export type Block =
  | { t: 'h'; level: number; text: string; id: string }
  | { t: 'p'; text: string }
  | { t: 'code'; lang: string; text: string }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'table'; head: string[]; align: Align[]; rows: string[][] }
  | { t: 'callout'; kind: CalloutKind; blocks: Block[] }
  | { t: 'quote'; blocks: Block[] }
  | { t: 'hr' };
export type ListItem = { task: boolean | null; blocks: Block[]; /** Checklist id; set on numbered steps and task items. */ id?: string };
type Align = 'left' | 'center' | 'right' | undefined;
export type CalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const BULLET = /^( {0,3})([-*+]|\d{1,9}[.)])(\s+)(.*)$/;
const QUOTE = /^ {0,3}>\s?/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const COMMENT = /^ {0,3}<!--/;
const CALLOUT = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;

const isBlank = (l: string) => !l.trim();
const startsBlock = (l: string) => FENCE.test(l) || HEADING.test(l) || HR.test(l) || BULLET.test(l) || QUOTE.test(l) || COMMENT.test(l);

export function slugify(text: string) {
  return text.toLowerCase().replace(/[`*_[\]()]/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-');
}

function splitRow(line: string) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

function parseBlocks(lines: string[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) { i++; continue; }

    if (COMMENT.test(line)) {
      while (i < lines.length && !lines[i].includes('-->')) i++;
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
      const body: string[] = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push({ t: 'code', lang: fence[2], text: body.join('\n') });
      continue;
    }

    const h = HEADING.exec(line);
    if (h) {
      out.push({ t: 'h', level: h[1].length, text: h[2], id: slugify(h[2]) });
      i++;
      continue;
    }

    if (HR.test(line)) { out.push({ t: 'hr' }); i++; continue; }

    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c): Align =>
        c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : undefined);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) rows.push(splitRow(lines[i++]));
      out.push({ t: 'table', head, align, rows });
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) body.push(lines[i++].replace(QUOTE, ''));
      const kind = CALLOUT.exec(body[0]?.trim() ?? '');
      out.push(kind
        ? { t: 'callout', kind: kind[1].toLowerCase() as CalloutKind, blocks: parseBlocks(body.slice(1)) }
        : { t: 'quote', blocks: parseBlocks(body) });
      continue;
    }

    const m = BULLET.exec(line);
    if (m) {
      const ordered = /\d/.test(m[2]);
      const items: ListItem[] = [];
      const start = ordered ? parseInt(m[2], 10) : 1;
      while (i < lines.length) {
        const im = BULLET.exec(lines[i]);
        if (!im || /\d/.test(im[2]) !== ordered) break;
        const indent = im[1].length + im[2].length + Math.min(im[3].length, 4);
        const body = [im[4]];
        i++;
        let prevBlank = false;
        while (i < lines.length) {
          const l = lines[i];
          if (isBlank(l)) { body.push(''); prevBlank = true; i++; continue; }
          const lead = l.length - l.trimStart().length;
          if (lead >= indent) { body.push(l.slice(indent)); prevBlank = false; i++; continue; }
          if (!prevBlank && !startsBlock(l)) { body.push(l.trim()); i++; continue; }
          break;
        }
        while (body.length && isBlank(body[body.length - 1])) body.pop();
        const task = /^\[([ xX])\]\s+/.exec(body[0]);
        if (task) body[0] = body[0].slice(task[0].length);
        items.push({ task: task ? task[1] !== ' ' : null, blocks: parseBlocks(body) });
        if (prevBlank && i < lines.length && !BULLET.test(lines[i])) break;
      }
      out.push({ t: 'list', ordered, start, items });
      continue;
    }

    const para: string[] = [line.trim()];
    i++;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i])
      && !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))) para.push(lines[i++].trim());
    out.push({ t: 'p', text: para.join(' ') });
  }
  return out;
}

function hash(s: string) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

const plain = (blocks: Block[]): string =>
  blocks.map((b) => ('text' in b ? b.text : b.t === 'list' ? b.items.map((it) => plain(it.blocks)).join(' ') : '')).join(' ');

/**
 * Parses a document and gives every numbered step and task item a checklist id derived from its text, so ticks
 * survive edits elsewhere in the guide. Returns the blocks and all ids in document order.
 */
export function parseMarkdown(src: string) {
  const blocks = parseBlocks(src.replace(/\r\n?/g, '\n').split('\n'));
  const ids: string[] = [];
  const seen = new Map<string, number>();
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.t === 'list') {
        for (const it of b.items) {
          if (b.ordered || it.task !== null) {
            const first = it.blocks[0];
            const base = hash(first && 'text' in first ? first.text : plain(it.blocks));
            const n = seen.get(base) ?? 0;
            seen.set(base, n + 1);
            it.id = n ? `${base}-${n}` : base;
            ids.push(it.id);
          }
          walk(it.blocks);
        }
      } else if (b.t === 'callout' || b.t === 'quote') walk(b.blocks);
    }
  };
  walk(blocks);
  return { blocks, ids };
}

/** Hooks for the renderer: checklist state and what a relative link (e.g. to another guide) does. */
export type MdContext = {
  isDone: (id: string) => boolean;
  toggle: (id: string) => void;
  /** Opens a relative link in the app (e.g. another guide); returns false when it has no in-app target. */
  openRelative: (href: string) => boolean;
  /** Whether a relative link has an in-app target; others are shown as plain repository paths. */
  canOpen: (href: string) => boolean;
  /** Render numbered steps and task items as plain lists, without checkboxes. */
  plain?: boolean;
};

const SAFE_ABSOLUTE = /^https?:\/\//i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)|(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])|(?<![\w_])_(?!\s)(.+?)(?<!\s)_(?![\w_])|<(https?:\/\/[^>\s]+)>/g;

function inline(text: string, ctx: MdContext, noLinks = false): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    const key = k++;
    if (m[1]) out.push(<code key={key}>{m[2].trim() || m[2]}</code>);
    else if (m[3]) out.push(<strong key={key}>{inline(m[3], ctx, noLinks)}</strong>);
    else if (m[4]) out.push(noLinks ? <Fragment key={key}>{inline(m[4], ctx, true)}</Fragment> : <MdLink key={key} href={m[5]} ctx={ctx}>{inline(m[4], ctx, true)}</MdLink>);
    else if (m[6] || m[7]) out.push(<em key={key}>{inline(m[6] ?? m[7], ctx, noLinks)}</em>);
    else if (m[8]) out.push(noLinks ? m[8] : <MdLink key={key} href={m[8]} ctx={ctx}>{m[8]}</MdLink>);
  }
  if (last < text.length) out.push(text.slice(last));
  return out.map((n) => (typeof n === 'string' ? n.replace(/\\([\\`*_[\]()#|>!-])/g, '$1') : n));
}

function MdLink({ href, ctx, children }: { href: string; ctx: MdContext; children: ReactNode }) {
  if (SAFE_ABSOLUTE.test(href)) return <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
  if (href.startsWith('#')) {
    const jump = (e: MouseEvent) => {
      e.preventDefault();
      document.getElementById(`md-${decodeURIComponent(href.slice(1))}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    return <a href={href} onClick={jump}>{children}</a>;
  }
  if (!HAS_SCHEME.test(href)) {
    if (ctx.canOpen(href)) return <a href={href} onClick={(e) => { e.preventDefault(); ctx.openRelative(href); }}>{children}</a>;
    return <span className="md-rel" title={`In the repository: ${href}`}>{children}</span>;
  }
  return <span title={`Link not shown: ${href}`}>{children}</span>;
}

const CALLOUT_LABEL: Record<CalloutKind, string> = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };

function renderBlocks(blocks: Block[], ctx: MdContext, tight = false): ReactNode[] {
  return blocks.map((b, i) => {
    switch (b.t) {
      case 'h': {
        const Tag = `h${Math.min(b.level + 1, 6)}` as 'h2';
        return <Tag key={i} id={`md-${b.id}`} className={`md-h md-h${b.level}`}>{inline(b.text, ctx)}</Tag>;
      }
      case 'p': return tight && blocks.length === 1 ? <Fragment key={i}>{inline(b.text, ctx)}</Fragment> : <p key={i}>{inline(b.text, ctx)}</p>;
      case 'code': return <pre key={i} className="md-code" data-lang={b.lang || undefined}><code>{b.text}</code></pre>;
      case 'hr': return <hr key={i} />;
      case 'quote': return <blockquote key={i}>{renderBlocks(b.blocks, ctx)}</blockquote>;
      case 'callout': return (
        <div key={i} className={`md-callout md-${b.kind}`} role="note">
          <div className="md-callout-title">{CALLOUT_LABEL[b.kind]}</div>
          {renderBlocks(b.blocks, ctx)}
        </div>
      );
      case 'table': return (
        <div key={i} className="md-table-wrap">
          <table className="md-table">
            <thead><tr>{b.head.map((c, j) => <th key={j} style={{ textAlign: b.align[j] }}>{inline(c, ctx)}</th>)}</tr></thead>
            <tbody>{b.rows.map((r, ri) => <tr key={ri}>{b.head.map((_, j) => <td key={j} style={{ textAlign: b.align[j] }}>{inline(r[j] ?? '', ctx)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
      case 'list': {
        const Tag = b.ordered ? 'ol' : 'ul';
        const isChecklist = !ctx.plain && b.items.some((it) => it.id);
        return (
          <Tag key={i} start={b.ordered && b.start !== 1 ? b.start : undefined} className={isChecklist ? 'md-steps' : undefined}>
            {b.items.map((it, j) => {
              const looseItem = it.blocks.length > 1;
              if (!it.id || ctx.plain) return <li key={j}>{renderBlocks(it.blocks, ctx, !looseItem)}</li>;
              const done = ctx.isDone(it.id);
              return (
                <li key={j} className={`md-step ${done ? 'done' : ''}`}>
                  <label className="md-check">
                    <input type="checkbox" checked={done} onChange={() => ctx.toggle(it.id!)} aria-label={done ? 'Mark as not done' : 'Mark as done'} />
                    {b.ordered && <span className="md-num">{b.start + j}</span>}
                  </label>
                  <div className="md-step-body">{renderBlocks(it.blocks, ctx, !looseItem)}</div>
                </li>
              );
            })}
          </Tag>
        );
      }
    }
  });
}

export function Markdown({ blocks, ctx }: { blocks: Block[]; ctx: MdContext }) {
  return <div className="md">{renderBlocks(blocks, ctx)}</div>;
}

/** Context for read-only Markdown (no checklists, relative links shown as repository paths). */
export const PLAIN_MD: MdContext = { isDone: () => false, toggle: () => {}, openRelative: () => false, canOpen: () => false, plain: true };
