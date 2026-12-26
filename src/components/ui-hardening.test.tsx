// @vitest-environment jsdom

import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AdminCategory, AdminSession, AdminTutorial, AuditEntry, CategoryRevision, SourceCapabilities, SourceChangeset, SourceDraft, SourceHead, SourceRevision, TutorialMedia, TutorialRevision } from '@/lib/types';
import { useDialogFocusTrap } from '@/lib/use-dialog-focus-trap';
import { seedClientSession } from '@/test/auth-fixture';
import { AdminShell } from './admin-shell';
import { AuditView } from './audit-view';
import { CategoriesView } from './categories-view';
import { ChangesetsView } from './changesets-view';
import { MediaView } from './media-view';
import { SourcesView } from './sources-view';
import { StepUpDialog } from './step-up-dialog';
import { nextStepId, TutorialEditor } from './tutorial-editor';
import { TutorialsView } from './tutorials-view';
import { formatDate } from './ui';

vi.mock('./media-slot-editor', () => ({ MediaSlotEditor: () => null }));

const category: AdminCategory = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'getting-started',
  status: 'PUBLISHED',
  position: 0,
  publishedRevision: 1,
  createdAt: '2026-09-10T00:00:00Z',
  updatedAt: '2026-09-10T00:00:00Z',
};

const mediaItem: TutorialMedia = {
  id: '22222222-2222-4222-8222-222222222222',
  contentType: 'image/png',
  byteSize: 2048,
  width: 800,
  height: 600,
  sha256: 'a'.repeat(64),
  published: true,
  createdAt: '2026-09-10T00:00:00Z',
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function TrappedDialog({ label, firstLabel, lastLabel }: { label: string; firstLabel: string; lastLabel: string }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocusTrap(dialogRef, true);
  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={label}>
      <button type="button">{firstLabel}</button>
      <button type="button">{lastLabel}</button>
    </div>
  );
}

describe('formatDate guard', () => {
  it('returns an em dash instead of throwing on invalid date inputs', () => {
    expect(formatDate('')).toBe('—');
    expect(formatDate('not-a-date')).toBe('—');
    expect(formatDate('NaN')).toBe('—');
    expect(formatDate('2026-09-10T12:30:00Z')).not.toBe('—');
  });
});

describe('dialog keyboard and editor validation hardening', () => {
  it('closes StepUpDialog on Escape when idle', async () => {
    const onCancel = vi.fn();
    await act(async () => {
      root.render(<StepUpDialog action="test mutation" onCancel={onCancel} onApproved={vi.fn(async () => {})} />);
    });
    expect(container.querySelector('[role="dialog"]')?.getAttribute('aria-modal')).toBe('true');
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('enforces tutorial step id pattern, dialog semantics, Escape close, and rejects partial tips', async () => {
    const onClose = vi.fn();
    const onSave = vi.fn(async () => {});
    await act(async () => {
      root.render(
        <TutorialEditor
          slug="read-offline"
          categories={[category]}
          media={[mediaItem]}
          busy={false}
          onClose={onClose}
          onSave={onSave}
        />,
      );
    });

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');

    const stepIdInput = container.querySelector<HTMLInputElement>('input[pattern]');
    expect(stepIdInput?.getAttribute('pattern')).toBe('[a-z0-9]+(?:-[a-z0-9]+)*');
    expect(stepIdInput?.getAttribute('maxlength')).toBe('64');

    const englishTipLabel = [...container.querySelectorAll('label')].find((label) => label.textContent?.includes('English tip'));
    const englishTip = englishTipLabel?.querySelector<HTMLTextAreaElement>('textarea');
    expect(englishTip).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(englishTip!, 'Only English tip');
      englishTip!.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const form = container.querySelector<HTMLFormElement>('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('partial tip');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('renders API error alerts inside TutorialEditor when passed the error prop', async () => {
    await act(async () => {
      root.render(
        <TutorialEditor
          slug="read-offline"
          categories={[category]}
          media={[mediaItem]}
          busy={false}
          error="Validation failed. (title.en: Required)"
          onClose={vi.fn()}
          onSave={vi.fn(async () => {})}
        />,
      );
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Validation failed. (title.en: Required)');
  });

  it('surfaces modal errors, tightens slug patterns, and gates Publish vs Rollback strictly by revision order', async () => {
    await seedClientSession();
    const tutorial: AdminTutorial = {
      id: '33333333-3333-4333-8333-333333333333',
      slug: 'getting-started-guide',
      status: 'PUBLISHED',
      position: 0,
      featuredPosition: 0,
      publishedRevision: 2,
      createdAt: '2026-09-10T00:00:00Z',
      updatedAt: '2026-09-10T00:00:00Z',
    };
    const makeRevision = (revision: number): TutorialRevision => ({
      id: `rev-${revision}`,
      revision,
      categoryId: category.id,
      title: { en: `Version ${revision}`, ar: `نسخة ${revision}` },
      summary: { en: 'Summary', ar: 'ملخص' },
      introduction: { en: 'Intro', ar: 'مقدمة' },
      duration: { en: '3 min', ar: '٣ دقائق' },
      level: { en: 'Beginner', ar: 'مبتدئ' },
      cover: { defaultMediaId: mediaItem.id, alt: { en: 'Alt', ar: 'وصف' }, variants: { enLight: null, enDark: null, arLight: null, arDark: null } },
      steps: [{ id: 'step-1', title: { en: 'One', ar: 'واحد' }, body: { en: 'Body', ar: 'نص' }, tip: null, media: null }],
      createdBy: 'admin',
      createdAt: '2026-09-10T00:00:00Z',
    });
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target === '/api/backend/tutorials' && init?.method === 'POST') {
        return Response.json({ detail: 'Validation failed.', errors: [{ path: 'slug', message: 'Already exists.' }] }, { status: 409 });
      }
      if (target === '/api/backend/tutorials') return Response.json([tutorial]);
      if (target === '/api/backend/tutorial-categories') return Response.json([{ ...category, publishedRevision: 2 }]);
      if (target === '/api/backend/tutorial-media') return Response.json([mediaItem]);
      if (target === `/api/backend/tutorials/${tutorial.id}/revisions`) {
        return Response.json([makeRevision(1), makeRevision(2), makeRevision(3)]);
      }
      if (target === `/api/backend/tutorial-categories/${category.id}/revisions` && init?.method === 'POST') {
        return Response.json({ detail: 'Validation failed.', errors: [{ path: 'label.ar', message: 'Required' }] }, { status: 400 });
      }
      if (target === `/api/backend/tutorial-categories/${category.id}/revisions`) {
        const revisions: CategoryRevision[] = [1, 2, 3].map((rev) => ({
          id: `cat-rev-${rev}`,
          revision: rev,
          label: { en: `Label ${rev}`, ar: `تصنيف ${rev}` },
          iconCode: 'book',
          createdBy: 'admin',
          createdAt: '2026-09-10T00:00:00Z',
        }));
        return Response.json(revisions);
      }
      throw new Error(`Unexpected fetch: ${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => { root.render(<TutorialsView />); });
    await act(async () => {});
    const tutorialRows = [...container.querySelectorAll('.tutorial-revisions article')];
    expect(tutorialRows).toHaveLength(3);
    // Sorted descending: v3 (Publish only), v2 (Live), v1 (Rollback only)
    expect(tutorialRows[0].textContent).toContain('Publish');
    expect(tutorialRows[0].textContent).not.toContain('Rollback');
    expect(tutorialRows[1].textContent).toContain('Live');
    expect(tutorialRows[2].textContent).toContain('Rollback');
    expect(tutorialRows[2].textContent).not.toContain('Publish');

    const newTutorialBtn = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.includes('New tutorial'))!;
    await act(async () => { newTutorialBtn.click(); });
    const slugInput = container.querySelector<HTMLInputElement>('[role="dialog"] input[name="slug"]')!;
    expect(slugInput.getAttribute('pattern')).toBe('[a-z0-9]+(?:-[a-z0-9]+)*');
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      inputSetter.call(slugInput, 'duplicate-guide');
      slugInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      container.querySelector<HTMLFormElement>('[role="dialog"] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('slug: Already exists.');

    await act(async () => { root.render(<CategoriesView />); });
    await act(async () => {});
    const categoryRows = [...container.querySelectorAll('.revision-list article')];
    expect(categoryRows).toHaveLength(3);
    expect(categoryRows[0].textContent).toContain('Publish');
    expect(categoryRows[0].textContent).not.toContain('Rollback');
    expect(categoryRows[1].textContent).toContain('Live');
    expect(categoryRows[2].textContent).toContain('Rollback');
    expect(categoryRows[2].textContent).not.toContain('Publish');

    const newRevBtn = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.includes('New revision'))!;
    await act(async () => { newRevBtn.click(); });
    await act(async () => {
      container.querySelector<HTMLFormElement>('[role="dialog"] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('label.ar: Required');
  });

  it('generates unique step IDs, rejects duplicate step IDs, disables inputs when busy, and renders no inner <main> in TutorialEditor', async () => {
    expect(nextStepId([{ id: 'step-1' }, { id: 'step-3' }])).toBe('step-4');
    expect(nextStepId([{ id: 'step-1' }, { id: 'step-2' }])).toBe('step-3');

    const onSave = vi.fn(async () => {});
    const base: TutorialRevision = {
      id: 'rev-1',
      revision: 1,
      categoryId: category.id,
      title: { en: 'Title', ar: 'عنوان' },
      summary: { en: 'Summary', ar: 'ملخص' },
      introduction: { en: 'Intro', ar: 'مقدمة' },
      duration: { en: '3 min', ar: '٣ دقائق' },
      level: { en: 'Beginner', ar: 'مبتدئ' },
      cover: { defaultMediaId: mediaItem.id, alt: { en: 'Alt', ar: 'وصف' }, variants: { enLight: null, enDark: null, arLight: null, arDark: null } },
      steps: [
        { id: 'dup-step', title: { en: 'One', ar: 'واحد' }, body: { en: 'Body 1', ar: 'نص ١' }, tip: null, media: null },
        { id: 'dup-step', title: { en: 'Two', ar: 'اثنان' }, body: { en: 'Body 2', ar: 'نص ٢' }, tip: null, media: null },
      ],
      createdBy: 'admin',
      createdAt: '2026-09-10T00:00:00Z',
    };
    await act(async () => {
      root.render(
        <TutorialEditor
          slug="read-offline"
          base={base}
          categories={[category]}
          media={[mediaItem]}
          busy={false}
          onClose={vi.fn()}
          onSave={onSave}
        />,
      );
    });
    expect(container.querySelector('[role="dialog"] main')).toBeNull();
    const form = container.querySelector<HTMLFormElement>('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('duplicate step id');

    await act(async () => {
      root.render(
        <TutorialEditor
          slug="read-offline"
          base={base}
          categories={[category]}
          media={[mediaItem]}
          busy={true}
          onClose={vi.fn()}
          onSave={onSave}
        />,
      );
    });
    const inputs = [...container.querySelectorAll<HTMLInputElement>('input')];
    expect(inputs.length).toBeGreaterThan(0);
    expect(inputs.every((input) => input.disabled)).toBe(true);
  });

  it('refreshes tutorial revisions and surfaces draft vN when step 1 succeeds but publish step 2 fails', async () => {
    await seedClientSession();
    const tutorial: AdminTutorial = {
      id: '33333333-3333-4333-8333-333333333333',
      slug: 'publish-recovery-guide',
      status: 'DRAFT',
      position: 0,
      featuredPosition: null,
      publishedRevision: null,
      createdAt: '2026-09-10T00:00:00Z',
      updatedAt: '2026-09-10T00:00:00Z',
    };
    const rev1: TutorialRevision = {
      id: 'rev-1',
      revision: 1,
      categoryId: category.id,
      title: { en: 'Version 1', ar: 'نسخة ١' },
      summary: { en: 'Summary', ar: 'ملخص' },
      introduction: { en: 'Intro', ar: 'مقدمة' },
      duration: { en: '3 min', ar: '٣ دقائق' },
      level: { en: 'Beginner', ar: 'مبتدئ' },
      cover: { defaultMediaId: mediaItem.id, alt: { en: 'Alt', ar: 'وصف' }, variants: { enLight: null, enDark: null, arLight: null, arDark: null } },
      steps: [{ id: 'step-1', title: { en: 'One', ar: 'واحد' }, body: { en: 'Body', ar: 'نص' }, tip: null, media: null }],
      createdBy: 'admin',
      createdAt: '2026-09-10T00:00:00Z',
    };
    const storedRevisions: TutorialRevision[] = [rev1];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target === '/api/backend/tutorials') return Response.json([tutorial]);
      if (target === '/api/backend/tutorial-categories') return Response.json([category]);
      if (target === '/api/backend/tutorial-media') return Response.json([mediaItem]);
      if (target === `/api/backend/tutorials/${tutorial.id}/revisions` && init?.method === 'POST') {
        const created: TutorialRevision = { ...rev1, id: 'rev-2', revision: 2 };
        storedRevisions.push(created);
        return Response.json(created);
      }
      if (target === `/api/backend/tutorials/${tutorial.id}/revisions/2/publish` && init?.method === 'POST') {
        return Response.json({ detail: 'Temporary publish outage.' }, { status: 503 });
      }
      if (target === `/api/backend/tutorials/${tutorial.id}/revisions`) {
        return Response.json([...storedRevisions]);
      }
      throw new Error(`Unexpected fetch: ${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => { root.render(<TutorialsView />); });
    await act(async () => {});
    const openEditorBtn = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Create revision'))!;
    await act(async () => { openEditorBtn.click(); });
    const publishBtn = container.querySelector<HTMLButtonElement>('button[value="publish"]')!;
    const form = container.querySelector<HTMLFormElement>('[role="dialog"] form')!;
    const submitEvent = new Event('submit', { bubbles: true, cancelable: true });
    Object.defineProperty(submitEvent, 'submitter', { value: publishBtn });
    await act(async () => { form.dispatchEvent(submitEvent); });
    await act(async () => {});

    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('v2');
    expect(container.querySelectorAll('.tutorial-revisions article')).toHaveLength(2);
  });

  it('preserves malformed non-empty Operations JSON on ChangesetsView addOperation while allowing whitespace-only append', async () => {
    await seedClientSession();
    const cs: SourceChangeset = {
      id: '44444444-4444-4444-8444-444444444444',
      name: 'Release 1',
      description: null,
      operations: [],
      status: 'open',
      version: 1,
      appliedDocumentRevision: null,
      createdBy: 'admin',
      updatedBy: 'admin',
      createdAt: '2026-09-10T00:00:00Z',
      updatedAt: '2026-09-10T00:00:00Z',
      appliedAt: null,
    };
    const source: SourceHead = {
      api: 'Azora', displayName: 'Azora', language: 'ar', engine: 'generic', status: 'active',
      operationalMode: 'enabled', position: 0, baseUrl: 'https://azora.example', adult: false,
      currentPublishedRevisionNumber: 1, latestRevisionNumber: 1,
      createdAt: '2026-09-10T00:00:00Z', updatedAt: '2026-09-10T00:00:00Z', publishedAt: '2026-09-10T00:00:00Z',
    };
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const target = String(url);
      if (target === '/api/backend/source-changesets') return Response.json([cs]);
      if (target === '/api/backend/sources') return Response.json([source]);
      if (target === `/api/backend/source-changesets/${cs.id}`) return Response.json(cs, { headers: { ETag: '"cs-1"' } });
      throw new Error(`Unexpected fetch: ${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => { root.render(<ChangesetsView />); });
    await act(async () => {});
    const csBtn = container.querySelector<HTMLButtonElement>('.source-row')!;
    await act(async () => { csBtn.click(); });
    await act(async () => {});

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea.changeset-code')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(textarea, '{ malformed json');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const disableBtn = [...container.querySelectorAll<HTMLButtonElement>('.operation-toolbar button')].find((b) => b.textContent === 'disable')!;
    await act(async () => { disableBtn.click(); });
    expect(textarea.value).toBe('{ malformed json');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Operations JSON');

    await act(async () => {
      setter.call(textarea, '   ');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { disableBtn.click(); });
    expect(JSON.parse(textarea.value)).toEqual([{ type: 'disable', api: 'Azora' }]);
  });

  it('paginates AuditView with Previous/Next controls and rejects 0-byte uploads in MediaView', async () => {
    await seedClientSession();
    const makeEntry = (id: number): AuditEntry => ({
      id,
      actorUserId: 'admin',
      action: 'SOURCE_PUBLISHED',
      entityType: 'SOURCE',
      entityId: `Source-${id}`,
      detail: { rev: id },
      createdAt: '2026-09-10T00:00:00Z',
    });
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const target = String(url);
      if (target.startsWith('/api/backend/audit?page=0')) {
        return Response.json({ items: [makeEntry(1)], page: 0, size: 50, total: 75 });
      }
      if (target.startsWith('/api/backend/audit?page=1')) {
        return Response.json({ items: [makeEntry(2)], page: 1, size: 50, total: 75 });
      }
      if (target === '/api/backend/tutorial-media') return Response.json([]);
      throw new Error(`Unexpected fetch: ${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => { root.render(<AuditView />); });
    await act(async () => {});
    expect(container.textContent).toContain('of 75 events');
    const prevBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Previous')!;
    const nextBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Next')!;
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(false);
    await act(async () => { nextBtn.click(); });
    await act(async () => {});
    expect(container.textContent).toContain('Source-2');
    expect(container.textContent).toContain('Page 2 of 2');

    await act(async () => { root.render(<MediaView />); });
    await act(async () => {});
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const emptyPng = new File([], 'empty.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { value: [emptyPng], configurable: true });
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('empty');
  });

  it('disables edit buttons for non-authorable engines, keeps checked radio enabled, rejects non-object JSON roots, and closes mobile drawer on Escape', async () => {
    await seedClientSession();
    const bundled: SourceHead = {
      api: 'LegacyBridge', displayName: 'Legacy Bridge', language: 'en', engine: 'bundled', status: 'withheld',
      operationalMode: 'enabled', position: 0, baseUrl: 'https://legacy.example', adult: false,
      currentPublishedRevisionNumber: null, latestRevisionNumber: 1,
      createdAt: '2026-09-10T00:00:00Z', updatedAt: '2026-09-10T00:00:00Z', publishedAt: null,
    };
    const generic: SourceHead = {
      ...bundled, api: 'Azora', displayName: 'Azora', engine: 'generic', status: 'active', position: 1,
    };
    const caps: SourceCapabilities = {
      sourceSchemaVersion: 1, catalogSchemaVersion: 2, canonicalization: 'kcj-1', authorableEngines: ['generic'],
      serverLifecycleStates: [], transforms: [], dateStrategies: [], imageStrategies: [], paginationStrategies: [],
      endpointMethods: ['GET'], endpointFormats: ['HTML'], editorDraftMaxBytes: 100_000,
      optimisticLocking: 'etag', publicEnginePolicy: 'generic',
    };
    const rev: SourceRevision = {
      revisionNumber: 1, status: 'draft', checksum: 'a'.repeat(64), createdBy: 'admin',
      createdAt: '2026-09-10T00:00:00Z', publishedAt: null, valid: true,
    };
    const draft: SourceDraft = {
      id: 'draft-1', basedOnRevisionNumber: 1, content: '[]', version: 1,
      createdBy: 'admin', updatedBy: 'admin', createdAt: '2026-09-10T00:00:00Z', updatedAt: '2026-09-10T00:00:00Z',
    };
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target === '/api/backend/sources') return Response.json([bundled, generic]);
      if (target === '/api/backend/source-studio/capabilities') return Response.json(caps);
      if (target.includes('/revisions?')) return Response.json([rev]);
      if (target.endsWith('/editor-draft') && init?.method === 'POST') return Response.json(draft, { headers: { ETag: '"d-1"' } });
      throw new Error(`Unexpected fetch: ${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => { root.render(<SourcesView />); });
    await act(async () => {});
    const editTopBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Edit selected source'))!;
    expect(editTopBtn.disabled).toBe(true);
    const checkedRadio = container.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]')!;
    expect(checkedRadio.disabled).toBe(false);

    const genericRow = [...container.querySelectorAll<HTMLButtonElement>('.source-row')].find((b) => b.textContent?.includes('Azora'))!;
    await act(async () => { genericRow.click(); });
    await act(async () => {});
    expect(editTopBtn.disabled).toBe(false);
    await act(async () => { editTopBtn.click(); });
    await act(async () => {});
    expect(container.querySelector('[role="dialog"] main')).toBeNull();
    const displayNameInput = container.querySelector<HTMLInputElement>('[role="dialog"] aside input')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(displayNameInput, 'Changed');
      displayNameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('JSON object');

    const session: AdminSession = {
      id: 'admin-1', email: 'admin@example.test', role: 'ADMIN', createdAt: '2026-09-10T00:00:00Z',
      csrfToken: 'csrf', generation: '12345678-1234-4234-8234-123456789abc', expiresAt: '2099-01-01T00:00:00Z',
    };
    await act(async () => {
      root.render(<AdminShell session={session} view="overview" onView={vi.fn()} onLogout={vi.fn()}><p>Content</p></AdminShell>);
    });
    const openNav = container.querySelector<HTMLButtonElement>('button[aria-label="Open navigation"]')!;
    await act(async () => { openNav.click(); });
    expect(container.querySelector('.sidebar.sidebar-open')).not.toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(container.querySelector('.sidebar.sidebar-open')).toBeNull();
  });

  it('sets tabIndex=-1 on modal-scrim and traps Tab focus inside StepUpDialog', async () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'Trigger';
    document.body.append(trigger);
    trigger.focus();

    await act(async () => {
      root.render(<StepUpDialog action="focus check" onCancel={vi.fn()} onApproved={vi.fn(async () => {})} />);
    });
    const scrim = container.querySelector<HTMLButtonElement>('.modal-scrim')!;
    expect(scrim.tabIndex).toBe(-1);

    const passwordInput = container.querySelector<HTMLInputElement>('input[type="password"]')!;
    const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(document.activeElement).toBe(passwordInput);

    submitBtn.focus();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(passwordInput);

    await act(async () => { root.render(<div />); });
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it('scopes Tab focus trapping to only the topmost mounted dialog when sibling dialogs overlap', async () => {
    await act(async () => {
      root.render(
        <>
          <TrappedDialog label="Outer editor" firstLabel="Outer first" lastLabel="Outer last" />
          <TrappedDialog label="Inner step-up" firstLabel="Inner first" lastLabel="Inner last" />
        </>,
      );
    });

    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')];
    const outerFirst = buttons.find((button) => button.textContent === 'Outer first')!;
    const outerLast = buttons.find((button) => button.textContent === 'Outer last')!;
    const innerFirst = buttons.find((button) => button.textContent === 'Inner first')!;
    const innerLast = buttons.find((button) => button.textContent === 'Inner last')!;

    expect(document.activeElement).toBe(innerFirst);

    // Tab from Inner last wraps to Inner first without being hijacked by Outer editor's listener.
    innerLast.focus();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(innerFirst);

    // Shift+Tab from Inner first wraps to Inner last.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(innerLast);

    // Unmounting the inner dialog restores focus trapping to the outer dialog.
    await act(async () => {
      root.render(<TrappedDialog label="Outer editor" firstLabel="Outer first" lastLabel="Outer last" />);
    });
    outerLast.focus();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(outerFirst);
  });
});
