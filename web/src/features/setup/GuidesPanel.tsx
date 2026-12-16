import { useEffect, useRef } from 'react';
import { BookOpen, ListChecks, RotateCcw } from 'lucide-react';
import { Card } from '../../ui/Card';
import { Markdown, type MdContext } from '../../lib/markdown';
import { guideForHref, type Guide, type useChecklists } from './guides';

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
