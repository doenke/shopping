import { randomUUID } from 'node:crypto';
import {
  Hlc,
  parseHlc,
  applyItemPatch,
  applyPatch,
  defaultVisibility,
  nextCategoryColor,
  mergeAmounts,
  listReset,
  packingInfo,
  resetPeriodStart,
  samePacking,
  type CategoryPatch,
  type CategoryRow,
  type ChangeSet,
  type ItemPatch,
  type ItemRow,
  type ItemSource,
  type ListPatch,
  type ListRow,
  type MePatch,
  type Mutation,
} from '@shopping/shared';
import { MutationSchema } from '@shopping/shared/schemas';
import { and, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/index.js';
import { currentSeq } from '../db/seed.js';
import { customCategories, households, listHouseholds, listItems, listMembers, lists, users } from '../db/schema.js';
import { Mutex } from './mutex.js';
import { toCategoryRow, toItemRow, toListRow, toMe, toUserInfo } from './rows.js';

export interface ApplyResult {
  acked: string[];
  rejected: { mid: string; reason: string }[];
  /** Users whose view changed and who should receive a delta. */
  affectedUsers: Set<string>;
}

class Rejection extends Error {}

/** What a mutation touched: lists whose members must hear of it, and further users. */
interface Touched {
  lists: string[];
  users?: string[];
}

const nextSeq = sql`nextval('sync_seq')`;
/** Checked entries kept per list (shopping, memo, todo); older ones are cleaned up. */
export const DONE_KEEP = 100;

function sameProperties(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].map((s) => s.toLowerCase()).sort();
  const sb = [...b].map((s) => s.toLowerCase()).sort();
  return sa.every((v, i) => v === sb[i]);
}

/** Keeps the "für Lasagne, Chili" origin info when two items are merged. */
function mergeSources(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const sa = Array.isArray(a.sources) ? (a.sources as ItemSource[]) : [];
  const sb = Array.isArray(b.sources) ? (b.sources as ItemSource[]) : [];
  if (sb.length === 0) return a;
  const merged = [...sa];
  for (const src of sb) if (!merged.some((m) => m.type === src.type && m.label === src.label)) merged.push(src);
  return { ...a, sources: merged };
}

export class SyncService {
  readonly mutex = new Mutex();
  readonly clock = new Hlc('server');

  constructor(
    private readonly db: Db,
    /** With an owner group, the shared household ('') is the owner household. */
    private readonly ownerGroup = false,
  ) {}

  /** Runs any other write that must be ordered with sync writes (e.g. catalog import). */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.mutex.run(fn);
  }

  async apply(userId: string, raw: unknown[]): Promise<ApplyResult> {
    return this.mutex.run(async () => {
      const result: ApplyResult = { acked: [], rejected: [], affectedUsers: new Set([userId]) };
      for (const entry of raw) {
        const parsed = MutationSchema.safeParse(entry);
        const mid = typeof entry === 'object' && entry && 'mid' in entry ? String(entry.mid) : 'unknown';
        if (!parsed.success) {
          result.rejected.push({ mid, reason: 'invalid' });
          continue;
        }
        const m = parsed.data;
        this.clock.receive(m.hlc);
        try {
          const touched = await this.db.transaction((tx) => this.applyOne(tx, userId, m));
          result.acked.push(m.mid);
          if (touched.lists.length) {
            const members = await this.db.select({ userId: listMembers.userId }).from(listMembers).where(inArray(listMembers.listId, touched.lists));
            for (const mem of members) result.affectedUsers.add(mem.userId);
          }
          for (const id of touched.users ?? []) result.affectedUsers.add(id);
        } catch (err) {
          if (!(err instanceof Rejection)) throw err;
          result.rejected.push({ mid: m.mid, reason: err.message });
        }
      }
      return result;
    });
  }

  private async hasAccess(tx: Tx, userId: string, listId: string): Promise<boolean> {
    const [row] = await tx
      .select({ removed: listMembers.removed, deleted: lists.deleted })
      .from(listMembers)
      .innerJoin(lists, eq(lists.id, listMembers.listId))
      .where(and(eq(listMembers.listId, listId), eq(listMembers.userId, userId)));
    return !!row && !row.removed && !row.deleted;
  }

  /** Applies one mutation; returns who must be notified. */
  private async applyOne(tx: Tx, userId: string, m: Mutation): Promise<Touched> {
    switch (m.entity) {
      case 'list':
        return { lists: await this.applyList(tx, userId, m.id, m.patch, m.hlc) };
      case 'item':
        return { lists: await this.applyItem(tx, userId, m.id, m.patch, m.hlc) };
      case 'me':
        await this.applyMe(tx, userId, m.patch, m.hlc);
        return { lists: [] };
      case 'category':
        return this.applyCategory(tx, userId, m.id, m.patch, m.hlc);
    }
  }

  /**
   * Own categories: created by anyone with an account, then shared with their household.
   * Everyone in that household may rename, recolour or delete them.
   */
  private async applyCategory(tx: Tx, userId: string, id: string, patch: CategoryPatch, ts: string): Promise<Touched> {
    const [user] = await tx.select({ isGuest: users.isGuest, householdId: users.householdId }).from(users).where(eq(users.id, userId));
    if (!user || user.isGuest) throw new Rejection('guest');
    const [existing] = await tx.select().from(customCategories).where(eq(customCategories.id, id)).for('update');
    let householdId: string | null;
    if (!existing) {
      if (!patch.name || !patch.listType) throw new Rejection('missing_name');
      const others = (await tx.select().from(customCategories).where(this.categoriesOf(userId, user.householdId))).map(toCategoryRow);
      const row: CategoryRow = { id, listType: patch.listType, name: patch.name, color: '', ownerId: userId, deleted: false, hlc: {}, seq: 0 };
      applyPatch(row, patch, ts);
      if (!row.color) row.color = nextCategoryColor(row.listType, others);
      householdId = user.householdId;
      await tx.insert(customCategories).values({ ...row, householdId, seq: undefined });
    } else {
      if (existing.ownerId !== userId && (!existing.householdId || existing.householdId !== user.householdId)) throw new Rejection('forbidden');
      const { listType: _t, ...mutable } = patch;
      const row = toCategoryRow(existing);
      if (applyPatch(row, mutable, ts).length === 0) return { lists: [] };
      householdId = existing.householdId;
      await tx
        .update(customCategories)
        .set({ name: row.name, color: row.color, deleted: row.deleted, hlc: row.hlc, seq: nextSeq })
        .where(eq(customCategories.id, id));
    }
    return this.categoryAudience(tx, userId, householdId);
  }

  /** Who sees a household's categories: the household, plus everyone on one of its lists. */
  private async categoryAudience(tx: Tx, userId: string, householdId: string | null): Promise<Touched> {
    if (!householdId) return { lists: [], users: [userId] };
    const people = await tx.select({ id: users.id }).from(users).where(eq(users.householdId, householdId));
    const shared = await tx
      .select({ id: lists.id })
      .from(lists)
      .where(and(eq(lists.householdId, householdId), eq(lists.deleted, false)));
    return { lists: shared.map((l) => l.id), users: [userId, ...people.map((p) => p.id)] };
  }

  /**
   * The own categories a user sees: their own, their household's, and those of every household
   * whose lists they are on (so a list shared by link shows its categories too).
   */
  private categoriesOf(userId: string, householdId: string | null) {
    return sql`(${customCategories.ownerId} = ${userId}
      ${householdId ? sql`OR ${customCategories.householdId} = ${householdId}` : sql``}
      OR ${customCategories.householdId} IN (
        SELECT l.household_id FROM ${lists} l JOIN ${listMembers} m ON m.list_id = l.id
        WHERE m.user_id = ${userId} AND m.removed = false AND l.deleted = false AND l.household_id IS NOT NULL))`;
  }

  /** The own categories a user sees (not deleted), e.g. for the API. */
  async visibleCategories(userId: string): Promise<CategoryRow[]> {
    const [user] = await this.db.select({ householdId: users.householdId }).from(users).where(eq(users.id, userId));
    const rows = await this.db
      .select()
      .from(customCategories)
      .where(and(eq(customCategories.deleted, false), this.categoriesOf(userId, user?.householdId ?? null)));
    return rows.map(toCategoryRow);
  }

  private async applyList(tx: Tx, userId: string, id: string, patch: ListPatch, ts: string): Promise<string[]> {
    const [existing] = await tx.select().from(lists).where(eq(lists.id, id)).for('update');
    if (!existing) {
      if (!patch.name) throw new Rejection('missing_name');
      const [creator] = await tx.select({ isGuest: users.isGuest, householdId: users.householdId }).from(users).where(eq(users.id, userId));
      if (creator?.isGuest) throw new Rejection('guest');
      const row: ListRow = {
        id,
        ownerId: userId,
        name: patch.name,
        listType: 'shopping',
        isTemplate: false,
        icon: null,
        color: null,
        settings: {},
        archivedAt: null,
        deleted: false,
        visibility: 'household',
        createdAt: new Date().toISOString(),
        hlc: {},
        seq: 0,
      };
      applyPatch(row, patch, ts);
      // ToDo lists and notebooks start private, everything else is for the household – unless chosen otherwise.
      if (patch.visibility === undefined) row.visibility = defaultVisibility(row.listType);
      await tx.insert(lists).values({
        id,
        ownerId: userId,
        name: row.name,
        listType: row.listType,
        isTemplate: row.isTemplate,
        icon: row.icon,
        color: row.color,
        settings: row.settings,
        archivedAt: row.archivedAt,
        deleted: row.deleted,
        visibility: row.visibility,
        householdId: creator?.householdId ?? null,
        hlc: row.hlc,
      });
      await tx.insert(listMembers).values({ listId: id, userId, via: 'owner' });
      // Shared with the household right away (unless created as private).
      await this.reconcileList(tx, id);
      // The first shopping list becomes the user's main list (not a packing, Merk- or ToDo list).
      if (!row.isTemplate && row.listType === 'shopping') {
        await tx
          .update(users)
          .set({ defaultListId: id, seq: nextSeq })
          .where(and(eq(users.id, userId), sql`${users.defaultListId} IS NULL`));
      }
      // The first notebook becomes the default one.
      if (!row.isTemplate && row.listType === 'note') {
        await tx
          .update(users)
          .set({ defaultNotebookId: id, seq: nextSeq })
          .where(and(eq(users.id, userId), sql`${users.defaultNotebookId} IS NULL`));
      }
      return [id];
    }

    if (!(await this.hasAccess(tx, userId, id))) throw new Rejection('forbidden');
    const { listType: _t, isTemplate: _i, ...mutable } = patch;
    if ((mutable.deleted !== undefined || mutable.visibility !== undefined) && existing.ownerId !== userId) throw new Rejection('owner_only');
    // Lists go to the archive first; only archived lists (and templates) can be deleted for good.
    if (mutable.deleted === true && !existing.deleted && !existing.isTemplate && !(mutable.archivedAt ?? existing.archivedAt))
      throw new Rejection('archive_first');
    const row = toListRow(existing);
    const applied = applyPatch(row, mutable, ts);
    if (applied.length === 0) return [];
    await tx
      .update(lists)
      .set({
        name: row.name,
        icon: row.icon,
        color: row.color,
        settings: row.settings,
        archivedAt: row.archivedAt,
        deleted: row.deleted,
        visibility: row.visibility,
        hlc: row.hlc,
        seq: nextSeq,
      })
      .where(eq(lists.id, id));
    // Private ↔ household: the household's members come or go (apply() notifies former members too).
    if (applied.includes('visibility')) await this.reconcileList(tx, id, { revive: true });
    return [id];
  }

  /**
   * Brings a list's household memberships in line with its visibility and household:
   * shared → every OIDC user of the household is a member (via "household");
   * private → those memberships end. Owner and link members are never touched.
   * `only` limits it to one user; `revive` brings back household members who
   * had left (only when the list is shared anew, not on every login).
   * Returns the users whose access changed.
   */
  private async reconcileList(tx: Tx, listId: string, opts: { only?: string; revive?: boolean } = {}): Promise<string[]> {
    const [list] = await tx.select().from(lists).where(eq(lists.id, listId));
    if (!list) return [];
    // Who should be on the list automatically: the own household (unless private) and households it was shared with.
    const wanted = new Map<string, 'household' | 'shared'>();
    if (!list.deleted) {
      const shared = await tx.select({ householdId: listHouseholds.householdId }).from(listHouseholds).where(eq(listHouseholds.listId, listId));
      const sharedIds = shared.map((h) => h.householdId).filter((id) => id !== list.householdId);
      if (sharedIds.length) {
        const rows = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(inArray(users.householdId, sharedIds), eq(users.isGuest, false)));
        for (const u of rows) wanted.set(u.id, 'shared');
      }
      if (list.visibility === 'household' && list.householdId) {
        const rows = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.householdId, list.householdId), eq(users.isGuest, false)));
        for (const u of rows) wanted.set(u.id, 'household');
      }
    }
    wanted.delete(list.ownerId);
    if (opts.only) for (const id of [...wanted.keys()]) if (id !== opts.only) wanted.delete(id);

    const changed: string[] = [];
    const current = await tx.select().from(listMembers).where(eq(listMembers.listId, listId));
    for (const m of current) {
      if (opts.only && m.userId !== opts.only) continue;
      if ((m.via === 'household' || m.via === 'shared') && !m.removed && !wanted.has(m.userId)) {
        await tx
          .update(listMembers)
          .set({ removed: true, seq: nextSeq })
          .where(and(eq(listMembers.listId, listId), eq(listMembers.userId, m.userId)));
        changed.push(m.userId);
      } else if ((m.via === 'household' || m.via === 'shared') && !m.removed && wanted.get(m.userId) !== m.via) {
        // Moved between the own and a shared household: still on the list, only the reason changes.
        await tx
          .update(listMembers)
          .set({ via: wanted.get(m.userId)!, seq: nextSeq })
          .where(and(eq(listMembers.listId, listId), eq(listMembers.userId, m.userId)));
      }
    }
    for (const [userId, via] of wanted) {
      const m = current.find((c) => c.userId === userId);
      if (!m) {
        await tx.insert(listMembers).values({ listId, userId, via });
        changed.push(userId);
      } else if (m.removed && (m.via === 'household' || m.via === 'shared') && opts.revive) {
        await tx
          .update(listMembers)
          .set({ removed: false, via, seq: nextSeq })
          .where(and(eq(listMembers.listId, listId), eq(listMembers.userId, userId)));
        changed.push(userId);
      }
    }
    await this.refreshSharing(tx, listId);
    return changed;
  }

  /** Keeps `lists.sharing` (the 🔗/👥 badge) in line with the members; a change reaches the devices as a list update. */
  private async refreshSharing(tx: Tx | Db, listId: string): Promise<void> {
    const [row] = await tx.execute<{ link: boolean; people: boolean; current: string | null }>(sql`
      SELECT
        EXISTS (SELECT 1 FROM list_members m WHERE m.list_id = l.id AND NOT m.removed AND m.via = 'link') AS link,
        (EXISTS (SELECT 1 FROM list_members m WHERE m.list_id = l.id AND NOT m.removed AND m.via IN ('shared', 'invite'))
          OR EXISTS (SELECT 1 FROM list_households h WHERE h.list_id = l.id AND h.household_id IS DISTINCT FROM l.household_id)) AS people,
        l.sharing AS current
      FROM lists l WHERE l.id = ${listId}`);
    if (!row) return;
    const sharing = row.link && row.people ? 'both' : row.link ? 'link' : row.people ? 'people' : null;
    if (sharing !== row.current) await tx.update(lists).set({ sharing, seq: nextSeq }).where(eq(lists.id, listId));
  }

  /** Shares a list with another household: its members (also future ones) are on it. Returns who changed. */
  shareWithHousehold(byUserId: string, listId: string, householdId: string): Promise<string[] | null> {
    return this.mutex.run(() =>
      this.db.transaction(async (tx) => {
        if (!(await this.hasAccess(tx, byUserId, listId))) return null;
        const [h] = await tx.select({ id: households.id }).from(households).where(eq(households.id, householdId));
        if (!h) return null;
        await tx.insert(listHouseholds).values({ listId, householdId, addedBy: byUserId }).onConflictDoNothing();
        return this.reconcileList(tx, listId, { revive: true });
      }),
    );
  }

  /** Ends sharing with a household; its members leave the list (unless invited by name or via the link). */
  unshareHousehold(listId: string, householdId: string): Promise<string[]> {
    return this.mutex.run(() =>
      this.db.transaction(async (tx) => {
        await tx.delete(listHouseholds).where(and(eq(listHouseholds.listId, listId), eq(listHouseholds.householdId, householdId)));
        return this.reconcileList(tx, listId);
      }),
    );
  }

  /** Puts one person (with an account, from any household) on a list. False if not allowed. */
  invite(byUserId: string, listId: string, userId: string): Promise<boolean> {
    return this.mutex.run(() =>
      this.db.transaction(async (tx) => {
        if (!(await this.hasAccess(tx, byUserId, listId))) return false;
        const [u] = await tx.select({ isGuest: users.isGuest }).from(users).where(eq(users.id, userId));
        if (!u || u.isGuest) return false;
        await tx
          .insert(listMembers)
          .values({ listId, userId, via: 'invite' })
          .onConflictDoUpdate({
            target: [listMembers.listId, listMembers.userId],
            set: { removed: false, via: 'invite', seq: nextSeq },
            setWhere: sql`${listMembers.removed} = true`,
          });
        await this.refreshSharing(tx, listId);
        return true;
      }),
    );
  }

  /** The households a list is shared with. */
  async sharedHouseholds(listId: string): Promise<{ id: string; name: string }[]> {
    return this.db
      .select({ id: households.id, name: households.name })
      .from(listHouseholds)
      .innerJoin(households, eq(households.id, listHouseholds.householdId))
      .where(eq(listHouseholds.listId, listId))
      .orderBy(households.name);
  }

  /**
   * Puts a user into a household (at login, from the OIDC tag). Their own lists
   * move with them; they see the shared lists of the new household and no longer
   * those of the old one. Returns everyone who must get a delta.
   */
  setHousehold(userId: string, householdId: string): Promise<Set<string>> {
    return this.mutex.run(() =>
      this.db.transaction(async (tx) => {
        const affected = new Set<string>([userId]);
        const [user] = await tx.select({ householdId: users.householdId, isGuest: users.isGuest }).from(users).where(eq(users.id, userId));
        if (!user || user.isGuest) return affected;
        const moved = user.householdId !== householdId;
        if (moved) {
          await tx.update(users).set({ householdId, seq: nextSeq }).where(eq(users.id, userId));
          await tx.update(lists).set({ householdId, seq: nextSeq }).where(eq(lists.ownerId, userId));
          await tx.update(customCategories).set({ householdId, seq: nextSeq }).where(eq(customCategories.ownerId, userId));
        }
        // Lists of both households (and the own ones) are brought in line.
        const touched = await tx
          .select({ id: lists.id })
          .from(lists)
          .where(
            and(
              eq(lists.deleted, false),
              sql`(${lists.householdId} = ${householdId} OR ${lists.ownerId} = ${userId} OR ${lists.id} IN (
                SELECT list_id FROM list_households WHERE household_id = ${householdId}) OR ${lists.id} IN (
                SELECT list_id FROM list_members WHERE user_id = ${userId} AND via IN ('household', 'shared')))`,
            ),
          );
        for (const l of touched) {
          const own = (await tx.select({ ownerId: lists.ownerId }).from(lists).where(eq(lists.id, l.id)))[0]?.ownerId === userId;
          // Own lists that moved: the whole new household comes in, the old one goes.
          // Other lists: only this user – and someone who left a list stays out unless they moved.
          const changed = await this.reconcileList(tx, l.id, own ? { revive: moved } : { only: userId, revive: moved });
          for (const id of changed) affected.add(id);
          if (moved && own) {
            const members = await tx.select({ userId: listMembers.userId }).from(listMembers).where(eq(listMembers.listId, l.id));
            for (const m of members) affected.add(m.userId);
          }
        }
        return affected;
      }),
    );
  }

  private async applyItem(tx: Tx, userId: string, id: string, patch: ItemPatch, ts: string): Promise<string[]> {
    const [existing] = await tx.select().from(listItems).where(eq(listItems.id, id)).for('update');
    const listId = existing?.listId ?? patch.listId;
    if (!listId) throw new Rejection('missing_list');
    if (!(await this.hasAccess(tx, userId, listId))) throw new Rejection('forbidden');
    const [list] = await tx.select({ isTemplate: lists.isTemplate, listType: lists.listType }).from(lists).where(eq(lists.id, listId));
    const isNote = list?.listType === 'note';
    const { listId: _l, personChecks, noteBase, ...rest } = patch;
    if (patch.checked || (personChecks && Object.values(personChecks).some(Boolean))) {
      // Templates only pre-fill new lists; nothing on them can be checked. Notes are never done.
      if (list?.isTemplate) throw new Rejection('template_not_checkable');
      if (isNote) throw new Rejection('note_not_checkable');
    }
    const effective: Partial<ItemRow> & { personChecks?: Record<string, boolean> } = { ...rest, ...(personChecks ? { personChecks } : {}) };
    if (patch.checked !== undefined) {
      effective.checkedBy = patch.checked ? userId : null;
      effective.checkedAt = patch.checked ? new Date().toISOString() : null;
    }
    /** Ticking the last person (or untick one) changes `checked` on its own: who and when then too. */
    const stampChecked = (row: ItemRow, was: boolean) => {
      if (patch.checked !== undefined || row.checked === was) return;
      row.checkedBy = row.checked ? userId : null;
      row.checkedAt = row.checked ? new Date().toISOString() : null;
      row.hlc.checkedBy = row.hlc.checkedAt = row.hlc.checked!;
    };

    if (!existing) {
      if (!patch.name) throw new Rejection('missing_name');
      const row: ItemRow = {
        id,
        listId,
        catalogItemId: null,
        name: patch.name,
        amounts: [],
        properties: [],
        note: null,
        categoryId: null,
        checked: false,
        checkedAt: null,
        checkedBy: null,
        position: patch.position ?? 'a0',
        optional: false,
        attributes: {},
        createdBy: userId,
        createdAt: new Date().toISOString(),
        deleted: false,
        mergedInto: null,
        hlc: {},
        seq: 0,
      };
      applyItemPatch(row, { listId, ...effective }, ts);
      stampChecked(row, false);

      // Two people added the same thing while offline: merge instead of duplicating.
      if (!row.checked && !row.deleted && !isNote) {
        const duplicate = await this.findDuplicate(tx, row);
        if (duplicate) {
          const target = toItemRow(duplicate);
          const mergeTs = this.clock.tick();
          applyPatch(target, { amounts: mergeAmounts(target.amounts, row.amounts), attributes: mergeSources(target.attributes, row.attributes) }, mergeTs);
          await tx
            .update(listItems)
            .set({ amounts: target.amounts, attributes: target.attributes, hlc: target.hlc, seq: nextSeq })
            .where(eq(listItems.id, target.id));
          applyPatch(row, { deleted: true }, mergeTs);
          row.mergedInto = target.id;
        }
      }
      await tx.insert(listItems).values({ ...row, createdAt: row.createdAt, seq: undefined });
      return [listId];
    }

    const row = toItemRow(existing);
    const was = row.checked;
    const settled = isNote && noteBase !== undefined && effective.note !== undefined && (await this.settleNote(tx, userId, row, noteBase, effective.note, ts));
    if (settled) delete effective.note;
    const applied = applyItemPatch(row, effective, ts);
    if (settled) applied.push('note');
    if (applied.length === 0) return [];
    stampChecked(row, was);
    const { id: _id, seq: _seq, createdAt: _c, ...fields } = row;
    await tx
      .update(listItems)
      .set({ ...fields, seq: nextSeq })
      .where(eq(listItems.id, id));
    return [listId];
  }

  /**
   * A note's text was changed, starting from `base`. Normally that is the text here, and the change goes on
   * top. If someone else changed it meanwhile, theirs stays and this one is kept as a "Konfliktkopie" next to
   * it – one copy per device, further changes made before it noticed go into the same copy. The text that
   * stays gets a new clock, so the device takes it over. Returns false if the usual rules are enough.
   */
  private async settleNote(tx: Tx, userId: string, row: ItemRow, base: string | null, text: string | null, ts: string): Promise<boolean> {
    const node = parseHlc(ts)?.node;
    const byThisDevice = (clock: string | undefined) => !!clock && parseHlc(clock)?.node === node;
    const current = row.note ?? '';
    // Sent twice (the answer got lost), or both wrote the same.
    if ((byThisDevice(row.hlc.note) && row.hlc.note! >= ts) || current === (text ?? '')) return false;
    if (current === (base ?? '')) {
      if ((row.hlc.note ?? '') < ts) return false;
      // Based on this very text, only its clock is newer (settled before): the change still counts.
      row.note = text;
      row.hlc.note = this.clock.tick();
      return true;
    }
    if (text) {
      const copies = (
        await tx
          .select()
          .from(listItems)
          .where(and(eq(listItems.listId, row.listId), sql`${listItems.attributes} ->> 'conflictOf' = ${row.id}`))
      ).map(toItemRow);
      const mine = copies.find((c) => byThisDevice(c.hlc.note) && (c.hlc.note! >= ts || (c.note ?? '') === (base ?? '')));
      if (!mine) {
        const suffix = ' (Konfliktkopie)';
        const name = `${row.name.slice(0, 120 - suffix.length)}${suffix}`;
        await tx.insert(listItems).values({
          ...row,
          id: randomUUID(),
          name,
          note: text,
          attributes: { conflictOf: row.id },
          createdBy: userId,
          createdAt: new Date().toISOString(),
          deleted: false,
          mergedInto: null,
          hlc: { note: ts, name: ts },
          seq: undefined,
        });
      } else if (mine.hlc.note! < ts) {
        await tx
          .update(listItems)
          .set({ note: text, hlc: { ...mine.hlc, note: ts }, seq: nextSeq })
          .where(eq(listItems.id, mine.id));
      }
    }
    row.hlc.note = this.clock.tick();
    return true;
  }

  private async findDuplicate(tx: Tx, row: ItemRow) {
    const candidates = await tx
      .select()
      .from(listItems)
      .where(
        and(
          eq(listItems.listId, row.listId),
          eq(listItems.checked, false),
          eq(listItems.deleted, false),
          ne(listItems.id, row.id),
          row.catalogItemId
            ? eq(listItems.catalogItemId, row.catalogItemId)
            : sql`lower(${listItems.name}) = lower(${row.name}) AND ${listItems.catalogItemId} IS NULL`,
        ),
      );
    // Packing lists: Anna's and Ben's T-Shirts (or different Packstücke) are not duplicates.
    return candidates.find((c) => sameProperties(c.properties, row.properties) && samePacking(packingInfo(c), packingInfo(row)));
  }

  private async applyMe(tx: Tx, userId: string, patch: MePatch, ts: string): Promise<void> {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!user) throw new Rejection('unknown_user');
    for (const id of [patch.defaultListId, patch.defaultNotebookId]) if (id && !(await this.hasAccess(tx, userId, id))) throw new Rejection('forbidden');
    const state = {
      defaultListId: user.defaultListId,
      defaultNotebookId: user.defaultNotebookId,
      categoryOrder: user.categoryOrder,
      listOrder: user.listOrder,
      sectionOrder: user.sectionOrder,
      hlc: { ...user.hlc },
    };
    if (applyPatch(state, patch, ts).length === 0) return;
    await tx
      .update(users)
      .set({
        defaultListId: state.defaultListId,
        defaultNotebookId: state.defaultNotebookId,
        categoryOrder: state.categoryOrder,
        listOrder: state.listOrder,
        sectionOrder: state.sectionOrder,
        hlc: state.hlc,
        seq: nextSeq,
      })
      .where(eq(users.id, userId));
  }

  /**
   * Sorts a new free-text entry into a category the server found (by name or by Claude). Only while it has
   * none; the field keeps the entry's creation time, so anything a person chose (now or offline) wins.
   * Returns the list id, or null if the entry was taken care of meanwhile.
   */
  suggestCategory(itemId: string, categoryId: string): Promise<string | null> {
    return this.mutex.run(async () => {
      const [row] = await this.db
        .select({ listId: listItems.listId, hlc: listItems.hlc })
        .from(listItems)
        .where(and(eq(listItems.id, itemId), sql`${listItems.categoryId} IS NULL`, eq(listItems.deleted, false)));
      if (!row) return null;
      const ts = row.hlc.categoryId ?? row.hlc.name ?? this.clock.tick();
      await this.db
        .update(listItems)
        .set({ categoryId, hlc: { ...row.hlc, categoryId: ts }, seq: nextSeq })
        .where(eq(listItems.id, itemId));
      return row.listId;
    });
  }

  /**
   * Keeps the history short: per shopping, memo and todo list only the newest `keep` checked entries stay,
   * older ones are deleted (soft, so clients drop them on the next sync). Packing lists and templates stay
   * untouched; the catalog and learned categories are not affected. Returns the members to notify.
   */
  pruneDone(keep = DONE_KEEP): Promise<Set<string>> {
    return this.mutex.run(async () => {
      const ts = this.clock.tick();
      const rows = await this.db.execute<{ list_id: string }>(sql`
        UPDATE list_items SET deleted = true, hlc = hlc || jsonb_build_object('deleted', ${ts}::text), seq = nextval('sync_seq')
        WHERE id IN (
          SELECT id FROM (
            SELECT i.id, row_number() OVER (PARTITION BY i.list_id ORDER BY i.checked_at DESC NULLS LAST, i.seq DESC) AS n
            FROM list_items i JOIN lists l ON l.id = i.list_id
            WHERE i.checked AND NOT i.deleted AND NOT l.deleted AND NOT l.is_template AND l.list_type IN ('shopping', 'memo', 'todo')
          ) ranked WHERE n > ${keep}
        )
        RETURNING list_id`);
      const listIds = [...new Set(rows.map((r) => r.list_id))];
      if (!listIds.length) return new Set<string>();
      const members = await this.db
        .select({ userId: listMembers.userId })
        .from(listMembers)
        .where(and(inArray(listMembers.listId, listIds), eq(listMembers.removed, false)));
      return new Set(members.map((m) => m.userId));
    });
  }

  /**
   * Recurring checklists: entries checked before the start of the list's current period (day, week from
   * Monday, month – Berlin time) are open again. Stateless, so a missed run catches up. Returns the members to notify.
   */
  resetRecurring(now = new Date()): Promise<Set<string>> {
    return this.mutex.run(async () => {
      const due = await this.db
        .select()
        .from(lists)
        .where(
          and(
            eq(lists.deleted, false),
            eq(lists.isTemplate, false),
            sql`${lists.archivedAt} IS NULL`,
            eq(lists.listType, 'todo'),
            sql`${lists.settings} ->> 'reset' IN ('daily', 'weekly', 'monthly')`,
          ),
        );
      const touched: string[] = [];
      for (const list of due) {
        const every = listReset(toListRow(list));
        if (!every) continue;
        const ts = this.clock.tick();
        const stamp = { checked: ts, checkedAt: ts, checkedBy: ts, attributes: ts };
        const start = resetPeriodStart(every, now).toISOString();
        const rows = await this.db
          .update(listItems)
          .set({
            checked: false,
            checkedAt: null,
            checkedBy: null,
            // Multi-person items: everyone open again (their clocks move on, so older ticks do not come back).
            // …and back to the list's default status (a daily task starts the day as new again).
            attributes: sql`${listItems.attributes} - 'done' - 'doneAt' - 'status'`,
            hlc: sql`${listItems.hlc} || ${JSON.stringify(stamp)}::jsonb || coalesce((SELECT jsonb_object_agg('done:' || lower(p), ${ts}::text) FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(${listItems.attributes} -> 'persons') = 'array' THEN ${listItems.attributes} -> 'persons' ELSE '[]'::jsonb END) AS p), '{}'::jsonb)`,
            seq: nextSeq,
          })
          .where(
            and(
              eq(listItems.listId, list.id),
              eq(listItems.deleted, false),
              sql`((${listItems.checked} AND ${listItems.checkedAt} < ${start}) OR (NOT ${listItems.checked} AND ${listItems.attributes} ->> 'doneAt' < ${start}))`,
            ),
          )
          .returning({ id: listItems.id });
        if (rows.length) touched.push(list.id);
      }
      if (!touched.length) return new Set<string>();
      const members = await this.db
        .select({ userId: listMembers.userId })
        .from(listMembers)
        .where(and(inArray(listMembers.listId, touched), eq(listMembers.removed, false)));
      return new Set(members.map((m) => m.userId));
    });
  }

  /** Adds the user to a list (opening its link). Returns false if the list is gone. */
  join(userId: string, listId: string): Promise<boolean> {
    return this.mutex.run(async () => {
      const [list] = await this.db.select({ deleted: lists.deleted }).from(lists).where(eq(lists.id, listId));
      if (!list || list.deleted) return false;
      await this.db
        .insert(listMembers)
        .values({ listId, userId })
        .onConflictDoUpdate({
          target: [listMembers.listId, listMembers.userId],
          set: { removed: false, seq: nextSeq },
          setWhere: sql`${listMembers.removed} = true`,
        });
      await this.refreshSharing(this.db, listId);
      return true;
    });
  }

  /** Removes a member; the owner cannot leave their own list. */
  leave(userId: string, listId: string): Promise<'ok' | 'owner' | 'not_member'> {
    return this.mutex.run(async () => {
      const [list] = await this.db.select({ ownerId: lists.ownerId }).from(lists).where(eq(lists.id, listId));
      if (!list) return 'not_member';
      if (list.ownerId === userId) return 'owner';
      const updated = await this.db
        .update(listMembers)
        .set({ removed: true, seq: nextSeq })
        .where(and(eq(listMembers.listId, listId), eq(listMembers.userId, userId), eq(listMembers.removed, false)))
        .returning({ listId: listMembers.listId });
      if (updated.length) {
        // Unset the main list (or default notebook) if it was this one.
        await this.db
          .update(users)
          .set({ defaultListId: null, seq: nextSeq })
          .where(and(eq(users.id, userId), eq(users.defaultListId, listId)));
        await this.db
          .update(users)
          .set({ defaultNotebookId: null, seq: nextSeq })
          .where(and(eq(users.id, userId), eq(users.defaultNotebookId, listId)));
      }
      if (updated.length) await this.refreshSharing(this.db, listId);
      return updated.length ? 'ok' : 'not_member';
    });
  }

  setDefaultList(userId: string, listId: string): Promise<void> {
    return this.mutex.run(async () => {
      await this.db.update(users).set({ defaultListId: listId, seq: nextSeq }).where(eq(users.id, userId));
    });
  }

  async isMember(userId: string, listId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ removed: listMembers.removed })
      .from(listMembers)
      .where(and(eq(listMembers.listId, listId), eq(listMembers.userId, userId)));
    return !!row && !row.removed;
  }

  /** Everything the user has not seen since `since`. */
  pull(userId: string, since: number): Promise<ChangeSet> {
    return this.mutex.run(() => this.pullUnlocked(userId, since));
  }

  /** Renames the user's household; returns its members (to notify), or null for guests. */
  renameHousehold(userId: string, name: string): Promise<Set<string> | null> {
    return this.mutex.run(async () => {
      const [user] = await this.db.select({ householdId: users.householdId, isGuest: users.isGuest }).from(users).where(eq(users.id, userId));
      if (!user?.householdId || user.isGuest) return null;
      await this.db.update(households).set({ name }).where(eq(households.id, user.householdId));
      // The name travels with "me": a new sequence makes every member's devices fetch it.
      const members = await this.db.update(users).set({ seq: nextSeq }).where(eq(users.householdId, user.householdId)).returning({ id: users.id });
      return new Set(members.map((m) => m.id));
    });
  }

  /** Name of a household and whether it is the owner household. */
  async householdInfo(id: string | null): Promise<{ name: string | null; owner: boolean }> {
    if (!id) return { name: null, owner: false };
    const [h] = await this.db.select({ name: households.name, key: households.key }).from(households).where(eq(households.id, id));
    return { name: h?.name ?? null, owner: this.ownerGroup && h?.key === '' };
  }

  private async meOf(me: typeof users.$inferSelect) {
    const h = await this.householdInfo(me.householdId);
    return toMe(me, h.name, h.owner);
  }

  /** The owner household's id (only with an owner group). */
  async ownerHouseholdId(): Promise<string | null> {
    if (!this.ownerGroup) return null;
    const [h] = await this.db.select({ id: households.id }).from(households).where(eq(households.key, ''));
    return h?.id ?? null;
  }

  async pullUnlocked(userId: string, since: number): Promise<ChangeSet> {
    const db = this.db;
    const seq = await currentSeq(db);
    const memberships = await db.select().from(listMembers).where(eq(listMembers.userId, userId));
    const active = memberships.filter((m) => !m.removed).map((m) => m.listId);
    const fresh = new Set(memberships.filter((m) => !m.removed && (since === 0 || m.seq > since)).map((m) => m.listId));
    const removedLists = memberships.filter((m) => m.removed && m.seq > since).map((m) => m.listId);

    const listRows = active.length
      ? await db
          .select()
          .from(lists)
          .where(and(inArray(lists.id, active), since === 0 ? undefined : gt(lists.seq, since)))
      : [];
    // Newly visible lists are sent in full, regardless of their row sequence.
    const missing = [...fresh].filter((id) => !listRows.some((l) => l.id === id));
    if (missing.length) listRows.push(...(await db.select().from(lists).where(inArray(lists.id, missing))));

    const known = active.filter((id) => !fresh.has(id));
    const itemRows = [
      ...(fresh.size
        ? await db
            .select()
            .from(listItems)
            .where(and(inArray(listItems.listId, [...fresh]), eq(listItems.deleted, false)))
        : []),
      ...(known.length
        ? await db
            .select()
            .from(listItems)
            .where(and(inArray(listItems.listId, known), gt(listItems.seq, since)))
        : []),
    ];

    const lists_ = listRows.map(toListRow);
    for (const l of lists_) if (l.deleted) removedLists.push(l.id);

    const memberIds = active.length ? await db.selectDistinct({ userId: listMembers.userId }).from(listMembers).where(inArray(listMembers.listId, active)) : [];
    const ids = [...new Set([userId, ...memberIds.map((m) => m.userId)])];
    const userRows = await db.select().from(users).where(inArray(users.id, ids));
    const me = userRows.find((u) => u.id === userId);

    // Categories are few: whenever what the user sees may have shifted (first sync, new lists,
    // another household), all of them are sent; otherwise only the changed ones.
    const categoriesFull = since === 0 || fresh.size > 0 || removedLists.length > 0 || (!!me && me.seq > since);
    const categoryRows = await db
      .select()
      .from(customCategories)
      .where(and(this.categoriesOf(userId, me?.householdId ?? null), categoriesFull ? eq(customCategories.deleted, false) : gt(customCategories.seq, since)));

    return {
      lists: lists_.filter((l) => !l.deleted),
      items: itemRows.map(toItemRow),
      removedLists,
      users: userRows.map(toUserInfo),
      categories: categoryRows.map(toCategoryRow),
      ...(categoriesFull ? { categoriesFull: true } : {}),
      me: me && (since === 0 || me.seq > since) ? await this.meOf(me) : undefined,
      seq,
    };
  }
}
