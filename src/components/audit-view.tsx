'use client';

import { useEffect, useState } from 'react';

import { apiFetch } from '@/lib/client-api';
import type { AuditEntry } from '@/lib/types';
import { Icon } from './icons';
import { Button, EmptyState, Spinner, formatActionName, formatDate } from './ui';

type AuditPage = { items: AuditEntry[]; page: number; size: number; total: number };
type AuditState =
  | { pageIndex: number; status: 'ready'; data: AuditPage }
  | { pageIndex: number; status: 'error'; message: string };
const PAGE_SIZE = 50;

export function AuditView() {
  const [pageIndex, setPageIndex] = useState(0);
  const [state, setState] = useState<AuditState | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void apiFetch<AuditPage>(`audit?page=${pageIndex}&size=${PAGE_SIZE}`, { signal: controller.signal })
      .then((data) => {
        if (active) setState({ pageIndex, status: 'ready', data });
      })
      .catch((caught: unknown) => {
        if (!active || (caught instanceof DOMException && caught.name === 'AbortError')) return;
        setState({ pageIndex, status: 'error', message: caught instanceof Error ? caught.message : 'Could not load audit history.' });
      });
    return () => { active = false; controller.abort(); };
  }, [pageIndex]);

  const current = state?.pageIndex === pageIndex ? state : null;
  const loading = current === null;
  const error = current?.status === 'error' ? current.message : '';
  const page = state?.status === 'ready' ? state.data : null;

  if (!page) return error ? <div className="notice notice-error" role="alert">{error}</div> : <Spinner label="Loading audit history" />;

  const effectiveSize = page.size > 0 ? page.size : PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(page.total / effectiveSize));
  const startItem = page.total === 0 ? 0 : pageIndex * effectiveSize + 1;
  const endItem = Math.min(page.total, pageIndex * effectiveSize + page.items.length);
  const hasPrevious = pageIndex > 0;
  const hasNext = (pageIndex + 1) * effectiveSize < page.total;

  return (
    <div className="view-stack">
      <section className="view-heading"><div><span className="eyebrow"><Icon name="audit" /> IMMUTABLE EVIDENCE</span><h2>Audit history</h2><p>Identifiers, revision numbers, checksums, and outcomes are recorded here. Source bodies, credentials, headers, and passwords are deliberately excluded.</p></div></section>
      {error ? <div className="notice notice-error" role="alert">{error}</div> : null}
      <section className="panel audit-table" aria-busy={loading}>
        {page.items.length ? (
          <>
            <div className="audit-header"><span>ACTION</span><span>ENTITY</span><span>SAFE DETAILS</span><span>TIME</span></div>
            {page.items.map((entry) => (
              <article key={entry.id}>
                <div><Icon name="audit" /><strong>{formatActionName(entry.action)}</strong></div>
                <div><span>{entry.entityType}</span><code>{entry.entityId}</code></div>
                <pre>{JSON.stringify(entry.detail, null, 2)}</pre>
                <time dateTime={entry.createdAt}>{formatDate(entry.createdAt)}</time>
              </article>
            ))}
          </>
        ) : (
          <EmptyState icon="audit" title="No audit events yet" copy="Verified administrative operations will appear here automatically." />
        )}
        <nav className="audit-pagination" aria-label="Audit history pagination">
          <span className="audit-pagination-summary">
            {page.total === 0 ? '0 total events' : `Showing ${startItem}–${endItem} of ${page.total} events · Page ${pageIndex + 1} of ${totalPages}`}
          </span>
          <div className="audit-pagination-actions">
            <Button type="button" disabled={loading || !hasPrevious} onClick={() => setPageIndex((index) => Math.max(0, index - 1))}>Previous</Button>
            <Button type="button" disabled={loading || !hasNext} onClick={() => setPageIndex((index) => index + 1)}>Next</Button>
          </div>
        </nav>
      </section>
    </div>
  );
}
