import type { ItemRow, ListRow } from './model.js';

/**
 * Notebooks (list type "note"): every entry is a note – the name is its title, `note` its text (Markdown).
 * Notes are never ticked off and never merged: two with the same title are two notes.
 *
 * In `attributes`:
 * - `pinned`: stays at the top,
 * - `conflictOf`: a copy the server made because the text was changed in two places at once
 *   (the id of the note it belongs to).
 */

/** The longest text of a note (and of the note on any other entry). */
export const NOTE_MAX = 500;
const TITLE_MAX = 120;

export function isPinned(item: Pick<ItemRow, 'attributes'>): boolean {
  return item.attributes.pinned === true;
}

export function withPinned(attributes: Record<string, unknown>, pinned: boolean): Record<string, unknown> {
  const { pinned: _p, ...next } = attributes;
  return pinned ? { ...next, pinned: true } : next;
}

/** The note this one is a conflict copy of. */
export function conflictOf(item: Pick<ItemRow, 'attributes'>): string | null {
  return typeof item.attributes.conflictOf === 'string' ? item.attributes.conflictOf : null;
}

/** When title, text or attachments last changed (ms), from their clocks; pinning does not count. */
export function noteChangedAt(item: Pick<ItemRow, 'hlc' | 'createdAt'>): number {
  let last = 0;
  for (const [field, ts] of Object.entries(item.hlc)) {
    if (field === 'name' || field === 'note' || field.startsWith('att:')) last = Math.max(last, Number(ts.slice(0, 13)) || 0);
  }
  return last || Date.parse(item.createdAt) || 0;
}

/** Pinned ones first, then the last changed. */
export function sortNotes(items: readonly ItemRow[]): ItemRow[] {
  return [...items].sort((a, b) => Number(isPinned(b)) - Number(isPinned(a)) || noteChangedAt(b) - noteChangedAt(a) || a.name.localeCompare(b.name, 'de'));
}

/** Shared or typed text as a note: the first line is the title, the rest the text. */
export function parseNote(text: string): { name: string; note: string | null } | null {
  const [first = '', ...rest] = text.trim().split(/\r?\n/);
  const title = first.replace(/^#{1,6}\s+/, '').trim();
  if (!title) return null;
  // A long first line is no title: it stays in the text as a whole.
  if (title.length > TITLE_MAX) return { name: `${title.slice(0, TITLE_MAX - 1).trimEnd()}…`, note: text.trim() };
  return { name: title, note: rest.join('\n').trim() || null };
}

/** The notebook new notes go to: the chosen one, else the first (in the given order). */
export function defaultNotebook<T extends Pick<ListRow, 'id' | 'listType' | 'isTemplate' | 'archivedAt'>>(
  lists: readonly T[],
  chosen: string | null | undefined,
): T | undefined {
  const notebooks = lists.filter((l) => l.listType === 'note' && !l.isTemplate && !l.archivedAt);
  return notebooks.find((l) => l.id === chosen) ?? notebooks[0];
}
