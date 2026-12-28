import { addPlacePatch, comparePositions, NOTE_MAX, defaultNotebook, sortNotes, withPinned } from '@shopping/shared';
import type { PlaceService } from '../places.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
  categoriesFor,
  categoriesInOrder,
  inUserOrder,
  CatalogIndex,
  defaultVisibility,
  dueOf,
  listDescription,
  packingInfo,
  withPacking,
  withPeople,
  withUrl,
  findStatus,
  listStatuses,
  listDefaultStatus,
  withStatus,
  listPersons,
  peopleOnItems,
  resolvePeople,
  type CatalogKind,
  type ListType,
  findUnit,
  parseInput,
  planAdd,
  changesToApply,
  type CatalogItem,
  type ItemPatch,
  type ListPatch,
  type ListRow,
  type NewItem,
} from '@shopping/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { catalogItems, listItems, listMembers, lists, users } from '../db/schema.js';
import type { SyncHub } from '../sync/hub.js';
import { toCatalogItem, toItemRow, toListRow } from '../sync/rows.js';
import type { SyncService } from '../sync/service.js';
import { ApiError, notFound } from './errors.js';
import { toApiItem, toApiList, type ApiItem, type ApiList, toApiNote, type ApiNote } from './format.js';

/** An item as callers describe it: free text ("2 kg Kartoffeln") or structured. */
export type ItemInput =
  | string
  | {
      name: string;
      quantity?: number | null;
      unit?: string | null;
      properties?: string[];
      note?: string | null;
      category?: string | null;
      /** Packing lists: who it is for, and the Packstück ("Koffer"). */
      person?: string | null;
      container?: string | null;
      /** Merklisten: who the tip is from, and where to find it ("Netflix") – same fields as above. */
      tipFrom?: string | null;
      where?: string | null;
      /** ToDo lists: due date (YYYY-MM-DD), who takes care of it, and the area ("Garten"). */
      due?: string | null;
      assignee?: string | null;
      area?: string | null;
      /** A web link (film, recipe, product …); shown as 🔗 on the item. */
      url?: string | null;
      /** A place to attach, looked up by name ("Hornbach Altona"). */
      place?: string | null;
      /** ToDo lists: status by name or id ("In Arbeit"). */
      status?: string | null;
    };

/**
 * Who is acting besides the user: the name of the API token or OAuth client
 * ("Claude", "Home Assistant"). New items remember it ("hinzugefügt über Claude").
 */
export const actorContext = new AsyncLocalStorage<{ via: string | null }>();

export interface AddResult {
  added: { id: string; name: string; specification: string; action: 'created' | 'merged' | 'restored' }[];
}

const REJECTIONS: Record<string, [number, string]> = {
  forbidden: [403, 'Kein Zugriff auf diese Liste'],
  owner_only: [403, 'Nur der Besitzer darf das'],
  template_not_checkable: [409, 'In Vorlagen wird nichts abgehakt'],
  note_not_checkable: [409, 'Notizen werden nicht abgehakt'],
  type_mismatch: [409, 'Listentyp passt nicht (Einkaufs- und Packliste)'],
  guest: [403, 'Gäste können keine Listen anlegen'],
  archive_first: [409, 'Erst archivieren – endgültig gelöscht werden nur Listen aus dem Archiv'],
};

/**
 * The application's use cases, shared by the REST API and the MCP server.
 * All writes go through the sync engine, so the apps see them in real time.
 */
export class ShoppingApi {
  private catalogCache: { at: number; items: CatalogItem[]; index: Record<ListType, CatalogIndex> } | undefined;

  constructor(
    private readonly db: Db,
    private readonly sync: SyncService,
    private readonly hub: SyncHub,
    private readonly places?: PlaceService,
  ) {
    hub.onCatalogChange(() => this.invalidateCatalog());
  }

  // ---- helpers -------------------------------------------------------------

  private async catalog() {
    if (!this.catalogCache || Date.now() - this.catalogCache.at > 30_000) {
      const items = (await this.db.select().from(catalogItems)).map(toCatalogItem);
      // Groceries and packing items are separate catalogs ("Zahnpasta" exists in both).
      this.catalogCache = {
        at: Date.now(),
        items,
        index: {
          shopping: new CatalogIndex(items.filter((i) => i.kind === 'shopping')),
          packing: new CatalogIndex(items.filter((i) => i.kind === 'packing')),
          // Merklisten have no catalog: entries are whatever you type.
          memo: new CatalogIndex([]),
          todo: new CatalogIndex([]),
          note: new CatalogIndex([]),
        },
      };
    }
    return this.catalogCache;
  }

  /** The catalog for parsing typed text on a list of this type (CalDAV/JMAP titles). */
  async indexFor(listType: ListType): Promise<CatalogIndex> {
    return (await this.catalog()).index[listType];
  }

  /** Item changes as the user (CalDAV/JMAP); same rules and notifications as the app. */
  async applyItems(userId: string, changes: { id: string; patch: ItemPatch }[]): Promise<void> {
    await this.mutate(userId, 'item', changes);
  }

  /** List changes as the user (CalDAV/JMAP renames). */
  async applyLists(userId: string, changes: { id: string; patch: ListPatch }[]): Promise<void> {
    await this.mutate(userId, 'list', changes);
  }

  /** The lists a user can see (including templates and archived ones). */
  async visibleLists(userId: string): Promise<ListRow[]> {
    return this.accessibleLists(userId);
  }

  invalidateCatalog(): void {
    this.catalogCache = undefined;
  }

  private async mutate(userId: string, entity: 'list' | 'item', changes: { id: string; patch: ListPatch | ItemPatch }[]): Promise<void> {
    if (changes.length === 0) return;
    const via = actorContext.getStore()?.via;
    if (via && entity === 'item') {
      // Only new items (they carry a listId) remember how they were added.
      changes = changes.map((c) =>
        'listId' in c.patch && c.patch.listId ? { ...c, patch: { ...c.patch, attributes: { ...(c.patch as ItemPatch).attributes, via } } } : c,
      );
    }
    const mutations = changes.map((c) => ({ mid: randomUUID(), entity, id: c.id, hlc: this.sync.clock.tick(), patch: c.patch }));
    const result = await this.sync.apply(userId, mutations);
    this.hub.notify(result.affectedUsers);
    const rejected = result.rejected[0];
    if (rejected) {
      const [status, message] = REJECTIONS[rejected.reason] ?? [400, `Abgelehnt: ${rejected.reason}`];
      throw new ApiError(status, rejected.reason, message);
    }
  }

  private async accessibleLists(userId: string) {
    const rows = await this.db
      .select({ list: lists })
      .from(listMembers)
      .innerJoin(lists, eq(lists.id, listMembers.listId))
      .where(and(eq(listMembers.userId, userId), eq(listMembers.removed, false), eq(lists.deleted, false)));
    return rows.map((r) => toListRow(r.list));
  }

  private async mainListId(userId: string): Promise<string | null> {
    const [u] = await this.db.select({ id: users.defaultListId }).from(users).where(eq(users.id, userId));
    return u?.id ?? null;
  }

  /** A list by id, by name (case-insensitive) or "default" for the main list. */
  async resolveList(userId: string, ref: string | undefined, opts: { templates?: boolean } = {}) {
    const all = await this.accessibleLists(userId);
    const want = (l: { isTemplate: boolean }) => (opts.templates === undefined ? true : l.isTemplate === opts.templates);
    if (!ref || ref === 'default') {
      const main = await this.mainListId(userId);
      // The main list is a shopping list; without one, the first shopping list.
      const shopping = all.filter((l) => !l.isTemplate && l.listType === 'shopping' && !l.archivedAt);
      const list = shopping.find((l) => l.id === main) ?? shopping[0] ?? all.find((l) => !l.isTemplate && l.listType !== 'note');
      if (!list) throw notFound('Hauptliste');
      return list;
    }
    const byId = all.find((l) => l.id === ref);
    if (byId) return byId;
    const byName = all.filter((l) => want(l) && l.name.toLowerCase() === ref.trim().toLowerCase());
    if (byName.length === 1) return byName[0]!;
    if (byName.length > 1) {
      throw new ApiError(409, 'ambiguous', `Mehrere Listen heißen „${ref}“`, { candidates: byName.map((l) => ({ id: l.id, name: l.name })) });
    }
    throw notFound(`Liste „${ref}“`);
  }

  private async userNames(): Promise<Map<string, string>> {
    const rows = await this.db.select({ id: users.id, name: users.displayName }).from(users);
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private async itemsOf(listId: string) {
    return (
      await this.db
        .select()
        .from(listItems)
        .where(and(eq(listItems.listId, listId), eq(listItems.deleted, false)))
    ).map(toItemRow);
  }

  /** An item by id, or by name within a list. */
  async resolveItem(userId: string, ref: string, listRef?: string) {
    const [row] = /^[0-9a-f-]{36}$/i.test(ref) ? await this.db.select().from(listItems).where(eq(listItems.id, ref)) : [];
    if (row && !row.deleted) {
      if (!(await this.sync.isMember(userId, row.listId))) throw notFound('Artikel');
      return toItemRow(row);
    }
    const list = await this.resolveList(userId, listRef);
    const items = await this.itemsOf(list.id);
    const name = ref.trim().toLowerCase();
    const matches = items.filter((i) => i.name.toLowerCase() === name);
    // Prefer the open one ("Milch abhaken" means the milk still to buy).
    const open = matches.filter((i) => !i.checked);
    const pick = open.length === 1 ? open[0] : matches.length === 1 ? matches[0] : undefined;
    if (pick) return pick;
    if (matches.length > 1) throw new ApiError(409, 'ambiguous', `Mehrere Artikel heißen „${ref}“`, { candidates: matches.map((i) => i.id) });
    const fuzzy = (await this.catalog()).index[list.listType].match(ref);
    const viaCatalog = fuzzy ? items.find((i) => i.catalogItemId === fuzzy.id && !i.checked) : undefined;
    if (viaCatalog) return viaCatalog;
    throw notFound(`Artikel „${ref}“`);
  }

  async toNewItems(inputs: ItemInput[], listType: ListType = 'shopping', userId?: string): Promise<NewItem[]> {
    const index = (await this.catalog()).index[listType];
    const categories = categoriesFor(listType, userId ? await this.sync.visibleCategories(userId) : []);
    const out: NewItem[] = [];
    for (const input of inputs) {
      if (typeof input === 'string') {
        out.push(...parseInput(input, index, listType));
        continue;
      }
      const hit = index.match(input.name);
      const category = input.category ? categories.find((c) => c.id === input.category || c.name.toLowerCase() === input.category!.toLowerCase()) : undefined;
      const unit = input.unit ? (findUnit(input.unit)?.id ?? input.unit) : null;
      out.push({
        name: hit?.name ?? input.name.trim(),
        catalogItemId: hit?.id ?? null,
        categoryId: category?.id ?? hit?.categoryId ?? null,
        amounts: input.quantity || unit ? [{ q: input.quantity ?? null, u: unit }] : [],
        properties: input.properties ?? [],
        note: input.note ?? null,
        person: (input.person ?? input.tipFrom ?? input.assignee)?.trim() || null,
        container: (input.container ?? input.where ?? input.area)?.trim() || null,
        due: input.due ?? null,
        url: input.url?.trim() || null,
        ...(input.place?.trim() ? { place: { query: input.place.trim() } } : {}),
      });
    }
    // "*Hornbach Altona": the best hit becomes the attachment ("*" alone means "here" – unknown to the server).
    for (const item of out) {
      if (!item.place?.query || !this.places?.available) continue;
      try {
        item.placeData = (await this.places.search(item.place.query, undefined, 1))[0] ?? null;
      } catch {
        // No place then; the entry itself is what counts.
      }
    }
    return out;
  }

  // ---- reads ---------------------------------------------------------------

  async lists(userId: string, templates: 'exclude' | 'include' | 'only' = 'exclude', opts: { type?: ListType; archived?: boolean } = {}): Promise<ApiList[]> {
    const all = (await this.accessibleLists(userId)).filter(
      (l) =>
        (templates === 'include' ? true : templates === 'only' ? l.isTemplate : !l.isTemplate) &&
        (!opts.type || l.listType === opts.type) &&
        (opts.archived || !l.archivedAt),
    );
    const main = await this.mainListId(userId);
    const counts = new Map<string, number>();
    if (all.length) {
      const items = await this.db
        .select({ listId: listItems.listId })
        .from(listItems)
        .where(
          and(
            inArray(
              listItems.listId,
              all.map((l) => l.id),
            ),
            eq(listItems.deleted, false),
            eq(listItems.checked, false),
          ),
        );
      for (const i of items) counts.set(i.listId, (counts.get(i.listId) ?? 0) + 1);
    }
    const order = await this.userOrder(userId);
    return inUserOrder(
      all.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      order.listOrder,
      (l) => l.id,
    ).map((l) => toApiList(l, userId, main, counts.get(l.id) ?? 0));
  }

  /** The user's own order of lists and categories (same as in the app). */
  private async userOrder(userId: string): Promise<{ categoryOrder: string[]; listOrder: string[] }> {
    const [u] = await this.db.select({ categoryOrder: users.categoryOrder, listOrder: users.listOrder }).from(users).where(eq(users.id, userId));
    return u ?? { categoryOrder: [], listOrder: [] };
  }

  async list(userId: string, ref: string | undefined, filter: 'open' | 'done' | 'all' = 'open'): Promise<ApiList & { items: ApiItem[] }> {
    const list = await this.resolveList(userId, ref);
    const items = await this.itemsOf(list.id);
    const names = await this.userNames();
    const custom = await this.sync.visibleCategories(userId);
    const categories = categoriesInOrder(list.listType, (await this.userOrder(userId)).categoryOrder, custom);
    const rank = (id: string | null) => {
      const i = categories.findIndex((c) => c.id === id);
      return i < 0 ? categories.length : i;
    };
    // ToDo lists: by due date (none last), then position.
    const byDue = (a: (typeof items)[number], b: (typeof items)[number]) => (dueOf(a) ?? '9999').localeCompare(dueOf(b) ?? '9999');
    // Notebooks: pinned ones first, then the last changed.
    const noteRank = new Map(list.listType === 'note' ? sortNotes(items).map((i, n) => [i.id, n]) : []);
    const shown = items
      .filter((i) => (filter === 'all' ? true : filter === 'open' ? !i.checked : i.checked))
      .sort((a, b) =>
        list.listType === 'note'
          ? noteRank.get(a.id)! - noteRank.get(b.id)!
          : list.listType === 'todo'
            ? byDue(a, b) || comparePositions(a.position, b.position)
            : rank(a.categoryId) - rank(b.categoryId) || comparePositions(a.position, b.position),
      );
    return {
      ...toApiList(list, userId, await this.mainListId(userId), items.filter((i) => !i.checked).length),
      items: shown.map((i) => toApiItem(i, names, list.listType, custom, listStatuses(list), listDefaultStatus(list))),
    };
  }

  async item(userId: string, ref: string, listRef?: string): Promise<ApiItem> {
    const item = await this.resolveItem(userId, ref, listRef);
    const list = (await this.accessibleLists(userId)).find((l) => l.id === item.listId);
    return toApiItem(
      item,
      await this.userNames(),
      list?.listType,
      await this.sync.visibleCategories(userId),
      list ? listStatuses(list) : [],
      list ? listDefaultStatus(list) : null,
    );
  }

  /** Recently bought items – good suggestions for "what do we usually buy?". */
  async history(userId: string, listRef: string | undefined, limit = 30): Promise<ApiItem[]> {
    const list = await this.resolveList(userId, listRef);
    const rows = await this.db
      .select()
      .from(listItems)
      .where(and(eq(listItems.listId, list.id), eq(listItems.checked, true), eq(listItems.deleted, false)))
      .orderBy(desc(listItems.checkedAt))
      .limit(limit);
    const names = await this.userNames();
    return rows.map((r) => toApiItem(toItemRow(r), names));
  }

  async searchCatalog(q: string, limit = 15, kind: CatalogKind = 'shopping') {
    const index = (await this.catalog()).index[kind];
    return index.search(q, limit).map((c) => ({ id: c.id, name: c.name, category: c.categoryId, aliases: c.aliases }));
  }

  async parse(text: string, kind: CatalogKind = 'shopping') {
    return parseInput(text, (await this.catalog()).index[kind], kind);
  }

  // ---- writes --------------------------------------------------------------

  /** A new list; from a template it takes the template's type (packing template → packing list). */
  async createList(
    userId: string,
    name: string,
    opts: { template?: string; isTemplate?: boolean; type?: ListType; description?: string | null; private?: boolean; group?: string | null } = {},
  ): Promise<ApiList> {
    const template = opts.template ? await this.resolveList(userId, opts.template, { templates: true }) : undefined;
    if (template && !template.isTemplate) throw new ApiError(400, 'not_a_template', `„${template.name}“ ist keine Vorlage`);
    const listType = template?.listType ?? opts.type ?? 'shopping';
    const id = randomUUID();
    const description = opts.description?.trim() || (template ? listDescription(template) : null);
    await this.mutate(userId, 'list', [
      {
        id,
        patch: {
          name,
          listType,
          isTemplate: opts.isTemplate ?? false,
          visibility: opts.private === undefined ? defaultVisibility(listType) : opts.private ? 'private' : 'household',
          ...(description || opts.group?.trim()
            ? { settings: { ...(description ? { description } : {}), ...(opts.group?.trim() ? { group: opts.group.trim() } : {}) } }
            : {}),
        },
      },
    ]);
    if (template) await this.applyTemplate(userId, id, template.id, false);
    return (await this.lists(userId, 'include', { archived: true })).find((l) => l.id === id)!;
  }

  /** Shared with the whole household, or private (owner only). */
  async setVisibility(userId: string, ref: string, visibility: 'household' | 'private'): Promise<void> {
    const list = await this.resolveList(userId, ref);
    await this.mutate(userId, 'list', [{ id: list.id, patch: { visibility } }]);
  }

  /** Lists are archived instead of deleted (any type); deleting works only from the archive. */
  async archiveList(userId: string, ref: string, archived: boolean): Promise<void> {
    const list = await this.resolveList(userId, ref);
    await this.mutate(userId, 'list', [{ id: list.id, patch: { archivedAt: archived ? new Date().toISOString() : null } }]);
  }

  async renameList(userId: string, ref: string, name: string): Promise<void> {
    const list = await this.resolveList(userId, ref);
    await this.mutate(userId, 'list', [{ id: list.id, patch: { name } }]);
  }

  /** What the list is about – Merklisten use it for the icons ("Filme, die wir sehen wollen"). */
  async describeList(userId: string, ref: string, description: string | null): Promise<void> {
    const list = await this.resolveList(userId, ref);
    const settings = { ...list.settings };
    if (description?.trim()) settings.description = description.trim();
    else delete settings.description;
    await this.mutate(userId, 'list', [{ id: list.id, patch: { settings } }]);
  }

  /** Kategorie of a ToDo list (Arbeit, Hobby …); empty = Allgemein. */
  async groupList(userId: string, ref: string, group: string | null): Promise<void> {
    const list = await this.resolveList(userId, ref);
    const settings = { ...list.settings };
    if (group?.trim()) settings.group = group.trim();
    else delete settings.group;
    await this.mutate(userId, 'list', [{ id: list.id, patch: { settings } }]);
  }

  /** For good – only archived lists (and templates); others have to be archived first. */
  async deleteList(userId: string, ref: string): Promise<void> {
    const list = await this.resolveList(userId, ref);
    await this.mutate(userId, 'list', [{ id: list.id, patch: { deleted: true } }]);
  }

  async addItems(userId: string, listRef: string | undefined, inputs: NewItem[] | ItemInput[], parsed = false): Promise<AddResult> {
    const list = await this.resolveList(userId, listRef);
    const existing = await this.itemsOf(list.id);
    // "@alle": everyone the list is made for (or who is on it already); in templates "für jeden".
    const persons = listPersons(list).length ? listPersons(list) : peopleOnItems(existing);
    const items = (parsed ? (inputs as NewItem[]) : await this.toNewItems(inputs as ItemInput[], list.listType, userId)).map((i) =>
      resolvePeople(i, { isTemplate: list.isTemplate, persons }),
    );
    if (items.length === 0) throw new ApiError(400, 'empty', 'Keine Artikel erkannt');
    const plan = planAdd(list.id, existing, items, randomUUID, { separate: list.listType === 'note' });
    await this.mutate(userId, 'item', changesToApply(plan));
    const after = new Map((await this.itemsOf(list.id)).map((i) => [i.id, i]));
    const names = await this.userNames();
    return {
      added: plan
        .map((c) => ({ c, row: after.get(c.id) }))
        .filter((x) => x.row)
        .map(({ c, row }) => ({ id: row!.id, name: row!.name, specification: toApiItem(row!, names).specification, action: c.kind })),
    };
  }

  // ---- notes ---------------------------------------------------------------

  /** A notebook by id or name; without one the default notebook. `create`: there is none yet – "Notizen" is made. */
  private async resolveNotebook(userId: string, ref: string | undefined, create = false): Promise<ListRow> {
    if (ref) {
      const byId = (await this.accessibleLists(userId)).find((l) => l.id === ref);
      const named = (await this.accessibleLists(userId)).filter((l) => l.listType === 'note' && l.name.toLowerCase() === ref.trim().toLowerCase());
      // "Haus" may be a ToDo list and a notebook: here the notebook is meant.
      const list = byId ?? (named.length === 1 ? named[0]! : await this.resolveList(userId, ref));
      if (list.listType !== 'note') throw new ApiError(400, 'not_a_notebook', `„${list.name}“ ist kein Notizbuch`);
      return list;
    }
    const [u] = await this.db.select({ id: users.defaultNotebookId }).from(users).where(eq(users.id, userId));
    const order = await this.userOrder(userId);
    const sorted = (await this.accessibleLists(userId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const list = defaultNotebook(
      inUserOrder(sorted, order.listOrder, (l) => l.id),
      u?.id,
    );
    if (list) return list;
    if (!create) throw notFound('Notizbuch');
    const { id } = await this.createList(userId, 'Notizen', { type: 'note' });
    return this.resolveList(userId, id);
  }

  async addNote(userId: string, note: { title: string; text?: string | null; notebook?: string }): Promise<ApiNote> {
    const list = await this.resolveNotebook(userId, note.notebook, true);
    const { added } = await this.addItems(
      userId,
      list.id,
      [{ name: note.title.trim(), catalogItemId: null, categoryId: null, amounts: [], properties: [], note: note.text?.trim() || null }],
      true,
    );
    return this.note(userId, added[0]!.id);
  }

  /** The notes of one notebook or of all (not archived ones), optionally only those with this text in title or body. */
  async notes(userId: string, opts: { query?: string; notebook?: string; limit?: number } = {}): Promise<ApiNote[]> {
    const notebooks = opts.notebook
      ? [await this.resolveNotebook(userId, opts.notebook)]
      : (await this.accessibleLists(userId)).filter((l) => l.listType === 'note' && !l.isTemplate && !l.archivedAt);
    if (!notebooks.length) return [];
    const names = new Map(notebooks.map((l) => [l.id, l.name]));
    const rows = await this.db
      .select()
      .from(listItems)
      .where(and(inArray(listItems.listId, [...names.keys()]), eq(listItems.deleted, false)));
    const q = opts.query?.trim().toLowerCase();
    return sortNotes(rows.map(toItemRow).filter((i) => !q || i.name.toLowerCase().includes(q) || (i.note ?? '').toLowerCase().includes(q)))
      .slice(0, opts.limit ?? 50)
      .map((i) => toApiNote(i, names.get(i.listId)!));
  }

  /** A note by id, or by its title (in one notebook or in all). */
  private async resolveNote(userId: string, ref: string, notebook?: string): Promise<string> {
    if (/^[0-9a-f-]{36}$/i.test(ref)) return ref;
    const title = ref.trim().toLowerCase();
    const hits = (await this.notes(userId, { notebook, query: ref, limit: 1000 })).filter((n) => n.title.toLowerCase() === title);
    if (hits.length === 1) return hits[0]!.id;
    if (hits.length > 1)
      throw new ApiError(409, 'ambiguous', `Mehrere Notizen heißen „${ref}“`, { candidates: hits.map((n) => ({ id: n.id, notebook: n.notebook })) });
    throw notFound(`Notiz „${ref}“`);
  }

  async note(userId: string, ref: string, notebook?: string): Promise<ApiNote> {
    const item = await this.resolveItem(userId, await this.resolveNote(userId, ref, notebook));
    const list = (await this.accessibleLists(userId)).find((l) => l.id === item.listId);
    if (list?.listType !== 'note') throw notFound('Notiz');
    return toApiNote(item, list.name);
  }

  /** Changes a note; `append` adds to the end of its text instead of replacing it. */
  async updateNote(
    userId: string,
    ref: string,
    change: { title?: string; text?: string | null; append?: string; pinned?: boolean },
    notebook?: string,
  ): Promise<ApiNote> {
    const { id } = await this.note(userId, ref, notebook);
    const item = await this.resolveItem(userId, id);
    const patch: ItemPatch = {};
    if (change.title?.trim()) patch.name = change.title.trim();
    if (change.text !== undefined || change.append) {
      const base = change.text !== undefined ? change.text : item.note;
      const text = [base?.trimEnd(), change.append].filter(Boolean).join('\n');
      if (text.length > NOTE_MAX) throw new ApiError(400, 'too_long', `Eine Notiz fasst höchstens ${NOTE_MAX} Zeichen, das wären ${text.length}`);
      patch.note = text || null;
      // Someone else may be writing right now: then both versions stay.
      patch.noteBase = item.note;
    }
    if (change.pinned !== undefined) patch.attributes = withPinned(item.attributes, change.pinned);
    await this.mutate(userId, 'item', [{ id, patch }]);
    return this.note(userId, id);
  }

  async updateItem(userId: string, ref: string, input: Partial<Exclude<ItemInput, string>> & { checked?: boolean }, listRef?: string): Promise<ApiItem> {
    const item = await this.resolveItem(userId, ref, listRef);
    const patch: ItemPatch = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.quantity !== undefined || input.unit !== undefined) {
      const q = input.quantity !== undefined ? input.quantity : (item.amounts[0]?.q ?? null);
      const u = input.unit !== undefined ? (input.unit ? (findUnit(input.unit)?.id ?? input.unit) : null) : (item.amounts[0]?.u ?? null);
      patch.amounts = q !== null || u !== null ? [{ q, u }, ...item.amounts.slice(1)] : item.amounts.slice(1);
    }
    if (input.properties !== undefined) patch.properties = input.properties;
    if (input.note !== undefined) patch.note = input.note;
    const person = input.person !== undefined ? input.person : input.tipFrom !== undefined ? input.tipFrom : input.assignee;
    const container = input.container !== undefined ? input.container : input.where !== undefined ? input.where : input.area;
    if (person !== undefined || container !== undefined || input.due !== undefined) {
      // "Sönke + Ulli": one entry for both, ticked off per person.
      const base = person !== undefined ? withPeople(item.attributes, person ? person.split('+') : []) : item.attributes;
      patch.attributes = withPacking(base, container !== undefined ? { container } : {});
      if (input.due !== undefined) {
        if (input.due) patch.attributes.due = input.due;
        else delete patch.attributes.due;
      }
    }
    if (input.url !== undefined) patch.attributes = withUrl(patch.attributes ?? item.attributes, input.url);
    if (input.place?.trim()) {
      if (!this.places?.available) throw new ApiError(503, 'places', 'Ortssuche ist nicht eingerichtet');
      const [hit] = await this.places.search(input.place.trim(), undefined, 1);
      if (!hit) throw notFound(`Ort „${input.place.trim()}“`);
      patch.attachments = addPlacePatch(hit, userId).attachments;
    }
    if (input.status !== undefined) {
      const list = (await this.accessibleLists(userId)).find((l) => l.id === item.listId);
      const statuses = list ? listStatuses(list) : [];
      const st = input.status ? findStatus(statuses, input.status) : null;
      if (input.status && !st) {
        throw new ApiError(
          400,
          'unknown_status',
          statuses.length ? `Unbekannter Status – möglich: ${statuses.map((x) => x.name).join(', ')}` : 'Diese Liste hat keine Status',
        );
      }
      patch.attributes = withStatus(patch.attributes ?? item.attributes, st?.id ?? null, statuses, list ? listDefaultStatus(list, statuses) : null);
    }
    if (input.category !== undefined) {
      const list = (await this.accessibleLists(userId)).find((l) => l.id === item.listId);
      const cat = categoriesFor(list?.listType ?? 'shopping', await this.sync.visibleCategories(userId)).find(
        (c) => c.id === input.category || c.name.toLowerCase() === input.category?.toLowerCase(),
      );
      if (!cat) throw new ApiError(400, 'unknown_category', `Unbekannte Kategorie „${input.category}“`);
      patch.categoryId = cat.id;
    }
    if (input.checked !== undefined) patch.checked = input.checked;
    await this.mutate(userId, 'item', [{ id: item.id, patch }]);
    return this.item(userId, item.id);
  }

  async setChecked(userId: string, refs: string[], checked: boolean, listRef?: string): Promise<ApiItem[]> {
    const items = [];
    for (const ref of refs) items.push(await this.resolveItem(userId, ref, listRef));
    await this.mutate(
      userId,
      'item',
      items.map((i) => ({ id: i.id, patch: { checked } })),
    );
    const names = await this.userNames();
    return Promise.all(items.map(async (i) => toApiItem((await this.resolveItem(userId, i.id)) ?? i, names)));
  }

  async removeItems(userId: string, refs: string[], listRef?: string): Promise<number> {
    const items = [];
    for (const ref of refs) items.push(await this.resolveItem(userId, ref, listRef));
    await this.mutate(
      userId,
      'item',
      items.map((i) => ({ id: i.id, patch: { deleted: true } })),
    );
    return items.length;
  }

  async clearChecked(userId: string, listRef: string | undefined): Promise<number> {
    const list = await this.resolveList(userId, listRef);
    const done = (await this.itemsOf(list.id)).filter((i) => i.checked);
    await this.mutate(
      userId,
      'item',
      done.map((i) => ({ id: i.id, patch: { deleted: true } })),
    );
    return done.length;
  }

  async applyTemplate(userId: string, listRef: string | undefined, templateRef: string, includeOptional: boolean): Promise<AddResult> {
    const template = await this.resolveList(userId, templateRef, { templates: true });
    if (!template.isTemplate) throw new ApiError(400, 'not_a_template', `„${template.name}“ ist keine Vorlage`);
    const target = await this.resolveList(userId, listRef);
    if (target.listType !== template.listType) throw new ApiError(409, 'type_mismatch', REJECTIONS.type_mismatch![1]);
    const items = (await this.itemsOf(template.id))
      .filter((i) => includeOptional || !i.optional)
      .map<NewItem>((i) => ({
        name: i.name,
        catalogItemId: i.catalogItemId,
        categoryId: i.categoryId,
        amounts: i.amounts,
        properties: i.properties,
        note: i.note,
        ...packingInfo(i),
        sources: [{ type: 'template', label: template.name }],
      }));
    if (items.length === 0) return { added: [] };
    return this.addItems(userId, listRef, items, true);
  }
}
