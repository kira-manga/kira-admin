import { Buffer } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AdminSessionCookie } from '@/lib/server-session';
import { sessionGenerationHeader } from '@/lib/session-contract';
import { createSessionFixture, fixtureSigningSecret, signedRequestHeaders } from '@/test/server-session-fixture';
import { GET } from './route';

vi.mock('../../../../lib/server-config', () => ({ backendUrl: 'http://backend.internal:8080' }));

const requestUrl = 'https://admin.example/api/catalog/manifest';
const maximumBodyBytes = 5_242_880;
const sessionToken = 'fixture-only-manifest-admin-jwt';
const fetchMock = vi.fn<typeof fetch>();
const fixture = new TextEncoder().encode('{\n  "catalogRevision": 7, "sources": [{"api": "漫画"}]\n}\n');
const manifestHeaders = {
  'Content-Type': 'application/json; charset=UTF-8',
  ETag: '"manifest-checksum"',
  'X-Config-Revision': '7',
  'X-Config-Checksum': 'manifest-checksum',
  'X-Config-Signature-Format': 'kira-source-catalog-manifest-v1',
  'X-Config-Signature-Algorithm': 'Ed25519',
  'X-Config-Signing-Key-Id': 'test-key',
  'X-Config-Signature': 'test-signature',
  'X-Config-Previous-Revision': '6',
  'X-Config-Previous-Checksum': 'previous-checksum',
  'X-Config-Created-At': '2026-09-09T00:00:00Z',
};

let session: AdminSessionCookie;

function openBody(chunks: Uint8Array[] = [], cancel = vi.fn()) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
    },
    cancel,
  });
  return { body, cancel };
}

function expectLocalHeaders(response: Response) {
  expect(response.headers.get('cache-control')).toBe('no-store, no-transform');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
}

function authenticatedRequest(url = requestUrl, extra: HeadersInit = {}, signal?: AbortSignal) {
  return new Request(url, { headers: signedRequestHeaders(session, [], extra), signal });
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('KIRA_ADMIN_ORIGIN', 'https://admin.example');
  vi.stubEnv('KIRA_ADMIN_SESSION_SECRET', fixtureSigningSecret);
  session = createSessionFixture(sessionToken);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('authenticated latest live catalog manifest route', () => {
  it('requires a valid admin session and rejects unauthenticated or legacy requests with 401 before upstream', async () => {
    for (const headers of [
      new Headers(),
      new Headers({ Cookie: 'kira_admin_session=secret', [sessionGenerationHeader]: session.generation }),
      new Headers({ [sessionGenerationHeader]: session.generation }),
      new Headers({ Cookie: `${session.name}=${session.value}` }),
    ]) {
      const response = await GET(new Request(requestUrl, { headers }));
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe('KiraSession realm="kira-admin-bff"');
      expectLocalHeaders(response);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects invalid, injected, duplicate, or mismatched query selectors with 400 before upstream', async () => {
    const cases = [
      authenticatedRequest(`${requestUrl}?url=https://attacker.example&path=/api/v1/admin/sources`),
      authenticatedRequest(`${requestUrl}?sessionGeneration=not-a-uuid`),
      authenticatedRequest(`${requestUrl}?sessionGeneration=${session.generation}&sessionGeneration=${session.generation}`),
      authenticatedRequest(`${requestUrl}?sessionGeneration=12345678-1234-4234-8234-123456789abc`),
    ];
    for (const req of cases) {
      const response = await GET(req);
      expect(response.status).toBe(400);
      expectLocalHeaders(response);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('supports new-tab navigation via ?sessionGeneration=<G> without custom headers', async () => {
    fetchMock.mockResolvedValue(new Response(fixture, { headers: manifestHeaders }));
    const headers = signedRequestHeaders(session);
    headers.delete(sessionGenerationHeader);
    const response = await GET(new Request(`${requestUrl}?sessionGeneration=${session.generation}`, { headers }));

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('http://backend.internal:8080/api/v1/admin/documents/latest/manifest');
    expect(new Headers(options?.headers).get('authorization')).toBe(`Bearer ${sessionToken}`);
    expectLocalHeaders(response);
  });

  it('forwards only the verified admin bearer token to /api/v1/admin/documents/latest/manifest and preserves allowed headers', async () => {
    const upstream = new Response(fixture, {
      headers: {
        ...manifestHeaders,
        'Cache-Control': 'public, max-age=300',
        'Content-Length': '1',
        'Content-Encoding': 'gzip',
        'Set-Cookie': 'private=secret',
        Location: 'http://backend.internal:8080/private',
        'X-Config-Unrecognized': 'private',
        'X-Private': 'secret',
        'X-Content-Type-Options': 'wrong',
      },
    });
    fetchMock.mockResolvedValue(upstream);
    const response = await GET(authenticatedRequest(requestUrl, {
      Authorization: 'Bearer caller-secret',
      'X-Kira-Admin-Step-Up': 'secret',
      'X-Kira-Csrf': 'secret',
      Host: 'attacker.example',
      'X-Arbitrary': 'secret',
      Accept: 'text/html',
      'Cache-Control': 'only-if-cached',
      'If-None-Match': '"previous"',
    }));

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('http://backend.internal:8080/api/v1/admin/documents/latest/manifest');
    expect(options).toMatchObject({ method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error' });
    expect([...new Headers(options?.headers)]).toEqual([
      ['accept', 'application/json'],
      ['authorization', `Bearer ${sessionToken}`],
      ['cache-control', 'no-cache'],
      ['if-none-match', '"previous"'],
    ]);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(fixture);
    for (const [name, value] of Object.entries(manifestHeaders)) expect(response.headers.get(name)).toBe(value);
    for (const name of ['set-cookie', 'location', 'content-length', 'content-encoding', 'x-config-unrecognized', 'x-private']) {
      expect(response.headers.get(name)).toBeNull();
    }
    expectLocalHeaders(response);
    expect(upstream.body?.locked).toBe(false);
  });

  it('accepts a bodiless 304 without Content-Type and retains its integrity metadata', async () => {
    const headers = new Headers(manifestHeaders);
    headers.delete('content-type');
    fetchMock.mockResolvedValue(new Response(null, { status: 304, headers }));
    const response = await GET(authenticatedRequest());
    expect(response.status).toBe(304);
    expect(response.body).toBeNull();
    expect(response.headers.get('content-type')).toBeNull();
    expect(response.headers.get('etag')).toBe(manifestHeaders.ETag);
    expect(response.headers.get('x-config-signature')).toBe(manifestHeaders['X-Config-Signature']);
    expectLocalHeaders(response);
  });

  it('accepts exactly 5 MiB of decoded bytes regardless of a falsely small encoded length', async () => {
    const bytes = new Uint8Array(maximumBodyBytes).fill(32);
    bytes.set(new TextEncoder().encode('{}'));
    fetchMock.mockResolvedValue(new Response(bytes, {
      headers: { 'Content-Type': 'application/json', 'Content-Length': '1', 'Content-Encoding': 'gzip' },
    }));
    const response = await GET(authenticatedRequest());
    expect(response.status).toBe(200);
    const actual = Buffer.from(await response.arrayBuffer());
    expect(actual.byteLength).toBe(maximumBodyBytes);
    expect(actual.equals(bytes)).toBe(true);
    expect(response.headers.get('content-length')).toBeNull();
    expect(response.headers.get('content-encoding')).toBeNull();
  });

  it.each([undefined, '1'])('cancels a streamed 5 MiB+1 response with Content-Length %s before returning any signed bytes', async (length) => {
    const { body, cancel } = openBody([new Uint8Array(maximumBodyBytes - 1), new Uint8Array(2)]);
    const headers = new Headers(manifestHeaders);
    if (length !== undefined) headers.set('Content-Length', length);
    fetchMock.mockResolvedValue(new Response(body, { headers }));
    const response = await GET(authenticatedRequest());

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ detail: 'The live catalog could not be loaded.' });
    expect(response.headers.get('etag')).toBeNull();
    expect(response.headers.get('x-config-signature')).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(body.locked).toBe(false);
    expectLocalHeaders(response);
  });

  it.each([
    [302, 'application/json', 502, 'The live catalog could not be loaded.'],
    [200, 'text/html', 502, 'The live catalog could not be loaded.'],
    [206, 'application/json', 502, 'The live catalog could not be loaded.'],
    [202, 'application/json', 502, 'The live catalog could not be loaded.'],
    [401, 'application/problem+json', 401, 'The live catalog request was not authorized.'],
    [403, 'application/problem+json', 403, 'Live catalog access was denied.'],
    [404, 'application/problem+json', 404, 'The live catalog is not available.'],
    [503, 'application/problem+json', 502, 'The live catalog could not be loaded.'],
  ])('sanitizes upstream %s/%s and cancels without reading the error body', async (status, type, expected, detail) => {
    const { body, cancel } = openBody([new TextEncoder().encode('http://backend.internal:8080 private secret')]);
    const getReader = vi.spyOn(body, 'getReader');
    fetchMock.mockResolvedValue(new Response(body, {
      status: Number(status),
      headers: { ...manifestHeaders, 'Content-Type': String(type), Location: 'http://backend.internal:8080/private', 'WWW-Authenticate': 'KiraSession realm="kira-admin-bff"' },
    }));
    const response = await GET(authenticatedRequest());

    expect(response.status).toBe(expected);
    expect(await response.json()).toEqual({ detail });
    expect(getReader).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    for (const name of ['etag', 'x-config-signature', 'location', 'www-authenticate']) expect(response.headers.get(name)).toBeNull();
    expectLocalHeaders(response);
  });

  it('keeps cleanup rejection from replacing a sanitized error', async () => {
    const cancel = vi.fn(() => Promise.reject(new Error('http://backend.internal:8080 private cleanup')));
    const { body } = openBody([], cancel);
    fetchMock.mockResolvedValue(new Response(body, { status: 503 }));
    const response = await GET(authenticatedRequest());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ detail: 'The live catalog could not be loaded.' });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('sanitizes a transport failure without exposing the configured origin', async () => {
    fetchMock.mockRejectedValue(new Error('http://backend.internal:8080 secret'));
    const response = await GET(authenticatedRequest());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ detail: 'The live catalog could not be loaded.' });
    expectLocalHeaders(response);
  });

  it('treats a non-deadline body AbortError as 502 and releases the reader', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new DOMException('private upstream failure', 'AbortError'));
      },
    });
    fetchMock.mockResolvedValue(new Response(body, { headers: manifestHeaders }));
    const response = await GET(authenticatedRequest());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ detail: 'The live catalog could not be loaded.' });
    expect(body.locked).toBe(false);
  });

  it('enforces the deadline after headers and cancels a stalled partially read body', async () => {
    vi.useFakeTimers();
    const { body, cancel } = openBody([fixture.subarray(0, 8)]);
    fetchMock.mockResolvedValue(new Response(body, { headers: manifestHeaders }));
    const pending = GET(authenticatedRequest());
    await vi.advanceTimersByTimeAsync(0);
    expect(body.locked).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    const response = await pending;

    expect(response.status).toBe(504);
    expect(await response.json()).toEqual({ detail: 'The live catalog request timed out.' });
    expect(response.headers.get('etag')).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expectLocalHeaders(response);
  });

  it('cancels body work on caller abort without reporting a backend timeout', async () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const { body, cancel } = openBody([fixture.subarray(0, 8)]);
    fetchMock.mockResolvedValue(new Response(body, { headers: manifestHeaders }));
    const pending = GET(authenticatedRequest(requestUrl, {}, caller.signal));
    await vi.advanceTimersByTimeAsync(0);
    expect(body.locked).toBe(true);
    caller.abort(new DOMException('caller left', 'AbortError'));
    const response = await pending;

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ detail: 'The live catalog could not be loaded.' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1]?.signal?.reason).toBe(caller.signal.reason);
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not fetch when the caller is already cancelled', async () => {
    const caller = new AbortController();
    caller.abort();
    const response = await GET(authenticatedRequest(requestUrl, {}, caller.signal));
    expect(response.status).toBe(502);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
