import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { AdminShell } from './admin-shell';

const session = {
  id: 'test-admin',
  email: 'admin@example.test',
  role: 'ADMIN' as const,
  createdAt: '2026-09-09T00:00:00Z',
  csrfToken: 'test-only',
  generation: '12345678-1234-4234-8234-123456789abc',
  expiresAt: '2099-01-01T00:00:00Z',
};

describe('live catalog link and complaints navigation gating', () => {
  it('renders the fixed same-origin manifest route with session selector in an isolated new tab and includes Complaints by default', () => {
    const html = renderToStaticMarkup(
      <AdminShell
        session={session}
        view="overview"
        onView={vi.fn()}
        onLogout={vi.fn()}
      >
        <p>Workspace</p>
      </AdminShell>,
    );
    const anchor = html.match(/<a\b[^>]*>[\s\S]*?View live catalog[\s\S]*?<\/a>/)?.[0];
    expect(anchor).toBeDefined();
    expect(anchor).toContain(`href="/api/catalog/manifest?sessionGeneration=${session.generation}"`);
    expect(anchor).toContain('target="_blank"');
    expect(anchor).toContain('rel="noopener noreferrer"');
    expect(anchor).toContain('aria-label="View live catalog"');
    expect(anchor).toContain('<span>View live catalog</span>');
    expect(html).not.toContain('api.kiramanga.me');
    expect(html).not.toContain('/api/v1/source-config/catalog');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('aria-label="Sign out"');
    expect(html).toContain('Complaints');
    expect(html).toContain('Search &amp; moderation');
  });

  it('hides Complaints navigation and falls back the header when complaintsEnabled is false', () => {
    const html = renderToStaticMarkup(
      <AdminShell
        session={session}
        view="complaints"
        onView={vi.fn()}
        onLogout={vi.fn()}
        complaintsEnabled={false}
      >
        <p>Workspace</p>
      </AdminShell>,
    );
    expect(html).not.toContain('Complaints');
    expect(html).toContain('<h1>Overview</h1>');
    expect(html).toContain('Sources');
  });
});
