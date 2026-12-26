import { backendUrl } from '../../../../lib/server-config';
import { readAdminSession, sessionFailure } from '../../../../lib/server-session';
import { isSessionSelector, mediaGenerationQuery, sessionGenerationHeader } from '../../../../lib/session-contract';

export const dynamic = 'force-dynamic';

const manifestPath = '/api/v1/admin/documents/latest/manifest';
const maximumBodyBytes = 5_242_880;
const timeoutMs = 10_000;
const manifestHeaders = [
  'content-type',
  'etag',
  'x-config-revision',
  'x-config-checksum',
  'x-config-signature-format',
  'x-config-signature-algorithm',
  'x-config-signing-key-id',
  'x-config-signature',
  'x-config-previous-revision',
  'x-config-previous-checksum',
  'x-config-created-at',
];

function responseHeaders(upstream?: Response) {
  const headers = new Headers({
    'Cache-Control': 'no-store, no-transform',
    'X-Content-Type-Options': 'nosniff',
  });
  for (const name of manifestHeaders) {
    const value = upstream?.headers.get(name);
    if (value != null) headers.set(name, value);
  }
  return headers;
}

function unavailable(status: 400 | 401 | 403 | 404 | 502 | 504) {
  const detail = status === 400
    ? 'Invalid catalog session selector.'
    : status === 401
      ? 'The live catalog request was not authorized.'
      : status === 403
        ? 'Live catalog access was denied.'
        : status === 404
          ? 'The live catalog is not available.'
          : status === 504
            ? 'The live catalog request timed out.'
            : 'The live catalog could not be loaded.';
  return Response.json({ detail }, { status, headers: responseHeaders() });
}

export async function GET(request: Request): Promise<Response> {
  const query = new URL(request.url).search;
  const header = request.headers.get(sessionGenerationHeader);
  const generation = query ? query.slice(`?${mediaGenerationQuery}=`.length) : header;
  if (query && (!isSessionSelector(generation) || query !== `?${mediaGenerationQuery}=${generation}` || header !== null && header !== generation)) {
    return unavailable(400);
  }
  let session;
  try {
    session = readAdminSession(request.headers, generation);
  } catch (error) {
    const failed = sessionFailure(error);
    failed.headers.set('X-Content-Type-Options', 'nosniff');
    return failed;
  }

  const controller = new AbortController();
  const deadlineReason = new DOMException('Live catalog deadline exceeded.', 'TimeoutError');
  const deadline = performance.now() + timeoutMs;
  let upstream: Response | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let consumed = false;
  let cancellationRequested = false;

  const cancelBody = () => {
    const body = reader ?? upstream?.body;
    if (!body || consumed || cancellationRequested) return;
    cancellationRequested = true;
    try {
      // Do not wait for an uncooperative cancellation promise or leak its rejection.
      void body.cancel().catch(() => {});
    } catch {
      // Cleanup must not replace a bounded local error response.
    }
  };
  const onCallerAbort = () => controller.abort(request.signal.reason);
  const checkActive = () => {
    // Also check the absolute fence if many ready chunks delay the timer callback.
    if (performance.now() >= deadline) controller.abort(deadlineReason);
    controller.signal.throwIfAborted();
  };
  controller.signal.addEventListener('abort', cancelBody, { once: true });
  request.signal.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => controller.abort(deadlineReason), timeoutMs);

  try {
    if (request.signal.aborted) onCallerAbort();
    checkActive();
    const headers = new Headers({
      Accept: 'application/json',
      Authorization: `Bearer ${session.token}`,
      'Cache-Control': 'no-cache',
    });
    const etag = request.headers.get('if-none-match');
    if (etag != null) headers.set('If-None-Match', etag);

    upstream = await fetch(backendUrl + manifestPath, {
      method: 'GET',
      headers,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    });
    checkActive();
    // The canonical writer intentionally omits Content-Type on a 304.
    if (upstream.status === 304) {
      return new Response(null, { status: 304, headers: responseHeaders(upstream) });
    }
    if (upstream.status === 401 || upstream.status === 403 || upstream.status === 404) {
      return unavailable(upstream.status);
    }
    const mediaType = upstream.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (upstream.status !== 200 || mediaType !== 'application/json' || !upstream.body) {
      return unavailable(502);
    }

    // Proxy-local decoded-byte budget, not a backend publication-size limit.
    // Accumulate bounded chunks so typical manifests do not eagerly allocate the full 5 MiB ceiling.
    const chunks: Uint8Array[] = [];
    let size = 0;
    reader = upstream.body.getReader();
    while (true) {
      checkActive();
      const chunk = await reader.read();
      checkActive();
      if (chunk.done) break;
      if (chunk.value.byteLength === 0) continue;
      if (chunk.value.byteLength > maximumBodyBytes - size) return unavailable(502);
      chunks.push(chunk.value);
      size += chunk.value.byteLength;
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    consumed = true;
    return new Response(bytes, { status: 200, headers: responseHeaders(upstream) });
  } catch {
    // Body failures can be AbortError even when the deadline caused the abort.
    return unavailable(controller.signal.reason === deadlineReason ? 504 : 502);
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', onCallerAbort);
    controller.signal.removeEventListener('abort', cancelBody);
    if (!consumed) {
      controller.abort();
      cancelBody();
    }
    try {
      reader?.releaseLock();
    } catch {
      // The response remains sanitized even if disposal itself fails.
    }
  }
}
