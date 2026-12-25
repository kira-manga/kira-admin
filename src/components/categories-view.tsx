'use client';

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';

import { useActionOwner } from '@/lib/action-owner';
import { categoryRevisionDefaults } from '@/lib/category-revision-defaults';
import { apiFetch } from '@/lib/client-api';
import type { AdminCategory, CategoryRevision } from '@/lib/types';
import { useDialogFocusTrap } from '@/lib/use-dialog-focus-trap';
import { Icon } from './icons';
import { Button, EmptyState, Field, Input, Spinner, StatusBadge, formatDate } from './ui';

type CategoryRevisionsState = {
  entityId: string;
  status: 'loading' | 'ready' | 'error';
  items: CategoryRevision[];
  error?: string;
};

export function CategoriesView() {
  const [categories, setCategories] = useState<AdminCategory[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [revisionsState, setRevisionsState] = useState<CategoryRevisionsState | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const owner = useActionOwner();
  const createDialogRef = useRef<HTMLDivElement>(null);
  const revisionDialogRef = useRef<HTMLDivElement>(null);

  useDialogFocusTrap(createDialogRef, createOpen);
  useDialogFocusTrap(revisionDialogRef, revisionOpen);

  const load = useCallback(async () => {
    const isCurrent = owner.captureLifetime();
    try {
      const result = await apiFetch<AdminCategory[]>('tutorial-categories');
      if (!isCurrent()) return;
      const sorted = [...result].sort((a, b) => a.position - b.position);
      setCategories(sorted);
      setSelectedId((current) => current ?? sorted[0]?.id ?? null);
    } catch (caught) {
      if (isCurrent()) setError(caught instanceof Error ? caught.message : 'Could not load categories.');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [owner]);

  useEffect(() => {
    // Data is applied only after the admin API request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  useEffect(() => {
    if (!selectedId) return;
    const isMounted = owner.captureLifetime();
    const controller = new AbortController();
    let active = true;
    apiFetch<CategoryRevision[]>(`tutorial-categories/${selectedId}/revisions`, { signal: controller.signal })
      .then((data) => {
        if (active && isMounted()) {
          setRevisionsState({ entityId: selectedId, status: 'ready', items: data });
        }
      })
      .catch((caught: unknown) => {
        if (!active || !isMounted() || (caught instanceof DOMException && caught.name === 'AbortError')) return;
        const detail = caught instanceof Error ? caught.message : 'Could not load category revisions.';
        setRevisionsState({ entityId: selectedId, status: 'error', items: [], error: detail });
      });
    return () => { active = false; controller.abort(); };
  }, [selectedId, owner]);

  useEffect(() => {
    if (!createOpen && !revisionOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        setCreateOpen(false);
        setRevisionOpen(false);
        setError('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, createOpen, revisionOpen]);

  const selected = categories.find((item) => item.id === selectedId) ?? null;
  const currentRevisions: CategoryRevisionsState | null = selected
    ? (revisionsState?.entityId === selected.id ? revisionsState : { entityId: selected.id, status: 'loading', items: [] })
    : null;
  const revisionsReady = currentRevisions?.status === 'ready';
  const revisions = revisionsReady ? currentRevisions.items : [];
  const revisionDefaults = categoryRevisionDefaults(revisions);

  function selectCategory(id: string) {
    if (busy || id === selectedId) return;
    setSelectedId(id);
    setRevisionsState({ entityId: id, status: 'loading', items: [] });
  }

  async function mutate(action: () => Promise<unknown>, success: string, targetId = selectedId) {
    const ticket = owner.acquire();
    if (!ticket) return false;
    setBusy(true); setError(''); setMessage('');
    try {
      await action();
      if (!ticket.isCurrent()) return false;
      await load();
      if (!ticket.isCurrent()) return false;
      if (targetId) {
        const data = await apiFetch<CategoryRevision[]>(`tutorial-categories/${targetId}/revisions`);
        if (ticket.isCurrent()) {
          setRevisionsState({ entityId: targetId, status: 'ready', items: data });
        }
      }
      if (ticket.isCurrent()) setMessage(success);
      return true;
    } catch (caught) {
      if (ticket.isCurrent()) setError(caught instanceof Error ? caught.message : 'Action failed.');
      throw caught;
    } finally {
      if (owner.release(ticket)) setBusy(false);
    }
  }

  async function createCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const ran = await mutate(() => apiFetch('tutorial-categories', { method: 'POST', body: JSON.stringify({ slug: data.get('slug'), position: categories.length }) }), 'Category created. Add its first revision to publish it.');
      if (ran) setCreateOpen(false);
    } catch { /* mutation already surfaces the API error; keep modal open */ }
  }

  async function createRevision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !revisionsReady) return;
    const data = new FormData(event.currentTarget);
    try {
      const ran = await mutate(() => apiFetch(`tutorial-categories/${selected.id}/revisions`, {
        method: 'POST',
        body: JSON.stringify({ label: { en: data.get('labelEn'), ar: data.get('labelAr') }, iconCode: data.get('iconCode') }),
      }), 'Category revision saved.', selected.id);
      if (ran) setRevisionOpen(false);
    } catch { /* mutation already surfaces the API error; keep modal open */ }
  }

  async function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= categories.length) return;
    const previous = categories;
    const reordered = [...categories];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    setCategories(reordered);
    try {
      const ran = await mutate(() => apiFetch('tutorial-categories/reorder', { method: 'POST', body: JSON.stringify({ items: reordered.map((item, position) => ({ id: item.id, position })) }) }), 'Category order updated.');
      if (!ran) setCategories(previous);
    } catch {
      setCategories(previous);
    }
  }

  return (
    <div className="view-stack">
      <section className="view-heading"><div><span className="eyebrow"><Icon name="categories" /> LIBRARY STRUCTURE</span><h2>Organize the learning path.</h2><p>Categories group guides on the public site. Every label revision remains available for safe rollback.</p></div><Button tone="primary" icon="plus" disabled={busy} onClick={() => { setError(''); setCreateOpen(true); }}>New category</Button></section>
      {message ? <div className="notice notice-success"><Icon name="check" />{message}</div> : null}
      {error && !createOpen && !revisionOpen ? <div className="notice notice-error" role="alert">{error}</div> : null}
      {loading ? <Spinner label="Loading categories" /> : categories.length ? (
        <section className="manager-grid">
          <div className="manager-list panel">
            <div className="panel-heading"><div><span>{categories.length} TOTAL</span><h3>Categories</h3></div></div>
            <div className="entity-list">
              {categories.map((category, index) => (
                <div className={`entity-row${selectedId === category.id ? ' selected' : ''}`} key={category.id}>
                  <button type="button" className="entity-select" disabled={busy} onClick={() => selectCategory(category.id)}>
                    <span className="entity-icon"><Icon name="categories" /></span>
                    <div><strong>{category.slug}</strong><small>Position {category.position + 1} · Revision {category.publishedRevision ?? '—'}</small></div>
                    <StatusBadge status={category.status} />
                  </button>
                  <span className="reorder-buttons"><button type="button" aria-label="Move up" disabled={index === 0 || busy} onClick={() => void move(index, -1)}><Icon name="chevronUp" /></button><button type="button" aria-label="Move down" disabled={index === categories.length - 1 || busy} onClick={() => void move(index, 1)}><Icon name="chevronDown" /></button></span>
                </div>
              ))}
            </div>
          </div>
          <div className="manager-detail panel">
            {selected ? <>
              <div className="detail-hero"><div><span>CATEGORY</span><h3>{selected.slug}</h3><p>Created {formatDate(selected.createdAt)}</p></div><StatusBadge status={selected.status} /></div>
              <div className="detail-actions"><Button tone="primary" icon="edit" disabled={busy || !revisionsReady} onClick={() => { setError(''); setRevisionOpen(true); }}>New revision</Button>{selected.status === 'ARCHIVED' ? <Button icon="restore" disabled={busy} onClick={() => void mutate(() => apiFetch(`tutorial-categories/${selected.id}/restore`, { method: 'POST' }), 'Category restored.').catch(() => undefined)}>Restore</Button> : <Button tone="quiet" icon="archive" disabled={busy} onClick={() => void mutate(() => apiFetch(`tutorial-categories/${selected.id}/archive`, { method: 'POST' }), 'Category archived.').catch(() => undefined)}>Archive</Button>}</div>
              <div className="revision-heading"><div><span>REVISION HISTORY</span><h4>{revisionsReady ? `${revisions.length} saved versions` : 'Loading revisions…'}</h4></div></div>
              <div className="revision-list" aria-busy={!revisionsReady && currentRevisions?.status !== 'error'}>
                {currentRevisions?.status === 'error' ? <div className="notice notice-error" role="alert">{currentRevisions.error}</div> : !revisionsReady ? <Spinner label="Loading category revisions" /> : revisions.length ? [...revisions].sort((a, b) => b.revision - a.revision).map((revision) => (
                  <article key={revision.id} className={selected.publishedRevision === revision.revision ? 'current' : ''}>
                    <span className="revision-number">v{revision.revision}</span><div><strong>{revision.label.en}</strong><small dir="rtl">{revision.label.ar}</small><p>{revision.iconCode} · {formatDate(revision.createdAt)}</p></div>
                    <div className="revision-actions">{selected.publishedRevision === revision.revision ? <span className="current-label"><Icon name="check" /> Live</span> : selected.publishedRevision == null || revision.revision > selected.publishedRevision ? <Button tone="primary" disabled={busy} onClick={() => void mutate(() => apiFetch(`tutorial-categories/${selected.id}/revisions/${revision.revision}/publish`, { method: 'POST' }), `Revision ${revision.revision} published.`).catch(() => undefined)}>Publish</Button> : <Button tone="quiet" disabled={busy} onClick={() => void mutate(() => apiFetch(`tutorial-categories/${selected.id}/revisions/${revision.revision}/rollback`, { method: 'POST' }), `Rolled back to revision ${revision.revision}.`).catch(() => undefined)}>Rollback</Button>}</div>
                  </article>
                )) : <EmptyState icon="history" title="No revisions yet" copy="Create a bilingual label revision before publishing this category." />}
              </div>
            </> : <EmptyState icon="categories" title="Choose a category" copy="Select a category to manage revisions and publication." />}
          </div>
        </section>
      ) : <EmptyState icon="categories" title="No categories yet" copy="Create your first category to organize guides on the public site." action={<Button tone="primary" icon="plus" onClick={() => { setError(''); setCreateOpen(true); }}>Create category</Button>} />}

      {createOpen ? <div ref={createDialogRef} className="modal-layer" role="dialog" aria-modal="true" aria-label="Create a category"><button className="modal-scrim" type="button" tabIndex={-1} onClick={() => { setCreateOpen(false); setError(''); }} disabled={busy} aria-label="Close dialog" /><form className="modal-card compact" onSubmit={createCategory}><div className="modal-heading"><div><span>NEW CATEGORY</span><h3>Create a category</h3></div><button type="button" onClick={() => { setCreateOpen(false); setError(''); }} disabled={busy} aria-label="Close dialog"><Icon name="close" /></button></div><Field label="Stable slug" hint="Lowercase letters, numbers, and hyphens. Maximum 64 characters. This cannot be renamed later."><Input name="slug" placeholder="reading-basics" pattern="[a-z0-9]+(?:-[a-z0-9]+)*" maxLength={64} required autoFocus /></Field>{error ? <div className="notice notice-error" role="alert">{error}</div> : null}<div className="modal-actions"><Button type="button" onClick={() => { setCreateOpen(false); setError(''); }} disabled={busy}>Cancel</Button><Button tone="primary" icon="plus" type="submit" disabled={busy}>Create category</Button></div></form></div> : null}
      {revisionOpen && selected && revisionsReady ? <div ref={revisionDialogRef} className="modal-layer" role="dialog" aria-modal="true" aria-label={`New revision for ${selected.slug}`}><button className="modal-scrim" type="button" tabIndex={-1} onClick={() => { setRevisionOpen(false); setError(''); }} disabled={busy} aria-label="Close dialog" /><form key={`${selected.id}-${revisions.length}`} className="modal-card" onSubmit={createRevision}><div className="modal-heading"><div><span>NEW REVISION · {selected.slug}</span><h3>Bilingual category label</h3></div><button type="button" onClick={() => { setRevisionOpen(false); setError(''); }} disabled={busy} aria-label="Close dialog"><Icon name="close" /></button></div><div className="form-grid"><Field label="English label"><Input name="labelEn" defaultValue={revisionDefaults.labelEn} placeholder="Getting started" required /></Field><Field label="Arabic label"><Input name="labelAr" defaultValue={revisionDefaults.labelAr} placeholder="البدء" dir="rtl" required /></Field><Field label="Icon code" wide hint="Supported public icons: book, search, download, settings"><select className="input" name="iconCode" defaultValue={revisionDefaults.iconCode}><option value="book">Book</option><option value="search">Search</option><option value="download">Download</option><option value="settings">Settings</option></select></Field></div>{error ? <div className="notice notice-error" role="alert">{error}</div> : null}<div className="modal-actions"><Button type="button" onClick={() => { setRevisionOpen(false); setError(''); }} disabled={busy}>Cancel</Button><Button tone="primary" icon="check" type="submit" disabled={busy}>Save revision</Button></div></form></div> : null}
    </div>
  );
}
