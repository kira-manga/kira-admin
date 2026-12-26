import { isSessionSelector } from './session-contract';

/** Canonical nil UUID identifying the production LIVE complaint data scope. */
export const LIVE_SCOPE_ID = '00000000-0000-0000-0000-000000000000';

/**
 * Validates a complaint `dataScopeId`: either the production LIVE scope (nil UUID)
 * or a canonical lowercase UUIDv4 test scope. Never use this for session selectors,
 * idempotency keys, grant IDs, or action tags.
 */
export function isComplaintDataScopeId(value: unknown): value is string {
  return value === LIVE_SCOPE_ID || isSessionSelector(value);
}
