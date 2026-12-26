import { NextResponse } from 'next/server';

import { adminRouteAllowed, hasSafePathSegments, isComplaintBatchPath, isMutatingMethod, routeNeedsStepUp } from '@/lib/admin-route-policy';
import { proxyComplaintMutation } from '@/lib/server-complaint-mutation';
import { proxyComplaintRead } from '@/lib/server-complaint-read';
import { backendUrl, isComplaintsEnabled } from '@/lib/server-config';
import { requireCsrf, requireSameOrigin } from '@/lib/server-security';
import { readAdminProof, readAdminSession, retireProofCookie, sessionFailure, type AdminProofCookie } from '@/lib/server-session';

const upstreamTimeoutMs = 55_000;
const maxRequestBodyBytes = 5 * 1024 * 1024;
const historyCursorHeader = 'X-Kira-History-Next-Before';
export const dynamic = 'force-dynamic';

function historyCursorMaximum(path: string[]) {
  if (path.length === 1 && path[0] === 'documents') return '9223372036854775807';
  if (path.length === 3 && path[0] === 'sources' && path[1] && path[2] === 'revisions') return '2147483647';
  return null;
}

async function readBoundedBody(
  request: Request,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ ok: true; body: ArrayBuffer } | { ok: false; response: Response }> {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null && /^[0-9]+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    return {
      ok: false,
      response: Response.json({ detail: 'Request body exceeds the maximum allowed size.' }, { status: 413, headers: { 'Cache-Control': 'no-store' } }),
    };
  }
  if (!request.body) return { ok: true, body: new ArrayBuffer(0) };
  if (signal.aborted) {
    await request.body.cancel().catch(() => {});
    const timedOut = signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError';
    return {
      ok: false,
      response: Response.json(
        { detail: timedOut ? 'Request timed out while reading the request body.' : 'Invalid request body.' },
        { status: timedOut ? 504 : 400, headers: { 'Cache-Control': 'no-store' } },
      ),
    };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let completed = false;
  let cancelPromise: Promise<void> | null = null;
  const cancelReader = () => {
    if (!cancelPromise) cancelPromise = reader.cancel().catch(() => {});
    return cancelPromise;
  };
  let abortReject: ((reason?: unknown) => void) | null = null;
  const abortedPromise = new Promise<never>((_, reject) => {
    abortReject = reject;
  });
  abortedPromise.catch(() => {});
  const onAbort = () => {
    void cancelReader();
    abortReject?.(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await Promise.race([reader.read(), abortedPromise]);
      signal.throwIfAborted();
      if (done) {
        completed = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        return {
          ok: false,
          response: Response.json({ detail: 'Request body exceeds the maximum allowed size.' }, { status: 413, headers: { 'Cache-Control': 'no-store' } }),
        };
      }
      chunks.push(value);
    }
  } catch {
    const timedOut = signal.aborted && signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError';
    return {
      ok: false,
      response: Response.json(
        { detail: timedOut ? 'Request timed out while reading the request body.' : 'Invalid request body.' },
        { status: timedOut ? 504 : 400, headers: { 'Cache-Control': 'no-store' } },
      ),
    };
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (!completed) await cancelReader();
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, body: result.buffer };
}

async function proxy(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  if (!hasSafePathSegments(path) || !adminRouteAllowed(path, request.method)) {
    return Response.json({ detail: 'Admin route is not allowed.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  if (path[0] === 'complaints' && !isComplaintsEnabled()) {
    return Response.json({ detail: 'Admin route is not allowed.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  if (path[0] === 'complaints' && (['PATCH', 'DELETE'].includes(request.method) || request.method === 'POST' && isComplaintBatchPath(path))) return proxyComplaintMutation(request, path);
  if (path[0] === 'complaints') return proxyComplaintRead(request, path);
  const incomingUrl = new URL(request.url);
  if (isMutatingMethod(request.method)) {
    const rejected = await requireSameOrigin(request);
    if (rejected) return rejected;
  }
  let session;
  let proof: AdminProofCookie | undefined;
  const sourceMutation = routeNeedsStepUp(path, request.method);
  try {
    session = readAdminSession(request.headers);
    if (isMutatingMethod(request.method)) {
      const rejected = await requireCsrf(request, session);
      if (rejected) return rejected;
    }
    if (sourceMutation) proof = readAdminProof(request.headers, session, 'source-admin-mutation');
  } catch (error) { return sessionFailure(error); }

  const backendBase = new URL(backendUrl);
  const encodedPath = path.map(encodeURIComponent).join('/');
  const expectedPathname = `${backendBase.pathname.replace(/\/$/, '')}/api/v1/admin/${encodedPath}`;
  let target: URL;
  try {
    target = new URL(`${backendUrl}/api/v1/admin/${encodedPath}${incomingUrl.search}`);
  } catch {
    return Response.json({ detail: 'Admin route is not allowed.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  if (target.origin !== backendBase.origin || target.pathname !== expectedPathname) {
    return Response.json({ detail: 'Admin route is not allowed.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  const requestSignal = AbortSignal.any([request.signal, AbortSignal.timeout(upstreamTimeoutMs)]);

  let body: ArrayBuffer | undefined;
  if (!['GET', 'HEAD'].includes(request.method)) {
    const bodyResult = await readBoundedBody(request, maxRequestBodyBytes, requestSignal);
    if (!bodyResult.ok) return bodyResult.response;
    body = bodyResult.body;
  }

  const headers = new Headers({
    Authorization: `Bearer ${session.token}`,
    Accept: 'application/json, application/problem+json',
  });
  for (const name of ['content-type', 'if-match']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (proof) headers.set('X-Kira-Admin-Step-Up', proof.token);

  let upstream: Response;
  try {
    upstream = await fetch(target.toString(), {
      method: request.method,
      headers,
      body,
      cache: 'no-store',
      signal: requestSignal,
      redirect: 'manual',
    });
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
    console.error('Admin API proxy request failed.', {
      method: request.method,
      routeRoot: path[0],
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return Response.json(
      { detail: timedOut ? 'The production API timed out while processing the request.' : 'The production API could not be reached.' },
      { status: timedOut ? 504 : 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const responseHeaders = new Headers({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  const etag = upstream.headers.get('etag');
  if (etag) responseHeaders.set('etag', etag);
  const retryAfter = upstream.headers.get('retry-after');
  if ((upstream.status === 429 || upstream.status === 503) && retryAfter !== null && /^[0-9]{1,6}$/.test(retryAfter)) {
    responseHeaders.set('Retry-After', retryAfter);
  }
  if (request.method === 'GET' && upstream.ok) {
    const maximum = historyCursorMaximum(path);
    const cursor = upstream.headers.get(historyCursorHeader);
    // Length/lexical comparison is lossless for canonical decimals, including Long.
    // A repeated header is comma-combined by Headers.get and fails the scalar check.
    if (maximum && cursor && cursor.length <= maximum.length && /^[1-9][0-9]*$/.test(cursor)
      && (cursor.length < maximum.length || cursor <= maximum)) {
      responseHeaders.set(historyCursorHeader, cursor);
    }
  }
  if (upstream.status === 204 || upstream.status === 304) {
    void upstream.body?.cancel().catch(() => {});
    return new NextResponse(null, { status: upstream.status, headers: responseHeaders });
  }
  const rawContentType = upstream.headers.get('content-type');
  const mediaType = rawContentType?.split(';', 1)[0].trim().toLowerCase() ?? '';
  if (mediaType !== 'application/json' && mediaType !== 'application/problem+json') {
    void upstream.body?.cancel().catch(() => {});
    return NextResponse.json(
      { detail: 'The production API returned an unsupported response type.' },
      { status: 502, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } },
    );
  }
  responseHeaders.set('content-type', rawContentType!);
  const response = new NextResponse(upstream.body, { status: upstream.status, headers: responseHeaders });
  // These exact backend handlers consume source approval before a direct 200. All other
  // outcomes (including ambiguous post-consumption failures) retain only the captured P.
  // Complaint historical consumed metadata is deliberately not a source-consumption signal.
  if (sourceMutation && proof && upstream.status === 200 && !upstream.redirected) retireProofCookie(response, proof);
  return response;
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
