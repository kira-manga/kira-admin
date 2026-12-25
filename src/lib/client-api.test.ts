import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtureCsrf, fixtureGeneration } from '@/test/auth-fixture';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(async () => {
  vi.resetModules();
  await (await import('@/test/auth-fixture')).seedClientSession();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('apiFetchWithMeta additive history metadata', () => {
  it('keeps the raw array and ETag while returning a decimal-string cursor without Long precision loss', async () => {
    const { apiFetchWithMeta } = await import('./client-api');
    const data = [{ revisionNumber: 14 }];
    const cursor = '9007199254740993';
    fetchMock.mockResolvedValue(Response.json(data, { headers: { ETag: '"history"', 'X-Kira-History-Next-Before': cursor } }));
    expect(await apiFetchWithMeta<typeof data>(`documents?size=20&beforeRevision=${cursor}`)).toEqual({
      data, etag: '"history"', historyNextBefore: cursor,
    });
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/backend/documents?size=20&beforeRevision=${cursor}`);
    expect(fetchMock.mock.calls[0][1]?.cache).toBe('no-store');
  });

  it('omits missing metadata and keeps existing typed data/etag request mocks assignable', async () => {
    const { apiFetchWithMeta } = await import('./client-api');
    const data = { id: 'fixture' };
    fetchMock.mockResolvedValue(Response.json(data));
    expect(await apiFetchWithMeta<typeof data>('sources')).toEqual({ data, etag: null });
    // DraftRequest/ChangesetRequest use this same generic function type.
    const existingRequest: typeof apiFetchWithMeta<typeof data> = async () => ({ data, etag: '"draft-4"' });
    expect(await existingRequest('sources/fixture/editor-draft')).toEqual({ data, etag: '"draft-4"' });
  });

  it('preserves 204 data and ETag without trying to parse an absent body', async () => {
    const { apiFetchWithMeta } = await import('./client-api');
    fetchMock.mockResolvedValue(new Response(null, { status: 204, headers: { ETag: '"draft-5"' } }));
    expect(await apiFetchWithMeta<void>('sources/fixture/editor-draft', { method: 'DELETE' })).toEqual({
      data: undefined, etag: '"draft-5"',
    });
  });

  it('leaves apiFetch callers data-only even when history metadata exists', async () => {
    const { apiFetch } = await import('./client-api');
    fetchMock.mockResolvedValue(Response.json([{ revisionNumber: 20 }], { headers: { 'X-Kira-History-Next-Before': '20' } }));
    expect(await apiFetch('sources/fixture/revisions?size=20')).toEqual([{ revisionNumber: 20 }]);
  });

  it('preserves session CSRF, JSON content type, If-Match and caller abort signal on mutations', async () => {
    const { apiFetchWithMeta } = await import('./client-api');
    fetchMock.mockResolvedValueOnce(Response.json({ id: 'draft' }, { headers: { ETag: '"draft-5"' } }));
    const controller = new AbortController();
    const body = JSON.stringify({ content: '{"api":"Azora"}' });
    await apiFetchWithMeta('/sources/Azora/editor-draft', {
      method: 'PUT', body, headers: { 'If-Match': '"draft-4"' }, signal: controller.signal,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/backend/sources/Azora/editor-draft');
    expect(init).toMatchObject({ method: 'PUT', body, cache: 'no-store', signal: controller.signal });
    expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
      'content-type': 'application/json', 'if-match': '"draft-4"', 'x-kira-csrf': fixtureCsrf, 'x-kira-session-generation': fixtureGeneration,
    });
  });

  it.each([
    { status: 409, body: JSON.stringify({ detail: 'Draft version conflict.', title: 'Ignored title' }), message: 'Draft version conflict.' },
    { status: 400, body: JSON.stringify({ detail: 'Validation failed.', errors: [{ code: 'INVALID_VALUE', path: 'steps[0].id', message: 'Invalid step id.' }] }), message: 'Validation failed. (steps[0].id: Invalid step id.)' },
    { status: 400, body: JSON.stringify({ detail: 'Validation failed.', errors: [{ path: 'title.en', message: 'Required' }, { path: 'slug', message: 'Invalid format' }] }), message: 'Validation failed. (title.en: Required; slug: Invalid format)' },
    { status: 400, body: JSON.stringify({ errors: [{ code: 'INVALID_VALUE', path: 'steps[0].id', message: 'Invalid step id.' }] }), message: 'steps[0].id: Invalid step id.' },
    { status: 400, body: JSON.stringify({ errors: [{ code: 'INVALID_VALUE', message: 'Invalid revision.' }] }), message: 'Invalid revision.' },
    { status: 502, body: 'not JSON', message: 'Request failed (502)' },
  ])('preserves ApiError status/message at $status instead of returning metadata', async ({ status, body, message }) => {
    const { apiFetchWithMeta, ApiError } = await import('./client-api');
    fetchMock.mockResolvedValue(new Response(body, { status, headers: { 'X-Kira-History-Next-Before': '14' } }));
    const request = apiFetchWithMeta('sources/fixture/revisions?size=20');
    await expect(request).rejects.toBeInstanceOf(ApiError);
    await expect(request).rejects.toMatchObject({ status, message });
  });

  it('notifies the registered session-expired handler only on local BFF KiraSession 401 challenges', async () => {
    const { apiFetch, setSessionExpiredHandler } = await import('./client-api');
    const expired = vi.fn();
    setSessionExpiredHandler(expired);
    try {
      fetchMock.mockResolvedValueOnce(Response.json({ detail: 'Upstream unauthorized.' }, {
        status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="kira-api"' },
      }));
      await expect(apiFetch('sources')).rejects.toMatchObject({ status: 401 });
      expect(expired).not.toHaveBeenCalled();

      fetchMock.mockResolvedValueOnce(Response.json({ detail: 'Your admin session has expired.' }, {
        status: 401, headers: { 'WWW-Authenticate': 'KiraSession realm="kira-admin-bff"' },
      }));
      await expect(apiFetch('sources')).rejects.toMatchObject({ status: 401 });
      expect(expired).toHaveBeenCalledExactlyOnceWith(fixtureGeneration);
    } finally {
      setSessionExpiredHandler(null);
    }
  });

  it('notifies the registered session-expired handler synchronously on local clock expiry and clears selection', async () => {
    const { captureAdminSession, setSessionExpiredHandler } = await import('./client-api');
    const expired = vi.fn();
    setSessionExpiredHandler(expired);
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 7_200_000);
    try {
      expect(() => captureAdminSession()).toThrow('Sign in again');
      expect(expired).toHaveBeenCalledExactlyOnceWith(fixtureGeneration);
      expect(() => captureAdminSession()).toThrow('Sign in again');
      expect(expired).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
      setSessionExpiredHandler(null);
    }
  });

  it('cancels apiUpload when the optional AbortSignal is already aborted or aborts in flight', async () => {
    const { apiUpload } = await import('./client-api');
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    await expect(apiUpload('/api/tutorial-media-upload', new FormData(), vi.fn(), alreadyAborted.signal))
      .rejects.toMatchObject({ status: 0, message: 'Upload was cancelled.' });

    const abortSpy = vi.fn();
    class AbortableUpload {
      listeners = new Map<string, () => void>();
      upload = { addEventListener: vi.fn() };
      timeout = 0;
      status = 0;
      responseText = '';
      open = vi.fn();
      setRequestHeader = vi.fn();
      addEventListener(name: string, callback: () => void) { this.listeners.set(name, callback); }
      abort() { abortSpy(); this.listeners.get('abort')?.(); }
      send = vi.fn();
    }
    vi.stubGlobal('XMLHttpRequest', AbortableUpload);
    const controller = new AbortController();
    const pending = apiUpload('/api/tutorial-media-upload', new FormData(), vi.fn(), controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ status: 0, message: 'Upload was cancelled.' });
    expect(abortSpy).toHaveBeenCalledOnce();
  });
});
