import type { Amount, FieldClock, SectionKey } from '@shopping/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/** One global, monotonically increasing sequence for all synced rows (delta sync cursor). */
export const syncSeq = pgSequence('sync_seq');

const seq = () =>
  bigint('seq', { mode: 'number' })
    .notNull()
    .default(sql`nextval('sync_seq')`);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

/**
 * Households: OIDC users with the same household tag (claim, e.g. "household")
 * share their lists automatically. key '' is the default household (no tag).
 */
export const households = pgTable('households', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable('users', {
  id: uuid('id').primaryKey(),
  oidcSubject: text('oidc_subject').notNull().unique(),
  email: text('email'),
  displayName: text('display_name').notNull(),
  /** Picture URL from the OIDC provider (claim "picture"); only the server fetches it. */
  avatarUrl: text('avatar_url'),
  /** Local copy of the picture (128 px WebP), so it works offline and for guests. */
  avatar: bytea('avatar'),
  avatarVersion: text('avatar_version'),
  isAdmin: boolean('is_admin').notNull().default(false),
  /** Guests come in through a list link without an account and only see that list. */
  isGuest: boolean('is_guest').notNull().default(false),
  /** Only OIDC users belong to a household; guests never do. */
  householdId: uuid('household_id').references(() => households.id, { onDelete: 'set null' }),
  defaultListId: uuid('default_list_id'),
  defaultNotebookId: uuid('default_notebook_id'),
  /** Own order of categories and of the lists in the sidebar (ids). */
  categoryOrder: jsonb('category_order').$type<string[]>().notNull().default([]),
  listOrder: jsonb('list_order').$type<string[]>().notNull().default([]),
  sectionOrder: jsonb('section_order').$type<SectionKey[]>().notNull().default([]),
  hlc: jsonb('hlc').$type<FieldClock>().notNull().default({}),
  seq: seq(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable('sessions', {
  idHash: text('id_hash').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export const lists = pgTable(
  'lists',
  {
    id: uuid('id').primaryKey(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id),
    name: text('name').notNull(),
    listType: text('list_type').notNull().default('shopping'),
    isTemplate: boolean('is_template').notNull().default(false),
    /** Version token of the list's generated icon (set by the server; replaces the type's emoji). */
    icon: text('icon'),
    /** The name the icon was last requested for: a renamed list gets a new one. */
    iconName: text('icon_name'),
    color: text('color'),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
    /** Shared beyond the own household (maintained by the server): via the link, with people/households, or both. */
    sharing: text('sharing').$type<'link' | 'people' | 'both'>(),
    archivedAt: text('archived_at'),
    deleted: boolean('deleted').notNull().default(false),
    /** household: everyone in the owner's household sees it; private: owner (and link guests) only. */
    visibility: text('visibility').$type<'household' | 'private'>().notNull().default('household'),
    householdId: uuid('household_id').references(() => households.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    hlc: jsonb('hlc').$type<FieldClock>().notNull().default({}),
    seq: seq(),
  },
  (t) => [index('lists_seq_idx').on(t.seq)],
);

/** Categories users created themselves (shopping and packing lists), shared with the owner's household. */
export const customCategories = pgTable(
  'custom_categories',
  {
    id: uuid('id').primaryKey(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id),
    householdId: uuid('household_id').references(() => households.id, { onDelete: 'set null' }),
    listType: text('list_type').$type<'shopping' | 'packing'>().notNull(),
    name: text('name').notNull(),
    color: text('color').notNull(),
    /** English picture description for its icon (from the name, kept once found). */
    iconSubject: text('icon_subject'),
    /** The name the icon was last requested for: a renamed category gets a new one. */
    iconName: text('icon_name'),
    deleted: boolean('deleted').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    hlc: jsonb('hlc').$type<FieldClock>().notNull().default({}),
    seq: seq(),
  },
  (t) => [index('custom_categories_household_idx').on(t.householdId), index('custom_categories_seq_idx').on(t.seq)],
);

export const listMembers = pgTable(
  'list_members',
  {
    listId: uuid('list_id')
      .notNull()
      .references(() => lists.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    removed: boolean('removed').notNull().default(false),
    /** How the user got in: owner, list link, the own household, a household it was shared with, or invited by name. */
    via: text('via').$type<'owner' | 'link' | 'household' | 'shared' | 'invite'>().notNull().default('link'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    seq: seq(),
  },
  (t) => [primaryKey({ columns: [t.listId, t.userId] }), index('list_members_user_idx').on(t.userId)],
);

/** Other households a list is shared with: their members (also future ones) are on the list. */
export const listHouseholds = pgTable(
  'list_households',
  {
    listId: uuid('list_id')
      .notNull()
      .references(() => lists.id, { onDelete: 'cascade' }),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.listId, t.householdId] }), index('list_households_household_idx').on(t.householdId)],
);

/** One active link per list; whoever opens it (logged in) becomes a member. */
export const shareLinks = pgTable('share_links', {
  listId: uuid('list_id')
    .primaryKey()
    .references(() => lists.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  /** Encrypted token, so every member can share the link again. */
  tokenSealed: text('token_sealed').notNull(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const listItems = pgTable(
  'list_items',
  {
    id: uuid('id').primaryKey(),
    listId: uuid('list_id')
      .notNull()
      .references(() => lists.id, { onDelete: 'cascade' }),
    catalogItemId: uuid('catalog_item_id'),
    name: text('name').notNull(),
    amounts: jsonb('amounts').$type<Amount[]>().notNull().default([]),
    properties: jsonb('properties').$type<string[]>().notNull().default([]),
    note: text('note'),
    categoryId: text('category_id'),
    checked: boolean('checked').notNull().default(false),
    checkedAt: text('checked_at'),
    checkedBy: uuid('checked_by'),
    position: text('position').notNull(),
    optional: boolean('optional').notNull().default(false),
    attributes: jsonb('attributes').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    deleted: boolean('deleted').notNull().default(false),
    mergedInto: uuid('merged_into'),
    /** Merklisten: version token of the entry's own icon (maintained by the server, not synced as a field). */
    icon: text('icon'),
    hlc: jsonb('hlc').$type<FieldClock>().notNull().default({}),
    seq: seq(),
  },
  (t) => [index('list_items_list_seq_idx').on(t.listId, t.seq)],
);

export const catalogItems = pgTable(
  'catalog_items',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    plural: text('plural'),
    categoryId: text('category_id').notNull(),
    defaultUnit: text('default_unit'),
    aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
    pantry: boolean('pantry').notNull().default(false),
    source: text('source').$type<'seed' | 'mealie' | 'user'>().notNull(),
    /** Groceries or packing items (packing lists have their own catalog). */
    kind: text('kind').$type<'shopping' | 'packing'>().notNull().default('shopping'),
    mealieFoodId: text('mealie_food_id'),
    /** Category was changed by hand and must not be overwritten by imports. */
    categoryLocked: boolean('category_locked').notNull().default(false),
    hidden: boolean('hidden').notNull().default(false),
    /** English description of the picture for the icon generator, e.g. "group of three potatoes". */
    iconSubject: text('icon_subject'),
    /** Version token of the approved icon (changes the URL, so caches never serve an old one). */
    icon: text('icon'),
    seq: seq(),
  },
  (t) => [uniqueIndex('catalog_items_mealie_idx').on(t.mealieFoodId), index('catalog_items_seq_idx').on(t.seq)],
);

export const integrations = pgTable(
  'integrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** One integration per household and type (Mealie belongs to a household, not a person). */
    householdId: uuid('household_id').references(() => households.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status'),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('integrations_household_type_idx').on(t.householdId, t.type)],
);

/**
 * Bearer tokens: personal API tokens (Home Assistant, scripts) and OAuth
 * access tokens issued to MCP clients. Only hashes are stored.
 */
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').$type<'pat' | 'oauth'>().notNull(),
    clientId: text('client_id'),
    tokenHash: text('token_hash').notNull().unique(),
    /** First characters of the token, to recognise it in the list. */
    prefix: text('prefix').notNull(),
    refreshHash: text('refresh_hash').unique(),
    scopes: jsonb('scopes').$type<string[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    refreshExpiresAt: timestamp('refresh_expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [index('api_tokens_user_idx').on(t.userId)],
);

/** OAuth clients registered dynamically (RFC 7591), e.g. Claude as MCP client. */
export const oauthClients = pgTable('oauth_clients', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  redirectUris: jsonb('redirect_uris').$type<string[]>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Household-wide settings (not per user), e.g. the icon generator. */
export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** item = catalog item, category, entry = an entry of a Merkliste (list item). */
export type IconTarget = 'item' | 'category' | 'entry' | 'list';
export type IconStatus = 'candidate' | 'approved' | 'rejected' | 'retired';

/** Generated icons: candidates waiting for review, the approved one, rejected ones (without image data). */
export const icons = pgTable(
  'icons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    targetType: text('target_type').$type<IconTarget>().notNull(),
    /** Catalog item id or category id. */
    targetId: text('target_id').notNull(),
    status: text('status').$type<IconStatus>().notNull().default('candidate'),
    /** Approved icons marked as style reference ("anchor set"). */
    isAnchor: boolean('is_anchor').notNull().default(false),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    prompt: text('prompt').notNull(),
    seed: integer('seed'),
    referenceSet: text('reference_set'),
    checks: jsonb('checks').$type<Record<string, boolean>>().notNull().default({}),
    /** Verdict of the AI pre-review (Claude looks at the picture). */
    aiReview: jsonb('ai_review').$type<{ ok: boolean; shows: string; reason: string; model: string } | null>(),
    /** Source of icons drawn as SVG (Claude); used as style reference for later SVG icons. */
    svg: text('svg'),
    /** 512 px master (WebP with alpha). */
    image: bytea('image'),
    /** 192 px WebP served to the app. */
    thumb: bytea('thumb'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [index('icons_target_idx').on(t.targetType, t.targetId), index('icons_status_idx').on(t.status)],
);

export type IconJobStatus = 'queued' | 'done' | 'failed';

export const iconJobs = pgTable(
  'icon_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    targetType: text('target_type').$type<IconTarget>().notNull(),
    targetId: text('target_id').notNull(),
    priority: integer('priority').notNull().default(0),
    candidates: integer('candidates').notNull().default(2),
    paid: boolean('paid').notNull().default(false),
    /** Provider chosen in the review ("mit Claude neu"); null = the configured one. */
    provider: text('provider'),
    /** Optional extra instructions from the review ("rounder", "only one"). */
    hint: text('hint'),
    status: text('status').$type<IconJobStatus>().notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // At most one open job per target.
    uniqueIndex('icon_jobs_open_idx')
      .on(t.targetType, t.targetId)
      .where(sql`status = 'queued'`),
    index('icon_jobs_status_idx').on(t.status, t.priority),
  ],
);

/** Images generated per day and provider, for the daily budget and the cost cap. */
export const iconUsage = pgTable(
  'icon_usage',
  {
    day: date('day').notNull(),
    provider: text('provider').notNull(),
    images: integer('images').notNull().default(0),
    /** Estimated cost in millionths of a dollar/euro (Claude calls cost fractions of a cent). */
    costMicro: integer('cost_micro').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.provider] })],
);

export const WEBHOOK_EVENTS = ['list.changed', 'list.removed', 'item.changed', 'item.removed'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Outgoing webhooks (e.g. to n8n): every change of the owner's lists, HMAC-signed. */
export const webhooks = pgTable(
  'webhooks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    /** Signing secret, encrypted (SecretBox). */
    secret: text('secret').notNull(),
    events: jsonb('events').$type<WebhookEvent[]>().notNull(),
    active: boolean('active').notNull().default(true),
    /** Position in the change stream: everything after it is still to be delivered. */
    cursor: bigint('cursor', { mode: 'number' }).notNull(),
    lastStatus: text('last_status'),
    lastDeliveryAt: timestamp('last_delivery_at', { withTimezone: true }),
    failures: integer('failures').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('webhooks_user_idx').on(t.userId)],
);

/** Remembered answers for the Idempotency-Key header (24 h). */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    /** null while the first request is still running. */
    status: integer('status'),
    response: jsonb('response'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

/**
 * Files attached to entries (pictures, PDFs, …). Who may read one follows from the entries that point to it
 * (`attributes.attachments[].fileId`); files no entry points to any more are removed after a while.
 */
export const files = pgTable(
  'files',
  {
    /** Chosen by the device that attaches it, so the entry can point to it before it is uploaded. */
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    data: bytea('data').notNull(),
    /** Small WebP preview of a picture. */
    thumb: bytea('thumb'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('files_created_idx').on(t.createdAt)],
);
