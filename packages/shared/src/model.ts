export interface Amount {
  q: number | null;
  u: string | null;
}

export const LIST_TYPES = ['shopping', 'packing', 'memo', 'todo', 'note'] as const;
export type ListType = (typeof LIST_TYPES)[number];

/** Per-field HLC timestamps, used for last-writer-wins merging per field. */
export type FieldClock = Record<string, string>;

export interface ListRow {
  id: string;
  ownerId: string;
  name: string;
  listType: ListType;
  isTemplate: boolean;
  icon: string | null;
  color: string | null;
  settings: Record<string, unknown>;
  archivedAt: string | null;
  deleted: boolean;
  /** household: the whole household sees it; private: only the owner (and people with the link). */
  visibility: ListVisibility;
  /** Shared beyond the own household (set by the server): 🔗 via the link, 👥 with people/households, or both. */
  sharing?: 'link' | 'people' | 'both' | null;
  createdAt: string;
  hlc: FieldClock;
  seq: number;
}

export type ListVisibility = 'household' | 'private';

/** Where (part of) an item came from, kept in `attributes.sources`. */
export interface ItemSource {
  type: 'mealie_recipe' | 'mealie_list' | 'mealie_mealplan' | 'recipe' | 'template' | 'list' | 'api' | 'mcp';
  label: string;
}

export interface ItemRow {
  id: string;
  listId: string;
  catalogItemId: string | null;
  name: string;
  amounts: Amount[];
  properties: string[];
  note: string | null;
  categoryId: string | null;
  checked: boolean;
  checkedAt: string | null;
  checkedBy: string | null;
  position: string;
  optional: boolean;
  attributes: Record<string, unknown>;
  createdBy: string | null;
  createdAt: string;
  deleted: boolean;
  /** Set when the server merged this item into another one (duplicate added offline). */
  mergedInto: string | null;
  hlc: FieldClock;
  seq: number;
  /** Merklisten: version token of the entry's own generated icon (set by the server). */
  icon?: string | null;
}

export interface UserInfo {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  isGuest: boolean;
}

export interface Me extends UserInfo {
  email: string | null;
  isAdmin: boolean;
  defaultListId: string | null;
  /** The notebook notes go to when none is named (null: the first one). */
  defaultNotebookId: string | null;
  /** Name of the user's household (null for guests). */
  household: string | null;
  /** The household is the owner household (members of OIDC_OWNER_GROUP). */
  householdIsOwner?: boolean;
  /** Own order of the categories (ids, all list types together); empty = the built-in order. */
  categoryOrder: string[];
  /** Own order of the lists in the sidebar (ids); lists not in it follow in their usual order. */
  listOrder: string[];
  /** Own order of the sidebar sections. */
  sectionOrder: SectionKey[];
}

export type CatalogKind = 'shopping' | 'packing';

/** List types that can have categories of their own (Merk- and ToDo lists have just one group). */
export const CUSTOM_CATEGORY_TYPES = ['shopping', 'packing'] as const;
export type CustomCategoryType = (typeof CUSTOM_CATEGORY_TYPES)[number];

/** A category someone created themselves; shared with their household (like lists). */
export interface CategoryRow {
  id: string;
  listType: CustomCategoryType;
  name: string;
  color: string;
  ownerId: string;
  deleted: boolean;
  hlc: FieldClock;
  seq: number;
}

export interface CatalogItem {
  id: string;
  name: string;
  plural: string | null;
  categoryId: string;
  defaultUnit: string | null;
  aliases: string[];
  pantry: boolean;
  source: 'seed' | 'mealie' | 'user';
  mealieFoodId: string | null;
  hidden: boolean;
  /** Which kind of list the item belongs to: groceries or packing. */
  kind: CatalogKind;
  /** Version token of the approved icon, null = category icon / letter. */
  icon: string | null;
  seq: number;
}

// ---- Mutations -----------------------------------------------------------

export interface ListPatch {
  name?: string;
  listType?: ListType;
  isTemplate?: boolean;
  icon?: string | null;
  color?: string | null;
  settings?: Record<string, unknown>;
  archivedAt?: string | null;
  deleted?: boolean;
  visibility?: ListVisibility;
}

export interface ItemPatch {
  listId?: string;
  catalogItemId?: string | null;
  name?: string;
  amounts?: Amount[];
  properties?: string[];
  note?: string | null;
  /** Notes: the text this change of `note` started from – if it is another one by now, both are kept (see notes.ts). */
  noteBase?: string | null;
  categoryId?: string | null;
  checked?: boolean;
  position?: string;
  optional?: boolean;
  attributes?: Record<string, unknown>;
  deleted?: boolean;
  /** Multi-person items: tick off (true) or untick single persons ("Sönke": true). */
  personChecks?: Record<string, boolean>;
  /** Attachments: { id: attachment } adds or changes one, { id: null } removes it (own clock each). */
  attachments?: Record<string, import('./attachments.js').Attachment | null>;
}

export interface CategoryPatch {
  listType?: CustomCategoryType;
  name?: string;
  color?: string;
  deleted?: boolean;
}

export interface MePatch {
  defaultListId?: string | null;
  defaultNotebookId?: string | null;
  categoryOrder?: string[];
  listOrder?: string[];
  sectionOrder?: SectionKey[];
}

/** The sections of the sidebar: one per list type, plus the templates. */
export type SectionKey = 'shopping' | 'packing' | 'memo' | 'todo' | 'note' | 'templates';

interface MutationBase {
  mid: string;
  id: string;
  hlc: string;
}

export type Mutation =
  | (MutationBase & { entity: 'list'; patch: ListPatch })
  | (MutationBase & { entity: 'item'; patch: ItemPatch })
  | (MutationBase & { entity: 'me'; patch: MePatch })
  | (MutationBase & { entity: 'category'; patch: CategoryPatch });

// ---- Sync messages -------------------------------------------------------

export interface ChangeSet {
  lists: ListRow[];
  items: ItemRow[];
  /** Lists the user lost access to (deleted or left). */
  removedLists: string[];
  users: UserInfo[];
  /** Own categories (changed ones; all of them when `categoriesFull`). */
  categories: CategoryRow[];
  /** `categories` is the complete set the user can see – drop the others. */
  categoriesFull?: boolean;
  me?: Me;
  /** Highest server sequence covered by this change set. */
  seq: number;
}

export type ClientMessage = { t: 'hello'; since: number } | { t: 'push'; mutations: Mutation[] } | { t: 'ping' };

export type ServerMessage =
  | ({ t: 'changes' } & ChangeSet)
  | { t: 'ack'; mids: string[]; rejected: { mid: string; reason: string }[] }
  | { t: 'pong' }
  /** The shared catalog changed – fetch it again. */
  | { t: 'catalog'; seq: number }
  | { t: 'resync' };
