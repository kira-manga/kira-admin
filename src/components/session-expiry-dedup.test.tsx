// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SourceCapabilities, SourceDraft, SourceHead, SourceRevision } from '@/lib/types';
import { fixtureGeneration, seedClientSession, sessionAcknowledgement, stepUpAcknowledgement } from '@/test/auth-fixture';
import { AdminApp } from './admin-app';

const stamp = '2026-09-20T00:00:00Z';
const sourceHead: SourceHead = {
  api: 'Azora', displayName: 'Azora', language: 'en', engine: 'generic', status: 'active',
  operationalMode: 'enabled', position: 0, baseUrl: 'https://azora.example.test', adult: false,
  currentPublishedRevisionNumber: 1, latestRevisionNumber: 1, createdAt: stamp, updatedAt: stamp, publishedAt: stamp,
};
const caps: SourceCapabilities = {
  sourceSchemaVersion: 1, catalogSchemaVersion: 2, canonicalization: 'kcj-1', authorableEngines: ['generic'],
  serverLifecycleStates: [], transforms: [], dateStrategies: [], imageStrategies: [], paginationStrategies: [],
  endpointMethods: ['GET'], endpointFormats: ['HTML'], editorDraftMaxBytes: 100_000,
  optimisticLocking: 'etag', publicEnginePolicy: 'generic',
};
const rev: SourceRevision = {
  revisionNumber: 1, status: 'published', checksum: 'a'.repeat(64), createdBy: 'admin',
  createdAt: stamp, publishedAt: stamp, valid: true,
};
const draft: SourceDraft = {
  id: 'draft-1', basedOnRevisionNumber: 1, content: '{"api":"Azora"}', version: 1,
  createdBy: 'admin', updatedBy: 'admin', createdAt: stamp, updatedAt: stamp,
};

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.clear();
  await seedClientSession();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AdminApp session expiry deduplication and local clock expiry', () => {
  it('deduplicates BFF-401 logout when both apiFetch and StepUpDialog observe the same expired generation', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/auth/session') {
        return Response.json({ id: 'admin-1', email: 'admin@example.test', role: 'ADMIN', createdAt: stamp, ...sessionAcknowledgement(fixtureGeneration) });
      }
      if (url === '/api/auth/logout') return new Response(null, { status: 204 });
      if (url === '/api/auth/step-up') return Response.json(stepUpAcknowledgement('source-admin-mutation'));
      if (url === '/api/backend/sources') return Response.json([sourceHead]);
      if (url === '/api/backend/source-changesets') return Response.json([]);
      if (url.startsWith('/api/backend/audit')) return Response.json({ items: [], page: 0, size: 6, total: 0 });
      if (url === '/api/backend/source-studio/capabilities') return Response.json(caps);
      if (url.includes('/revisions?')) return Response.json([rev]);
      if (url.endsWith('/editor-draft') && (init?.method === 'POST' || init?.method === 'PUT')) {
        return Response.json(draft, { headers: { ETag: '"d-1"' } });
      }
      if (url.endsWith('/editor-draft/publish') && init?.method === 'POST') {
        return Response.json({ detail: 'Session expired.' }, { status: 401, headers: { 'WWW-Authenticate': 'KiraSession realm="kira-admin-bff"' } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await act(async () => { root.render(<AdminApp />); });
    await act(async () => {});

    const sourcesNav = [...container.querySelectorAll<HTMLButtonElement>('nav button')].find((b) => b.querySelector('strong')?.textContent === 'Sources')!;
    await act(async () => { sourcesNav.click(); });
    await act(async () => {});

    const editBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Edit selected source'))!;
    await act(async () => { editBtn.click(); });
    await act(async () => {});

    const quickPublishBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Quick publish')!;
    await act(async () => { quickPublishBtn.click(); });
    await act(async () => {});

    const passwordInput = container.querySelector<HTMLInputElement>('[role="dialog"][aria-label="Confirm protected action"] input[type="password"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(passwordInput, 'fixture-only-password');
      passwordInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const stepUpForm = container.querySelector<HTMLFormElement>('[role="dialog"][aria-label="Confirm protected action"] form')!;
    await act(async () => { stepUpForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await act(async () => {});

    const logouts = fetchMock.mock.calls.filter(([path]) => path === '/api/auth/logout');
    expect(logouts).toHaveLength(1);
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
  });

  it('returns to LoginScreen without calling POST /api/auth/logout when local clock expiry fires in captureAdminSession', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/auth/session') {
        return Response.json({ id: 'admin-1', email: 'admin@example.test', role: 'ADMIN', createdAt: stamp, ...sessionAcknowledgement(fixtureGeneration) });
      }
      if (url === '/api/auth/logout') return new Response(null, { status: 204 });
      if (url === '/api/backend/sources') return Response.json([sourceHead]);
      if (url === '/api/backend/source-changesets') return Response.json([]);
      if (url.startsWith('/api/backend/audit')) return Response.json({ items: [], page: 0, size: 6, total: 0 });
      throw new Error(`Unexpected fetch: ${url}`);
    });

    await act(async () => { root.render(<AdminApp />); });
    await act(async () => {});
    expect(container.querySelector('nav')).not.toBeNull();

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 7_200_000);
    const auditNav = [...container.querySelectorAll<HTMLButtonElement>('nav button')].find((b) => b.querySelector('strong')?.textContent === 'Audit history')!;
    await act(async () => { auditNav.click(); });
    await act(async () => {});

    const logouts = fetchMock.mock.calls.filter(([path]) => path === '/api/auth/logout');
    expect(logouts).toHaveLength(0);
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
  });
});
