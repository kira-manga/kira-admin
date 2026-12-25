import { PassThrough } from 'node:stream';

import type { NextApiRequest, NextApiResponse } from 'next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, fixtureSigningSecret, signedRequestHeaders } from '@/test/server-session-fixture';
import { sessionGenerationHeader } from './session-contract';

const transport = vi.hoisted(() => ({ http: vi.fn(), https: vi.fn() }));
vi.mock('node:http', () => ({ request: transport.http }));
vi.mock('node:https', () => ({ request: transport.https }));

function request(extra: HeadersInit = {}) {
  const session = createSessionFixture('fixture-upload-jwt');
  const headers = signedRequestHeaders(session, [], { 'Content-Type': 'multipart/form-data; boundary=fixture', 'Content-Length': '4', ...Object.fromEntries(new Headers(extra)) });
  const stream = Object.assign(new PassThrough(), {
    method: 'POST', headers: Object.fromEntries(headers), socket: {},
    // The legacy/framework cookie map is not a security authority, even when caller-controlled.
    cookies: { kira_admin_session: 'attacker-jwt', kira_admin_csrf: 'attacker-csrf' },
  }) as unknown as NextApiRequest & PassThrough;
  return { stream, session };
}

function response() {
  const stream = new PassThrough();
  const headers = new Map<string, unknown>();
  const parts: Buffer[] = [];
  stream.on('data', (part: Buffer) => parts.push(part));
  const output = Object.assign(stream, { statusCode: 200, headersSent: false });
  Object.assign(output, {
    setHeader: (name: string, value: unknown) => { headers.set(name.toLowerCase(), value); },
    status: (status: number) => { output.statusCode = status; return output; },
    json: (value: unknown) => { output.end(JSON.stringify(value)); return output; },
  });
  return { stream: output as unknown as NextApiResponse, headers, body: () => Buffer.concat(parts).toString('utf8') };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('KIRA_ADMIN_SESSION_SECRET', fixtureSigningSecret);
  vi.stubEnv('KIRA_ADMIN_ORIGIN', 'https://admin.example.test');
  vi.stubEnv('KIRA_BACKEND_URL', 'http://backend:8080');
  vi.stubEnv('KIRA_ADMIN_TRUSTED_INGRESS', 'false');
  transport.http.mockReset();
  transport.https.mockReset();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('mounted Pages upload signed-session boundary', () => {
  it('streams using only the selected signed JWT, with the existing content length, type and deadline', async () => {
    const input = request();
    const output = response();
    const upstreamRequest = Object.assign(new PassThrough(), { setTimeout: vi.fn() });
    const upstreamResponse = Object.assign(new PassThrough(), { statusCode: 201, headers: { 'content-type': 'application/json' } });
    transport.http.mockReturnValue(upstreamRequest);
    const { default: handler, config } = await import('../pages/api/tutorial-media-upload');
    expect(config.api.bodyParser).toBe(false);
    const work = handler(input.stream, output.stream);
    expect(transport.http).toHaveBeenCalledOnce();
    expect(String(transport.http.mock.calls[0][0])).toBe('http://backend:8080/api/v1/admin/tutorial-media');
    expect(transport.http.mock.calls[0][1]).toEqual({ method: 'POST', headers: {
      Accept: 'application/json, application/problem+json', Authorization: 'Bearer fixture-upload-jwt',
      'Content-Type': 'multipart/form-data; boundary=fixture', 'Content-Length': 4,
    } });
    expect(upstreamRequest.setTimeout).toHaveBeenCalledWith(55_000, expect.any(Function));
    input.stream.end('data');
    transport.http.mock.calls[0][2](upstreamResponse);
    upstreamResponse.end('{"id":"synthetic-media"}');
    await work;
    expect(output.stream.statusCode).toBe(201);
    expect(output.headers.get('cache-control')).toBe('no-store, no-transform');
    expect(output.body()).toBe('{"id":"synthetic-media"}');
    expect(output.body()).not.toContain(input.session.token);
    expect(transport.https).not.toHaveBeenCalled();
  });

  it.each([
    ['missing selector', 401], ['missing cookie', 401], ['duplicate cookie', 400],
    ['duplicate selector', 401], ['wrong CSRF', 403], ['wrong origin', 403], ['missing secret', 503],
    ['too large', 413], ['missing length', 411], ['wrong media', 415],
  ] as const)('refuses %s before allocating an upstream request', async (failure, status) => {
    const input = request();
    const headers = input.stream.headers;
    if (failure === 'missing selector') delete headers[sessionGenerationHeader.toLowerCase()];
    if (failure === 'missing cookie') delete headers.cookie;
    if (failure === 'duplicate cookie') headers.cookie += `; ${input.session.name}=${input.session.value}`;
    if (failure === 'duplicate selector') headers[sessionGenerationHeader.toLowerCase()] = [input.session.generation, input.session.generation];
    if (failure === 'wrong CSRF') headers['x-kira-csrf'] = 'attacker-csrf';
    if (failure === 'wrong origin') headers.origin = 'https://attacker.example.test';
    if (failure === 'missing secret') vi.stubEnv('KIRA_ADMIN_SESSION_SECRET', undefined);
    if (failure === 'too large') headers['content-length'] = String(5 * 1024 * 1024 + 1);
    if (failure === 'missing length') delete headers['content-length'];
    if (failure === 'wrong media') headers['content-type'] = 'application/json';
    const output = response();
    const { default: handler } = await import('../pages/api/tutorial-media-upload');
    await handler(input.stream, output.stream);
    expect(output.stream.statusCode).toBe(status);
    expect(output.headers.get('cache-control')).toBe('no-store, no-transform');
    if (status === 401) {
      expect(output.headers.get('www-authenticate')).toBe('KiraSession realm="kira-admin-bff"');
    }
    expect(transport.http).not.toHaveBeenCalled();
    expect(transport.https).not.toHaveBeenCalled();
    input.stream.destroy();
  });

  it('ignores untrusted x-forwarded-host fallback and fails closed in production when KIRA_ADMIN_ORIGIN is empty', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KIRA_ADMIN_ORIGIN', '');
    const input = request({
      Origin: 'https://spoofed.example.test',
      Host: 'localhost:3100',
      'X-Forwarded-Host': 'spoofed.example.test',
      'X-Forwarded-Proto': 'https',
    });
    const output = response();
    const { default: handler } = await import('../pages/api/tutorial-media-upload');
    await handler(input.stream, output.stream);
    expect(output.stream.statusCode).toBe(403);
    expect(output.headers.get('cache-control')).toBe('no-store, no-transform');
    expect(transport.http).not.toHaveBeenCalled();
    input.stream.destroy();
  });

  it('uses request.headers.host only in non-production when KIRA_ADMIN_ORIGIN is empty, ignoring x-forwarded-host', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('KIRA_ADMIN_ORIGIN', '');
    const spoofed = request({
      Origin: 'https://spoofed.example.test',
      Host: 'localhost:3100',
      'X-Forwarded-Host': 'spoofed.example.test',
      'X-Forwarded-Proto': 'https',
    });
    const spoofedOutput = response();
    const { default: handler } = await import('../pages/api/tutorial-media-upload');
    await handler(spoofed.stream, spoofedOutput.stream);
    expect(spoofedOutput.stream.statusCode).toBe(403);
    expect(transport.http).not.toHaveBeenCalled();
    spoofed.stream.destroy();

    const local = request({
      Origin: 'http://localhost:3100',
      Host: 'localhost:3100',
      'X-Forwarded-Host': 'spoofed.example.test',
    });
    const localOutput = response();
    const upstreamRequest = Object.assign(new PassThrough(), { setTimeout: vi.fn() });
    const upstreamResponse = Object.assign(new PassThrough(), { statusCode: 201, headers: { 'content-type': 'application/json' } });
    transport.http.mockReturnValue(upstreamRequest);
    const work = handler(local.stream, localOutput.stream);
    local.stream.end('data');
    transport.http.mock.calls[0][2](upstreamResponse);
    upstreamResponse.end('{"id":"local-dev"}');
    await work;
    expect(localOutput.stream.statusCode).toBe(201);
  });

  it('destroys the upstream request and resolves cleanly on request stream error or premature close', async () => {
    const errorInput = request();
    const errorOutput = response();
    const errorUpstream = Object.assign(new PassThrough(), { setTimeout: vi.fn() });
    const destroySpy = vi.spyOn(errorUpstream, 'destroy');
    transport.http.mockReturnValueOnce(errorUpstream);
    const { default: handler } = await import('../pages/api/tutorial-media-upload');
    const errorWork = handler(errorInput.stream, errorOutput.stream);
    errorInput.stream.emit('error', new Error('client disconnect'));
    await errorWork;
    expect(destroySpy).toHaveBeenCalled();
    expect(errorOutput.stream.statusCode).toBe(400);

    const closeInput = request();
    Object.defineProperty(closeInput.stream, 'complete', { value: false });
    const closeOutput = response();
    const closeUpstream = Object.assign(new PassThrough(), { setTimeout: vi.fn() });
    const closeDestroySpy = vi.spyOn(closeUpstream, 'destroy');
    transport.http.mockReturnValueOnce(closeUpstream);
    const closeWork = handler(closeInput.stream, closeOutput.stream);
    closeInput.stream.emit('close');
    await closeWork;
    expect(closeDestroySpy).toHaveBeenCalled();
  });

  it('destroys the upstream request when the response closes before finishing and enforces the 55s wall-clock deadline', async () => {
    const closeInput = request();
    const closeOutput = response();
    const closeUpstream = Object.assign(new PassThrough(), { setTimeout: vi.fn() });
    const closeDestroySpy = vi.spyOn(closeUpstream, 'destroy');
    transport.http.mockReturnValueOnce(closeUpstream);
    const { default: handler } = await import('../pages/api/tutorial-media-upload');
    const closeWork = handler(closeInput.stream, closeOutput.stream);
    closeOutput.stream.emit('close');
    await closeWork;
    expect(closeDestroySpy).toHaveBeenCalled();
    closeInput.stream.destroy();

    vi.useFakeTimers();
    const slowInput = request();
    const slowOutput = response();
    const slowUpstream = Object.assign(new PassThrough(), { setTimeout: vi.fn() });
    const slowDestroySpy = vi.spyOn(slowUpstream, 'destroy');
    transport.http.mockReturnValueOnce(slowUpstream);
    const slowWork = handler(slowInput.stream, slowOutput.stream);
    await vi.advanceTimersByTimeAsync(55_000);
    await slowWork;
    expect(slowDestroySpy).toHaveBeenCalled();
    expect(slowOutput.stream.statusCode).toBe(504);
    expect(vi.getTimerCount()).toBe(0);
    slowInput.stream.destroy();
  });

  it('rejects Transfer-Encoding, non-identity Content-Encoding, non-decimal Content-Length, and invalid multipart boundary before upstream', async () => {
    const { default: handler } = await import('../pages/api/tutorial-media-upload');
    const cases: Array<[Record<string, string>, number]> = [
      [{ 'Transfer-Encoding': 'chunked' }, 400],
      [{ 'Content-Encoding': 'gzip' }, 415],
      [{ 'Content-Length': '04' }, 411],
      [{ 'Content-Length': '4.5' }, 411],
      [{ 'Content-Type': 'multipart/form-data; no-boundary' }, 415],
    ];
    for (const [extra, expectedStatus] of cases) {
      const input = request(extra);
      const output = response();
      await handler(input.stream, output.stream);
      expect(output.stream.statusCode).toBe(expectedStatus);
      expect(transport.http).not.toHaveBeenCalled();
      input.stream.destroy();
    }
  });

  it('preserves backendUrl path prefix and rejects 3xx redirects, non-JSON responses, and oversized upstream responses with 502', async () => {
    vi.stubEnv('KIRA_BACKEND_URL', 'http://backend:8080/custom-prefix');
    const { default: handler } = await import('../pages/api/tutorial-media-upload');

    for (const mode of ['redirect', 'html', 'oversized', 'retry-429'] as const) {
      const input = request();
      const output = response();
      const upstreamRequest = Object.assign(new PassThrough(), { setTimeout: vi.fn() });
      const upstreamResponse = Object.assign(new PassThrough(), {
        statusCode: mode === 'redirect' ? 302 : mode === 'retry-429' ? 429 : 200,
        headers: mode === 'html'
          ? { 'content-type': 'text/html' }
          : mode === 'retry-429'
            ? { 'content-type': 'application/problem+json', 'retry-after': '45' }
            : { 'content-type': 'application/json' },
      });
      transport.http.mockReturnValueOnce(upstreamRequest);
      const work = handler(input.stream, output.stream);
      expect(String(transport.http.mock.calls.at(-1)?.[0])).toBe('http://backend:8080/custom-prefix/api/v1/admin/tutorial-media');
      input.stream.end('data');
      transport.http.mock.calls.at(-1)?.[2](upstreamResponse);
      if (mode === 'oversized') upstreamResponse.end('x'.repeat(65 * 1024));
      else if (mode === 'retry-429') upstreamResponse.end('{"detail":"rate limited"}');
      else upstreamResponse.end('<html>bad</html>');
      await work;
      if (mode === 'retry-429') {
        expect(output.stream.statusCode).toBe(429);
        expect(output.headers.get('retry-after')).toBe('45');
      } else {
        expect(output.stream.statusCode).toBe(502);
      }
    }
  });
});
