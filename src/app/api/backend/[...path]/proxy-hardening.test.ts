import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AdminSessionCookie } from '@/lib/server-session';
import { createSessionFixture, fixtureSigningSecret, signedRequestHeaders } from '@/test/server-session-fixture';

const adminOrigin = 'https://admin.example.test';
const fetchMock = vi.fn<typeof fetch>();
let session: AdminSessionCookie;

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('KIRA_BACKEND_URL', 'http://backend:8080');
  vi.stubEnv('KIRA_ADMIN_ORIGIN', adminOrigin);
  vi.stubEnv('KIRA_ADMIN_TRUSTED_INGRESS', 'false');
  vi.stubEnv('KIRA_ADMIN_SESSION_SECRET', fixtureSigningSecret);
  session = createSessionFixture('fixture-proxy-hardening-jwt');
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('backend BFF proxy traversal, body cap, and response header hardening', () => {
  it.each([
    { method: 'PUT' as const, path: ['tutorials', '..', 'sources', 'Azora', 'operational-mode'] },
    { method: 'GET' as const, path: ['tutorials', '.', 'revisions'] },
    { method: 'POST' as const, path: ['sources', '..', 'source-catalog-v2', 'cutover'] },
    { method: 'PUT' as const, path: ['sources', 'Azora/disable', 'editor-draft'] },
    { method: 'PUT' as const, path: ['sources', 'Azora\\disable', 'editor-draft'] },
    { method: 'PUT' as const, path: ['sources', 'Azora%2f..%2fdisable', 'editor-draft'] },
    { method: 'PUT' as const, path: ['sources', 'Azora\u0000', 'editor-draft'] },
    { method: 'PUT' as const, path: ['sources', '', 'editor-draft'] },
    { method: 'GET' as const, path: ['audit', 'extra'] },
    { method: 'DELETE' as const, path: ['tutorials', '12345678-1234-4234-8234-123456789abc'] },
  ])('rejects disallowed or traversal path $method $path before calling upstream', async ({ method, path }) => {
    const handlers = await import('./route');
    const response = await handlers[method](
      new Request(`${adminOrigin}/api/backend/safe-placeholder`, {
        method,
        headers: signedRequestHeaders(session),
        ...(method === 'GET' ? {} : { body: '{}' }),
      }),
      { params: Promise.resolve({ path }) },
    );
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects requests whose Content-Length exceeds 5 MiB with 413 before upstream', async () => {
    const { PUT } = await import('./route');
    const path = ['sources', 'Azora', 'editor-draft'];
    const response = await PUT(
      new Request(`${adminOrigin}/api/backend/${path.join('/')}`, {
        method: 'PUT',
        headers: signedRequestHeaders(session, [], {
          'Content-Type': 'application/json',
          'Content-Length': String(5 * 1024 * 1024 + 1),
        }),
        body: '{}',
      }),
      { params: Promise.resolve({ path }) },
    );
    expect(response.status).toBe(413);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects streamed bodies exceeding 5 MiB with 413 and cancels the reader', async () => {
    const { PUT } = await import('./route');
    const path = ['sources', 'Azora', 'editor-draft'];
    const cancel = vi.fn();
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 12) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
      cancel,
    });
    const request = new Request(`${adminOrigin}/api/backend/${path.join('/')}`, {
      method: 'PUT',
      headers: signedRequestHeaders(session, [], { 'Content-Type': 'application/json' }),
      body,
      duplex: 'half',
    } as RequestInit);

    const response = await PUT(request, { params: Promise.resolve({ path }) });
    expect(response.status).toBe(413);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(cancel).toHaveBeenCalledOnce();
    expect(sent).toBeLessThan(12);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('defaults Cache-Control to no-store and forwards only validated numeric Retry-After on 429/503', async () => {
    const { GET } = await import('./route');

    fetchMock.mockResolvedValueOnce(new Response('{"items":[]}', {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Retry-After': '30' },
    }));
    const ok = await GET(
      new Request(`${adminOrigin}/api/backend/audit`, { headers: signedRequestHeaders(session) }),
      { params: Promise.resolve({ path: ['audit'] }) },
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(ok.headers.get('retry-after')).toBeNull();

    for (const [status, retryAfter, expected] of [
      [429, '45', '45'],
      [503, '120', '120'],
      [429, 'not-a-number', null],
      [503, '1234567', null],
    ] as const) {
      fetchMock.mockResolvedValueOnce(new Response('{"detail":"busy"}', {
        status,
        headers: { 'Content-Type': 'application/json', 'Retry-After': retryAfter },
      }));
      const res = await GET(
        new Request(`${adminOrigin}/api/backend/audit`, { headers: signedRequestHeaders(session) }),
        { params: Promise.resolve({ path: ['audit'] }) },
      );
      expect(res.status).toBe(status);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('retry-after')).toBe(expected);
    }
  });

  it('aborts a stalled request body read via the shared request signal and cancels the stream before upstream', async () => {
    const { PUT } = await import('./route');
    const path = ['sources', 'Azora', 'editor-draft'];
    const controller = new AbortController();
    const cancel = vi.fn();
    let startedPull!: () => void;
    const pulling = new Promise<void>((resolve) => { startedPull = resolve; });
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          startedPull();
        },
        cancel,
      },
      { highWaterMark: 0 },
    );
    const request = {
      url: `${adminOrigin}/api/backend/${path.join('/')}`,
      method: 'PUT',
      headers: new Headers(signedRequestHeaders(session, [], { 'Content-Type': 'application/json' })),
      body,
      signal: controller.signal,
    } as unknown as Request;

    const pending = PUT(request, { params: Promise.resolve({ path }) });
    await pulling;
    controller.abort();
    const response = await pending;
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forces Cache-Control: no-store, adds nosniff, and rejects non-JSON upstream Content-Types unread with 502', async () => {
    const { GET } = await import('./route');
    fetchMock.mockResolvedValueOnce(new Response('{"items":[]}', {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
    }));
    const ok = await GET(
      new Request(`${adminOrigin}/api/backend/audit`, { headers: signedRequestHeaders(session) }),
      { params: Promise.resolve({ path: ['audit'] }) },
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');

    for (const badType of ['text/html; charset=utf-8', 'image/svg+xml']) {
      const cancel = vi.fn();
      fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode('<script>alert(1)</script>')); },
        cancel,
      }), { status: 200, headers: { 'Content-Type': badType } }));
      const rejected = await GET(
        new Request(`${adminOrigin}/api/backend/audit`, { headers: signedRequestHeaders(session) }),
        { params: Promise.resolve({ path: ['audit'] }) },
      );
      expect(rejected.status).toBe(502);
      expect(rejected.headers.get('cache-control')).toBe('no-store');
      expect(rejected.headers.get('x-content-type-options')).toBe('nosniff');
      expect(cancel).toHaveBeenCalledOnce();
    }
  });

  it('returns 404 for all /api/backend/complaints/* routes when KIRA_ADMIN_COMPLAINTS_ENABLED=false and allows them when enabled', async () => {
    const complaintId = '11111111-1111-4111-8111-111111111111';
    const scope = '22222222-2222-4222-8222-222222222222';
    vi.stubEnv('KIRA_ADMIN_COMPLAINTS_ENABLED', 'false');
    const handlers = await import('./route');
    const cases: Array<{ method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string[]; query?: string; body?: string }> = [
      { method: 'GET', path: ['complaints', complaintId], query: `?dataScopeId=${scope}` },
      { method: 'GET', path: ['complaints', 'stats'], query: `?dataScopeId=${scope}` },
      { method: 'POST', path: ['complaints', 'search'], body: JSON.stringify({ dataScopeId: scope }) },
      { method: 'POST', path: ['complaints', 'batch'], query: `?dataScopeId=${scope}`, body: '{}' },
      { method: 'PATCH', path: ['complaints', complaintId, 'status'], query: `?dataScopeId=${scope}`, body: '{"status":"RESOLVED"}' },
      { method: 'DELETE', path: ['complaints', complaintId], query: `?dataScopeId=${scope}` },
    ];
    for (const entry of cases) {
      const response = await handlers[entry.method](
        new Request(`${adminOrigin}/api/backend/${entry.path.join('/')}${entry.query ?? ''}`, {
          method: entry.method,
          headers: signedRequestHeaders(session, [], { 'X-Kira-Complaint-Contract': '1' }),
          ...(entry.body !== undefined ? { body: entry.body } : {}),
        }),
        { params: Promise.resolve({ path: entry.path }) },
      );
      expect(response.status, `${entry.method} /${entry.path.join('/')}`).toBe(404);
      expect(await response.json()).toEqual({ detail: 'Admin route is not allowed.' });
    }
    expect(fetchMock).not.toHaveBeenCalled();

    // Non-complaint routes remain unaffected when Complaints are disabled.
    fetchMock.mockResolvedValueOnce(Response.json({ items: [] }));
    const auditRes = await handlers.GET(
      new Request(`${adminOrigin}/api/backend/audit`, { headers: signedRequestHeaders(session) }),
      { params: Promise.resolve({ path: ['audit'] }) },
    );
    expect(auditRes.status).toBe(200);

    // Re-enabling allows complaint requests through to the backend.
    vi.stubEnv('KIRA_ADMIN_COMPLAINTS_ENABLED', 'true');
    fetchMock.mockResolvedValueOnce(new Response('{"items":[],"nextCursor":null}', {
      status: 200,
      headers: { 'Content-Type': 'application/json;charset=UTF-8', 'X-Kira-Complaint-Contract': '1' },
    }));
    const searchRes = await handlers.POST(
      new Request(`${adminOrigin}/api/backend/complaints/search`, {
        method: 'POST',
        headers: signedRequestHeaders(session, [], { 'X-Kira-Complaint-Contract': '1' }),
        body: JSON.stringify({ dataScopeId: scope, limit: 10 }),
      }),
      { params: Promise.resolve({ path: ['complaints', 'search'] }) },
    );
    expect(searchRes.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
