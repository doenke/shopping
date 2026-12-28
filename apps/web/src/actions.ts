import {
  comparePositions,
  itemAttachments,
  itemDone,
  itemRefs,
  itemStatus,
  listDefaultStatus,
  listStatuses,
  findStatus,
  samePacking,
  withStatus,
  URL_ATTACHMENT_ID,
  type AttachmentChanges,
  generateKeyBetween,
  categoriesFor,
  defaultVisibility,
  listTemplateIds,
  listAsText,
  nextCategoryColor,
  type CategoryPatch,
  type CustomCategoryType,
  packingInfo,
  planAdd,
  changesToApply,
  isForEach,
  linkLabel,
  itemPersons,
  listPersons,
  peopleKey,
  peopleOnItems,
  resolvePeople,
  type CatalogItem,
  type ItemPatch,
  type ItemRow,
  type ListRow,
  type ListType,
  type NewItem,
  type PlannedChange,
  type ParsedItem,
  type ResetEvery,
  type ListStatus,
  type SectionKey,
  NOTE_MAX,
} from '@shopping/shared';
import { db } from './db';
import { sync } from './sync/engine';

export type { NewItem };

/**
 * Adds parsed items to a list (see planAdd): open items get
 * the amount added, recently bought ones come back, the rest is new.
 */
export async function addItems(listId: string, parsed: NewItem[]): Promise<PlannedChange[]> {
  const existing = await db.items.where('listId').equals(listId).toArray();
  // "@alle" / "für jeden": everyone the list is made for (or who is on it already); templates keep "für jeden".
  const list = await db.lists.get(listId);
  const persons = list && listPersons(list).length ? listPersons(list) : peopleOnItems(existing);
  const resolved = parsed.map((p) => resolvePeople(p, { isTemplate: !!list?.isTemplate, persons }));
  const changes = planAdd(listId, existing, resolved, () => crypto.randomUUID(), { separate: list?.listType === 'note' });
  await sync.mutateItems(changesToApply(changes).map(({ id, patch }) => ({ id, patch })));
  // "*" / "*Hornbach": the place follows once it is known (position, search) – the entry is there already,
  // possibly an existing one it was merged into (under another name, or without any other change).
  for (const [input, p] of resolved.entries()) {
    if (!p.place || p.placeData) continue;
    const id = changes.find((c) => c.input === input)?.id;
    if (!id) continue;
    const { attachHere, attachSearched } = await import('./places');
    if (p.place.query) void attachSearched(id, p.place.query);
    else
      void attachHere(id).then((place) => {
        // Just "*": the entry is called after the place ("Bahnhofstraße 3") once that is known.
        if (p.nameFromPlace && place && place.name !== 'Standort') void updateItem(id, { name: place.name });
      });
  }
  return changes;
}

/** Files dropped onto a list (or shared to the app): one entry each, named after the file, with the file attached. */
export async function addFileEntries(listId: string, files: File[]): Promise<void> {
  const { attachFiles } = await import('./files');
  for (const file of files) {
    const name = file.name.replace(/\.[a-z0-9]{1,5}$/i, '').trim() || 'Datei';
    const [change] = await addItems(listId, [{ name, catalogItemId: null, categoryId: null, amounts: [], properties: [], note: null }]);
    if (change) await attachFiles(change.id, [file]);
  }
}

/** The page title for a link (best effort: offline or without a title the site's name stays). */
export async function linkTitle(url: string): Promise<string | null> {
  const res = await fetch(`/api/v1/links/title?url=${encodeURIComponent(url)}`).catch(() => null);
  if (!res?.ok) return null;
  const body = (await res.json().catch(() => null)) as { title?: string | null } | null;
  return body?.title?.trim() || null;
}

/**
 * Adds a link as an entry: with the typed/shared name, else named after the page's title.
 * "Dune: Part Two | Netflix" stays as it is – the name can be edited later.
 */
export async function addLink(listId: string, url: string, name?: string | null, extra: Partial<NewItem> = {}): Promise<void> {
  const title = name?.trim() || (await linkTitle(url)) || linkLabel(url);
  await addItems(listId, [{ name: title, catalogItemId: null, categoryId: null, amounts: [], properties: [], note: null, url, ...extra }]);
}

export function catalogToParsed(c: CatalogItem): ParsedItem {
  return { name: c.name, catalogItemId: c.id, categoryId: c.categoryId, amounts: [], properties: [], note: null };
}

export async function setChecked(item: ItemRow, checked: boolean): Promise<void> {
  await sync.mutateItem(item.id, { checked });
}

/** Multi-person items: tick off (or untick) single people, e.g. { Ulli: true }. */
export async function setPersonChecked(item: ItemRow, checks: Record<string, boolean>): Promise<void> {
  await sync.mutateItem(item.id, { personChecks: checks });
}

/** Who a list is for ("Für wen packen wir?"), used for "@alle" / "für jeden". */
export async function setListPersons(list: ListRow, persons: string[]): Promise<void> {
  const settings = { ...list.settings };
  if (persons.length) settings.persons = persons;
  else delete settings.persons;
  await sync.mutateList(list.id, { settings });
}

export async function updateItem(id: string, patch: ItemPatch): Promise<void> {
  await sync.mutateItem(id, patch);
}

export async function deleteItem(id: string): Promise<void> {
  await sync.mutateItem(id, { deleted: true });
}

export interface MovedItems {
  originals: ItemRow[];
  created: string[];
  /** Other entries that linked to moved ones: their links as they were. */
  relinked: { id: string; patch: ItemPatch }[];
}

/**
 * Entries into another list (dragged onto the sidebar, "Verschieben nach …"): created there with all
 * their fields, at the end, and removed here – the sync has no "change list". The status comes along if
 * the new list has one of the same name. Returns what is needed for "Rückgängig".
 */
export async function moveItems(ids: string[], targetId: string): Promise<MovedItems> {
  const items = (await db.items.bulkGet(ids)).filter((i): i is ItemRow => !!i && !i.deleted && i.listId !== targetId);
  if (!items.length) return { originals: [], created: [], relinked: [] };
  const there = (await db.items.where('listId').equals(targetId).toArray()).filter((i) => !i.deleted);
  const lists = new Map((await db.lists.bulkGet([targetId, ...items.map((i) => i.listId)])).flatMap((l) => (l ? [[l.id, l] as const] : [])));
  const target = lists.get(targetId);
  const targetStatuses = target ? listStatuses(target) : [];
  let last = there.reduce<string | null>((max, i) => (max === null || i.position > max ? i.position : max), null);
  const created: string[] = [];
  const changes: { id: string; patch: ItemPatch }[] = [];
  /** Old id → new id, to keep links to the moved entries. */
  const renamed = new Map<string, string>();
  /** Copies the server will merge into an entry that is there already: copy id → that entry. */
  const merged = new Map<string, ItemRow>();
  const order = [...items].sort((a, b) => comparePositions(a.position, b.position));
  for (const item of order) {
    const id = crypto.randomUUID();
    // Notes stay apart, also under the same name – and are never ticked off.
    const toNotes = target?.listType === 'note';
    const same = item.checked || toNotes ? undefined : there.find((i) => !i.checked && sameThing(i, item));
    if (same) merged.set(id, same);
    renamed.set(item.id, same?.id ?? id);
    last = generateKeyBetween(last, null);
    const done = itemDone(item);
    const { status: _s, davName: _d, icalUid: _u, attachments: _a, conflictOf: _c, ...attributes } = item.attributes;
    const from = lists.get(item.listId);
    const status = from && itemStatus(item, listStatuses(from), listDefaultStatus(from));
    const sameStatus = status && findStatus(targetStatuses, status.name);
    // Attachments travel apart from the attributes (each with its own clock).
    const attachments: AttachmentChanges = Object.fromEntries(
      itemAttachments(item)
        .filter((a) => a.id !== URL_ATTACHMENT_ID)
        .map((a) => [a.id, a]),
    );
    changes.push({
      id,
      patch: {
        listId: targetId,
        name: item.name,
        catalogItemId: item.catalogItemId,
        categoryId: item.categoryId,
        amounts: item.amounts,
        properties: item.properties,
        note: item.note,
        position: last,
        optional: item.optional,
        attributes: target && sameStatus ? withStatus(attributes, sameStatus.id, targetStatuses, listDefaultStatus(target)) : attributes,
        ...(Object.keys(attachments).length ? { attachments } : {}),
        ...(toNotes ? {} : item.checked ? { checked: true } : done.length ? { personChecks: Object.fromEntries(done.map((p) => [p, true])) } : {}),
      },
    });
    changes.push({ id: item.id, patch: { deleted: true } });
    created.push(id);
  }
  // Entries linking to a moved one now point to its copy.
  const linking = await db.items.filter((i) => !i.deleted && itemRefs(i).some((r) => !!r.itemId && renamed.has(r.itemId))).toArray();
  const relinked: MovedItems['relinked'] = [];
  for (const from of linking) {
    const fix: AttachmentChanges = {};
    for (const r of itemRefs(from)) if (r.itemId && renamed.has(r.itemId)) fix[r.id] = { ...r, itemId: renamed.get(r.itemId)!, listId: targetId };
    // The moved entry itself already carries its (fixed) links in its copy.
    const copy = created[order.findIndex((i) => i.id === from.id)];
    const own = changes.find((c) => c.id === copy);
    if (own) own.patch.attachments = { ...own.patch.attachments, ...fix };
    else {
      changes.push({ id: from.id, patch: { attachments: fix } });
      relinked.push({ id: from.id, patch: { attachments: Object.fromEntries(itemRefs(from).flatMap((r) => (fix[r.id] ? [[r.id, r]] : []))) } });
    }
  }
  // The server only adds up the amounts when it merges: note and attachments go to the entry that stays.
  for (const [copy, stays] of merged) {
    const { note, attachments } = changes.find((c) => c.id === copy)!.patch;
    const patch: ItemPatch = {
      ...(note && note !== stays.note ? { note: (stays.note ? `${stays.note}, ${note}` : note).slice(0, NOTE_MAX) } : {}),
      ...(attachments ? { attachments } : {}),
    };
    if (Object.keys(patch).length) changes.push({ id: stays.id, patch });
  }
  await sync.mutateItems(changes);
  return { originals: items, created, relinked };
}

/** What the server takes for the same entry (see findDuplicate there). */
function sameThing(a: ItemRow, b: ItemRow): boolean {
  const props = (i: ItemRow) => JSON.stringify(i.properties.map((p) => p.toLowerCase()).sort());
  const same = b.catalogItemId ? a.catalogItemId === b.catalogItemId : !a.catalogItemId && a.name.toLowerCase() === b.name.toLowerCase();
  return same && props(a) === props(b) && samePacking(packingInfo(a), packingInfo(b));
}

/**
 * "In andere Liste verschieben …": everything on the list goes to the other one (done entries too), and
 * every link to the list or to one of its entries now points there. Without `keep` the list is deleted
 * (only its owner may do that). Returns how many entries moved.
 */
export async function moveList(list: ListRow, target: ListRow, keep: boolean): Promise<number> {
  const ids = (await db.items.where('listId').equals(list.id).toArray()).filter((i) => !i.deleted).map((i) => i.id);
  const moved = await moveItems(ids, target.id);
  // Links to the whole list. An entry never links twice to a list, and not to the one it is on.
  const linking = await db.items.filter((i) => !i.deleted && itemRefs(i).some((r) => r.listId === list.id && !r.itemId)).toArray();
  await sync.mutateItems(
    linking.map((i) => {
      let there = i.listId === target.id || itemRefs(i).some((r) => r.listId === target.id && !r.itemId);
      const attachments: AttachmentChanges = {};
      for (const r of itemRefs(i)) {
        if (r.listId !== list.id || r.itemId) continue;
        attachments[r.id] = there ? null : { ...r, listId: target.id };
        there = true;
      }
      return { id: i.id, patch: { attachments } };
    }),
  );
  // Lists are deleted from the archive only, so it goes there in the same step.
  if (!keep) await sync.mutateList(list.id, { archivedAt: list.archivedAt ?? new Date().toISOString(), deleted: true });
  if (target.listType === 'shopping') void moveMealieInbox(list.id, target.id);
  return moved.originals.length;
}

/** Mealie puts its entries on this list: then on the other one from now on. */
async function moveMealieInbox(fromId: string, toId: string): Promise<void> {
  try {
    const res = await fetch('/api/v1/integrations/mealie');
    if (!res.ok) return;
    const { url, inbox } = (await res.json()) as { url: string | null; inbox: { enabled: boolean; targetListId: string | null } };
    if (!url || inbox.targetListId !== fromId) return;
    await fetch('/api/v1/integrations/mealie', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url, inbox: { enabled: inbox.enabled, targetListId: toId } }),
    });
  } catch {
    // Offline: the target can be changed in the settings.
  }
}

/** "Rückgängig" after moving: the originals come back, the copies go. */
export async function undoMove(moved: MovedItems): Promise<void> {
  await Promise.all(moved.originals.map(restoreItem));
  await sync.mutateItems([...moved.created.map((id) => ({ id, patch: { deleted: true } })), ...moved.relinked]);
}

/** "Rückgängig" after deleting: the item comes back with all its fields (the local copy may be gone already). */
export async function restoreItem(item: ItemRow): Promise<void> {
  await sync.mutateItem(item.id, {
    listId: item.listId,
    name: item.name,
    catalogItemId: item.catalogItemId,
    categoryId: item.categoryId,
    amounts: item.amounts,
    properties: item.properties,
    note: item.note,
    position: item.position,
    optional: item.optional,
    attributes: item.attributes,
    checked: item.checked,
    deleted: false,
  });
}

export async function createList(
  name: string,
  isTemplate = false,
  listType: ListType = 'shopping',
  description?: string | null,
  visibility: 'household' | 'private' = defaultVisibility(listType),
  /** The templates it came from – the first one is preselected later in "Mit Vorlage abgleichen". */
  templateIds: string[] = [],
  /** ToDo lists: Kategorie (Arbeit, Hobby …). */
  group?: string,
  /** Recurring checklist: open again every day/week/month. */
  reset?: ResetEvery | null,
  /** Who the list is for ("für jeden" in templates becomes these people). */
  persons: string[] = [],
): Promise<string> {
  const id = crypto.randomUUID();
  const settings: Record<string, unknown> = {};
  if (description?.trim()) settings.description = description.trim();
  if (templateIds.length) {
    settings.templateId = templateIds[0];
    settings.templateIds = templateIds;
  }
  if (group?.trim()) settings.group = group.trim();
  if (reset) settings.reset = reset;
  if (persons.length) settings.persons = persons;
  await sync.mutateList(id, { name, listType, isTemplate, visibility, ...(Object.keys(settings).length ? { settings } : {}) });
  return id;
}

/** Kategorie of a ToDo list; empty = none. */
export async function setListGroup(list: ListRow, group: string): Promise<void> {
  const settings = { ...list.settings };
  if (group.trim()) settings.group = group.trim();
  else delete settings.group;
  await sync.mutateList(list.id, { settings });
}

/** What the list is about (Merklisten: also guides the icons). */
export async function describeList(list: ListRow, description: string): Promise<void> {
  const settings = { ...list.settings };
  if (description.trim()) settings.description = description.trim();
  else delete settings.description;
  await sync.mutateList(list.id, { settings });
}

/** Shared with the whole household, or only for me. */
export async function setVisibility(id: string, visibility: 'household' | 'private'): Promise<void> {
  await sync.mutateList(id, { visibility });
}

/** Lists (any type) go to the archive instead of being deleted; deleting for good only from there. */
export async function archiveList(id: string, archived: boolean): Promise<void> {
  await sync.mutateList(id, { archivedAt: archived ? new Date().toISOString() : null });
}

/** A list or template item as new item (keeps person and Packstück). */
/** "Nicht mehr fragen": no question about the templates after adding something to this list. */
export async function stopAskingForTemplates(list: ListRow): Promise<void> {
  await sync.mutateList(list.id, { settings: { ...list.settings, askTemplates: false } });
}

/**
 * Templates of the list that do not have these things yet (same catalog item or name, and for packing
 * lists the same person and container) – the candidates for "auch in die Vorlage?".
 */
export async function templatesMissing(list: ListRow, items: NewItem[]): Promise<{ template: ListRow; items: NewItem[] }[]> {
  const ids = listTemplateIds(list);
  if (!ids.length || !items.length) return [];
  const templates = (await db.lists.bulkGet(ids)).filter((t): t is ListRow => !!t && !t.deleted && t.isTemplate);
  const out: { template: ListRow; items: NewItem[] }[] = [];
  for (const template of templates) {
    const have = (await db.items.where('listId').equals(template.id).toArray()).filter((i) => !i.deleted);
    const missing = items.filter(
      (n) =>
        !have.some((h) => {
          const same = n.catalogItemId ? h.catalogItemId === n.catalogItemId : h.name.trim().toLowerCase() === n.name.trim().toLowerCase();
          const container = (packingInfo(h).container ?? '').toLowerCase() === (n.container ?? '').toLowerCase();
          const many = n.forEach || (n.persons?.length ?? 0) >= 2;
          return same && container && peopleKey(h) === (many ? '*' : (n.person ?? '').toLowerCase());
        }),
    );
    if (missing.length) out.push({ template, items: missing });
  }
  return out;
}

export function itemToNew(i: ItemRow): NewItem {
  return {
    name: i.name,
    catalogItemId: i.catalogItemId,
    categoryId: i.categoryId,
    amounts: i.amounts,
    properties: i.properties,
    note: i.note,
    ...packingInfo(i),
    ...(itemPersons(i).length ? { persons: itemPersons(i) } : {}),
    ...(isForEach(i) ? { forEach: true } : {}),
  };
}

/** "Als Vorlage speichern": copies the open items of a list into a new template. */
export async function saveAsTemplate(list: ListRow, name: string): Promise<string> {
  const id = await createList(name, true, list.listType);
  // A packing list is all packed in the end – everything goes into the template.
  const items = (await db.items.where('listId').equals(list.id).toArray()).filter((i) => !i.deleted && (list.listType === 'packing' || !i.checked));
  await addItems(id, items.map(itemToNew));
  return id;
}

/** Name, description and (ToDo lists) Kategorie in one change – one settings patch, nothing overwrites the other. */
export async function editList(
  list: ListRow,
  edit: {
    name: string;
    description: string;
    group?: string;
    reset?: ResetEvery | null;
    askTemplates?: boolean;
    statuses?: ListStatus[];
    /** Kanban: "Erledigt" as a column. */
    kanbanDone?: boolean;
    defaultStatus?: string | null;
  },
): Promise<void> {
  const settings = { ...list.settings };
  if (edit.description.trim()) settings.description = edit.description.trim();
  else delete settings.description;
  if (edit.group !== undefined) {
    if (edit.group.trim()) settings.group = edit.group.trim();
    else delete settings.group;
  }
  if (edit.askTemplates !== undefined) {
    if (edit.askTemplates) delete settings.askTemplates;
    else settings.askTemplates = false;
  }
  if (edit.kanbanDone !== undefined) {
    if (edit.kanbanDone) settings.kanbanDone = true;
    else delete settings.kanbanDone;
  }
  if (edit.statuses !== undefined) {
    const statuses = edit.statuses.map((st) => ({ id: st.id, name: st.name.trim() })).filter((st) => st.name);
    if (statuses.length) settings.statuses = statuses;
    else delete settings.statuses;
    // The default: what new entries get. Entries that had the old default keep it.
    const before = listDefaultStatus(list);
    const def = statuses.find((st) => st.id === edit.defaultStatus) ?? statuses[0] ?? null;
    if (def && def.id !== statuses[0]?.id) settings.defaultStatus = def.id;
    else delete settings.defaultStatus;
    if (before && def && before.id !== def.id && statuses.some((st) => st.id === before.id)) await pinStatus(list, before.id);
  }
  if (edit.reset !== undefined) {
    if (edit.reset) settings.reset = edit.reset;
    else delete settings.reset;
  }
  const patch: { name?: string; settings?: Record<string, unknown> } = {};
  if (edit.name.trim() && edit.name.trim() !== list.name) patch.name = edit.name.trim();
  if (JSON.stringify(settings) !== JSON.stringify(list.settings)) patch.settings = settings;
  if (patch.name || patch.settings) await sync.mutateList(list.id, patch);
}

/** Open entries without a status of their own get this one written onto them (before the default changes). */
async function pinStatus(list: ListRow, statusId: string): Promise<void> {
  const known = new Set(listStatuses(list).map((st) => st.id));
  const items = (await db.items.where('listId').equals(list.id).toArray()).filter(
    (i) => !i.deleted && !i.checked && !(typeof i.attributes.status === 'string' && known.has(i.attributes.status)),
  );
  await sync.mutateItems(items.map((i) => ({ id: i.id, patch: { attributes: { ...i.attributes, status: statusId } } })));
}

/** A new icon for the list, drawn from its name and description. */
export async function newListIcon(listId: string): Promise<boolean> {
  const res = await fetch('/api/v1/icons/generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ targetType: 'list', targetId: listId }),
  }).catch(() => null);
  return !!res?.ok;
}

export async function renameList(id: string, name: string): Promise<void> {
  await sync.mutateList(id, { name });
}

export async function deleteList(id: string): Promise<void> {
  await sync.mutateList(id, { deleted: true });
}

export async function setMainList(id: string): Promise<void> {
  await sync.mutateMe({ defaultListId: id });
}

/** The notebook notes go to when none is named. */
export async function setDefaultNotebook(id: string): Promise<void> {
  await sync.mutateMe({ defaultNotebookId: id });
}

/** Own order of one list type's categories; the other types' order is kept. */
export async function setCategoryOrder(listType: ListType, ids: string[], current: readonly string[] = []): Promise<void> {
  const own = new Set(categoriesFor(listType, await db.categories.toArray()).map((c) => c.id));
  await sync.mutateMe({ categoryOrder: [...ids, ...current.filter((id) => !own.has(id))] });
}

/** A category of one's own (shared with the household); returns its id. */
export async function createCategory(listType: CustomCategoryType, name: string): Promise<string> {
  const id = crypto.randomUUID();
  await sync.mutateCategory(id, { listType, name: name.trim(), color: nextCategoryColor(listType, await db.categories.toArray()) });
  return id;
}

/** Rename, recolour or delete an own category (its items then show under "Sonstiges"). */
export async function editCategory(id: string, patch: Omit<CategoryPatch, 'listType'>): Promise<void> {
  await sync.mutateCategory(id, patch);
}

/** Own order of the sidebar sections (shopping, packing, memo, todo, note, templates). */
export async function setSectionOrder(keys: SectionKey[]): Promise<void> {
  await sync.mutateMe({ sectionOrder: keys });
}

/** Own order of the lists in the sidebar. */
export async function setListOrder(ids: string[]): Promise<void> {
  await sync.mutateMe({ listOrder: ids });
}

/** "Alle als erledigt markieren": checks every open item of a list; returns how many. */
/** Recurring checklists: everything open again (also done by the server at the start of each period). */
export async function resetList(listId: string): Promise<number> {
  const checked = (await db.items.where('listId').equals(listId).toArray()).filter((i) => i.checked && !i.deleted);
  // Open again in the list's default status (like the automatic reset).
  await sync.mutateItems(
    checked.map((i) => {
      if (i.attributes.status === undefined) return { id: i.id, patch: { checked: false } };
      const { status: _s, ...attributes } = i.attributes;
      return { id: i.id, patch: { checked: false, attributes } };
    }),
  );
  return checked.length;
}

export async function checkAll(listId: string): Promise<number> {
  const open = (await db.items.where('listId').equals(listId).toArray()).filter((i) => !i.checked && !i.deleted);
  await sync.mutateItems(open.map((i) => ({ id: i.id, patch: { checked: true } })));
  return open.length;
}

/** Removes bought items from "Zuletzt verwendet". */
export async function clearChecked(listId: string): Promise<void> {
  const checked = (await db.items.where('listId').equals(listId).toArray()).filter((i) => i.checked && !i.deleted);
  await sync.mutateItems(checked.map((i) => ({ id: i.id, patch: { deleted: true } })));
}

/** Shares the list link via the phone's share sheet (or copies it on a laptop). */
export async function shareList(list: ListRow, renew = false): Promise<void> {
  const res = await fetch(renew ? `/api/v1/lists/${list.id}/share-link/renew` : `/api/v1/lists/${list.id}/share-link`, {
    method: renew ? 'POST' : 'GET',
  }).catch(() => null);
  if (!res?.ok) {
    alert('Zum Teilen wird eine Verbindung zum Server gebraucht.');
    return;
  }
  const { url } = (await res.json()) as { url: string };
  const text = `${list.listType === 'packing' ? 'Unsere Packliste' : list.listType === 'memo' ? 'Unsere Merkliste' : list.listType === 'todo' ? 'Unsere ToDo-Liste' : list.listType === 'note' ? 'Unser Notizbuch' : 'Unsere Einkaufsliste'} „${list.name}“`;
  if (navigator.share) {
    await navigator.share({ title: list.name, text, url }).catch(() => undefined);
  } else {
    await navigator.clipboard?.writeText(url).catch(() => undefined);
    prompt('Link kopiert – zum Weitergeben:', url);
  }
}

/**
 * The list as plain text into the phone's share dialog (messenger, notes …), on the laptop to the
 * clipboard. Works offline: it only reads the local copy. Returns what happened, for a hint.
 */
export async function shareListAsText(list: ListRow, categoryOrder?: readonly string[]): Promise<'shared' | 'copied' | 'failed'> {
  const items = await db.items.where('listId').equals(list.id).toArray();
  const text = listAsText(list, items, categoryOrder, new Date(), await db.categories.toArray());
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ title: list.name, text });
      return 'shared';
    } catch (err) {
      // Closed the dialog: nothing to do. Anything else: fall back to the clipboard.
      if ((err as Error).name === 'AbortError') return 'shared';
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    prompt('Zum Kopieren:', text);
    return 'failed';
  }
}

export async function leaveList(listId: string): Promise<void> {
  const res = await fetch(`/api/v1/lists/${listId}/leave`, { method: 'POST' }).catch(() => null);
  if (!res?.ok) alert('Zum Verlassen wird eine Verbindung zum Server gebraucht.');
}

export async function logout(): Promise<void> {
  await fetch('/auth/logout', { method: 'POST' }).catch(() => undefined);
  await db.delete();
  location.replace('/');
}
