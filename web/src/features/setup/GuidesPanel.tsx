import { useEffect, useRef, useState } from 'react';
import { BookOpen, ListChecks, RotateCcw } from 'lucide-react';
import { Card } from '../../ui/Card';
import { Markdown, parseMarkdown, type MdContext } from '../../lib/markdown';

// Bundled at build time from the repo's docs/guides, so the guides read the same on GitHub and here.
const SOURCES = import.meta.glob('../../../../docs/guides/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

export type Guide = {
  slug: string;
  file: string;
  title: string;
  category: string;
  blocks: ReturnType<typeof parseMarkdown>['blocks'];
  ids: string[];
};

export const GUIDES: Guide[] = Object.entries(SOURCES)
  .map(([path, src]) => {
    const file = path.split('/').pop()!;
    const { blocks, ids } = parseMarkdown(src);
    const h1 = blocks.find((b) => b.t === 'h' && b.level === 1);
    return {
      slug: file.replace(/^\d+-/, '').replace(/\.md$/, ''),
      file,
      title: h1 && h1.t === 'h' ? h1.text : file,
      category: /<!--\s*category:\s*([^>]*?)\s*-->/.exec(src)?.[1] ?? 'Other',
      blocks: blocks.filter((b) => b !== h1),
      ids,
    };
  })
  .filter((g) => g.file.toLowerCase() !== 'readme.md')
  .sort((a, b) => a.file.localeCompare(b.file));

export const GUIDE_CATEGORIES = [...new Set(GUIDES.map((g) => g.category))];
const doneKey = (slug: string) => `hq.setup.done.${slug}`;

function readDone(slug: string): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(doneKey(slug)) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  } catch { return new Set(); }
}

/** Ticked steps of every guide, kept in localStorage per guide. Ids no longer in a guide are ignored. */
export function useChecklists() {
  const [done, setDone] = useState<Record<string, Set<string>>>(() => Object.fromEntries(GUIDES.map((g) => [g.slug, readDone(g.slug)])));
  const save = (slug: string, next: Set<string>) => {
    setDone((d) => ({ ...d, [slug]: next }));
    try { localStorage.setItem(doneKey(slug), JSON.stringify([...next])); } catch { /* storage blocked */ }
  };
  const count = (g: Guide) => g.ids.filter((id) => done[g.slug]?.has(id)).length;
  return { done, save, count };
}

const guideForHref = (href: string) => {
  const file = href.split(/[?#]/)[0].split('/').pop() ?? '';
  return GUIDES.find((g) => g.file === file);
};

/** One guide from docs/guides with its tickable steps. Relative links to other guides open them in the app. */
export function GuideView({ guide, checklists, openGuide }: {
  guide: Guide;
  checklists: ReturnType<typeof useChecklists>;
  openGuide: (slug: string) => void;
}) {
  const { done, save, count } = checklists;
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => { bodyRef.current?.closest('.card-body')?.scrollTo({ top: 0 }); window.scrollTo({ top: 0 }); }, [guide.slug]);
  const set = done[guide.slug] ?? new Set<string>();
  const ctx: MdContext = {
    isDone: (id) => set.has(id),
    toggle: (id) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id); else next.add(id);
      save(guide.slug, next);
    },
    canOpen: (href) => !!guideForHref(href),
    openRelative: (href) => {
      const g = guideForHref(href);
      if (g) openGuide(g.slug);
      return !!g;
    },
  };
  const n = count(guide);
  const total = guide.ids.length;
  const reset = () => { if (confirm(`Untick all ${n} steps of "${guide.title}"?`)) save(guide.slug, new Set()); };

  return (
    <Card
      className="su-guide"
      icon={<BookOpen size={18} />}
      title={guide.title}
      meta={<span className="su-meta"><ListChecks size={14} />{n}/{total} steps</span>}
      actions={n > 0 && <button type="button" className="btn btn-icon btn-ghost" onClick={reset} title="Untick all steps"><RotateCcw size={15} /></button>}
    >
      <div ref={bodyRef} className="su-body">
        <div className="su-path muted mono">docs/guides/{guide.file}</div>
        <Markdown blocks={guide.blocks} ctx={ctx} />
      </div>
    </Card>
  );
}
