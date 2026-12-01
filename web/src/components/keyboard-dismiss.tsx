'use client';

import { useEffect, useState } from 'react';
import { Keyboard } from 'lucide-react';

function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest('[data-keyboard-dismiss]')) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
}

function dialogIsOpen(): boolean {
  return !!document.querySelector(
    '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
  );
}

/** Hides the on-screen keyboard. Shown only while a field is focused and the
 * viewport has shrunk (a phone keyboard). Taps outside a field also blur it. */
export function KeyboardDismiss() {
  const [bottom, setBottom] = useState<number | null>(null);

  useEffect(() => {
    const update = () => {
      const active = document.activeElement;
      const typing =
        active instanceof HTMLElement &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.isContentEditable);
      const vv = window.visualViewport;
      const covered = vv ? window.innerHeight - vv.height - vv.offsetTop : 0;
      if (!typing || covered < 80 || dialogIsOpen()) {
        setBottom(null);
        return;
      }
      setBottom(covered + 12);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (dialogIsOpen() || isTextField(event.target)) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.isContentEditable)
      ) {
        active.blur();
      }
    };

    update();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('focusin', update);
    window.addEventListener('focusout', update);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('focusin', update);
      window.removeEventListener('focusout', update);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, []);

  if (bottom == null) return null;

  return (
    <button
      type="button"
      data-keyboard-dismiss
      aria-label="Hide keyboard"
      title="Hide keyboard"
      onClick={() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      }}
      style={{ bottom }}
      className="fixed right-3 z-[80] flex h-11 w-11 items-center justify-center rounded-full bg-black/80 text-white shadow-lg"
    >
      <Keyboard className="h-5 w-5" />
    </button>
  );
}
