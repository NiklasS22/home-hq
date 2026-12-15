import { useEffect, useRef, useState } from 'react';
import { BookOpen, CircleCheck, ListChecks, RotateCcw, Wrench } from 'lucide-react';
import { Card } from './Card';
import { Markdown, parseMarkdown, type MdContext } from '../markdown';
import { api } from '../auth';
import { MaintenancePanel } from './MaintenancePanel';
import './Setup.css';

// Bundled at build time from the repo's docs/guides, so the guides read the same on GitHub and here.
const SOURCES = import.meta.glob('../../../docs/guides/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

type Guide = {
  slug: string;
  file: string;
  title: string;
  category: string;
  blocks: ReturnType<typeof parseMarkdown>['blocks'];
  ids: string[];
};

const GUIDES: Guide[] = Object.entries(SOURCES)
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

const CATEGORIES = [...new Set(GUIDES.map((g) => g.category))];
const GUIDE_KEY = 'hq.setup.guide';
/** Pseudo-guide slug for the admin-only Maintenance section. */
const MAINTENANCE = 'maintenance';
const doneKey = (slug: string) => `hq.setup.done.${slug}`;

function readDone(slug: string): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(doneKey(slug)) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  } catch { return new Set(); }
}

/** Ticked steps of every guide, kept in localStorage per guide. Ids no longer in a guide are ignored. */
function useChecklists() {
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

export function SetupTab() {
  const [slug, setSlug] = useState(() => {
    try {
      const s = localStorage.getItem(GUIDE_KEY);
      return s === MAINTENANCE || GUIDES.some((g) => g.slug === s) ? s! : GUIDES[0]?.slug ?? '';
    } catch { return GUIDES[0]?.slug ?? ''; }
  });
  const { done, save, count } = useChecklists();
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  useEffect(() => {
    api<{ isAdmin?: boolean }>('/api/me').then((me) => setIsAdmin(!!me.isAdmin)).catch(() => setIsAdmin(false));
  }, []);
  const maintenance = slug === MAINTENANCE && !!isAdmin;
  const guide = GUIDES.find((g) => g.slug === slug) ?? GUIDES[0];
  const bodyRef = useRef<HTMLDivElement>(null);

  const open = (s: string) => {
    setSlug(s);
    try { localStorage.setItem(GUIDE_KEY, s); } catch { /* storage blocked */ }
  };
  useEffect(() => { bodyRef.current?.closest('.card-body')?.scrollTo({ top: 0 }); window.scrollTo({ top: 0 }); }, [slug]);

  const set = done[guide?.slug ?? ''] ?? new Set<string>();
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
        if (g) open(g.slug);
        return !!g;
      },
  };

  if (!guide && !maintenance) {
    return <main className="su"><Card icon={<BookOpen size={18} />} title="Setup"><div className="muted">No guides found in docs/guides.</div></Card></main>;
  }

  const n = count(guide);
  const total = guide.ids.length;
  const reset = () => { if (confirm(`Untick all ${n} steps of "${guide.title}"?`)) save(guide.slug, new Set()); };

  return (
    <main className="su">
      <nav className="su-nav" aria-label="Guides">
        <label className="su-select">
          <span className="muted">Guide</span>
          <select value={maintenance ? MAINTENANCE : guide.slug} onChange={(e) => open(e.target.value)}>
            {isAdmin && <option value={MAINTENANCE}>Maintenance (admin)</option>}
            {CATEGORIES.map((c) => (
              <optgroup key={c} label={c}>
                {GUIDES.filter((g) => g.category === c).map((g) => <option key={g.slug} value={g.slug}>{g.title} ({count(g)}/{g.ids.length})</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <div className="su-list">
          {isAdmin && (
            <div className="su-group">
              <h3 className="su-group-title">Admin</h3>
              <button type="button" className={`su-item su-item-mt ${maintenance ? 'on' : ''}`} aria-current={maintenance ? 'page' : undefined} onClick={() => open(MAINTENANCE)}>
                <span className="su-item-title"><Wrench size={14} />Maintenance</span>
                <span className="su-item-sub muted">Status, restart, update, users</span>
              </button>
            </div>
          )}
          {CATEGORIES.map((c) => (
            <div key={c} className="su-group">
              <h3 className="su-group-title">{c}</h3>
              {GUIDES.filter((g) => g.category === c).map((g) => {
                const k = count(g);
                const complete = g.ids.length > 0 && k === g.ids.length;
                return (
                  <button key={g.slug} type="button" className={`su-item ${!maintenance && g.slug === guide.slug ? 'on' : ''}`} aria-current={!maintenance && g.slug === guide.slug ? 'page' : undefined} onClick={() => open(g.slug)}>
                    <span className="su-item-title">{g.title}</span>
                    <span className={`su-item-progress ${complete ? 'complete' : ''}`}>
                      {complete ? <CircleCheck size={14} /> : null}{k}/{g.ids.length}
                    </span>
                    <span className="su-bar"><i style={{ width: `${g.ids.length ? (100 * k) / g.ids.length : 0}%` }} /></span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </nav>

      {maintenance ? <MaintenancePanel openGuide={open} /> : (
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
      )}
    </main>
  );
}
