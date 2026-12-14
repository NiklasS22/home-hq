import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  AlertTriangle, Check, Copy, FileCode2, Maximize2, Minimize2, RotateCcw, Save, Search,
} from 'lucide-react';
import { basicSetup } from 'codemirror';
import { EditorState, Text, Transaction } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { oneDark } from '@codemirror/theme-one-dark';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { yaml } from '@codemirror/lang-yaml';
import { Card } from './Card';
import { ago, usePoll } from '../usePoll';
import { api, ApiError } from '../auth';
import type { FileEntry } from '../types';
import './FileInspector.css';

type Tree = { root: string; files: FileEntry[] };
type Content = { path: string; content: string; mtime: number; size: number };
type Saved = { path: string; mtime: number; size: number };
/** Why the editor is replaced by a message (too large, binary, missing...). */
type Blocked = { status?: number; message: string };

const POLL_MS = 10_000;
const ALL = '\u0000all';
const ROOT = '\u0000root';

// ---------- helpers ----------

function extOf(path: string): string {
  const name = baseName(path);
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}
function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}
function dirName(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}
function topDir(path: string): string | null {
  const i = path.indexOf('/');
  return i < 0 ? null : path.slice(0, i);
}

/** Short badge label + colour family for the file list. */
function badgeFor(path: string): { label: string; kind: string } {
  const ext = extOf(path);
  switch (ext) {
    case 'yml': case 'yaml': return { label: 'YML', kind: 'yml' };
    case 'json': return { label: 'JSON', kind: 'json' };
    case 'md': case 'markdown': return { label: 'MD', kind: 'md' };
    case 'ts': case 'tsx': return { label: 'TS', kind: 'ts' };
    case 'js': case 'jsx': case 'mjs': case 'cjs': return { label: 'JS', kind: 'js' };
    case 'py': return { label: 'PY', kind: 'py' };
    case 'txt': case 'log': return { label: 'TXT', kind: 'txt' };
    case '': return { label: 'FILE', kind: 'other' };
    default: return { label: ext.slice(0, 4).toUpperCase(), kind: 'other' };
  }
}

function languageFor(path: string): Extension {
  switch (extOf(path)) {
    case 'json': return json();
    case 'yml': case 'yaml': return yaml();
    case 'md': case 'markdown': return markdown();
    case 'js': case 'mjs': case 'cjs': return javascript();
    case 'jsx': return javascript({ jsx: true });
    case 'ts': return javascript({ typescript: true });
    case 'tsx': return javascript({ typescript: true, jsx: true });
    case 'py': return python();
    default: return [];
  }
}

function clock(d: Date | null): string {
  return d ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '–';
}

function pickDefault(files: FileEntry[]): string | null {
  return (
    files.find((f) => f.path.toLowerCase() === 'readme.md') ??
    files.find((f) => baseName(f.path).toLowerCase() === 'readme.md') ??
    files[0]
  )?.path ?? null;
}

// ---------- component ----------

export function FileInspector() {
  const tree = usePoll<Tree>('/api/files/tree', POLL_MS);
  const files = useMemo(() => tree.data?.files ?? [], [tree.data]);
  const reloadTree = tree.reload;

  const [maximized, setMaximized] = useState(false);
  const [tab, setTab] = useState<string>(ALL);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [dirty, setDirtyState] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [openMtime, setOpenMtime] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  /** Content last loaded from / saved to disk; the editor is dirty when its doc differs. */
  const savedDocRef = useRef<Text>(Text.empty);
  /** Last loaded file, so a re-created view (StrictMode remount) can be refilled. */
  const loadedRef = useRef<{ path: string; content: string } | null>(null);
  const baseMtimeRef = useRef<number | null>(null);
  const openPathRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const loadSeq = useRef(0);

  const setDirty = useCallback((v: boolean) => {
    dirtyRef.current = v;
    setDirtyState(v);
  }, []);

  const makeState = useCallback((path: string, content: string) => EditorState.create({
    doc: content,
    extensions: [
      basicSetup,
      oneDark,
      languageFor(path),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) setDirty(!u.state.doc.eq(savedDocRef.current));
      }),
    ],
  }), [setDirty]);

  // One EditorView per mount. StrictMode mounts twice: cleanup destroys the first view.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const loaded = loadedRef.current;
    const state = makeState(loaded?.path ?? '', loaded?.content ?? '');
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    return () => {
      view.destroy();
      if (viewRef.current === view) viewRef.current = null;
    };
  }, [makeState]);

  /** Put new file content into the editor. `keepView` keeps cursor/scroll (silent disk refresh). */
  const showContent = useCallback((path: string, content: string, keepView: boolean) => {
    loadedRef.current = { path, content };
    const view = viewRef.current;
    if (!view) return;
    if (keepView) {
      const next = Text.of(content.split(/\r\n|\r|\n/));
      savedDocRef.current = next;
      const head = Math.min(view.state.selection.main.head, next.length);
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: next },
        selection: { anchor: head },
        annotations: Transaction.addToHistory.of(false),
      });
    } else {
      const state = makeState(path, content);
      savedDocRef.current = state.doc;
      view.setState(state);
      view.scrollDOM.scrollTop = 0;
    }
  }, [makeState]);

  const openFile = useCallback(async (path: string, keepView = false) => {
    const seq = ++loadSeq.current;
    try {
      const c = await api<Content>(`/api/files/content?path=${encodeURIComponent(path)}`);
      if (seq !== loadSeq.current) return;
      baseMtimeRef.current = c.mtime;
      setOpenMtime(c.mtime);
      openPathRef.current = path;
      setOpenPath(path);
      setBlocked(null);
      showContent(path, c.content, keepView);
      if (!keepView) setSavedAt(null);
    } catch (e) {
      if (seq !== loadSeq.current) return;
      baseMtimeRef.current = null;
      setOpenMtime(null);
      openPathRef.current = path;
      setOpenPath(path);
      setBlocked({ status: e instanceof ApiError ? e.status : undefined, message: (e as Error).message });
      showContent(path, '', false);
      setSavedAt(null);
    } finally {
      if (seq === loadSeq.current) {
        setDirty(false);
        setConflict(false);
        setSaveError(null);
      }
    }
  }, [showContent, setDirty]);

  // Until the user picks one, show README.md (or the first file).
  const current = selected ?? pickDefault(files);

  // Open whatever is current.
  useEffect(() => {
    if (current) void openFile(current);
  }, [current, openFile]);

  const loading = !!current && current !== openPath;
  // The open file changed on disk since we loaded/saved it.
  const diskEntry = openPath ? files.find((f) => f.path === openPath) : undefined;
  const changedOnDisk = !!diskEntry && openMtime !== null && !saving && Math.abs(diskEntry.mtime - openMtime) > 1;

  // Clean editor: pick up the disk version silently (dirty editors get a warning instead).
  useEffect(() => {
    if (changedOnDisk && !dirtyRef.current && openPathRef.current) void openFile(openPathRef.current, true);
  }, [changedOnDisk, diskEntry?.mtime, openFile]);

  const save = useCallback(async (force = false) => {
    const view = viewRef.current;
    const path = openPathRef.current;
    if (!view || !path || savingRef.current || baseMtimeRef.current === null) return;
    if (!force && !dirtyRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    const snapshot = view.state.doc;
    try {
      const body = force
        ? { path, content: snapshot.toString() }
        : { path, content: snapshot.toString(), baseMtime: baseMtimeRef.current };
      const r = await api<Saved>('/api/files/content', { method: 'PUT', body: JSON.stringify(body) });
      if (openPathRef.current !== path) return;
      baseMtimeRef.current = r.mtime;
      setOpenMtime(r.mtime);
      savedDocRef.current = snapshot;
      loadedRef.current = { path, content: snapshot.toString() };
      setDirty(!view.state.doc.eq(snapshot));
      setSavedAt(new Date());
      setConflict(false);
      void reloadTree();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      else setSaveError((e as Error).message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [reloadTree, setDirty]);

  const select = (path: string) => {
    if (path === current) return;
    if (dirtyRef.current && !window.confirm(`Discard unsaved changes to ${openPathRef.current}?`)) return;
    setSelected(path);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void save();
    }
  };

  const copyPath = async () => {
    if (!openPath) return;
    try {
      await navigator.clipboard.writeText(openPath);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch { /* clipboard unavailable (insecure context) */ }
  };

  // Maximized: Esc exits, page behind does not scroll.
  useEffect(() => {
    if (!maximized) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setMaximized(false); };
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [maximized]);

  // ---------- list filtering ----------
  const tabs = useMemo(() => {
    const dirs = [...new Set(files.map((f) => topDir(f.path)).filter((d): d is string => d !== null))].sort();
    const hasRoot = files.some((f) => topDir(f.path) === null);
    return [
      { id: ALL, label: 'All' },
      ...(hasRoot ? [{ id: ROOT, label: 'Root' }] : []),
      ...dirs.map((d) => ({ id: d, label: d })),
    ];
  }, [files]);
  const activeTab = tabs.some((t) => t.id === tab) ? tab : ALL;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return files.filter((f) => {
      const top = topDir(f.path);
      if (activeTab === ROOT && top !== null) return false;
      if (activeTab !== ALL && activeTab !== ROOT && top !== activeTab) return false;
      return !q || f.path.toLowerCase().includes(q);
    });
  }, [files, query, activeTab]);

  const now = tree.updatedAt?.getTime() ?? 0;

  return (
    <Card
      className={`fi-card ${maximized ? 'fi-max' : ''}`}
      icon={<FileCode2 size={18} />}
      title="File inspector"
      meta={`${files.length} files watched`}
      flush
      actions={
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          onClick={() => setMaximized((m) => !m)}
          title={maximized ? 'Exit full screen (Esc)' : 'Full screen'}
          aria-label={maximized ? 'Exit full screen' : 'Full screen'}
          aria-pressed={maximized}
        >
          {maximized ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
      }
    >
      <div className="fi-root" onKeyDown={onKeyDown}>
        <div className="fi-main">
          <aside className="fi-list-pane">
            <div className="fi-tabs" role="tablist" aria-label="Folders">
              {tabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  className="fi-tab"
                  aria-selected={activeTab === t.id}
                  onClick={() => setTab(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <label className="fi-search">
              <Search size={14} aria-hidden />
              <input
                type="search"
                placeholder="Search files"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search files"
              />
            </label>
            <ul className="fi-list">
              {!tree.data && <li className="fi-empty">{tree.error ? `Error: ${tree.error}` : 'Loading…'}</li>}
              {tree.data && visible.length === 0 && <li className="fi-empty">No matching files</li>}
              {visible.map((f) => {
                const b = badgeFor(f.path);
                const dir = dirName(f.path);
                return (
                  <li key={f.path}>
                    <button
                      type="button"
                      className={`fi-row ${f.path === current ? 'is-selected' : ''}`}
                      aria-current={f.path === current ? 'true' : undefined}
                      onClick={() => select(f.path)}
                      title={f.path}
                    >
                      <span className={`fi-badge fi-badge-${b.kind}`}>{b.label}</span>
                      <span className="fi-row-text">
                        <span className="fi-row-name">{baseName(f.path)}</span>
                        <span className="fi-row-sub">
                          {dir && <span className="fi-row-dir mono">{dir}/</span>}
                          <span className="fi-row-time">modified {ago(new Date(f.mtime), now)}</span>
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>

          <section className="fi-editor-pane" aria-label="Editor">
            <div className="fi-bar">
              <span className="fi-path mono" title={openPath ?? undefined}>{openPath ?? 'No file selected'}</span>
              {dirty && <span className="dot dot-warn fi-dirty" title="Unsaved changes" aria-label="Unsaved changes" />}
              <button
                type="button"
                className="btn btn-icon btn-ghost fi-copy"
                onClick={copyPath}
                disabled={!openPath}
                title="Copy path"
                aria-label="Copy path"
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
              </button>
              <span className="fi-bar-spacer" />
              <span className="fi-saved muted">
                {saveError ? <span className="fi-err">{saveError}</span>
                  : savedAt ? `Saved ${clock(savedAt)}` : loading ? 'Loading…' : ''}
              </span>
              <button
                type="button"
                className="btn btn-accent fi-save"
                onClick={() => void save()}
                disabled={!dirty || saving || !!blocked}
                title="Save (Ctrl/Cmd+S)"
              >
                <Save size={14} /> {saving ? 'Saving…' : 'Save'}
              </button>
            </div>

            {(conflict || (dirty && changedOnDisk)) && (
              <div className="fi-notice" role="alert">
                <AlertTriangle size={15} />
                <span>
                  {conflict
                    ? 'Save refused: the file changed on disk since you opened it.'
                    : 'Changed on disk while you were editing.'}
                </span>
                <span className="fi-bar-spacer" />
                <button type="button" className="btn" onClick={() => openPath && void openFile(openPath)}>
                  <RotateCcw size={14} /> Reload from disk
                </button>
                <button type="button" className="btn btn-danger" onClick={() => void save(true)} disabled={saving}>
                  Overwrite
                </button>
              </div>
            )}

            {blocked && (
              <div className="fi-blocked">
                <AlertTriangle size={22} />
                <strong>
                  {blocked.status === 413 ? 'File too large to edit'
                    : blocked.status === 415 ? 'Binary file'
                      : 'Could not open file'}
                </strong>
                <span className="muted">{blocked.message}</span>
              </div>
            )}
            <div ref={hostRef} className="fi-editor" hidden={!!blocked} />
          </section>
        </div>

        <footer className="fi-foot muted">
          Files checked {clock(tree.updatedAt)} · {POLL_MS / 1000}s refresh
          {tree.error && tree.data && <span className="fi-err"> · {tree.error}</span>}
        </footer>
      </div>
    </Card>
  );
}
