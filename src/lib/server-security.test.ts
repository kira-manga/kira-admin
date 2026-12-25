import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('KIRA_ADMIN_TRUSTED_INGRESS', 'false');
  vi.stubEnv('KIRA_BACKEND_URL', 'http://backend:8080');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('server-security same-origin enforcement', () => {
  it('fails closed in production when KIRA_ADMIN_ORIGIN is unset or empty', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KIRA_ADMIN_ORIGIN', '');
    const { requireSameOrigin } = await import('./server-security');

    const response = await requireSameOrigin(new Request('https://spoofed.example.test/api/backend/sources', {
      method: 'POST',
      headers: { Origin: 'https://spoofed.example.test', 'Sec-Fetch-Site': 'same-origin' },
    }));
    expect(response?.status).toBe(403);
    expect(await response?.json()).toEqual({ detail: 'Cross-site request rejected.' });
  });

  it('allows matching configured KIRA_ADMIN_ORIGIN in production and rejects mismatches', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KIRA_ADMIN_ORIGIN', 'https://admin.example.test');
    const { requireSameOrigin } = await import('./server-security');

    const ok = await requireSameOrigin(new Request('https://admin.example.test/api/backend/sources', {
      method: 'POST',
      headers: { Origin: 'https://admin.example.test', 'Sec-Fetch-Site': 'same-origin' },
    }));
    expect(ok).toBeNull();

    const wrong = await requireSameOrigin(new Request('https://admin.example.test/api/backend/sources', {
      method: 'POST',
      headers: { Origin: 'https://attacker.example.test', 'Sec-Fetch-Site': 'same-origin' },
    }));
    expect(wrong?.status).toBe(403);
  });

  it('falls back to request.url origin in non-production environments when KIRA_ADMIN_ORIGIN is unset', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('KIRA_ADMIN_ORIGIN', '');
    const { requireSameOrigin } = await import('./server-security');

    const ok = await requireSameOrigin(new Request('http://localhost:3100/api/backend/sources', {
      method: 'POST',
      headers: { Origin: 'http://localhost:3100', 'Sec-Fetch-Site': 'same-origin' },
    }));
    expect(ok).toBeNull();

    const crossSite = await requireSameOrigin(new Request('http://localhost:3100/api/backend/sources', {
      method: 'POST',
      headers: { Origin: 'http://localhost:3100', 'Sec-Fetch-Site': 'cross-site' },
    }));
    expect(crossSite?.status).toBe(403);
  });
});
