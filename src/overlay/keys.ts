import type { ActionName } from '@shared/types';

export interface KeyLike {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat: boolean;
}

/** Normalize a keyboard event to the strings used in settings, for example "x", "Shift+X", "ArrowUp", " ". */
export function normalizeKey(e: KeyLike): string | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const k = e.key;
  if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta') return null;
  if (k.length === 1 && /[a-z]/i.test(k)) return e.shiftKey ? `Shift+${k.toUpperCase()}` : k.toLowerCase();
  return e.shiftKey ? `Shift+${k}` : k;
}

export function actionForKey(e: KeyLike, keys: Record<ActionName, string>): ActionName | null {
  if (e.repeat) return null; // holding a key must never repeat a trade
  const n = normalizeKey(e);
  if (n === null) return null;
  const want = (s: string) => (s.length === 1 && /[a-z]/i.test(s) ? s.toLowerCase() : s.replace(/^Shift\+([a-z])$/i, (_m, c: string) => `Shift+${c.toUpperCase()}`));
  for (const [action, key] of Object.entries(keys) as Array<[ActionName, string]>) {
    if (want(key) === n) return action;
  }
  return null;
}

export function isTypingTarget(el: unknown): boolean {
  const e = el as { tagName?: string; isContentEditable?: boolean } | null;
  if (!e || !e.tagName) return false;
  const t = e.tagName.toUpperCase();
  return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || e.isContentEditable === true;
}
