// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AdminCategory, TutorialMedia } from '@/lib/types';
import { StepUpDialog } from './step-up-dialog';
import { TutorialEditor } from './tutorial-editor';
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
});
