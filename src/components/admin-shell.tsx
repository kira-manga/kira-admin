'use client';

import { ReactNode, useEffect, useRef, useState } from 'react';

import { mediaGenerationQuery } from '@/lib/session-contract';
import type { AdminSession, NavView } from '@/lib/types';
import { Icon, type IconName } from './icons';

const navigation: Array<{ id: NavView; label: string; detail: string; icon: IconName }> = [
  { id: 'overview', label: 'Overview', detail: 'Workspace pulse', icon: 'overview' },
  { id: 'sources', label: 'Sources', detail: 'Catalog & revisions', icon: 'sources' },
  { id: 'changesets', label: 'Changesets', detail: 'Atomic releases', icon: 'changesets' },
  { id: 'audit', label: 'Audit history', detail: 'Verified activity', icon: 'audit' },
  { id: 'tutorials', label: 'Tutorials', detail: 'Guides & revisions', icon: 'tutorials' },
  { id: 'categories', label: 'Categories', detail: 'Library structure', icon: 'categories' },
  { id: 'media', label: 'Media', detail: 'Screenshots & assets', icon: 'media' },
  { id: 'complaints', label: 'Complaints', detail: 'Search & moderation', icon: 'audit' },
];

export function AdminShell({
  session,
  view,
  onView,
  onLogout,
  complaintsEnabled = true,
  children,
}: {
  session: AdminSession;
  view: NavView;
  onView: (view: NavView) => void;
  onLogout: () => void;
  complaintsEnabled?: boolean;
  children: ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const visibleNavigation = complaintsEnabled
    ? navigation
    : navigation.filter((item) => item.id !== 'complaints');
  const current = visibleNavigation.find((item) => item.id === view) ?? visibleNavigation[0];
  const manifestHref = `/api/catalog/manifest?${mediaGenerationQuery}=${encodeURIComponent(session.generation)}`;

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMobileOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  return (
    <div className="admin-shell">
      <aside className={`sidebar${mobileOpen ? ' sidebar-open' : ''}`}>
        <div className="brand"><span>K</span><div><strong>Kira</strong><small>Admin Studio</small></div></div>
        <button className="mobile-close" type="button" onClick={() => setMobileOpen(false)} aria-label="Close navigation"><Icon name="close" /></button>
        <nav>
          <p>WORKSPACE</p>
          {visibleNavigation.map((item) => (
            <button key={item.id} type="button" className={view === item.id ? 'active' : ''} aria-current={view === item.id ? 'page' : undefined} onClick={() => { onView(item.id); setMobileOpen(false); }}>
              <span><Icon name={item.icon} /></span><div><strong>{item.label}</strong><small>{item.detail}</small></div>
            </button>
          ))}
        </nav>
        <div className="sidebar-note"><Icon name="audit" /><div><strong>Safe publishing</strong><small>Optimistic drafts, password step-up, and atomic catalogs.</small></div></div>
        <div className="profile-card">
          <span>{session.email.slice(0, 1).toUpperCase()}</span>
          <div><strong>{session.email}</strong><small>Administrator</small></div>
          <button type="button" onClick={onLogout} title="Sign out" aria-label="Sign out"><Icon name="logout" /></button>
        </div>
      </aside>
      {mobileOpen ? <button className="sidebar-scrim" type="button" tabIndex={-1} onClick={() => setMobileOpen(false)} aria-label="Close navigation" /> : null}
      <main className="workspace">
        <header className="topbar">
          <button ref={menuButtonRef} className="menu-button" type="button" onClick={() => setMobileOpen(true)} aria-label="Open navigation" aria-expanded={mobileOpen}><Icon name="menu" /></button>
          <div><span>{current.detail}</span><h1>{current.label}</h1></div>
          <a href={manifestHref} target="_blank" rel="noopener noreferrer" aria-label="View live catalog"><span>View live catalog</span> <Icon name="arrow" /></a>
        </header>
        <div className="workspace-content">{children}</div>
      </main>
    </div>
  );
}
