'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { useActionOwner } from '@/lib/action-owner';
import { clearLocalSession, hasLiveLocalSession, logoutSession, sessionFetch, setSessionExpiredHandler } from '@/lib/client-api';
import { isTerminalComplaintOperation, type ComplaintOperation } from '@/lib/complaint-mutation-client';
import type { AdminSession, NavView } from '@/lib/types';
import { AdminShell } from './admin-shell';
import { AuditView } from './audit-view';
import { CategoriesView } from './categories-view';
import { ChangesetsView } from './changesets-view';
import { ComplaintDetailView } from './complaint-detail-view';
import { LoginScreen } from './login-screen';
import { MediaView } from './media-view';
import { OverviewView } from './overview-view';
import { SourcesView } from './sources-view';
import { TutorialsView } from './tutorials-view';
import { Spinner } from './ui';

export function AdminApp({ complaintsEnabled = true }: { complaintsEnabled?: boolean } = {}) {
  const [session, setSession] = useState<AdminSession | null | undefined>(undefined);
  const [view, setView] = useState<NavView>('overview');
  const [notice, setNotice] = useState('');
  const owner = useActionOwner();
  const transition = useRef(0);
  const retiredGenerationRef = useRef<string | null>(null);
  const [complaintOperation, setComplaintOperation] = useState<ComplaintOperation | null>(null);
  const complaintOperationRef = useRef<ComplaintOperation | null>(null);
  const activeView: NavView = !complaintsEnabled && view === 'complaints' ? 'overview' : view;
  const handleView = useCallback((next: NavView) => {
    if (!complaintsEnabled && next === 'complaints') return;
    setView(next);
  }, [complaintsEnabled]);
  const changeComplaintOperation = useCallback((expected: ComplaintOperation | null, next: ComplaintOperation | null) => {
    if (!owner.captureLifetime()() || complaintOperationRef.current !== expected) return false;
    complaintOperationRef.current = next;
    setComplaintOperation(next);
    return true;
  }, [owner]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      const pending = complaintOperationRef.current;
      if (!pending || pending.phase === 'prepared' || isTerminalComplaintOperation(pending)) return;
      event.preventDefault(); event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const refreshSession = useCallback(async () => {
    const version = ++transition.current;
    const mounted = owner.captureLifetime();
    const current = () => mounted() && version === transition.current;
    try {
      const result = await sessionFetch(current);
      if (current() && result !== undefined) { setSession(result); setNotice(''); }
    } catch (error) {
      if (current()) { setSession(null); setNotice(error instanceof Error ? error.message : 'Session check failed.'); }
    }
  }, [owner]);
  useEffect(() => {
    // The state update happens after the external session request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshSession();
  }, [refreshSession]);

  const logout = useCallback((warn = true) => {
    const pending = complaintOperationRef.current;
    if (warn && pending && pending.phase !== 'prepared' && !isTerminalComplaintOperation(pending)
      && !window.confirm('A complaint operation is retained. Signing out will make it non-sendable; it does not cancel or establish its outcome. Continue?')) return;
    const version = ++transition.current;
    const mounted = owner.captureLifetime();
    const work = logoutSession();
    setSession(null);
    setNotice('');
    void work.catch(() => {
      if (mounted() && transition.current === version) setNotice('Signed out locally; server sign-out could not be confirmed.');
    });
  }, [owner]);

  const handleSessionExpired = useCallback((generation: string) => {
    if (retiredGenerationRef.current === generation) return;
    retiredGenerationRef.current = generation;
    if (hasLiveLocalSession(generation)) {
      logout(false);
      return;
    }
    transition.current++;
    clearLocalSession();
    setSession(null);
    setNotice('');
  }, [logout]);

  useEffect(() => {
    if (!session) {
      setSessionExpiredHandler(null);
      return;
    }
    const activeGeneration = session.generation;
    setSessionExpiredHandler((generation) => {
      if (generation === activeGeneration) handleSessionExpired(generation);
    });
    return () => setSessionExpiredHandler(null);
  }, [session, handleSessionExpired]);

  if (session === undefined) return <main className="boot-screen"><div className="brand-mark">K</div><Spinner label="Opening Admin Studio" /></main>;
  if (!session) return <LoginScreen onSuccess={refreshSession} notice={notice} />;

  const expireCurrentSession = () => handleSessionExpired(session.generation);

  return (
    <AdminShell key={session.generation} session={session} view={activeView} onView={handleView} complaintsEnabled={complaintsEnabled} onLogout={() => { retiredGenerationRef.current = session.generation; logout(); }}>
      {activeView === 'overview' ? <OverviewView onNavigate={handleView} /> : null}
      {activeView === 'sources' ? <SourcesView onSessionExpired={expireCurrentSession} /> : null}
      {activeView === 'changesets' ? <ChangesetsView onSessionExpired={expireCurrentSession} /> : null}
      {activeView === 'audit' ? <AuditView /> : null}
      {activeView === 'tutorials' ? <TutorialsView /> : null}
      {activeView === 'categories' ? <CategoriesView /> : null}
      {activeView === 'media' ? <MediaView /> : null}
      {complaintsEnabled && activeView === 'complaints' ? <ComplaintDetailView controls={{ generation: session.generation, operation: complaintOperation,
        changeOperation: changeComplaintOperation, onSessionExpired: expireCurrentSession }} /> : null}
    </AdminShell>
  );
}
