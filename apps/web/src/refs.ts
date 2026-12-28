import { itemRefs, type ItemRow, type ListRow, type RefAttachment } from '@shopping/shared';
import { useLiveQuery } from 'dexie-react-hooks';
import { useSyncExternalStore } from 'react';
import { db } from './db';
import { navigate } from './hooks';

/**
 * Links between entries and lists (attachments of type "ref"). A link is stored on one entry only; the
 * other one finds it by looking for entries that point to it ("verknüpft von") – so both show it and
 * nothing can get out of step.
 */

let requested: string | null = null;
const listeners = new Set<() => void>();

/** The entry that should open (its details over its list), set by following a link. */
export function useOpenRequest(): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => requested,
  );
}

export function setOpenRequest(itemId: string | null): void {
  requested = itemId;
  listeners.forEach((l) => l());
}

/** Follows a link: to the list, and for an entry its details open there. */
export function openRef(target: { listId: string; itemId?: string }): void {
  navigate({ page: 'list', listId: target.listId });
  setOpenRequest(target.itemId ?? null);
}

/** What a link points to, as far as this device knows it (undefined while loading). */
export interface RefTarget {
  list: ListRow | null;
  item: ItemRow | null;
}

export function useRefTarget(ref: Pick<RefAttachment, 'listId' | 'itemId'>): RefTarget | undefined {
  return useLiveQuery(async () => {
    const item = ref.itemId ? ((await db.items.get(ref.itemId)) ?? null) : null;
    // The entry knows its list best (the stored one is only a hint).
    const list = (await db.lists.get(item?.listId ?? ref.listId)) ?? null;
    return { list: list && !list.deleted ? list : null, item: item && !item.deleted ? item : null };
  }, [ref.listId, ref.itemId]);
}

/** Entries that link to this one: the entry and the link on it. */
export function useBacklinks(itemId: string): { from: ItemRow; ref: RefAttachment }[] {
  return (
    useLiveQuery(async () => {
      const all = await db.items.filter((i) => !i.deleted && Array.isArray(i.attributes.attachments) && i.id !== itemId).toArray();
      return all.flatMap((from) =>
        itemRefs(from)
          .filter((r) => r.itemId === itemId)
          .map((ref) => ({ from, ref })),
      );
    }, [itemId]) ?? []
  );
}

/** Lists and entries a link could point to, for the search when adding one. */
export async function refCandidates(query: string, self: ItemRow): Promise<{ list: ListRow; item?: ItemRow }[]> {
  const q = query.trim().toLowerCase();
  const lists = (await db.lists.toArray()).filter((l) => !l.deleted);
  const byId = new Map(lists.map((l) => [l.id, l]));
  const listHits = lists.filter((l) => !q || l.name.toLowerCase().includes(q)).map((list) => ({ list }));
  if (!q) return listHits.slice(0, 20);
  const items = await db.items.filter((i) => !i.deleted && i.id !== self.id && byId.has(i.listId) && i.name.toLowerCase().includes(q)).toArray();
  // Open entries first, then the done ones.
  items.sort((a, b) => Number(a.checked) - Number(b.checked) || a.name.localeCompare(b.name, 'de'));
  return [...listHits, ...items.map((item) => ({ list: byId.get(item.listId)!, item }))].slice(0, 30);
}

/** What the links of an entry add up to, per kind of list: "🛒 1/5" – or all done. */
export interface RefSummary {
  listType: ListRow['listType'];
  done: number;
  total: number;
}

const SUMMARY_ORDER: ListRow['listType'][] = ['shopping', 'packing', 'todo', 'memo', 'note'];

/**
 * The link summaries of many entries at once (a ToDo list's cards and rows). Per linked list: the linked
 * entries of it – or, when only the whole list is linked, all its entries. Lists of one kind add up
 * (all shopping lists together).
 */
export function useRefSummaries(items: ItemRow[]): Map<string, RefSummary[]> {
  const withRefs = items.filter((i) => !i.deleted && itemRefs(i).length);
  // Re-read when the links change; changes on the linked lists are picked up by the live query itself.
  const key = withRefs.map((i) => `${i.id}:${itemRefs(i).map((r) => `${r.listId}/${r.itemId ?? ''}`)}`).join('|');
  return (
    useLiveQuery(async () => {
      const out = new Map<string, RefSummary[]>();
      if (!withRefs.length) return out;
      const refs = withRefs.flatMap((i) => itemRefs(i));
      const targets = new Map(
        (await db.items.bulkGet([...new Set(refs.flatMap((r) => (r.itemId ? [r.itemId] : [])))]))
          .filter((i): i is ItemRow => !!i && !i.deleted)
          .map((i) => [i.id, i]),
      );
      const listIds = [...new Set(refs.map((r) => r.listId).concat([...targets.values()].map((t) => t.listId)))];
      const lists = new Map((await db.lists.bulkGet(listIds)).filter((l): l is ListRow => !!l && !l.deleted).map((l) => [l.id, l]));
      // Whole lists: all their entries.
      const wholeIds = [...new Set(refs.filter((r) => !r.itemId).map((r) => r.listId))].filter((id) => lists.has(id));
      const wholeItems = wholeIds.length ? (await db.items.where('listId').anyOf(wholeIds).toArray()).filter((i) => !i.deleted) : [];
      for (const item of withRefs) {
        const byList = new Map<string, ItemRow[]>();
        const whole = new Set<string>();
        for (const r of itemRefs(item)) {
          if (!r.itemId) {
            whole.add(r.listId);
            continue;
          }
          const t = targets.get(r.itemId);
          if (t && lists.has(t.listId)) byList.set(t.listId, [...(byList.get(t.listId) ?? []), t]);
        }
        for (const id of whole)
          if (!byList.has(id) && lists.has(id))
            byList.set(
              id,
              wholeItems.filter((i) => i.listId === id),
            );
        const sums = new Map<RefSummary['listType'], RefSummary>();
        for (const [listId, entries] of byList) {
          const type = lists.get(listId)!.listType;
          // Notes are never done – nothing to count.
          if (type === 'note') continue;
          const s = sums.get(type) ?? { listType: type, done: 0, total: 0 };
          s.total += entries.length;
          s.done += entries.filter((e) => e.checked).length;
          sums.set(type, s);
        }
        const list = [...sums.values()].filter((s) => s.total > 0).sort((a, b) => SUMMARY_ORDER.indexOf(a.listType) - SUMMARY_ORDER.indexOf(b.listType));
        if (list.length) out.set(item.id, list);
      }
      return out;
    }, [key]) ?? new Map()
  );
}
