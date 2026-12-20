import { useLayoutEffect, useRef } from 'react';
import type { SourceHighlight } from './Focus';

interface ReadingPosition {
  top: number;
  bottom?: boolean;
  anchor?: { id: string; gap: number; fraction: number };
}

export interface ThreadPosition {
  reading: ReadingPosition;
  highlight: SourceHighlight | null;
  editor: Pick<
    HTMLTextAreaElement,
    'id' | 'selectionStart' | 'selectionEnd' | 'selectionDirection'
  >;
}

function capture(scroll: HTMLElement, prior?: ReadingPosition): ReadingPosition {
  // A thread that fits entirely in chat may span several screens on its card.
  // Keep its previous anchor until there is actually room to scroll.
  if (!scroll.clientHeight || scroll.scrollHeight <= scroll.clientHeight)
    return prior ?? { top: 0 };
  const top = scroll.scrollTop;
  if (scroll.scrollHeight - scroll.clientHeight - top < 2) return { top, bottom: true };
  if (top <= 0) return { top: 0 };
  const bounds = scroll.getBoundingClientRect();
  const scale = bounds.height / scroll.offsetHeight;
  for (const block of scroll.querySelectorAll<HTMLElement>('.message-text[id]')) {
    const rect = block.getBoundingClientRect();
    if (!rect.height || rect.bottom <= bounds.top) continue;
    if (rect.top >= bounds.bottom) break;
    const offset = rect.top - bounds.top;
    // Text wraps differently in the two views. Keep the fraction read within
    // a long block, or the gap above a block that starts below the viewport top.
    return {
      top,
      anchor: {
        id: block.id,
        gap: Math.max(0, offset / scale),
        fraction: Math.max(0, -offset / rect.height),
      },
    };
  }
  return { top };
}

function restore(scroll: HTMLElement, { top, bottom, anchor }: ReadingPosition) {
  const block = anchor && document.getElementById(anchor.id);
  if (anchor && block && scroll.contains(block) && scroll.offsetHeight) {
    const bounds = scroll.getBoundingClientRect();
    const scale = bounds.height / scroll.offsetHeight;
    const rect = block.getBoundingClientRect();
    if (scale && rect.height) {
      scroll.scrollTop +=
        (rect.top - bounds.top + rect.height * anchor.fraction) / scale - anchor.gap;
      return;
    }
  }
  scroll.scrollTop = bottom ? scroll.scrollHeight : top;
}

export function useThreadPosition(
  id: string,
  positions: Map<string, ThreadPosition>,
  ready: boolean,
  busy: boolean,
  draft: string,
  highlight: SourceHighlight | null,
) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastHighlight = useRef<SourceHighlight | null>(null);
  const restored = useRef(false);
  const wasGenerating = useRef(false);
  useLayoutEffect(() => {
    const input = inputRef.current;
    const scroll = scrollRef.current;
    // React Flow mounts nodes hidden until their first measurement. Only the
    // active, measured editor may read or write this window's position.
    if (!ready || !input || !scroll) return;
    const saved = positions.get(id);
    if (saved) {
      restore(scroll, saved.reading);
      restored.current = true;
      lastHighlight.current = saved.highlight;
    }
    const form = input.form;
    const previous = saved && document.getElementById(saved.editor.id);
    let editor =
      previous instanceof HTMLTextAreaElement && previous.form === form ? previous : input;
    editor.focus({ preventScroll: true });
    if (saved && editor === previous) {
      const { selectionStart, selectionEnd, selectionDirection } = saved.editor;
      editor.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    }
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof HTMLTextAreaElement) editor = event.target;
    };
    form?.addEventListener('focusin', onFocus);
    return () => {
      form?.removeEventListener('focusin', onFocus);
      const { id: editorId, selectionStart, selectionEnd, selectionDirection } = editor;
      positions.set(id, {
        reading: capture(scroll, saved?.reading),
        highlight: lastHighlight.current,
        editor: { id: editorId, selectionStart, selectionEnd, selectionDirection },
      });
    };
  }, [id, positions, ready]);

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (
      busy &&
      scroll &&
      !restored.current &&
      (!wasGenerating.current || scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120)
    )
      scroll.scrollTop = scroll.scrollHeight;
    wasGenerating.current = busy;
    restored.current = false;
  }, [busy, draft, ready]);

  useLayoutEffect(() => {
    if (highlight === lastHighlight.current) return;
    lastHighlight.current = highlight;
    if (!highlight) return;
    const block = document.getElementById('block-' + highlight.blockId);
    const scroll = scrollRef.current;
    if (block && scroll && scroll.contains(block)) {
      const bounds = scroll.getBoundingClientRect();
      const scale = bounds.height / scroll.offsetHeight;
      const target = block.querySelector('mark') || block;
      if (scale > 0)
        scroll.scrollTop += (target.getBoundingClientRect().top - bounds.top) / scale - 8;
    }
  }, [highlight, ready]);
  return { scrollRef, inputRef };
}
