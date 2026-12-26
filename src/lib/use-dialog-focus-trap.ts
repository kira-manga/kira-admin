'use client';

import { useEffect, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const activeTrapStack: HTMLElement[] = [];

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.tabIndex !== -1 && !element.hasAttribute('disabled') && element.getAttribute('aria-hidden') !== 'true',
  );
}

/** Captures previous focus, wraps Tab navigation inside the active dialog, and restores focus on close. */
export function useDialogFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const container = ref.current;
    if (!container) return;

    activeTrapStack.push(container);
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (!container.contains(document.activeElement)) {
      const items = focusableElements(container);
      if (items.length > 0) items[0].focus();
      else if (container.tabIndex >= 0 || container.hasAttribute('tabindex')) container.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const currentContainer = ref.current;
      if (!currentContainer || activeTrapStack[activeTrapStack.length - 1] !== currentContainer) return;
      const items = focusableElements(currentContainer);
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (event.shiftKey) {
        if (!activeElement || activeElement === first || !currentContainer.contains(activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (!activeElement || activeElement === last || !currentContainer.contains(activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const index = activeTrapStack.lastIndexOf(container);
      if (index !== -1) activeTrapStack.splice(index, 1);
      if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
        previousFocus.focus();
      }
    };
  }, [ref, active]);
}
