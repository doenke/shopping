import type { ItemRow } from './model.js';

/**
 * Two free-text fields per item, kept in `attributes`, typed as "@…" and "#…":
 * - packing lists: person ("Anna") and Packstück ("Koffer");
 * - Merklisten: who the tip is from ("Anna") and where to find it ("Netflix").
 */
export interface PackingInfo {
  person: string | null;
  container: string | null;
}

function clean(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export function packingInfo(item: Pick<ItemRow, 'attributes'>): PackingInfo {
  return { person: clean(item.attributes.person), container: clean(item.attributes.container) };
}

/** Same person and Packstück (both may be empty). Case does not matter. */
export function samePacking(a: PackingInfo, b: PackingInfo): boolean {
  return (a.person ?? '').toLowerCase() === (b.person ?? '').toLowerCase() && (a.container ?? '').toLowerCase() === (b.container ?? '').toLowerCase();
}

/** Writes person/Packstück into attributes (null removes). */
export function withPacking(attributes: Record<string, unknown>, info: Partial<PackingInfo>): Record<string, unknown> {
  const next = { ...attributes };
  for (const key of ['person', 'container'] as const) {
    if (!(key in info)) continue;
    const v = clean(info[key]);
    if (v) next[key] = v;
    else delete next[key];
  }
  return next;
}

/**
 * Pulls "@Anna" (person) and "#Koffer" (Packstück) out of a typed line.
 * Underscores stand for spaces: "#Blaue_Tasche" → "Blaue Tasche".
 */
export function extractPackingTokens(text: string): {
  text: string;
  person: string | null;
  container: string | null;
  /** All "@…" people ("@Sönke @Ulli"), in order. */
  persons: string[];
  /** "@alle" / "@jeden": for everyone. */
  forEach: boolean;
} {
  let container: string | null = null;
  const persons: string[] = [];
  let forEach = false;
  const rest = text.replace(/(^|\s)([@#])([\p{L}\p{N}_-]+)/gu, (_, pre: string, sign: string, word: string) => {
    const value = word.replace(/_/g, ' ');
    const nice = value.charAt(0).toUpperCase() + value.slice(1);
    if (sign === '@') {
      if (EVERYONE.has(value.toLowerCase())) forEach = true;
      else if (!persons.some((p) => p.toLowerCase() === nice.toLowerCase())) persons.push(nice);
    } else container ??= nice;
    return pre;
  });
  return { text: rest.replace(/\s+/g, ' ').trim(), person: persons[0] ?? null, container, persons, forEach };
}

/** "@alle" means: for each person (see people.ts). */
const EVERYONE = new Set(['alle', 'jeden', 'jede', 'jeder']);

/** List types where one entry can be for several people, ticked off per person (not Merklisten: there "@" is "Tipp von"). */
export function hasPeople(listType: string): boolean {
  return listType === 'shopping' || listType === 'packing' || listType === 'todo';
}

/** What the two fields are called in a list type (null: not used). */
export function attributeLabels(listType: string): { person: string; container: string | null } | null {
  if (listType === 'shopping') return { person: 'Für wen', container: null };
  if (listType === 'packing') return { person: 'Für wen', container: 'Packstück' };
  if (listType === 'memo') return { person: 'Tipp von', container: 'Wo' };
  if (listType === 'todo') return { person: 'Wer', container: 'Bereich' };
  return null;
}

/** New lists of this type are private unless chosen otherwise (ToDo lists and notebooks are personal). */
export function defaultVisibility(listType: string): 'household' | 'private' {
  return listType === 'todo' || listType === 'note' ? 'private' : 'household';
}

/** The list's description ("Filme und Serien, die wir sehen wollen"), kept in its settings. */
export function listDescription(list: { settings: Record<string, unknown> }): string | null {
  const d = list.settings.description;
  return typeof d === 'string' && d.trim() ? d.trim() : null;
}

/** Kategorie of a ToDo list or notebook (Arbeit, Hobby, Urlaub …), null = none ("Allgemein"). */
export function listGroup(list: { settings: Record<string, unknown> }): string | null {
  const g = list.settings.group;
  return typeof g === 'string' && g.trim() ? g.trim() : null;
}

/** The templates a list was created from (or last synced with), first one first. */
export function listTemplateIds(list: { settings: Record<string, unknown> }): string[] {
  const ids = Array.isArray(list.settings.templateIds) ? list.settings.templateIds.filter((x): x is string => typeof x === 'string') : [];
  const first = typeof list.settings.templateId === 'string' ? list.settings.templateId : null;
  return first && !ids.includes(first) ? [first, ...ids] : ids;
}

/** Ask after adding something whether it belongs into the templates too (off: "Nicht mehr fragen"). */
export function asksForTemplates(list: { settings: Record<string, unknown> }): boolean {
  return list.settings.askTemplates !== false;
}

export const SUGGESTED_LIST_GROUPS = ['Allgemein', 'Arbeit', 'Haushalt', 'Hobby', 'Urlaub', 'Garten', 'Finanzen'];

/**
 * Groups lists by their Kategorie: "Allgemein" (and lists without one) first, then alphabetically;
 * inside a group the given order stays.
 */
export function groupLists<T extends { settings: Record<string, unknown> }>(lists: T[]): { group: string; lists: T[] }[] {
  const byGroup = new Map<string, T[]>();
  for (const l of lists) {
    const g = listGroup(l) ?? 'Allgemein';
    byGroup.set(g, [...(byGroup.get(g) ?? []), l]);
  }
  return [...byGroup.entries()]
    .sort(([a], [b]) => (a === 'Allgemein' ? -1 : b === 'Allgemein' ? 1 : a.localeCompare(b, 'de')))
    .map(([group, ls]) => ({ group, lists: ls }));
}
