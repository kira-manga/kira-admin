import { backendUrl } from '@/lib/server-config';
import { readAdminSession, sessionFailure } from '@/lib/server-session';
import { isSessionSelector, mediaGenerationQuery, sessionGenerationHeader } from '@/lib/session-contract';

const upstreamTimeoutMs = 15_000;
const canonicalUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const allowedMediaTypes = new Set(['image/jpeg', 'image/png']);

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (id.length !== 36 || !canonicalUuid.test(id)) return Response.json({ detail: 'Invalid media id.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  const query = new URL(request.url).search;
  const header = request.headers.get(sessionGenerationHeader);
  const generation = query ? query.slice(`?${mediaGenerationQuery}=`.length) : header;
  if (query && (!isSessionSelector(generation) || query !== `?${mediaGenerationQuery}=${generation}` || header !== null && header !== generation)) {
    return Response.json({ detail: 'Invalid media session selector.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  let session;
  try { session = readAdminSession(request.headers, generation); } catch (error) { return sessionFailure(error); }
  let upstream: Response;
  try {
    upstream = await fetch(`${backendUrl}/api/v1/tutorial-media/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${session.token}` },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(upstreamTimeoutMs)]),
    });
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
    return Response.json(
      { detail: timedOut ? 'The production API timed out while loading media.' : 'The production API could not be reached.' },
      { status: timedOut ? 504 : 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (upstream.redirected || (upstream.status >= 300 && upstream.status < 400)) {
    void upstream.body?.cancel().catch(() => {});
    return Response.json({ detail: 'Unexpected media redirect.' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
  if (upstream.status !== 200) {
    void upstream.body?.cancel().catch(() => {});
    const status = upstream.status === 401 || upstream.status === 403 || upstream.status === 404 ? upstream.status : 502;
    const detail = status === 401
      ? 'Media access was not authorized.'
      : status === 403
        ? 'Media access was denied.'
        : status === 404
          ? 'Media not found.'
          : 'Media is temporarily unavailable.';
    return Response.json({ detail }, { status, headers: { 'Cache-Control': 'no-store, no-transform' } });
  }
  const mediaType = upstream.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? '';
  if (!allowedMediaTypes.has(mediaType)) {
    void upstream.body?.cancel().catch(() => {});
    return Response.json({ detail: 'Unsupported media content type.' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
  const headers = new Headers();
  for (const name of ['content-type', 'content-length', 'etag', 'cache-control']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!headers.has('cache-control')) {
    headers.set('Cache-Control', 'no-store');
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}
