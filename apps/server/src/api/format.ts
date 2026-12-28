import {
  categoryInList,
  type CustomCategories,
  dueOf,
  formatAmounts,
  getCategory,
  itemSpecification,
  listDescription,
  listGroup,
  packingInfo,
  itemDone,
  itemUrl,
  itemAttachments,
  type Attachment,
  itemStatus,
  type ListStatus,
  itemPersons,
  peopleLabel,
  type ItemRow,
  type ItemSource,
  type ListRow,
  type ListType,
  conflictOf,
  isPinned,
  noteChangedAt,
} from '@shopping/shared';

/** The public shape of an item in the REST API, SSE and MCP. */
export interface ApiItem {
  id: string;
  /** Links and places attached to the entry (the first link is also in `url`). */
  attachments: Attachment[];
  listId: string;
  name: string;
  /** Human-readable, e.g. "500 g · gemischt · bio". */
  specification: string;
  quantity: string;
  amounts: { quantity: number | null; unit: string | null }[];
  properties: string[];
  note: string | null;
  category: { id: string; name: string };
  checked: boolean;
  checkedAt: string | null;
  checkedBy: string | null;
  optional: boolean;
  sources: string[];
  catalogItemId: string | null;
  /** Packing lists: for whom, and in which Packstück. */
  person: string | null;
  container: string | null;
  /** One entry for several people ("Sonnenbrille" for Sönke and Ulli): everyone, and who is ticked off already. */
  persons: string[];
  donePersons: string[];
  /** A web link on the item. */
  url: string | null;
  /** ToDo lists with statuses: the status of an open task ("In Arbeit"), null otherwise. */
  status: string | null;
  /** Merklisten: who the tip is from, and where to find it (same values as person/container). */
  tipFrom: string | null;
  where: string | null;
  /** ToDo lists: due date (YYYY-MM-DD), who takes care of it, area – again the same values. */
  due: string | null;
  assignee: string | null;
  area: string | null;
  /** Token or AI assistant the item was added through ("Claude", "Home Assistant"). */
  addedVia: string | null;
}

export interface ApiList {
  id: string;
  name: string;
  /** "shopping", "packing", "memo" (Merkliste), "todo" or "note" (Notizbuch). */
  type: ListType;
  description: string | null;
  /** ToDo lists and notebooks: Kategorie (Arbeit, Hobby …), null = Allgemein. */
  group: string | null;
  /** "household" (everyone in the household) or "private". */
  visibility: 'household' | 'private';
  isTemplate: boolean;
  archived: boolean;
  isMain: boolean;
  isOwner: boolean;
  openItems: number;
}

export function toApiItem(
  i: ItemRow,
  userNames: Map<string, string>,
  listType?: ListType,
  custom: CustomCategories = [],
  statuses: ListStatus[] = [],
  defaultStatus: ListStatus | null = statuses[0] ?? null,
): ApiItem {
  // Category ids are unique across list types; with the type known, foreign ones go to "Sonstiges".
  const cat = listType ? categoryInList(i.categoryId, listType, custom) : getCategory(i.categoryId, custom);
  const packing = packingInfo(i);
  const sources = Array.isArray(i.attributes.sources) ? (i.attributes.sources as ItemSource[]).map((s) => s.label) : [];
  return {
    id: i.id,
    listId: i.listId,
    name: i.name,
    specification: itemSpecification(i),
    quantity: formatAmounts(i.amounts),
    amounts: i.amounts.map((a) => ({ quantity: a.q, unit: a.u })),
    properties: i.properties,
    note: i.note,
    category: { id: cat.id, name: cat.name },
    checked: i.checked,
    checkedAt: i.checkedAt,
    checkedBy: i.checkedBy ? (userNames.get(i.checkedBy) ?? null) : null,
    optional: i.optional,
    sources,
    catalogItemId: i.catalogItemId,
    person: itemPersons(i).length ? peopleLabel(i) : packing.person,
    container: packing.container,
    persons: itemPersons(i),
    donePersons: itemDone(i),
    url: itemUrl(i),
    attachments: itemAttachments(i),
    status: statuses.length && !i.checked ? (itemStatus(i, statuses, defaultStatus)?.name ?? null) : null,
    tipFrom: packing.person,
    where: packing.container,
    due: dueOf(i),
    assignee: itemPersons(i).length ? peopleLabel(i) : packing.person,
    area: packing.container,
    addedVia: typeof i.attributes.via === 'string' ? i.attributes.via : null,
  };
}

export function toApiList(l: ListRow, userId: string, mainListId: string | null, openItems: number): ApiList {
  return {
    id: l.id,
    name: l.name,
    type: l.listType,
    description: listDescription(l),
    group: listGroup(l),
    visibility: l.visibility,
    isTemplate: l.isTemplate,
    archived: !!l.archivedAt,
    isMain: l.id === mainListId,
    isOwner: l.ownerId === userId,
    openItems,
  };
}

/** A note of a notebook. */
export interface ApiNote {
  id: string;
  title: string;
  /** Markdown. */
  text: string | null;
  notebook: string;
  notebookId: string;
  pinned: boolean;
  changedAt: string;
  /** A conflict copy: the note it belongs to (its text was changed in two places at once). */
  conflictOf: string | null;
}

export function toApiNote(i: ItemRow, notebook: string): ApiNote {
  return {
    id: i.id,
    title: i.name,
    text: i.note,
    notebook,
    notebookId: i.listId,
    pinned: isPinned(i),
    changedAt: new Date(noteChangedAt(i)).toISOString(),
    conflictOf: conflictOf(i),
  };
}
