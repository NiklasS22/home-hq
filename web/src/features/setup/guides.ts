import { useState } from 'react';
import { parseMarkdown } from '../../lib/markdown';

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

export const guideForHref = (href: string) => {
  const file = href.split(/[?#]/)[0].split('/').pop() ?? '';
  return GUIDES.find((g) => g.file === file);
};
