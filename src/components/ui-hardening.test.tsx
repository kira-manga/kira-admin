// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AdminCategory, AdminTutorial, CategoryRevision, TutorialMedia, TutorialRevision } from '@/lib/types';
import { seedClientSession } from '@/test/auth-fixture';
import { CategoriesView } from './categories-view';
import { StepUpDialog } from './step-up-dialog';
import { TutorialEditor } from './tutorial-editor';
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
});
