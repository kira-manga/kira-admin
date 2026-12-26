import { describe, expect, it } from 'vitest';

import { adminRouteAllowed, isComplaintDetailQuery, isComplaintMutationPath, isMutatingMethod, routeNeedsStepUp } from './admin-route-policy';
import { LIVE_SCOPE_ID } from './complaint-scope';

describe('admin BFF route policy', () => {
  it('admits only literal read-only stats with the existing canonical TEST scope grammar and no approval requirement', () => {
    const stats = ['complaints', 'stats'];
    expect(adminRouteAllowed(stats, 'GET')).toBe(true);
    expect(isMutatingMethod('GET')).toBe(false);
    expect(routeNeedsStepUp(stats, 'GET')).toBe(false);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) expect(adminRouteAllowed(stats, method)).toBe(false);
    for (const path of [['complaints', 'Stats'], ['complaints', 'st%61ts'], ['complaints', 'stats', ''], ['complaints', 'stats', 'delete']]) {
      expect(adminRouteAllowed(path, 'GET')).toBe(false);
    }
    expect(isComplaintDetailQuery('?dataScopeId=22222222-2222-4222-8222-222222222222')).toBe(true);
    expect(isComplaintDetailQuery(`?dataScopeId=${LIVE_SCOPE_ID}`)).toBe(true);
    expect(isComplaintDetailQuery('?dataScopeId=22222222-2222-4222-8222-222222222222&limit=50')).toBe(false);
  });
  it('admits only the literal POST search path, with CSRF classification but no proof requirement', () => {
    const search = ['complaints', 'search'];
    expect(adminRouteAllowed(search, 'POST')).toBe(true);
    expect(isMutatingMethod('POST')).toBe(true);
    expect(routeNeedsStepUp(search, 'POST')).toBe(false);
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'HEAD']) expect(adminRouteAllowed(search, method)).toBe(false);
    for (const path of [['complaints', 'stats'], ['complaints', 'search', ''], ['complaints', 'Search'], ['complaints', 'se%61rch']]) {
      expect(adminRouteAllowed(path, 'POST')).toBe(false);
    }
  });
  it('admits only literal POST batch through complaint CSRF/proof handling, never DELETE batch or a source-proof gate', () => {
    const batch = ['complaints', 'batch'];
    expect(adminRouteAllowed(batch, 'POST')).toBe(true);
    expect(isMutatingMethod('POST')).toBe(true);
    expect(routeNeedsStepUp(batch, 'POST')).toBe(false);
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'HEAD']) expect(adminRouteAllowed(batch, method)).toBe(false);
    for (const path of [['complaints', 'Batch'], ['complaints', 'b%61tch'], ['complaints', 'batch', ''], ['complaints', 'batch', 'delete']]) {
      expect(adminRouteAllowed(path, 'POST')).toBe(false);
    }
  });
  it('admits only the three non-deleting complaint PATCH shapes, classified for CSRF but not source proof', () => {
    const id = '12345678-1234-4234-8234-123456789abc';
    expect(isMutatingMethod('PATCH')).toBe(true);
    for (const action of ['content', 'status', 'closure']) {
      const path = ['complaints', id, action];
      expect(isComplaintMutationPath(path)).toBe(true);
      expect(adminRouteAllowed(path, 'PATCH')).toBe(true);
      expect(routeNeedsStepUp(path, 'PATCH')).toBe(false);
      for (const method of ['POST', 'PUT', 'DELETE', 'GET']) expect(adminRouteAllowed(path, method)).toBe(false);
    }
    for (const path of [['complaints', id], ['complaints', id, 'delete'], ['complaints', 'batch'],
      ['complaints', id.toUpperCase(), 'content'], ['complaints', id, 'content', ''], ['complaints', id + '\n', 'status']]) {
      expect(adminRouteAllowed(path, 'PATCH')).toBe(false);
    }
  });
  it('allows only a canonical complaint detail GET and one literal TEST scope query', () => {
    const id = '12345678-1234-3234-8234-123456789abc';
    const scope = '87654321-1234-4234-8234-123456789abc';
    expect(adminRouteAllowed(['complaints', id], 'GET')).toBe(true);
    expect(routeNeedsStepUp(['complaints', id], 'GET')).toBe(false);
    expect(isComplaintDetailQuery(`?dataScopeId=${scope}`)).toBe(true);
    expect(isComplaintDetailQuery(`?dataScopeId=${LIVE_SCOPE_ID}`)).toBe(true);
    for (const method of ['POST', 'PATCH', 'PUT', 'HEAD']) {
      expect(adminRouteAllowed(['complaints', id], method)).toBe(false);
    }
    for (const path of [['complaints'], ['complaints', 'search'], ['complaints', id, 'content'], ['complaints', id, 'status'],
      ['complaints', id, 'closure'], ['complaints', id, ''], ['complaints', id.toUpperCase()], ['complaints', `${id}\n`]]) {
      expect(adminRouteAllowed(path, 'GET')).toBe(false);
    }
    for (const query of ['', `?dataScopeId=${id}`, '?dataScopeId=12345678-1234-1234-8234-123456789abc',
      `?dataScopeId=${scope.toUpperCase()}`, `?dataScopeId=${scope}&dataScopeId=${scope}`, `?dataScopeId=${scope}&extra=1`,
      `?dataScopeId=%38${scope.slice(1)}`, `?dataScopeId=${scope}\n`]) {
      expect(isComplaintDetailQuery(query)).toBe(false);
    }
  });

  it('admits only exact single DELETE with CSRF classification and no fresh/source-proof replay gate', () => {
    const id = '12345678-1234-5234-8234-123456789abc';
    expect(adminRouteAllowed(['complaints', id], 'DELETE')).toBe(true);
    expect(isMutatingMethod('DELETE')).toBe(true);
    expect(routeNeedsStepUp(['complaints', id], 'DELETE')).toBe(false);
    for (const path of [['complaints'], ['complaints', 'batch'], ['complaints', 'stats'], ['complaints', 'search'],
      ['complaints', id, 'delete'], ['complaints', id, 'content'], ['complaints', id, 'status'], ['complaints', id, 'closure'],
      ['complaints', id, ''], ['complaints', id.toUpperCase()], ['complaints', `${id}\n`], ['complaints', `%31${id.slice(1)}`]]) {
      expect(adminRouteAllowed(path, 'DELETE')).toBe(false);
    }
  });

  it('allows the source editor and changeset workflow', () => {
    const changesetId = '12345678-1234-1234-8234-123456789abc';
    expect(adminRouteAllowed(['sources'], 'GET')).toBe(true);
    expect(adminRouteAllowed(['sources', 'Azora', 'editor-draft'], 'PUT')).toBe(true);
    expect(adminRouteAllowed(['sources', 'Azora', 'editor-draft', 'publish'], 'POST')).toBe(true);
    expect(adminRouteAllowed(['sources', 'Azora', 'operational-mode'], 'PUT')).toBe(true);
    expect(adminRouteAllowed(['source-changesets', changesetId, 'apply'], 'POST')).toBe(true);
    expect(adminRouteAllowed(['source-changesets', 'id', 'apply'], 'POST')).toBe(false);
    expect(adminRouteAllowed(['source-changesets', changesetId.toUpperCase(), 'apply'], 'POST')).toBe(false);
    expect(adminRouteAllowed(['audit'], 'GET')).toBe(true);
    expect(adminRouteAllowed(['source-preview'], 'POST')).toBe(true);
  });

  it('denies operational escape hatches and direct lifecycle publication', () => {
    expect(adminRouteAllowed(['sources', 'import-bundled'], 'POST')).toBe(false);
    expect(adminRouteAllowed(['sources', 'Azora', 'disable'], 'POST')).toBe(false);
    expect(adminRouteAllowed(['sources', 'Azora', 'operational-mode'], 'POST')).toBe(false);
    expect(adminRouteAllowed(['sources', 'Azora', 'revisions', '2', 'publish'], 'POST')).toBe(false);
    expect(adminRouteAllowed(['documents', 'republish'], 'POST')).toBe(false);
    expect(adminRouteAllowed(['source-catalog-v2', 'cutover'], 'POST')).toBe(false);
  });

  it('rejects dot-segments, traversal, percent-encoding, slashes, backslashes, empty segments, and control chars', () => {
    const id = '12345678-1234-1234-8234-123456789abc';
    const maliciousPaths: Array<[string[], string]> = [
      [[], 'GET'],
      [['tutorials', '..', 'sources', 'Azora', 'operational-mode'], 'PUT'],
      [['tutorials', '.', 'revisions'], 'GET'],
      [['tutorial-categories', '..', 'audit'], 'GET'],
      [['sources', '..', 'source-catalog-v2', 'cutover'], 'POST'],
      [['sources', '.', 'revisions'], 'GET'],
      [['sources', 'Azora/disable', 'editor-draft'], 'PUT'],
      [['sources', 'Azora\\disable', 'editor-draft'], 'PUT'],
      [['sources', 'Azora%2f..%2fdisable', 'editor-draft'], 'PUT'],
      [['sources', '%2e%2e', 'editor-draft', 'publish'], 'POST'],
      [['sources', '', 'editor-draft'], 'PUT'],
      [['sources', 'Azora\u0000', 'editor-draft'], 'PUT'],
      [['sources', 'Azora\r\n', 'operational-mode'], 'PUT'],
      [['sources', 'Azora\u007f', 'revisions'], 'GET'],
      [['source-changesets', '..', 'sources', 'import-bundled'], 'POST'],
      [['source-changesets', id + '%00', 'apply'], 'POST'],
      [['documents', ''], 'GET'],
    ];
    for (const [path, method] of maliciousPaths) {
      expect(adminRouteAllowed(path, method), `${method} ${JSON.stringify(path)}`).toBe(false);
      expect(routeNeedsStepUp(path, method), `step-up ${method} ${JSON.stringify(path)}`).toBe(false);
    }
  });

  it('enforces exact route shapes across tutorials, categories, media, audit, documents, changesets, and sources', () => {
    const id = '12345678-1234-4234-8234-123456789abc';
    // Allowed shapes
    for (const [path, method] of [
      [['tutorials'], 'GET'],
      [['tutorials'], 'POST'],
      [['tutorials', 'reorder'], 'POST'],
      [['tutorials', id, 'revisions'], 'GET'],
      [['tutorials', id, 'revisions'], 'POST'],
      [['tutorials', id, 'archive'], 'POST'],
      [['tutorials', id, 'restore'], 'POST'],
      [['tutorials', id, 'revisions', '1', 'publish'], 'POST'],
      [['tutorials', id, 'revisions', '2', 'rollback'], 'POST'],
      [['tutorial-categories'], 'GET'],
      [['tutorial-categories'], 'POST'],
      [['tutorial-categories', 'reorder'], 'POST'],
      [['tutorial-categories', id, 'revisions'], 'GET'],
      [['tutorial-categories', id, 'revisions'], 'POST'],
      [['tutorial-categories', id, 'archive'], 'POST'],
      [['tutorial-categories', id, 'restore'], 'POST'],
      [['tutorial-categories', id, 'revisions', '1', 'publish'], 'POST'],
      [['tutorial-categories', id, 'revisions', '2', 'rollback'], 'POST'],
      [['tutorial-media'], 'GET'],
      [['tutorial-media', id], 'DELETE'],
      [['source-studio', 'capabilities'], 'GET'],
      [['source-preview'], 'POST'],
      [['audit'], 'GET'],
      [['documents'], 'GET'],
      [['documents', '14'], 'GET'],
      [['source-changesets'], 'GET'],
      [['source-changesets'], 'POST'],
      [['source-changesets', id], 'GET'],
      [['source-changesets', id], 'PUT'],
      [['source-changesets', id], 'DELETE'],
      [['source-changesets', id, 'validate'], 'POST'],
      [['source-changesets', id, 'apply'], 'POST'],
      [['sources'], 'GET'],
      [['sources'], 'POST'],
      [['sources', 'Azora'], 'GET'],
      [['sources', 'Azora', 'revisions'], 'GET'],
      [['sources', 'Azora', 'revisions'], 'POST'],
      [['sources', 'Azora', 'revisions', '14'], 'GET'],
      [['sources', 'Azora', 'revisions', '14', 'validate'], 'POST'],
      [['sources', 'Azora', 'operational-mode'], 'PUT'],
      [['sources', 'Azora', 'editor-draft'], 'GET'],
      [['sources', 'Azora', 'editor-draft'], 'POST'],
      [['sources', 'Azora', 'editor-draft'], 'PUT'],
      [['sources', 'Azora', 'editor-draft'], 'DELETE'],
      [['sources', 'Azora', 'editor-draft', 'validate'], 'POST'],
      [['sources', 'Azora', 'editor-draft', 'finalize'], 'POST'],
      [['sources', 'Azora', 'editor-draft', 'publish'], 'POST'],
    ] as const) {
      expect(adminRouteAllowed([...path], method), `allow ${method} ${path.join('/')}`).toBe(true);
    }

    // Disallowed shapes
    for (const [path, method] of [
      [['tutorials', id], 'DELETE'],
      [['tutorials', id, 'unknown'], 'POST'],
      [['tutorials', id, 'revisions', '0', 'publish'], 'POST'],
      [['tutorials', id, 'revisions', 'abc', 'publish'], 'POST'],
      [['tutorials', id, 'revisions', '1', 'publish'], 'GET'],
      [['tutorial-categories', id], 'DELETE'],
      [['tutorial-media'], 'POST'],
      [['tutorial-media'], 'DELETE'],
      [['tutorial-media', id], 'GET'],
      [['tutorial-media', id, 'extra'], 'DELETE'],
      [['audit', 'extra'], 'GET'],
      [['audit'], 'POST'],
      [['documents', '0'], 'GET'],
      [['documents', '14', 'extra'], 'GET'],
      [['documents', 'republish'], 'GET'],
      [['source-changesets'], 'DELETE'],
      [['source-changesets', 'not-a-uuid'], 'GET'],
      [['source-changesets', id.toUpperCase()], 'GET'],
      [['source-changesets', id.toUpperCase(), 'apply'], 'POST'],
      [['source-changesets', id, 'apply'], 'PUT'],
      [['source-changesets', id, 'unknown'], 'POST'],
      [['source-changesets', id, 'nested', 'apply'], 'POST'],
      [['sources', 'Azora', 'unknown'], 'GET'],
      [['sources', 'Azora', 'revisions', '0'], 'GET'],
      [['sources', 'Azora', 'editor-draft', 'publish'], 'PUT'],
      [['sources', 'Azora', 'editor-draft', 'finalize'], 'DELETE'],
    ] as const) {
      expect(adminRouteAllowed([...path], method), `deny ${method} ${path.join('/')}`).toBe(false);
    }
  });

  it('requires CSRF and one-time step-up at the correct boundaries', () => {
    expect(isMutatingMethod('POST')).toBe(true);
    expect(isMutatingMethod('GET')).toBe(false);
    const id = '12345678-1234-1234-8234-123456789abc';
    expect(routeNeedsStepUp(['source-changesets', id, 'apply'], 'POST')).toBe(true);
    expect(routeNeedsStepUp(['sources', 'Azora', 'editor-draft', 'publish'], 'POST')).toBe(true);
    expect(routeNeedsStepUp(['sources', 'Azora', 'operational-mode'], 'PUT')).toBe(true);
    for (const path of [['source-changesets', 'id', 'apply'], ['source-changesets', id.toUpperCase(), 'apply'],
      ['source-changesets', id, 'nested', 'apply'], ['source-changesets', id + '\n', 'apply'], ['sources', 'Azora', 'editor-draft', 'validate'],
      ['sources', 'Azora/editor-draft', 'publish'], ['tutorials', 'apply'], ['sources', '', 'operational-mode']]) {
      for (const method of ['GET', 'POST', 'PUT', 'DELETE']) expect(routeNeedsStepUp(path, method)).toBe(false);
    }
    expect(routeNeedsStepUp(['source-changesets', id, 'apply'], 'PUT')).toBe(false);
    expect(routeNeedsStepUp(['sources', 'Azora', 'editor-draft', 'publish'], 'DELETE')).toBe(false);
    expect(routeNeedsStepUp(['sources', 'Azora', 'operational-mode'], 'POST')).toBe(false);
  });
});
