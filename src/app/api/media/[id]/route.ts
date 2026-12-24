import { backendUrl } from '@/lib/server-config';
import { readAdminSession, sessionFailure } from '@/lib/server-session';
import { isSessionSelector, mediaGenerationQuery, sessionGenerationHeader } from '@/lib/session-contract';

const upstreamTimeoutMs = 15_000;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ detail: 'Invalid media id.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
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
  const headers = new Headers();
  for (const name of ['content-type', 'content-length', 'etag', 'cache-control']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}
