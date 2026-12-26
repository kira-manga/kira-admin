import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { apiContentSecurityPolicy, buildContentSecurityPolicy, generateCspNonce } from './lib/csp';
import { config, proxy } from './proxy';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('nonce-based CSP proxy', () => {
  it('generates distinct 128-bit base64 nonces and omits unsafe-inline from script-src', () => {
    const first = generateCspNonce();
    const second = generateCspNonce();
    expect(first).not.toBe(second);
    expect(first).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(second).toMatch(/^[A-Za-z0-9+/]{22}==$/);

    const prodPolicy = buildContentSecurityPolicy(first);
    expect(prodPolicy).toContain(`script-src 'self' 'nonce-${first}' 'strict-dynamic'`);
    expect(prodPolicy).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(prodPolicy).not.toContain("'unsafe-eval'");
    expect(prodPolicy).toContain('upgrade-insecure-requests');
    expect(prodPolicy).toContain("frame-ancestors 'none'");
    expect(prodPolicy).toContain("object-src 'none'");

    const httpPolicy = buildContentSecurityPolicy(first, { allowHttp: true, isDev: true });
    expect(httpPolicy).toContain(`script-src 'self' 'nonce-${first}' 'strict-dynamic' 'unsafe-eval'`);
    expect(httpPolicy).not.toContain('upgrade-insecure-requests');

    expect(apiContentSecurityPolicy).toBe("default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'");
  });

  it('attaches a fresh per-request nonce CSP to both forwarded request headers and response headers', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KIRA_ADMIN_ALLOW_HTTP', undefined);
    vi.stubEnv('KIRA_ADMIN_ORIGIN', 'https://admin.example.test');

    const first = proxy(new NextRequest('https://admin.example.test/'));
    const second = proxy(new NextRequest('https://admin.example.test/does-not-exist'));

    const firstCsp = first.headers.get('content-security-policy') ?? '';
    const secondCsp = second.headers.get('content-security-policy') ?? '';
    const firstNonce = first.headers.get('x-middleware-request-x-nonce') ?? '';
    const secondNonce = second.headers.get('x-middleware-request-x-nonce') ?? '';

    expect(firstNonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(secondNonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(firstNonce).not.toBe(secondNonce);
    expect(firstCsp).toContain(`script-src 'self' 'nonce-${firstNonce}' 'strict-dynamic'`);
    expect(secondCsp).toContain(`script-src 'self' 'nonce-${secondNonce}' 'strict-dynamic'`);
    expect(firstCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(first.headers.get('x-middleware-request-content-security-policy')).toBe(firstCsp);
    expect(second.headers.get('x-middleware-request-content-security-policy')).toBe(secondCsp);
  });

  it('omits upgrade-insecure-requests when KIRA_ADMIN_ALLOW_HTTP=true and skips API/static routes in matcher without prefetch exemptions', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KIRA_ADMIN_ALLOW_HTTP', 'true');
    vi.stubEnv('KIRA_ADMIN_ORIGIN', 'https://admin.example.test');

    const response = proxy(new NextRequest('http://127.0.0.1:3100/'));
    const csp = response.headers.get('content-security-policy') ?? '';
    expect(csp).not.toContain('upgrade-insecure-requests');
    expect(csp).toContain("'strict-dynamic'");
    expect(config.matcher[0].source).toBe('/((?!api|_next/static|_next/image|favicon.ico).*)');
    expect((config.matcher[0] as { missing?: unknown }).missing).toBeUndefined();
  });

  it('omits upgrade-insecure-requests in NODE_ENV=development and when KIRA_ADMIN_ORIGIN uses http://', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('KIRA_ADMIN_ALLOW_HTTP', undefined);
    vi.stubEnv('KIRA_ADMIN_ORIGIN', 'https://admin.example.test');

    const devCsp = proxy(new NextRequest('http://localhost:3100/')).headers.get('content-security-policy') ?? '';
    expect(devCsp).not.toContain('upgrade-insecure-requests');
    expect(devCsp).toContain("'unsafe-eval'");

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KIRA_ADMIN_ALLOW_HTTP', undefined);
    vi.stubEnv('KIRA_ADMIN_ORIGIN', 'http://127.0.0.1:3100');

    const httpOriginCsp = proxy(new NextRequest('http://127.0.0.1:3100/')).headers.get('content-security-policy') ?? '';
    expect(httpOriginCsp).not.toContain('upgrade-insecure-requests');
    expect(httpOriginCsp).not.toContain("'unsafe-eval'");
    expect(httpOriginCsp).toContain("'strict-dynamic'");
  });
});
