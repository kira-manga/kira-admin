import { isComplaintDataScopeId } from './complaint-scope';

const mutatingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const canonicalUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const positiveInt = /^[1-9][0-9]*$/;
const unsafePathSegmentChars = /[/\\%\u0000-\u001f\u007f]/;

export function isSafePathSegment(segment: string) {
  return segment.length > 0 && segment !== '.' && segment !== '..' && !unsafePathSegmentChars.test(segment);
}

export function hasSafePathSegments(path: readonly string[]) {
  return path.length > 0 && path.every(isSafePathSegment);
}

/** Notice resource IDs need canonical spelling, but need not be UUIDv4. */
export function isComplaintDetailPath(path: readonly string[]) {
  return path.length === 2 && path[0] === 'complaints' && path[1].length === 36 && canonicalUuid.test(path[1]);
}

export function isComplaintMutationPath(path: readonly string[]) {
  return path.length === 3 && isComplaintDetailPath(path.slice(0, 2)) && ['content', 'status', 'closure'].includes(path[2]);
}

export function isComplaintSearchPath(path: readonly string[]) {
  return path.length === 2 && path[0] === 'complaints' && path[1] === 'search';
}

export function isComplaintStatsPath(path: readonly string[]) {
  return path.length === 2 && path[0] === 'complaints' && path[1] === 'stats';
}

export function isComplaintBatchPath(path: readonly string[]) {
  return path.length === 2 && path[0] === 'complaints' && path[1] === 'batch';
}

/** Exact raw query only. A scope's syntax never establishes activation or authority. */
export function isComplaintDetailQuery(search: string) {
  const scope = search.slice('?dataScopeId='.length);
  return search.length === 49 && search.startsWith('?dataScopeId=') && isComplaintDataScopeId(scope);
}

export function isMutatingMethod(method: string) {
  return mutatingMethods.has(method);
}

export function adminRouteAllowed(path: string[], method: string) {
  if (!hasSafePathSegments(path)) return false;

  if (path[0] === 'complaints') {
    return method === 'GET' && (isComplaintDetailPath(path) || isComplaintStatsPath(path))
      || method === 'POST' && (isComplaintSearchPath(path) || isComplaintBatchPath(path))
      || method === 'PATCH' && isComplaintMutationPath(path)
      || method === 'DELETE' && isComplaintDetailPath(path);
  }

  if (path[0] === 'tutorials' || path[0] === 'tutorial-categories') {
    if (path.length === 1) return method === 'GET' || method === 'POST';
    if (path.length === 2 && path[1] === 'reorder') return method === 'POST';
    if (path.length === 3 && path[2] === 'revisions') return method === 'GET' || method === 'POST';
    if (path.length === 3 && (path[2] === 'archive' || path[2] === 'restore')) return method === 'POST';
    if (path.length === 5 && path[2] === 'revisions' && positiveInt.test(path[3]) && (path[4] === 'publish' || path[4] === 'rollback')) {
      return method === 'POST';
    }
    return false;
  }

  if (path[0] === 'tutorial-media') {
    if (path.length === 1) return method === 'GET';
    if (path.length === 2) return method === 'DELETE';
    return false;
  }

  if (path[0] === 'source-studio') {
    return path.length === 2 && path[1] === 'capabilities' && method === 'GET';
  }

  if (path[0] === 'source-preview') {
    return path.length === 1 && method === 'POST';
  }

  if (path[0] === 'audit') {
    return path.length === 1 && method === 'GET';
  }

  if (path[0] === 'documents') {
    if (path.length === 1) return method === 'GET';
    if (path.length === 2 && positiveInt.test(path[1])) return method === 'GET';
    return false;
  }

  if (path[0] === 'source-changesets') {
    if (path.length === 1) return method === 'GET' || method === 'POST';
    if (path[1].length !== 36 || !canonicalUuid.test(path[1])) return false;
    if (path.length === 2) return method === 'GET' || method === 'PUT' || method === 'DELETE';
    if (path.length === 3 && (path[2] === 'validate' || path[2] === 'apply')) return method === 'POST';
    return false;
  }

  if (path[0] === 'sources') {
    if (path.length === 1) return method === 'GET' || method === 'POST';
    if (path.length === 2) return method === 'GET';
    if (path.length === 3 && path[2] === 'revisions') return method === 'GET' || method === 'POST';
    if (path.length === 4 && path[2] === 'revisions' && positiveInt.test(path[3])) return method === 'GET';
    if (path.length === 5 && path[2] === 'revisions' && positiveInt.test(path[3]) && path[4] === 'validate') return method === 'POST';
    if (path.length === 3 && path[2] === 'operational-mode') return method === 'PUT';
    if (path.length === 3 && path[2] === 'editor-draft') return ['GET', 'POST', 'PUT', 'DELETE'].includes(method);
    if (path.length === 4 && path[2] === 'editor-draft' && (path[3] === 'validate' || path[3] === 'finalize' || path[3] === 'publish')) {
      return method === 'POST';
    }
    return false;
  }

  return false;
}

export function routeNeedsStepUp(path: string[], method: string) {
  if (!hasSafePathSegments(path)) return false;
  if (method === 'POST' && path.length === 3 && path[0] === 'source-changesets' && path[1].length === 36 && canonicalUuid.test(path[1]) && path[2] === 'apply') return true;
  if (path[0] !== 'sources' || !path[1] || path[1].includes('/')) return false;
  return method === 'POST' && path.length === 4 && path[2] === 'editor-draft' && path[3] === 'publish'
    || method === 'PUT' && path.length === 3 && path[2] === 'operational-mode';
}
