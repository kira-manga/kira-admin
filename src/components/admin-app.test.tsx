// @vitest-environment jsdom

import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureAdminSession } from '@/lib/client-api';
import { captureComplaintBatchStatusRequest } from '@/lib/complaint-batch-status-wire';
import { captureComplaintBatchDeleteRequest } from '@/lib/complaint-batch-wire';
import { fixtureCsrf, fixtureGeneration, fixtureProofId, otherGeneration, otherProofId, seedClientSession, sessionAcknowledgement, stepUpAcknowledgement } from '@/test/auth-fixture';
import { appliedResponse, complaintId, complaintScope, deletedResponse, mutationRequest, problemResponse } from '@/test/complaint-mutation-fixture';
import { searchContent, searchCursor, searchNotice, searchPage, searchResponse } from '@/test/complaint-search-fixture';
import { batchResponse, batchSecondId, deleteBatchResponse } from '@/test/complaint-batch-status-fixture';
import { statsDocument, statsFixture, statsResponse, statsTotal } from '@/test/complaint-stats-fixture';
import { AdminApp } from './admin-app';

// Only unrelated view effects are suppressed. Shell, login, detail decoder, both existing editors,
// password dialog, authenticatedFetch and mutation transport are real. This is not browser automation.
vi.mock('./overview-view', () => ({ OverviewView: () => null }));
vi.mock('./sources-view', () => ({ SourcesView: () => null }));

const fetchMock = vi.fn<typeof fetch>();
let container: HTMLDivElement;
let root: Root;
let generation: string;
let proofId: string;
let version: string;
let detailBody: string;
let notice: boolean;
let detailReply: () => Response | Promise<Response>;
let searchReply: () => Response | Promise<Response>;
let statsReply: () => Response | Promise<Response>;
let mutationReply: (init: RequestInit) => Response | Promise<Response>;

function detailResponse() {
  const actionTag = `"complaint-${complaintId}-v${version}"`;
  const common = { id: complaintId, version, createdAt: '2026-09-20T01:02:03Z', updatedAt: '2026-09-20T01:02:03Z' };
  const item = notice ? { ...common, kind: 'NOTICE', status: 'PINNED', ownership: 'SYSTEM', ownerReference: null, noticeKey: 'privacy.notice' }
    : { ...common, kind: 'REPORT', status: 'OPEN', ownership: 'INSTALLATION', ownerReference: complaintScope,
      type: 'TECHNICAL', subject: 'Synthetic original subject', body: detailBody, actionTag,
      appVersion: null, platform: 'ANDROID', osVersion: '16', manufacturer: 'Fixture', deviceModel: 'Fixture',
      closureReason: null, replyToId: null, closedAt: null, closureProvenance: null, closureActorId: null };
  const raw = JSON.stringify(item).replace(`"version":"${version}"`, `"version":${version}`);
  return new Response(raw, { headers: { 'Content-Type': 'application/json', 'X-Kira-Complaint-Contract': '1', ...(notice ? {} : { ETag: actionTag }) } });
}

function acknowledgement(init: RequestInit) {
  const tag = new Headers(init.headers).get('If-Match')!;
  const baseVersion = /-v([0-9]+)"$/.exec(tag)![1];
  return appliedResponse({ ...mutationRequest(), baseVersion });
}

function batchAcknowledgement(init: RequestInit) {
  return batchResponse(captureComplaintBatchStatusRequest(init.body as string, complaintScope, new Headers(init.headers).get('X-Kira-Idempotency-Key')!));
}

function deleteBatchAcknowledgement(init: RequestInit) {
  return deleteBatchResponse(captureComplaintBatchDeleteRequest(init.body as string, complaintScope, new Headers(init.headers).get('X-Kira-Idempotency-Key')!));
}

function detailReadFailure(challenge: string | null) {
  return Response.json({ detail: 'private upstream read failure' }, {
    status: 401, headers: challenge === null ? {} : { 'WWW-Authenticate': challenge },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const patches = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH');
const deletes = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE');
const verifications = () => fetchMock.mock.calls.filter(([path]) => path === '/api/auth/step-up');
const detailReads = () => fetchMock.mock.calls.filter(([path, init]) => init?.method === 'GET' && /^\/api\/backend\/complaints\/[0-9a-f-]{36}\?/.test(String(path)));
const searches = () => fetchMock.mock.calls.filter(([path]) => path === '/api/backend/complaints/search');
const batches = () => fetchMock.mock.calls.filter(([path]) => String(path).startsWith('/api/backend/complaints/batch?'));
const statsReads = () => fetchMock.mock.calls.filter(([path]) => String(path).startsWith('/api/backend/complaints/stats?'));
const logouts = () => fetchMock.mock.calls.filter(([path]) => path === '/api/auth/logout');
function form(label: string) { return container.querySelector<HTMLFormElement>(`[aria-label="${label}"] form`)!; }
function submit(element: HTMLFormElement) { element.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }
async function enter(selector: string, value: string) {
  const input = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  const prototype = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')!.set!;
  await act(async () => { setter.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function choose(name: string, value: string) {
  const input = container.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
  await act(async () => { input.value = value; input.dispatchEvent(new Event('change', { bubbles: true })); });
}
async function click(text: string) {
  const button = [...container.querySelectorAll('button')].find((value) => value.textContent === text);
  expect(button, text).toBeDefined();
  await act(async () => { button!.click(); });
}
async function navigate(label: string) {
  const button = [...container.querySelectorAll<HTMLButtonElement>('nav button')].find((value) => value.querySelector('strong')?.textContent === label)!;
  await act(async () => { button.click(); });
}
async function loadDetail() {
  await act(async () => { root.render(<StrictMode><AdminApp /></StrictMode>); });
  await navigate('Complaints');
  await enter('input[name="dataScopeId"]', complaintScope);
  await enter('input[name="complaintId"]', complaintId);
  await click('Load detail');
}
async function mountSearch() {
  await act(async () => { root.render(<StrictMode><AdminApp /></StrictMode>); });
  await navigate('Complaints');
  await enter('input[name="dataScopeId"]', complaintScope);
}
async function prepareStatus() {
  await choose('status', 'RESOLVED');
  await act(async () => { submit(form('Complaint moderation editor')); });
}
async function prepareDelete() {
  await choose('operation', 'delete');
  await act(async () => { submit(form('Complaint moderation editor')); });
}
async function selectBatch(id: string) {
  const checkbox = container.querySelector<HTMLInputElement>(`input[aria-label="Select complaint ${id} for atomic batch"]`)!;
  expect(checkbox).not.toBeNull();
  await act(async () => { checkbox.click(); });
}
async function openBatchApproval(action: 'STATUS' | 'DELETE') {
  await click(action === 'STATUS' ? 'Prepare atomic status batch' : 'Prepare permanent delete batch');
  if (action === 'DELETE') await click('Confirm permanent deletion of all captured complaints');
}
async function approve() {
  await enter('[role="dialog"] input[type="password"]', 'fixture-only-password');
  await act(async () => { submit(form('Confirm protected action')); });
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  sessionStorage.clear(); localStorage.clear();
  await seedClientSession();
  generation = fixtureGeneration; proofId = fixtureProofId; version = '9007199254740992';
  detailBody = 'Synthetic original body'; notice = false;
  detailReply = detailResponse;
  searchReply = () => searchResponse();
  statsReply = () => statsResponse();
  mutationReply = acknowledgement;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (path, init) => {
    if (path === '/api/auth/session') return Response.json({ id: complaintId, email: 'synthetic@example.test', role: 'ADMIN', createdAt: '2026-09-20T01:02:03Z', ...sessionAcknowledgement(generation) });
    if (path === '/api/auth/login') return Response.json(sessionAcknowledgement(generation));
    if (path === '/api/auth/logout') return new Response(null, { status: 204 });
    if (path === '/api/auth/step-up') return Response.json(stepUpAcknowledgement('complaint-moderation-mutation', proofId, generation));
    if (path === '/api/backend/complaints/search') return searchReply();
    if (init?.method === 'POST' && String(path).startsWith('/api/backend/complaints/batch?')) return mutationReply(init);
    if (init?.method === 'PATCH' || init?.method === 'DELETE') return mutationReply(init);
    if (init?.method === 'GET' && String(path).startsWith('/api/backend/complaints/stats?')) return statsReply();
    if (init?.method === 'GET' && String(path).startsWith('/api/backend/complaints/')) return detailReply();
    throw new Error('Unexpected fixture request.');
  });
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('bounded mounted Admin ordinary moderation connection', () => {
  it('hands off only one same-turn intent from the real editors and sends it only after scoped password approval', async () => {
    await loadDetail();
    expect(patches()).toHaveLength(0);
    expect(container.querySelector('[aria-label="Complaint content editor"]')).not.toBeNull();
    await choose('status', 'RESOLVED');
    await act(async () => {
      submit(form('Complaint moderation editor'));
      submit(form('Complaint content editor'));
      submit(form('Complaint moderation editor'));
    });
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(patches()).toHaveLength(0);
    expect(container.querySelector('fieldset')!.disabled).toBe(true);
    await approve();
    expect(patches()).toHaveLength(1);
    expect(verifications()).toHaveLength(1);
    expect(JSON.parse(verifications()[0][1]!.body as string)).toEqual({ password: 'fixture-only-password', scope: 'complaint-moderation-mutation' });
    const [path, init] = patches()[0];
    expect(path).toBe(`/api/backend/complaints/${complaintId}/status?dataScopeId=${complaintScope}`);
    expect(init?.body).toBe('{"status":"RESOLVED"}');
    expect(new Headers(init?.headers).get('If-Match')).toBe(`"complaint-${complaintId}-v9007199254740992"`);
    expect(new Headers(init?.headers).get('X-Kira-Step-Up-Proof-Id')).toBe(fixtureProofId);
    expect(container.textContent).toContain('Applied response verified.');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).not.toContain('fixture-only-password');
    expect(container.textContent).not.toContain('Nothing was sent or saved');
  });

  it('keeps the exact original through timeout, explicit proofless replay and backend-requested reapproval', async () => {
    const reading = deferred<void>();
    const cancel = vi.fn();
    mutationReply = (init) => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('{')); },
      pull() { reading.resolve(); return new Promise<void>(() => {}); }, cancel,
    }), { headers: acknowledgement(init).headers });
    await loadDetail(); await prepareStatus(); await approve(); await reading.promise;
    await act(async () => { await vi.advanceTimersByTimeAsync(70_000); });
    expect(cancel).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('Outcome unknown or unavailable.');
    expect(patches()).toHaveLength(1);
    mutationReply = () => problemResponse('ADMIN_STEP_UP_REQUIRED', 401);
    await click('Retry original operation without new proof');
    expect(patches()).toHaveLength(2);
    expect(verifications()).toHaveLength(1);
    expect(new Headers(patches()[1][1]?.headers).has('X-Kira-Step-Up-Proof-Id')).toBe(false);
    expect(container.textContent).toContain('The backend requires complaint password approval.');
    proofId = otherProofId; mutationReply = acknowledgement;
    await click('Approve original operation'); await approve();
    expect(verifications()).toHaveLength(2);
    expect(patches()).toHaveLength(3);
    for (const [path, init] of patches()) {
      expect(path).toBe(patches()[0][0]);
      expect(init?.body).toBe(patches()[0][1]?.body);
      for (const name of ['If-Match', 'X-Kira-Idempotency-Key', 'X-Kira-Session-Generation']) {
        expect(new Headers(init?.headers).get(name)).toBe(new Headers(patches()[0][1]?.headers).get(name));
      }
    }
    expect(new Headers(patches()[2][1]?.headers).get('X-Kira-Step-Up-Proof-Id')).toBe(otherProofId);
    expect(container.textContent).toContain('Applied response verified.');
  });

  it('retains a 412 draft through explicit reload; only reviewed new intent discards it and supplies a new key/tag', async () => {
    mutationReply = () => problemResponse('PRECONDITION_FAILED', 412, { 'X-Kira-Admin-Step-Up-Consumed': 'true' });
    await loadDetail();
    await enter('textarea[name="body"]', '  synthetic operator draft  ');
    await act(async () => { submit(form('Complaint content editor')); });
    await approve();
    expect(container.textContent).toContain('Terminal rejection verified.');
    const first = patches()[0][1]!;
    expect(container.querySelector<HTMLTextAreaElement>('textarea[name="body"]')!.value).toBe('  synthetic operator draft  ');
    version = '9007199254740994'; detailBody = 'Synthetic reviewed current body';
    await click('Reload target to review');
    expect(container.querySelector('article')?.textContent).toContain(detailBody);
    expect(container.querySelector<HTMLTextAreaElement>('textarea[name="body"]')!.value).toBe('  synthetic operator draft  ');
    expect(patches()).toHaveLength(1);
    await click('Start new intent from reviewed detail (discard prior draft)');
    expect(container.querySelector<HTMLTextAreaElement>('textarea[name="body"]')!.value).toBe(detailBody);
    mutationReply = acknowledgement;
    await enter('textarea[name="body"]', 'Synthetic new intent body');
    await act(async () => { submit(form('Complaint content editor')); });
    await approve();
    const second = patches()[1][1]!;
    expect(new Headers(second.headers).get('If-Match')).toBe(`"complaint-${complaintId}-v${version}"`);
    expect(new Headers(second.headers).get('X-Kira-Idempotency-Key')).not.toBe(new Headers(first.headers).get('X-Kira-Idempotency-Key'));
    expect(JSON.parse(second.body as string).body).toBe('Synthetic new intent body');
  });

  it('retains unknown above view navigation, warns before tab loss and refuses the unmounted attempt\'s late success', async () => {
    const reply = deferred<Response>();
    mutationReply = () => reply.promise;
    await loadDetail(); await prepareStatus(); await approve();
    const first = patches()[0][1]!;
    const before = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(true);
    await navigate('Sources');
    expect(first.signal?.aborted).toBe(true);
    await navigate('Complaints');
    expect(container.textContent).toContain('Outcome unknown or unavailable.');
    expect(container.querySelector('article')).toBeNull();
    await act(async () => { reply.resolve(acknowledgement(first)); });
    expect(container.textContent).not.toContain('Applied response verified.');
    mutationReply = acknowledgement;
    await click('Retry original operation without new proof');
    expect(patches()[1][1]?.body).toBe(first.body);
    expect(new Headers(patches()[1][1]?.headers).get('X-Kira-Idempotency-Key')).toBe(new Headers(first.headers).get('X-Kira-Idempotency-Key'));
    expect(container.textContent).toContain('Applied response verified.');
    const after = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it('warns on logout, then keeps old-G work non-sendable and its prose hidden under a later login', async () => {
    const storage = vi.spyOn(Storage.prototype, 'setItem');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const reply = deferred<Response>(); mutationReply = () => reply.promise;
    await loadDetail();
    await enter('textarea[name="body"]', 'Synthetic retained private prose');
    await act(async () => { submit(form('Complaint content editor')); });
    await approve();
    const first = patches()[0][1]!;
    await act(async () => { container.querySelector<HTMLButtonElement>('button[title="Sign out"]')!.click(); });
    expect(confirm).toHaveBeenCalledOnce();
    expect(container.querySelector('nav')).not.toBeNull();
    confirm.mockReturnValue(true);
    await act(async () => { container.querySelector<HTMLButtonElement>('button[title="Sign out"]')!.click(); });
    expect(container.querySelector('nav')).toBeNull();
    expect(container.textContent).not.toContain('Synthetic retained private prose');
    generation = otherGeneration;
    await enter('input[type="email"]', 'synthetic@example.test');
    await enter('input[type="password"]', 'fixture-only-password');
    await act(async () => { submit(container.querySelector('form')!); });
    expect(container.textContent).toContain('previous session is retained and non-sendable');
    expect(container.querySelector('textarea')).toBeNull();
    expect(container.textContent).not.toContain('Synthetic retained private prose');
    expect(container.textContent).not.toContain('Synthetic original subject');
    await act(async () => { reply.resolve(acknowledgement(first)); });
    expect(container.textContent).not.toContain('Applied response verified.');
    expect(container.textContent).not.toContain('Retry original operation');
    expect(patches()).toHaveLength(1);
    expect(localStorage.length).toBe(0);
    expect(storage).toHaveBeenCalledWith('kira-admin-session-generation', otherGeneration);
    for (const [key, value] of storage.mock.calls) {
      expect(key).toBe('kira-admin-session-generation');
      expect([fixtureGeneration, otherGeneration]).toContain(value);
    }
    expect(sessionStorage.length).toBe(1);
  });

  it('does not log out for a backend Bearer denial, but does for the bounded local KiraSession expiry', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    mutationReply = () => problemResponse('UNAUTHORIZED', 401);
    await loadDetail(); await prepareStatus(); await approve();
    expect(container.textContent).toContain('This is not a local session-expiry response');
    expect(container.querySelector('nav')).not.toBeNull();
    mutationReply = () => Response.json({ detail: 'Not signed in.' }, { status: 401, headers: { 'WWW-Authenticate': 'KiraSession realm="kira-admin-bff"' } });
    await click('Retry original operation without new proof');
    expect(container.querySelector('nav')).toBeNull();
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    expect(verifications()).toHaveLength(1);
  });

  it.each([null, 'Bearer realm="kira-complaints"'])('keeps valid G on an initial detail401 with challenge %s and permits an explicit same-G continuation', async (challenge) => {
    const session = captureAdminSession();
    detailReply = () => detailReadFailure(challenge);
    await loadDetail();
    expect(container.querySelector('nav')).not.toBeNull();
    expect(container.querySelector('input[type="email"], article, [role="dialog"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('does not confirm local session expiry');
    expect(container.textContent).not.toContain('private upstream read failure');
    expect(session.isCurrent()).toBe(true);
    expect(captureAdminSession().generation).toBe(fixtureGeneration);
    expect(sessionStorage.getItem('kira-admin-session-generation')).toBe(fixtureGeneration);
    expect(logouts()).toHaveLength(0);
    expect(detailReads()).toHaveLength(1);
    expect(patches()).toHaveLength(0);
    expect(verifications()).toHaveLength(0);
    detailReply = detailResponse;
    await click('Load detail');
    expect(detailReads()).toHaveLength(2);
    expect(container.querySelector('article')).not.toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await prepareStatus(); await approve();
    expect(patches()).toHaveLength(1);
    expect(new Headers(patches()[0][1]?.headers).get('X-Kira-Session-Generation')).toBe(fixtureGeneration);
    expect(new Headers(patches()[0][1]?.headers).get('X-Kira-Step-Up-Proof-Id')).toBe(fixtureProofId);
    expect(container.textContent).toContain('Applied response verified.');
    expect(container.textContent).not.toContain('previous session');
    expect(logouts()).toHaveLength(0);
  });

  it.each([null, 'Bearer realm="kira-complaints"'])('retains G, the terminal rejection and raw draft across a post-rejection reload401 with challenge %s', async (challenge) => {
    mutationReply = () => problemResponse('PRECONDITION_FAILED', 412, { 'X-Kira-Admin-Step-Up-Consumed': 'true' });
    await loadDetail();
    await enter('textarea[name="body"]', '  synthetic retained read-denial draft  ');
    await act(async () => { submit(form('Complaint content editor')); });
    await approve();
    const session = captureAdminSession();
    const originalBody = container.querySelector('[aria-label="Retained complaint operation"] pre')!.textContent;
    detailReply = () => detailReadFailure(challenge);
    await click('Reload target to review');
    expect(container.querySelector('nav')).not.toBeNull();
    expect(container.querySelector('input[type="email"], [role="dialog"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('does not confirm local session expiry');
    expect(container.textContent).not.toContain('private upstream read failure');
    expect(container.textContent).toContain('Terminal rejection verified.');
    expect(container.textContent).not.toContain('previous session');
    expect(container.textContent).not.toContain('Start new intent from reviewed detail');
    expect(container.querySelector('[aria-label="Retained complaint operation"] pre')!.textContent).toBe(originalBody);
    expect(container.querySelector<HTMLTextAreaElement>('textarea[name="body"]')!.value).toBe('  synthetic retained read-denial draft  ');
    expect(container.querySelector('fieldset')!.disabled).toBe(true);
    expect(session.isCurrent()).toBe(true);
    expect(captureAdminSession().generation).toBe(fixtureGeneration);
    expect(sessionStorage.getItem('kira-admin-session-generation')).toBe(fixtureGeneration);
    expect(logouts()).toHaveLength(0);
    expect(detailReads()).toHaveLength(2);
    expect(new Headers(detailReads()[1][1]?.headers).get('X-Kira-Session-Generation')).toBe(fixtureGeneration);
    expect(patches()).toHaveLength(1);
    expect(verifications()).toHaveLength(1);
    detailReply = detailResponse; version = '9007199254740994'; detailBody = 'Synthetic reviewed after denied read';
    await click('Reload target to review');
    expect(container.querySelector('article')?.textContent).toContain(detailBody);
    expect(container.textContent).toContain('Start new intent from reviewed detail');
    expect(container.querySelector('[aria-label="Retained complaint operation"] pre')!.textContent).toBe(originalBody);
    expect(container.querySelector<HTMLTextAreaElement>('textarea[name="body"]')!.value).toBe('  synthetic retained read-denial draft  ');
    expect(patches()).toHaveLength(1);
    expect(logouts()).toHaveLength(0);
  });

  it.each(['initial lookup', 'post-rejection reload'])('returns to login only for the exact local KiraSession detail401 during %s', async (phase) => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const reload = phase === 'post-rejection reload';
    if (reload) {
      mutationReply = () => problemResponse('PRECONDITION_FAILED', 412, { 'X-Kira-Admin-Step-Up-Consumed': 'true' });
      await loadDetail(); await prepareStatus(); await approve();
    }
    detailReply = () => detailReadFailure('KiraSession realm="kira-admin-bff"');
    if (reload) await click('Reload target to review');
    else await loadDetail();
    expect(container.querySelector('nav, article, textarea, [role="dialog"]')).toBeNull();
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
    expect(container.textContent).not.toContain('private upstream read failure');
    expect(container.textContent).not.toContain('Synthetic original body');
    expect(logouts()).toHaveLength(1);
    expect(new Headers(logouts()[0][1]?.headers).get('X-Kira-Session-Generation')).toBe(fixtureGeneration);
    expect(sessionStorage.getItem('kira-admin-session-generation')).toBeNull();
    expect(() => captureAdminSession()).toThrow();
    expect(confirm).not.toHaveBeenCalled();
    expect(patches()).toHaveLength(reload ? 1 : 0);
    expect(verifications()).toHaveLength(reload ? 1 : 0);
  });

  it('keeps a decoded NOTICE read-only even when the actual Admin moderation controls are supplied', async () => {
    notice = true;
    await loadDetail();
    expect(container.querySelector('article')?.textContent).toContain('privacy.notice');
    expect(container.querySelector('fieldset:not([aria-label="Complaint search filters"]), [role="dialog"]')).toBeNull();
    expect(container.querySelector('[aria-label="Complaint content editor"]')).toBeNull();
    expect(container.querySelector('[aria-label="Complaint moderation editor"]')).toBeNull();
    expect(patches()).toHaveLength(0);
    expect(deletes()).toHaveLength(0);
    expect(container.querySelector('option[value="delete"]')).toBeNull();
  });

  it('returns to login on local expiry during complaint password verification without dispatching the prepared mutation', async () => {
    await loadDetail(); await prepareStatus();
    fetchMock.mockResolvedValueOnce(Response.json({ detail: 'Not signed in.' }, { status: 401, headers: { 'WWW-Authenticate': 'KiraSession realm="kira-admin-bff"' } }));
    await approve();
    expect(container.querySelector('nav, [role="dialog"]')).toBeNull();
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
    expect(patches()).toHaveLength(0);
    expect(container.textContent).not.toContain('Synthetic original body');
  });
});

describe('mounted Admin search into the existing detail/operation owner', () => {
  it('renders safe selectable rows, then loads fresh detail before allowing the existing scoped moderation flow', async () => {
    const storage = vi.spyOn(Storage.prototype, 'setItem');
    const history = vi.spyOn(window.history, 'pushState');
    searchReply = () => searchResponse(searchPage([searchContent({ subject: '<img src=x onerror=alert(1)> العربية\u202e' })]));
    await mountSearch();
    expect(searches()).toHaveLength(0);
    expect(form('Complaint search').method).toBe('post'); // A non-script fallback never serializes prose into a GET URL.
    expect(new URL(form('Complaint search').action).pathname).toBe('/api/backend/complaints/search');
    await enter('input[name="complaintSearchText"]', 'private\u202e query');
    const input = container.querySelector<HTMLInputElement>('input[name="complaintSearchText"]')!;
    input.setSelectionRange(0, input.value.length);
    const setData = vi.fn(), copy = new Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(copy, 'clipboardData', { value: { setData } });
    await act(async () => { input.dispatchEvent(copy); });
    expect(copy.defaultPrevented).toBe(true);
    expect(setData).toHaveBeenCalledWith('text/plain', 'private[U+202E] query');
    await click('Search complaints');
    expect(searches()).toHaveLength(1);
    const result = container.querySelector<HTMLElement>('[aria-label="Complaint search results"]')!;
    expect(result.textContent).toContain('<img src=x onerror=alert(1)> العربية[U+202E]');
    expect(result.querySelector('img, a, iframe, script')).toBeNull();
    const prose = result.querySelector<HTMLElement>('li bdi')!;
    expect(prose.dir).toBe('auto'); expect(prose.style.unicodeBidi).toBe('isolate'); expect(prose.style.overflowWrap).toBe('anywhere');
    expect(document.activeElement).toBe(result.querySelector('h4'));
    expect(container.querySelector('article, [aria-label="Complaint content editor"], [aria-label="Complaint moderation editor"]')).toBeNull();
    expect(detailReads()).toHaveLength(0);
    await click(`Open detail for ${complaintId}`);
    expect(detailReads()).toHaveLength(1);
    expect(detailReads()[0][0]).toBe(`/api/backend/complaints/${complaintId}?dataScopeId=${complaintScope}`);
    expect(container.querySelector('article')?.textContent).toContain('Synthetic original subject');
    expect(document.activeElement).toBe(container.querySelector('article'));
    await prepareStatus(); await approve();
    expect(patches()).toHaveLength(1);
    expect(new Headers(patches()[0][1]?.headers).get('If-Match')).toBe(`"complaint-${complaintId}-v9007199254740992"`); // Fresh detail, not list version9007199254740993.
    expect(new Headers(patches()[0][1]?.headers).get('X-Kira-Step-Up-Proof-Id')).toBe(fixtureProofId);
    expect(container.textContent).toContain('Applied response verified.');
    expect(history).not.toHaveBeenCalled();
    for (const [key, value] of storage.mock.calls) { expect(key).toBe('kira-admin-session-generation'); expect(value).toBe(fixtureGeneration); }
    expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(1);
    for (const [path] of fetchMock.mock.calls) expect(String(path)).not.toMatch(/private|query|v1\.AA/);
  });

  it('binds next-page POSTs to captured filters and resets cursor on edit, distinguishing failure from genuine empty', async () => {
    const otherId = '33333333-3333-4333-8333-333333333333';
    let count = 0;
    searchReply = () => searchResponse(count++ === 0 ? searchPage([searchContent({ id: otherId }), searchContent()], searchCursor) : searchPage([]));
    await mountSearch();
    await enter('input[name="complaintSearchText"]', '  synthetic search  ');
    await choose('complaintSearchStatus', 'OPEN'); await choose('complaintSearchType', 'TECHNICAL'); await choose('complaintSearchOwnership', 'INSTALLATION');
    await enter('input[name="complaintSearchFrom"]', '2026-09-20T00:00:00Z');
    await enter('input[name="complaintSearchBefore"]', '2026-09-21T00:00:00Z');
    await enter('input[name="complaintSearchLimit"]', '2');
    await click('Search complaints');
    const first = JSON.parse(searches()[0][1]?.body as string);
    expect(first).toEqual({ dataScopeId: complaintScope, text: 'synthetic search', status: 'OPEN', type: 'TECHNICAL', ownership: 'INSTALLATION',
      updatedFrom: '2026-09-20T00:00:00Z', updatedBefore: '2026-09-21T00:00:00Z', sort: 'UPDATED_DESC', limit: 2, cursor: null });
    expect(container.textContent).toContain('Page 1: 2 results (not a total)');
    await click('Next page');
    expect(JSON.parse(searches()[1][1]?.body as string)).toEqual({ ...first, cursor: searchCursor });
    expect(container.textContent).toContain('Page 2: 0 results (not a total)');
    expect(container.textContent).not.toContain(searchCursor);
    await choose('complaintSearchStatus', 'CLOSED');
    expect(container.querySelector('[aria-label="Complaint search results"]')).toBeNull();
    expect(searches()).toHaveLength(2); // Editing never executes a search.
    searchReply = () => searchResponse('private problem', 503);
    await click('Search complaints');
    expect(JSON.parse(searches()[2][1]?.body as string)).toEqual({ ...first, status: 'CLOSED', cursor: null });
    expect(container.textContent).toContain('Search is unavailable');
    expect(container.textContent).not.toContain('No complaints match');
    expect(container.textContent).not.toContain('private problem');
    searchReply = () => searchResponse(searchPage([]));
    await click('Search complaints');
    expect(container.textContent).toContain('No complaints match these filters.');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it.each(['filter', 'scope', 'navigation'] as const)('fences same-turn duplicate search and a late local401 after %s invalidation', async (change) => {
    const old = deferred<Response>(); searchReply = () => old.promise;
    await mountSearch();
    await enter('input[name="complaintSearchText"]', 'original private query');
    await act(async () => { submit(form('Complaint search')); submit(form('Complaint search')); });
    expect(searches()).toHaveLength(1);
    const signal = searches()[0][1]?.signal;
    if (change === 'filter') await enter('input[name="complaintSearchText"]', 'replacement query');
    else if (change === 'scope') await enter('input[name="dataScopeId"]', '44444444-4444-4444-8444-444444444444');
    else { await navigate('Sources'); await navigate('Complaints'); await enter('input[name="dataScopeId"]', complaintScope); }
    expect(signal?.aborted).toBe(true);
    expect(container.querySelector('[aria-label="Complaint search results"]')).toBeNull();
    searchReply = () => searchResponse(searchPage([searchContent({ subject: 'Replacement result' })]));
    await click('Search complaints');
    const replacement = JSON.parse(searches()[1][1]?.body as string);
    expect(replacement.cursor).toBeNull();
    expect(replacement.dataScopeId).toBe(change === 'scope' ? '44444444-4444-4444-8444-444444444444' : complaintScope);
    await act(async () => { old.resolve(detailReadFailure('KiraSession realm="kira-admin-bff"')); });
    expect(container.querySelector('[aria-label="Complaint search results"]')?.textContent).toContain('Replacement result');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(logouts()).toHaveLength(0);
    expect(captureAdminSession().generation).toBe(fixtureGeneration);
  });

  it.each([200, 401])('never adopts an old-G search response%s under a later login and never stores query/cursor/prose', async (status) => {
    const storage = vi.spyOn(Storage.prototype, 'setItem');
    const old = deferred<Response>(); searchReply = () => old.promise;
    await mountSearch(); await enter('input[name="complaintSearchText"]', 'old private query'); await click('Search complaints');
    const original = searches()[0][1]!;
    await act(async () => { container.querySelector<HTMLButtonElement>('button[title="Sign out"]')!.click(); });
    expect(original.signal?.aborted).toBe(true);
    generation = otherGeneration;
    await enter('input[type="email"]', 'synthetic@example.test'); await enter('input[type="password"]', 'fixture-only-password');
    await act(async () => { submit(container.querySelector('form')!); });
    await enter('input[name="dataScopeId"]', complaintScope);
    expect(container.querySelector<HTMLInputElement>('input[name="complaintSearchText"]')!.value).toBe('');
    searchReply = () => searchResponse(searchPage([searchContent({ subject: 'Current-G search result' })]));
    await click('Search complaints');
    await act(async () => { old.resolve(status === 200 ? searchResponse(searchPage([searchContent({ subject: 'Old-G private result' })], searchCursor)) : detailReadFailure('KiraSession realm="kira-admin-bff"')); });
    expect(container.textContent).toContain('Current-G search result');
    expect(container.textContent).not.toContain('Old-G private result');
    expect(new Headers(searches()[1][1]?.headers).get('X-Kira-Session-Generation')).toBe(otherGeneration);
    expect(logouts()).toHaveLength(1);
    for (const [key, value] of storage.mock.calls) { expect(key).toBe('kira-admin-session-generation'); expect([fixtureGeneration, otherGeneration]).toContain(value); }
    expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(1);
  });

  it('distinguishes current search401 denial from the exact local-expiry challenge without proof or mutation effects', async () => {
    await mountSearch();
    for (const challenge of [null, 'Bearer realm="kira-complaints"']) {
      searchReply = () => detailReadFailure(challenge);
      await click('Search complaints');
      expect(container.textContent).toContain('does not confirm local session expiry');
      expect(container.querySelector('nav')).not.toBeNull();
      expect(logouts()).toHaveLength(0);
      expect(captureAdminSession().generation).toBe(fixtureGeneration);
    }
    searchReply = () => detailReadFailure('KiraSession realm="kira-admin-bff"');
    await click('Search complaints');
    expect(container.querySelector('nav, [aria-label="Complaint search"]')).toBeNull();
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
    expect(logouts()).toHaveLength(1);
    expect(patches()).toHaveLength(0); expect(verifications()).toHaveLength(0);
    expect(container.textContent).not.toContain('private upstream read failure');
  });

  it.each([200, 401])('expires the same mounted session when pending search response%s arrives after its local expiry', async (status) => {
    const old = deferred<Response>(); searchReply = () => old.promise;
    await mountSearch(); await click('Search complaints');
    expect(searches()).toHaveLength(1);
    const expiredTime = Date.now() + 3_600_001;
    vi.spyOn(Date, 'now').mockReturnValue(expiredTime);
    await act(async () => { old.resolve(status === 200
      ? searchResponse(searchPage([searchContent({ subject: 'Expired-session private result' })]))
      : detailReadFailure('KiraSession realm="kira-admin-bff"')); });
    expect(container.querySelector('nav, [aria-label="Complaint search"]')).toBeNull();
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Expired-session private result');
    expect(logouts()).toHaveLength(0); // Expired credentials cannot authorize a server logout.
    expect(patches()).toHaveLength(0); expect(verifications()).toHaveLength(0);
    expect(() => captureAdminSession()).toThrow();
  });

  it('blocks a same-turn alternate selection once an operation is captured and removes search during retained unknown work', async () => {
    const otherId = '33333333-3333-4333-8333-333333333333';
    searchReply = () => searchResponse(searchPage([searchContent({ id: otherId }), searchContent()]));
    const pending = deferred<Response>(); mutationReply = () => pending.promise;
    await mountSearch(); await click('Search complaints'); await click(`Open detail for ${complaintId}`);
    const alternative = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === `Open detail for ${otherId}`)!;
    await choose('status', 'RESOLVED');
    await act(async () => { submit(form('Complaint moderation editor')); alternative.click(); });
    expect(detailReads()).toHaveLength(1);
    expect(container.querySelector('[aria-label="Complaint search"]')).toBeNull();
    await approve();
    const attempt = patches()[0][1]!;
    await navigate('Sources'); await navigate('Complaints');
    expect(container.textContent).toContain('Outcome unknown or unavailable.');
    expect(container.querySelector('[aria-label="Complaint search"]')).toBeNull();
    expect(searches()).toHaveLength(1);
    await act(async () => { pending.resolve(acknowledgement(attempt)); });
    expect(container.textContent).not.toContain('Applied response verified.');
  });
});

describe('mounted Admin atomic batches and preserved STATUS behavior', () => {
  it('captures only current ordinary rows once, preserves sorted ID/tag pairs and clears a complete exact Long ACK only after local review', async () => {
    searchReply = () => searchResponse(searchPage([
      searchContent({ id: batchSecondId, version: '9223372036854775806' }), searchNotice(), searchContent(),
    ], searchCursor));
    mutationReply = batchAcknowledgement;
    await loadDetail(); await click('Search complaints');
    const keys = vi.spyOn(crypto, 'randomUUID');
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    await selectBatch(batchSecondId); await selectBatch(complaintId); await choose('complaintBatchStatus', 'PLANNED');
    const batchForm = container.querySelector<HTMLFormElement>('form[aria-label="Atomic complaint batch"]')!;
    const alternate = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === `Open detail for ${batchSecondId}`)!;
    const next = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Next page')!;
    await act(async () => { submit(batchForm); submit(batchForm); alternate.click(); next.click(); });
    expect(keys).toHaveBeenCalledOnce();
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(container.querySelector('[role="dialog"] h3')?.textContent).toContain('atomic status PLANNED for 2 selected complaints');
    expect([...container.querySelectorAll('[aria-label="Captured batch targets"] li bdi')].map((item) => item.textContent)).toEqual([complaintId, batchSecondId]);
    expect(container.querySelector('[aria-label="Captured atomic status batch"]')?.textContent).toContain(complaintScope);
    expect(container.querySelector('article, [aria-label="Complaint content editor"], [aria-label="Complaint moderation editor"], [aria-label="Complaint search"], [aria-label="Complaint statistics"]')).toBeNull();
    expect(searches()).toHaveLength(1); expect(detailReads()).toHaveLength(1); expect(batches()).toHaveLength(0);
    await approve();
    expect(batches()).toHaveLength(1); expect(verifications()).toHaveLength(1);
    const [path, init] = batches()[0];
    expect(path).toBe(`/api/backend/complaints/batch?dataScopeId=${complaintScope}`);
    expect(init?.body).toBe(JSON.stringify({ action: 'STATUS', status: 'PLANNED', targets: [
      { id: complaintId, actionTag: `"complaint-${complaintId}-v9007199254740993"` },
      { id: batchSecondId, actionTag: `"complaint-${batchSecondId}-v9223372036854775806"` },
    ] }));
    const headers = new Headers(init?.headers);
    expect(headers.get('X-Kira-Session-Generation')).toBe(fixtureGeneration);
    expect(headers.get('X-Kira-CSRF')).toBe(fixtureCsrf);
    expect(headers.get('X-Kira-Step-Up-Proof-Id')).toBe(fixtureProofId);
    expect(headers.has('If-Match')).toBe(false);
    expect(JSON.parse(verifications()[0][1]!.body as string).scope).toBe('complaint-moderation-mutation');
    expect(container.textContent).toContain('Atomic status batch applied response verified for every captured target and exact next version.');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).not.toContain('Reload target to review');
    expect(container.textContent).not.toContain('Retry original operation');
    const done = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(done);
    expect(done.defaultPrevented).toBe(false);
    keys.mockClear();
    await click('Review terminal status batch'); await navigate('Sources'); await navigate('Complaints');
    expect(container.textContent).toContain('Atomic status batch applied response verified');
    expect(container.textContent).not.toContain('Clear reviewed batch and return to selection');
    await click('Review terminal status batch');
    const clear = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Clear reviewed batch and return to selection')!;
    await act(async () => { clear.click(); clear.click(); });
    expect(container.querySelector('[aria-label="Retained complaint operation"], article, [aria-label="Complaint search results"], [role="alert"]')).toBeNull();
    expect(container.querySelector('[aria-label="Complaint search"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Complaint statistics"]')).not.toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[name="dataScopeId"]')?.value).toBe(complaintScope);
    expect(container.querySelector<HTMLInputElement>('input[name="complaintId"]')?.value).toBe('');
    expect(keys).not.toHaveBeenCalled();
    expect(batches()).toHaveLength(1); expect(patches()).toHaveLength(0); expect(deletes()).toHaveLength(0);
    expect(searches()).toHaveLength(1); expect(detailReads()).toHaveLength(1); expect(statsReads()).toHaveLength(0);
  });

  it.each(['STATUS', 'DELETE'] as const)('discards selection on page, filter and scope changes and refuses %s capture from an obsolete equal-G lifetime', async (action) => {
    searchReply = () => searchResponse(searchPage([searchContent({ id: batchSecondId })], searchCursor));
    await mountSearch();
    const keys = vi.spyOn(crypto, 'randomUUID');
    await click('Search complaints'); await selectBatch(batchSecondId);
    expect(container.textContent).toContain('1 selected on this page only.');
    searchReply = () => searchResponse();
    await click('Next page');
    expect(JSON.parse(searches()[1][1]!.body as string).cursor).toBe(searchCursor);
    expect(container.textContent).toContain('Page 2: 1 results');
    expect(container.textContent).toContain('0 selected on this page only.');
    expect(container.querySelector('input[type="checkbox"]:checked')).toBeNull();
    expect(container.querySelector(`input[aria-label="Select complaint ${batchSecondId} for atomic batch"]`)).toBeNull();
    await selectBatch(complaintId); await enter('input[name="complaintSearchText"]', 'synthetic filter');
    expect(container.querySelector('[aria-label="Complaint search results"]')).toBeNull();
    await click('Search complaints');
    expect(container.textContent).toContain('0 selected on this page only.');
    await selectBatch(complaintId);
    const nextScope = '55555555-5555-4555-8555-555555555555';
    await enter('input[name="dataScopeId"]', nextScope);
    expect(container.querySelector('[aria-label="Complaint search results"]')).toBeNull();
    await click('Search complaints');
    expect(JSON.parse(searches()[3][1]!.body as string).dataScopeId).toBe(nextScope);
    expect(container.textContent).toContain('0 selected on this page only.');
    await selectBatch(complaintId);
    await seedClientSession(); // Same selector, different local lifetime: this page is not current.
    await click(action === 'STATUS' ? 'Prepare atomic status batch' : 'Prepare permanent delete batch');
    expect(container.querySelector('[role="dialog"], [aria-label="Retained complaint operation"]')).toBeNull();
    expect(keys).not.toHaveBeenCalled(); expect(batches()).toHaveLength(0); expect(verifications()).toHaveLength(0);
    expect(detailReads()).toHaveLength(0); expect(patches()).toHaveLength(0); expect(deletes()).toHaveLength(0);
  });

  it('keeps a partial ACK unknown, ignores an unmounted replay\'s late full ACK and reapproves only the identical original after a real challenge', async () => {
    searchReply = () => searchResponse(searchPage([searchContent({ id: batchSecondId }), searchContent()]));
    mutationReply = (init) => new Response(`{"items":[{"id":"${complaintId}","version":9007199254740994}]}`, { headers: batchAcknowledgement(init).headers });
    await mountSearch(); await click('Search complaints'); await selectBatch(batchSecondId); await selectBatch(complaintId);
    await click('Prepare atomic status batch'); await approve();
    const original = batches()[0][1]!;
    const keys = vi.spyOn(crypto, 'randomUUID');
    expect(container.textContent).toContain('Outcome unknown or unavailable.');
    expect(container.textContent).not.toContain('Atomic status batch applied response verified');
    expect(container.textContent).not.toContain('Review terminal status batch');
    expect(container.textContent).not.toContain('Approve original operation');
    expect(container.querySelector('[aria-label="Retained complaint operation"] pre')?.textContent).toBe(original.body);
    expect(container.querySelector('[aria-label="Complaint search"], [aria-label="Complaint statistics"]')).toBeNull();
    const warning = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(warning);
    expect(warning.defaultPrevented).toBe(true);
    const pending = deferred<Response>(); mutationReply = () => pending.promise;
    await click('Retry original operation without new proof');
    expect(batches()).toHaveLength(2); expect(verifications()).toHaveLength(1);
    const replay = batches()[1][1]!;
    await navigate('Sources'); await navigate('Complaints');
    expect(replay.signal?.aborted).toBe(true);
    await act(async () => { pending.resolve(batchAcknowledgement(replay)); });
    expect(container.textContent).toContain('Outcome unknown or unavailable.');
    expect(container.textContent).not.toContain('Review terminal status batch');
    expect(container.textContent).not.toContain('Atomic status batch applied response verified');
    expect(batches()).toHaveLength(2);
    mutationReply = () => problemResponse('ADMIN_STEP_UP_REQUIRED', 401);
    await click('Retry original operation without new proof');
    expect(container.textContent).toContain('The backend requires complaint password approval.');
    expect(verifications()).toHaveLength(1);
    proofId = otherProofId; mutationReply = batchAcknowledgement;
    await click('Approve original operation'); await approve();
    expect(batches()).toHaveLength(4); expect(verifications()).toHaveLength(2);
    for (const [index, [path, init]] of batches().entries()) {
      expect(path).toBe(batches()[0][0]); expect(init?.body).toBe(original.body);
      for (const name of ['X-Kira-Idempotency-Key', 'X-Kira-Session-Generation', 'X-Kira-CSRF']) expect(new Headers(init?.headers).get(name)).toBe(new Headers(original.headers).get(name));
      expect(new Headers(init?.headers).get('X-Kira-Step-Up-Proof-Id')).toBe(index === 0 ? fixtureProofId : index === 3 ? otherProofId : null);
      expect(new Headers(init?.headers).has('If-Match')).toBe(false);
    }
    expect(keys).not.toHaveBeenCalled(); expect(searches()).toHaveLength(1); expect(detailReads()).toHaveLength(0);
    expect(container.textContent).toContain('Atomic status batch applied response verified');
    expect(container.querySelector('[aria-label="Retained complaint operation"] pre')?.textContent).toBe(original.body);
  });

  it.each(['STATUS', 'DELETE'] as const)('warns before logout and hides retained old-G %s targets/body without adopting the old full ACK', async (action) => {
    const storage = vi.spyOn(Storage.prototype, 'setItem');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const pending = deferred<Response>(); mutationReply = () => pending.promise;
    await mountSearch(); await click('Search complaints'); await selectBatch(complaintId);
    await openBatchApproval(action); await approve();
    const original = batches()[0][1]!;
    await act(async () => { container.querySelector<HTMLButtonElement>('button[title="Sign out"]')!.click(); });
    expect(confirm).toHaveBeenCalledOnce(); expect(container.querySelector('nav')).not.toBeNull();
    confirm.mockReturnValue(true);
    await act(async () => { container.querySelector<HTMLButtonElement>('button[title="Sign out"]')!.click(); });
    expect(original.signal?.aborted).toBe(true);
    expect(container.querySelector('nav, [aria-label="Captured batch targets"]')).toBeNull();
    generation = otherGeneration;
    await enter('input[type="email"]', 'synthetic@example.test'); await enter('input[type="password"]', 'fixture-only-password');
    await act(async () => { submit(container.querySelector('form')!); });
    const retained = container.querySelector('[aria-label="Retained complaint operation"]')!;
    expect(retained.textContent).toContain('previous session is retained and non-sendable');
    expect(retained.querySelector('pre, [aria-label="Captured atomic status batch"], [aria-label="Captured atomic delete batch"], [aria-label="Captured batch targets"]')).toBeNull();
    expect(container.querySelector('[aria-label="Complaint search"], [aria-label="Complaint statistics"]')).toBeNull();
    await act(async () => { pending.resolve(action === 'STATUS' ? batchAcknowledgement(original) : deleteBatchAcknowledgement(original)); });
    expect(container.textContent).not.toContain('Atomic status batch applied response verified');
    expect(container.textContent).not.toContain('Atomic delete batch response verified');
    expect(container.textContent).not.toContain('Retry original operation');
    expect(container.textContent).not.toContain('Review terminal status batch');
    expect(container.textContent).not.toContain('Review terminal delete batch');
    expect(batches()).toHaveLength(1); expect(verifications()).toHaveLength(1);
    for (const [key, value] of storage.mock.calls) { expect(key).toBe('kira-admin-session-generation'); expect([fixtureGeneration, otherGeneration]).toContain(value); }
    expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(1);
  });

  it.each([false, true])('allows a stale-target batch exit only with a historical rejection receipt (%s) and a current reviewed lifetime', async (consumed) => {
    mutationReply = () => problemResponse('PRECONDITION_FAILED', 412, consumed ? { 'X-Kira-Admin-Step-Up-Consumed': 'true' } : {});
    await mountSearch(); await click('Search complaints'); await selectBatch(complaintId);
    await click('Prepare atomic status batch'); await approve();
    const original = batches()[0][1]!;
    expect(container.textContent).toContain(consumed ? 'Terminal rejection verified.' : 'Outcome unknown or unavailable.');
    expect(container.textContent).not.toContain('Atomic status batch applied response verified');
    expect(container.textContent).not.toContain('Clear reviewed batch and return to selection');
    const warning = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(warning);
    expect(warning.defaultPrevented).toBe(!consumed);
    if (!consumed) {
      expect(container.textContent).not.toContain('Review terminal status batch');
      expect(batches()).toHaveLength(1); return;
    }
    await click('Review terminal status batch');
    const keys = vi.spyOn(crypto, 'randomUUID');
    await seedClientSession();
    await click('Clear reviewed batch and return to selection');
    expect(container.textContent).toContain('Your session changed. Review the terminal batch again before clearing it.');
    expect(container.querySelector('[aria-label="Retained complaint operation"] pre')?.textContent).toBe(original.body);
    expect(container.textContent).not.toContain('Clear reviewed batch and return to selection');
    await click('Review terminal status batch'); await click('Clear reviewed batch and return to selection');
    expect(container.querySelector('[aria-label="Retained complaint operation"], [aria-label="Complaint search results"]')).toBeNull();
    expect(container.querySelector('[aria-label="Complaint search"]')).not.toBeNull();
    expect(keys).not.toHaveBeenCalled(); expect(batches()).toHaveLength(1); expect(verifications()).toHaveLength(1);
    expect(searches()).toHaveLength(1); expect(detailReads()).toHaveLength(0);
  });

  it.each(['STATUS', 'DELETE'] as const)('cancels unsent %s preparation locally and requires a fresh page before another batch selection', async (action) => {
    await mountSearch(); await click('Search complaints'); await selectBatch(complaintId);
    await click(action === 'STATUS' ? 'Prepare atomic status batch' : 'Prepare permanent delete batch');
    const keys = vi.spyOn(crypto, 'randomUUID');
    expect(container.textContent).toContain('Prepared only. No mutation has been sent.');
    await click(action === 'STATUS' ? 'Cancel' : 'Cancel unsent delete batch');
    expect(container.querySelector('[role="dialog"], [aria-label="Retained complaint operation"], [aria-label="Complaint search results"]')).toBeNull();
    expect(container.querySelector('[aria-label="Complaint search"]')).not.toBeNull();
    expect(keys).not.toHaveBeenCalled(); expect(batches()).toHaveLength(0); expect(verifications()).toHaveLength(0);
    expect(searches()).toHaveLength(1);
    await click('Search complaints');
    expect(container.textContent).toContain('0 selected on this page only.');
    expect(container.querySelector('input[type="checkbox"]:checked')).toBeNull();
  });
});

describe('mounted Admin atomic permanent DELETE batch', () => {
  it('retains one complete REPORT/REPLY capture across navigation, requires explicit irreversible confirmation, then clears only a reviewed full ID-only200', async () => {
    searchReply = () => searchResponse(searchPage([
      searchContent({ id: batchSecondId, kind: 'REPLY', replyToId: complaintId, version: '9223372036854775807' }), searchNotice(), searchContent(),
    ], searchCursor));
    mutationReply = deleteBatchAcknowledgement;
    await loadDetail(); await click('Search complaints');
    const keys = vi.spyOn(crypto, 'randomUUID');
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    await selectBatch(batchSecondId); await selectBatch(complaintId);
    const batchForm = container.querySelector<HTMLFormElement>('form[aria-label="Atomic complaint batch"]')!;
    const preparation = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Prepare permanent delete batch')!;
    const alternate = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === `Open detail for ${batchSecondId}`)!;
    const next = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Next page')!;
    await act(async () => { preparation.click(); submit(batchForm); preparation.click(); alternate.click(); next.click(); });
    expect(keys).toHaveBeenCalledOnce();
    expect(batches()).toHaveLength(0); expect(verifications()).toHaveLength(0);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain('Prepared only. No mutation has been sent.');
    expect(container.textContent).not.toContain('Confirm original operation');
    const capturedBody = container.querySelector('[aria-label="Retained complaint operation"] pre')!.textContent!;
    expect(capturedBody).toBe(JSON.stringify({ action: 'DELETE', targets: [
      { id: complaintId, actionTag: `"complaint-${complaintId}-v9007199254740993"` },
      { id: batchSecondId, actionTag: `"complaint-${batchSecondId}-v9223372036854775807"` },
    ] }));
    expect([...container.querySelectorAll('[aria-label="Captured batch targets"] li bdi')].map((item) => item.textContent)).toEqual([complaintId, batchSecondId]);
    expect(container.querySelector('[aria-label="Captured atomic delete batch"]')?.textContent).toContain('Permanent DELETE (2 targets, all or none)');
    expect(container.textContent).toContain('No unselected child, installation or credentials are deleted. After authorization this is irreversible and cannot be canceled.');
    expect(container.querySelector('article, [aria-label="Complaint content editor"], [aria-label="Complaint moderation editor"], [aria-label="Complaint search"], [aria-label="Complaint statistics"]')).toBeNull();
    keys.mockClear();
    await navigate('Sources'); await navigate('Complaints');
    expect(container.querySelector('[aria-label="Retained complaint operation"] pre')?.textContent).toBe(capturedBody);
    expect(container.querySelector('[aria-label="Captured atomic delete batch"]')?.textContent).toContain(complaintScope);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await click('Confirm permanent deletion of all captured complaints');
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(container.querySelector('[role="dialog"] h3')?.textContent).toContain('permanent atomic deletion of all 2 captured complaints (irreversible after authorization)');
    expect(batches()).toHaveLength(0); expect(verifications()).toHaveLength(0);
    await approve();
    expect(batches()).toHaveLength(1); expect(verifications()).toHaveLength(1);
    const [path, init] = batches()[0];
    expect(path).toBe(`/api/backend/complaints/batch?dataScopeId=${complaintScope}`);
    expect(init?.method).toBe('POST'); expect(init?.body).toBe(capturedBody);
    const headers = new Headers(init?.headers);
    expect(headers.get('X-Kira-Session-Generation')).toBe(fixtureGeneration);
    expect(headers.get('X-Kira-CSRF')).toBe(fixtureCsrf);
    expect(headers.get('X-Kira-Step-Up-Proof-Id')).toBe(fixtureProofId);
    expect(headers.has('If-Match')).toBe(false);
    expect(JSON.parse(verifications()[0][1]!.body as string).scope).toBe('complaint-moderation-mutation');
    expect(container.textContent).toContain('Atomic delete batch response verified for every captured target. Deletion is permanent; review the batch before clearing it.');
    expect(container.textContent).not.toContain('Atomic status batch applied response verified');
    expect(container.textContent).not.toContain('Deletion confirmed by an empty 204 response');
    expect(container.textContent).not.toContain('Reload target to review');
    expect(container.textContent).not.toContain('Retry original operation');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    const done = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(done);
    expect(done.defaultPrevented).toBe(false);
    await click('Review terminal delete batch'); await navigate('Sources'); await navigate('Complaints');
    expect(container.textContent).not.toContain('Clear reviewed batch and return to selection');
    await click('Review terminal delete batch');
    await seedClientSession();
    await click('Clear reviewed batch and return to selection');
    expect(container.textContent).toContain('Your session changed. Review the terminal batch again before clearing it.');
    expect(container.querySelector('[aria-label="Retained complaint operation"] pre')?.textContent).toBe(capturedBody);
    await click('Review terminal delete batch');
    const clear = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Clear reviewed batch and return to selection')!;
    await act(async () => { clear.click(); clear.click(); });
    expect(container.querySelector('[aria-label="Retained complaint operation"], article, [aria-label="Complaint search results"], [role="alert"]')).toBeNull();
    expect(container.querySelector('[aria-label="Complaint search"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Complaint statistics"]')).not.toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[name="dataScopeId"]')?.value).toBe(complaintScope);
    expect(container.querySelector<HTMLInputElement>('input[name="complaintId"]')?.value).toBe('');
    expect(keys).not.toHaveBeenCalled();
    expect(batches()).toHaveLength(1); expect(patches()).toHaveLength(0); expect(deletes()).toHaveLength(0);
    expect(searches()).toHaveLength(1); expect(detailReads()).toHaveLength(1); expect(statsReads()).toHaveLength(0);
  });

  it('retains every target through partial, STATUS-shaped and consumed503 uncertainty and sends only explicit identical proofless retries', async () => {
    searchReply = () => searchResponse(searchPage([searchContent({ id: batchSecondId }), searchContent()]));
    mutationReply = (init) => new Response(`{"items":[{"id":"${complaintId}"}]}`, { headers: deleteBatchAcknowledgement(init).headers });
    await mountSearch(); await click('Search complaints'); await selectBatch(batchSecondId); await selectBatch(complaintId);
    await openBatchApproval('DELETE'); await approve();
    const original = batches()[0][1]!;
    const keys = vi.spyOn(crypto, 'randomUUID');
    const replies = [
      () => new Response(`{"items":[{"id":"${complaintId}","version":9007199254740994},{"id":"${batchSecondId}","version":9007199254740994}]}`, { headers: deleteBatchAcknowledgement(original).headers }),
      () => problemResponse('SERVICE_UNAVAILABLE', 503, { 'X-Kira-Admin-Step-Up-Consumed': 'true' }),
    ];
    for (const [index, reply] of replies.entries()) {
      expect(container.textContent).toContain('Outcome unknown or unavailable.');
      expect(container.textContent).not.toContain('Approve original operation');
      expect(container.textContent).not.toContain('Review terminal delete batch');
      expect(container.textContent).not.toContain('Atomic delete batch response verified');
      expect(container.querySelector('[aria-label="Retained complaint operation"] pre')?.textContent).toBe(original.body);
      expect([...container.querySelectorAll('[aria-label="Captured batch targets"] li bdi')].map((item) => item.textContent)).toEqual([complaintId, batchSecondId]);
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(batches()).toHaveLength(index + 1);
      mutationReply = reply;
      await click('Retry original operation without new proof');
    }
    expect(container.textContent).toContain('Outcome unknown or unavailable.');
    expect(container.textContent).not.toContain('Review terminal delete batch');
    const warning = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(warning);
    expect(warning.defaultPrevented).toBe(true);
    await navigate('Sources'); await navigate('Complaints');
    expect(container.querySelector('[aria-label="Retained complaint operation"] pre')?.textContent).toBe(original.body);
    expect(container.querySelector('[aria-label="Complaint search"], [aria-label="Complaint statistics"]')).toBeNull();
    mutationReply = deleteBatchAcknowledgement;
    await click('Retry original operation without new proof');
    expect(batches()).toHaveLength(4); expect(verifications()).toHaveLength(1);
    for (const [index, [path, init]] of batches().entries()) {
      expect(path).toBe(batches()[0][0]); expect(init?.method).toBe('POST'); expect(init?.body).toBe(original.body);
      for (const name of ['X-Kira-Idempotency-Key', 'X-Kira-Session-Generation', 'X-Kira-CSRF']) expect(new Headers(init?.headers).get(name)).toBe(new Headers(original.headers).get(name));
      expect(new Headers(init?.headers).get('X-Kira-Step-Up-Proof-Id')).toBe(index === 0 ? fixtureProofId : null);
      expect(new Headers(init?.headers).has('If-Match')).toBe(false);
    }
    expect(container.textContent).toContain('Atomic delete batch response verified');
    expect(container.textContent).toContain('Review terminal delete batch');
    expect(container.textContent).not.toContain('Review terminal status batch');
    expect(container.textContent).not.toContain('Review confirmed deletion');
    expect(keys).not.toHaveBeenCalled(); expect(searches()).toHaveLength(1); expect(detailReads()).toHaveLength(0);
    expect(patches()).toHaveLength(0); expect(deletes()).toHaveLength(0);
  });
});

describe('mounted Admin unfiltered scope statistics connection', () => {
  it('loads only on explicit action, independently of search filters/page, and displays exact counts and safe distinct version keys', async () => {
    const storage = vi.spyOn(Storage.prototype, 'setItem'), history = vi.spyOn(window.history, 'pushState');
    const snapshot = statsFixture();
    snapshot.appVersions.buckets = [
      { appVersion: null, count: '9007199254740988' },
      ...['', '<img src=x onerror=alert(1)>', 'null', 'unreported', 'العربية\u202e'].map((appVersion) => ({ appVersion, count: '1' })),
    ];
    statsReply = () => statsResponse(statsDocument(snapshot));
    searchReply = () => searchResponse(searchPage([searchContent()], searchCursor));
    await mountSearch();
    expect(statsReads()).toHaveLength(0);
    expect(container.querySelector('[aria-label="Complaint statistics result"]')).toBeNull();
    await enter('input[name="complaintSearchText"]', 'private search query');
    await choose('complaintSearchStatus', 'OPEN'); await choose('complaintSearchType', 'TECHNICAL');
    await choose('complaintSearchOwnership', 'INSTALLATION'); await enter('input[name="complaintSearchLimit"]', '1');
    await click('Search complaints');
    expect(container.textContent).toContain('Page 1: 1 results (not a total)');
    expect(statsReads()).toHaveLength(0);
    await click('Load scope statistics');
    expect(statsReads()).toHaveLength(1);
    const [path, init] = statsReads()[0];
    expect(path).toBe(`/api/backend/complaints/stats?dataScopeId=${complaintScope}`);
    expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
    expect(init?.body).toBeUndefined();
    const headers = new Headers(init?.headers);
    expect(headers.get('X-Kira-Session-Generation')).toBe(fixtureGeneration);
    expect(headers.get('X-Kira-Complaint-Contract')).toBe('1');
    for (const name of ['X-Kira-Step-Up-Proof-Id', 'X-Kira-Idempotency-Key', 'If-Match', 'Authorization']) expect(headers.has(name)).toBe(false);
    const result = container.querySelector<HTMLElement>('[aria-label="Complaint statistics result"]')!;
    expect(result.querySelector('h4')!.textContent).toBe(`Total visible rows: ${statsTotal}`);
    expect(document.activeElement).toBe(result.querySelector('h4'));
    expect([...result.querySelectorAll('[aria-label="Counts by status"] dt')].map((node) => node.textContent)).toEqual(snapshot.byStatus.map((row) => row.status));
    expect([...result.querySelectorAll('[aria-label="Counts by status"] dd')].map((node) => node.textContent)).toEqual(snapshot.byStatus.map((row) => row.count));
    expect([...result.querySelectorAll('[aria-label="Counts by type"] dt')].map((node) => node.textContent)).toEqual(snapshot.byType.map((row) => row.type ?? 'Not applicable (NOTICE)'));
    expect([...result.querySelectorAll('[aria-label="Counts by type"] dd')].map((node) => node.textContent)).toEqual(snapshot.byType.map((row) => row.count));
    expect([...result.querySelectorAll('[aria-label="Counts by ownership"] dt')].map((node) => node.textContent)).toEqual(['INSTALLATION', 'SYSTEM']);
    expect([...result.querySelectorAll('[aria-label="Counts by ownership"] dd')].map((node) => node.textContent)).toEqual([statsTotal, '0']);
    expect([...result.querySelectorAll('[aria-label="Counts by app version"] dt')].map((node) => node.textContent)).toEqual([
      'Unreported (null key)', 'String “” (empty)', 'String “<img src=x onerror=alert(1)>”', 'String “null”', 'String “unreported”',
      'String “العربية[U+202E]”', 'Other versions (rows, not groups)',
    ]);
    expect(result.querySelector('img, a, iframe, script')).toBeNull();
    const prose = [...result.querySelectorAll<HTMLElement>('bdi')].find((node) => node.textContent === 'العربية[U+202E]')!;
    expect(prose.dir).toBe('auto'); expect(prose.style.whiteSpace).toBe('pre-wrap');
    expect(prose.style.unicodeBidi).toBe('isolate'); expect(prose.style.overflowWrap).toBe('anywhere');
    // Display selection contains the visible control token; a real browser clipboard remains a manual check.
    const selection = window.getSelection()!, range = document.createRange();
    range.selectNodeContents(prose); selection.removeAllRanges(); selection.addRange(range);
    expect(selection.toString()).toBe('العربية[U+202E]'); selection.removeAllRanges();
    await choose('complaintSearchStatus', 'CLOSED');
    expect(container.querySelector('[aria-label="Complaint statistics result"]')!.textContent).toContain(statsTotal);
    expect(statsReads()).toHaveLength(1); // Search-filter edits neither refetch nor re-label the unfiltered snapshot.
    expect(container.textContent).toContain('not the current search page or filters');
    expect(detailReads()).toHaveLength(0); expect(patches()).toHaveLength(0); expect(verifications()).toHaveLength(0);
    expect(history).not.toHaveBeenCalled();
    for (const [key, value] of storage.mock.calls) { expect(key).toBe('kira-admin-session-generation'); expect(value).toBe(fixtureGeneration); }
    expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(1);
    for (const [destination] of fetchMock.mock.calls) expect(String(destination)).not.toMatch(/private|query|v1\.AA|unreported|onerror/);
  });

  it('clears the old snapshot on refresh and distinguishes unavailable or malformed from an explicitly loaded genuine empty scope', async () => {
    await mountSearch(); await click('Load scope statistics');
    expect(container.querySelector('[aria-label="Complaint statistics result"]')).not.toBeNull();
    const pending = deferred<Response>(); statsReply = () => pending.promise;
    await click('Load scope statistics');
    expect(container.querySelector('[aria-label="Complaint statistics result"]')).toBeNull();
    expect(container.textContent).toContain('Loading complaint statistics');
    await act(async () => { pending.resolve(statsResponse('private unavailable diagnostics', 503)); });
    expect(container.textContent).toContain('Statistics are unavailable');
    for (const response of [statsResponse('private disabled route', 404), statsResponse('{"total":0,"private":"not a valid snapshot"}')]) {
      statsReply = () => response; await click('Load scope statistics');
      expect(container.querySelector('[aria-label="Complaint statistics result"]')).toBeNull();
      expect(container.querySelector('[aria-label="Complaint statistics"] [role="alert"]')).not.toBeNull();
      expect(container.textContent).not.toContain('No currently visible complaints');
      expect(container.textContent).not.toContain('private');
    }
    statsReply = () => statsResponse(statsDocument(statsFixture('0')));
    await click('Load scope statistics');
    const result = container.querySelector('[aria-label="Complaint statistics result"]')!;
    expect(result.textContent).toContain('Total visible rows: 0');
    expect(result.textContent).toContain('No currently visible complaints in this scope.');
    expect([...result.querySelectorAll('dd')].map((node) => node.textContent)).toEqual(Array(17).fill('0'));
    expect(container.querySelector('[aria-label="Complaint statistics"] [role="alert"]')).toBeNull();
    expect(statsReads()).toHaveLength(5); expect(patches()).toHaveLength(0); expect(verifications()).toHaveLength(0);
  });

  it.each(['cancel', 'scope', 'navigation'] as const)('fences duplicate user loads and a late local401 after statistics %s invalidation', async (change) => {
    const old = deferred<Response>(); statsReply = () => old.promise;
    await mountSearch();
    const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find((node) => node.textContent === 'Load scope statistics')!;
    await act(async () => { button.click(); button.click(); });
    expect(statsReads()).toHaveLength(1);
    const signal = statsReads()[0][1]?.signal;
    if (change === 'cancel') await click('Cancel statistics');
    else if (change === 'scope') await enter('input[name="dataScopeId"]', '44444444-4444-4444-8444-444444444444');
    else { await navigate('Sources'); await navigate('Complaints'); await enter('input[name="dataScopeId"]', complaintScope); }
    expect(signal?.aborted).toBe(true);
    expect(container.querySelector('[aria-label="Complaint statistics result"]')).toBeNull();
    const replacement = statsFixture('11');
    if (change === 'scope') replacement.dataScopeId = '44444444-4444-4444-8444-444444444444';
    replacement.appVersions.buckets[0].appVersion = 'Replacement version';
    statsReply = () => statsResponse(statsDocument(replacement));
    await click('Load scope statistics');
    expect(statsReads()[1][0]).toBe(`/api/backend/complaints/stats?dataScopeId=${replacement.dataScopeId}`);
    await act(async () => { old.resolve(detailReadFailure('KiraSession realm="kira-admin-bff"')); });
    expect(container.querySelector('[aria-label="Complaint statistics result"]')?.textContent).toContain('Replacement version');
    expect(container.querySelector('[role="alert"]')).toBeNull(); expect(logouts()).toHaveLength(0);
    expect(captureAdminSession().generation).toBe(fixtureGeneration);
    expect(patches()).toHaveLength(0); expect(verifications()).toHaveLength(0);
  });

  it.each([200, 401])('never adopts old-G statistics response%s under a later login or alters its new result/session/approval', async (status) => {
    const storage = vi.spyOn(Storage.prototype, 'setItem');
    const old = deferred<Response>(); statsReply = () => old.promise;
    await mountSearch(); await click('Load scope statistics');
    const original = statsReads()[0][1]!;
    await act(async () => { container.querySelector<HTMLButtonElement>('button[title="Sign out"]')!.click(); });
    expect(original.signal?.aborted).toBe(true);
    generation = otherGeneration; proofId = otherProofId;
    await enter('input[type="email"]', 'synthetic@example.test'); await enter('input[type="password"]', 'fixture-only-password');
    await act(async () => { submit(container.querySelector('form')!); });
    await enter('input[name="dataScopeId"]', complaintScope);
    expect(container.querySelector('[aria-label="Complaint statistics result"]')).toBeNull();
    const current = statsFixture('7'); current.appVersions.buckets[0].appVersion = 'Current-G version';
    const previous = statsFixture(); previous.appVersions.buckets[0].appVersion = 'Old-G private version';
    statsReply = () => statsResponse(statsDocument(current)); await click('Load scope statistics');
    await act(async () => { old.resolve(status === 200 ? statsResponse(statsDocument(previous)) : detailReadFailure('KiraSession realm="kira-admin-bff"')); });
    expect(container.textContent).toContain('Current-G version'); expect(container.textContent).not.toContain('Old-G private version');
    expect(new Headers(statsReads()[1][1]?.headers).get('X-Kira-Session-Generation')).toBe(otherGeneration);
    expect(captureAdminSession().generation).toBe(otherGeneration); expect(logouts()).toHaveLength(1);
    await enter('input[name="complaintId"]', complaintId); await click('Load detail');
    await prepareStatus(); await approve();
    expect(verifications()).toHaveLength(1); expect(patches()).toHaveLength(1);
    expect(new Headers(patches()[0][1]?.headers).get('X-Kira-Session-Generation')).toBe(otherGeneration);
    expect(new Headers(patches()[0][1]?.headers).get('X-Kira-Step-Up-Proof-Id')).toBe(otherProofId);
    expect(container.textContent).toContain('Applied response verified.');
    for (const [key, value] of storage.mock.calls) { expect(key).toBe('kira-admin-session-generation'); expect([fixtureGeneration, otherGeneration]).toContain(value); }
    expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(1);
  });

  it('distinguishes current statistics401 denial from the exact local-expiry challenge without acquiring proof or mutation authority', async () => {
    await mountSearch();
    for (const challenge of [null, 'Bearer realm="kira-complaints"']) {
      statsReply = () => detailReadFailure(challenge); await click('Load scope statistics');
      expect(container.textContent).toContain('does not confirm local session expiry');
      expect(container.querySelector('nav')).not.toBeNull(); expect(logouts()).toHaveLength(0);
      expect(captureAdminSession().generation).toBe(fixtureGeneration);
    }
    statsReply = () => detailReadFailure('KiraSession realm="kira-admin-bff"'); await click('Load scope statistics');
    expect(container.querySelector('nav, [aria-label="Complaint statistics"]')).toBeNull();
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
    expect(logouts()).toHaveLength(1); expect(patches()).toHaveLength(0); expect(verifications()).toHaveLength(0);
    expect(container.textContent).not.toContain('private upstream read failure');
  });

  it.each([200, 401])('expires the same mounted G when pending statistics response%s arrives after its local expiry', async (status) => {
    const old = deferred<Response>(); statsReply = () => old.promise;
    await mountSearch(); await click('Load scope statistics');
    expect(statsReads()).toHaveLength(1);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_001);
    const expired = statsFixture(); expired.appVersions.buckets[0].appVersion = 'Expired-session private version';
    await act(async () => { old.resolve(status === 200 ? statsResponse(statsDocument(expired)) : detailReadFailure('KiraSession realm="kira-admin-bff"')); });
    expect(container.querySelector('nav, [aria-label="Complaint statistics"]')).toBeNull();
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Expired-session private version');
    expect(logouts()).toHaveLength(0); // Expired credentials cannot authorize a server logout.
    expect(patches()).toHaveLength(0); expect(verifications()).toHaveLength(0);
    expect(() => captureAdminSession()).toThrow();
  });

  it.each([200, 401])('removes/cancels statistics on retained operation capture and rejects late response%s without changing draft, G or original P', async (status) => {
    const old = deferred<Response>(); statsReply = () => old.promise;
    mutationReply = () => problemResponse('PRECONDITION_FAILED', 412, { 'X-Kira-Admin-Step-Up-Consumed': 'true' });
    await loadDetail();
    await enter('textarea[name="body"]', '  preserved stats-overlap draft  ');
    await click('Load scope statistics');
    const read = statsReads()[0][1]!;
    await act(async () => { submit(form('Complaint content editor')); });
    expect(read.signal?.aborted).toBe(true);
    expect(container.querySelector('[aria-label="Complaint statistics"]')).toBeNull();
    await approve();
    const original = patches()[0][1]!, retained = container.querySelector('[aria-label="Retained complaint operation"] pre')!.textContent;
    expect(new Headers(original.headers).get('X-Kira-Step-Up-Proof-Id')).toBe(fixtureProofId);
    const late = statsFixture(); late.appVersions.buckets[0].appVersion = 'Late private stats version';
    await act(async () => { old.resolve(status === 200 ? statsResponse(statsDocument(late)) : detailReadFailure('KiraSession realm="kira-admin-bff"')); });
    expect(container.querySelector('[aria-label="Complaint statistics"]')).toBeNull();
    expect(container.textContent).not.toContain('Late private stats version');
    expect(container.textContent).toContain('Terminal rejection verified.');
    expect(container.querySelector<HTMLTextAreaElement>('textarea[name="body"]')!.value).toBe('  preserved stats-overlap draft  ');
    expect(container.querySelector('[aria-label="Retained complaint operation"] pre')!.textContent).toBe(retained);
    expect(patches()).toHaveLength(1); expect(patches()[0][1]).toBe(original); expect(verifications()).toHaveLength(1);
    expect(captureAdminSession().generation).toBe(fixtureGeneration); expect(logouts()).toHaveLength(0);
  });
});

describe('mounted Admin single DELETE and confirmed-deletion exit', () => {
  it('captures one destructive intent, sends no body only after scoped approval, then reviews/clears without reading a deleted target or making a new key', async () => {
    mutationReply = () => deletedResponse();
    await loadDetail();
    await enter('textarea[name="body"]', 'Prior private edit must not become a DELETE body');
    const keys = vi.spyOn(crypto, 'randomUUID');
    await choose('operation', 'delete');
    await act(async () => {
      submit(form('Complaint moderation editor'));
      submit(form('Complaint content editor'));
      submit(form('Complaint moderation editor'));
    });
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(container.querySelector('[role="dialog"] h3')?.textContent).toContain(`permanent single deletion of complaint ${complaintId}`);
    expect(container.querySelector('[aria-label="Captured deletion target"]')?.textContent).toContain(complaintScope);
    expect(deletes()).toHaveLength(0);
    expect(patches()).toHaveLength(0);
    await approve();
    expect(deletes()).toHaveLength(1);
    expect(patches()).toHaveLength(0);
    expect(verifications()).toHaveLength(1);
    expect(JSON.parse(verifications()[0][1]!.body as string).scope).toBe('complaint-moderation-mutation');
    const [path, init] = deletes()[0];
    expect(path).toBe(`/api/backend/complaints/${complaintId}?dataScopeId=${complaintScope}`);
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get('If-Match')).toBe(`"complaint-${complaintId}-v9007199254740992"`);
    expect(new Headers(init?.headers).get('X-Kira-Session-Generation')).toBe(fixtureGeneration);
    expect(new Headers(init?.headers).get('X-Kira-Step-Up-Proof-Id')).toBe(fixtureProofId);
    expect(container.textContent).toContain('Deletion confirmed by an empty 204 response.');
    expect(container.querySelector('article, fieldset, [role="dialog"]')).toBeNull();
    expect(container.textContent).not.toContain('Prior private edit');
    expect(container.textContent).not.toContain('Reload target to review');
    expect(container.textContent).not.toContain('Retry original operation');
    const done = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(done);
    expect(done.defaultPrevented).toBe(false);
    await click('Review confirmed deletion');
    await navigate('Sources'); await navigate('Complaints');
    expect(container.textContent).toContain('Deletion confirmed by an empty 204 response.');
    expect(container.textContent).not.toContain('Clear confirmed deletion and return to selection');
    await click('Review confirmed deletion');
    const clear = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Clear confirmed deletion and return to selection')!;
    await act(async () => { clear.click(); clear.click(); });
    expect(container.querySelector('[aria-label="Retained complaint operation"], article, fieldset:not([aria-label="Complaint search filters"])')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[name="complaintId"]')?.value).toBe('');
    expect(container.querySelector<HTMLInputElement>('input[name="dataScopeId"]')?.value).toBe(complaintScope);
    expect(container.querySelector<HTMLInputElement>('input[name="complaintId"]')?.disabled).toBe(false);
    expect(container.querySelector('[aria-label="Complaint search"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Complaint statistics"]')).not.toBeNull();
    expect(keys).not.toHaveBeenCalled();
    expect(detailReads()).toHaveLength(1);
    expect(deletes()).toHaveLength(1);
    expect(verifications()).toHaveLength(1);
    expect(searches()).toHaveLength(0);
    expect(statsReads()).toHaveLength(0);
  });

  it('retains an authorized503 as unknown across navigation and explicitly retries only its original operation without new proof', async () => {
    mutationReply = () => problemResponse('SERVICE_UNAVAILABLE', 503, { 'X-Kira-Admin-Step-Up-Consumed': 'true' });
    await loadDetail(); await prepareDelete(); await approve();
    const original = deletes()[0];
    expect(container.textContent).toContain('Outcome unknown or unavailable.');
    expect(container.textContent).not.toContain('Review confirmed deletion');
    const warning = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(warning);
    expect(warning.defaultPrevented).toBe(true);
    version = '9007199254740995'; detailBody = 'Later backend content is not a new intent';
    await navigate('Sources'); await navigate('Complaints');
    expect(deletes()).toHaveLength(1);
    expect(container.querySelector('[aria-label="Complaint search"], [aria-label="Complaint statistics"]')).toBeNull();
    mutationReply = () => deletedResponse();
    await click('Retry original operation without new proof');
    const retry = deletes()[1];
    expect(retry[0]).toBe(original[0]);
    expect(retry[1]?.body).toBeUndefined();
    for (const name of ['If-Match', 'X-Kira-Idempotency-Key', 'X-Kira-Session-Generation']) expect(new Headers(retry[1]?.headers).get(name)).toBe(new Headers(original[1]?.headers).get(name));
    expect(new Headers(retry[1]?.headers).has('X-Kira-Step-Up-Proof-Id')).toBe(false);
    expect(verifications()).toHaveLength(1);
    expect(detailReads()).toHaveLength(1);
    expect(container.textContent).toContain('Deletion confirmed by an empty 204 response.');
  });

  it('keeps a timed-out DELETE and only reapproves the same key/tag after a real backend challenge', async () => {
    const reading = deferred<void>();
    const cancel = vi.fn();
    mutationReply = () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('{')); },
      pull() { reading.resolve(); return new Promise<void>(() => {}); }, cancel,
    }), { status: 503, headers: problemResponse('SERVICE_UNAVAILABLE', 503).headers });
    await loadDetail(); await prepareDelete(); await approve(); await reading.promise;
    await act(async () => { await vi.advanceTimersByTimeAsync(70_000); });
    expect(cancel).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('Outcome unknown or unavailable.');
    expect(container.textContent).not.toContain('Approve original operation');
    mutationReply = () => problemResponse('ADMIN_STEP_UP_REQUIRED', 401);
    await click('Retry original operation without new proof');
    expect(verifications()).toHaveLength(1);
    proofId = otherProofId; mutationReply = () => deletedResponse();
    await click('Approve original operation'); await approve();
    expect(deletes()).toHaveLength(3);
    expect(verifications()).toHaveLength(2);
    for (const [path, init] of deletes()) {
      expect(path).toBe(deletes()[0][0]); expect(init?.body).toBeUndefined();
      for (const name of ['If-Match', 'X-Kira-Idempotency-Key', 'X-Kira-Session-Generation']) expect(new Headers(init?.headers).get(name)).toBe(new Headers(deletes()[0][1]?.headers).get(name));
    }
    expect(new Headers(deletes()[1][1]?.headers).has('X-Kira-Step-Up-Proof-Id')).toBe(false);
    expect(new Headers(deletes()[2][1]?.headers).get('X-Kira-Step-Up-Proof-Id')).toBe(otherProofId);
    expect(container.textContent).toContain('Deletion confirmed by an empty 204 response.');
  });

  it('does not adopt an unmounted attempt\'s late204 or expose a confirmed-clear path from it', async () => {
    const reply = deferred<Response>(); mutationReply = () => reply.promise;
    await loadDetail(); await prepareDelete(); await approve();
    const original = deletes()[0][1]!;
    await navigate('Sources'); await navigate('Complaints');
    expect(original.signal?.aborted).toBe(true);
    await act(async () => { reply.resolve(deletedResponse()); });
    expect(container.textContent).toContain('Outcome unknown or unavailable.');
    expect(container.textContent).not.toContain('Review confirmed deletion');
    expect(container.textContent).not.toContain('Deletion confirmed by an empty 204 response.');
    expect(deletes()).toHaveLength(1);
    expect(detailReads()).toHaveLength(1);
  });

  it('warns before logout and keeps old-G deletion non-sendable after a new login even when the old attempt returns204', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const reply = deferred<Response>(); mutationReply = () => reply.promise;
    await loadDetail(); await prepareDelete(); await approve();
    await act(async () => { container.querySelector<HTMLButtonElement>('button[title="Sign out"]')!.click(); });
    expect(confirm).toHaveBeenCalledOnce();
    generation = otherGeneration;
    await enter('input[type="email"]', 'synthetic@example.test'); await enter('input[type="password"]', 'fixture-only-password');
    await act(async () => { submit(container.querySelector('form')!); });
    await act(async () => { reply.resolve(deletedResponse()); });
    expect(container.textContent).toContain('previous session is retained and non-sendable');
    expect(container.textContent).not.toContain('Retry original operation');
    expect(container.textContent).not.toContain('Review confirmed deletion');
    expect(container.querySelector('article, fieldset, [aria-label="Captured deletion target"]')).toBeNull();
    expect(deletes()).toHaveLength(1); expect(verifications()).toHaveLength(1);
  });

  it.each([false, true])('never equates a404 target rejection (historical receipt %s) with confirmed deletion', async (consumed) => {
    mutationReply = () => problemResponse('COMPLAINT_NOT_FOUND', 404, consumed ? { 'X-Kira-Admin-Step-Up-Consumed': 'true' } : {});
    await loadDetail(); await prepareDelete(); await approve();
    expect(container.textContent).toContain(consumed ? 'Terminal rejection verified.' : 'Outcome unknown or unavailable.');
    expect(container.textContent).not.toContain('Review confirmed deletion');
    expect(container.textContent).not.toContain('Clear confirmed deletion');
    expect(container.querySelector('[aria-label="Retained complaint operation"]')).not.toBeNull();
    expect(deletes()).toHaveLength(1); expect(detailReads()).toHaveLength(1);
  });

  it('requires the reviewed current session lifetime to remain valid before clearing a confirmed deletion', async () => {
    mutationReply = () => deletedResponse();
    await loadDetail(); await prepareDelete(); await approve(); await click('Review confirmed deletion');
    const keys = vi.spyOn(crypto, 'randomUUID');
    await seedClientSession(); // Even an equal-G replacement invalidates the review's local lifetime.
    await click('Clear confirmed deletion and return to selection');
    expect(container.querySelector('[aria-label="Retained complaint operation"]')).not.toBeNull();
    await click('Review confirmed deletion');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_001);
    await click('Clear confirmed deletion and return to selection');
    expect(container.querySelector('nav')).toBeNull();
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
    expect(keys).not.toHaveBeenCalled(); expect(deletes()).toHaveLength(1); expect(detailReads()).toHaveLength(1);
  });

  it('hides Complaints navigation and prevents rendering Complaints view when complaintsEnabled is false', async () => {
    await act(async () => { root.render(<StrictMode><AdminApp complaintsEnabled={false} /></StrictMode>); });
    const navLabels = [...container.querySelectorAll<HTMLButtonElement>('nav button strong')].map((el) => el.textContent);
    expect(navLabels).toContain('Overview');
    expect(navLabels).toContain('Sources');
    expect(navLabels).not.toContain('Complaints');
    expect(container.querySelector('input[name="dataScopeId"]')).toBeNull();
  });
});
