import { comparePositions } from '@shopping/shared';
import { mobile } from '../../places';
import {
  dueOf,
  generateKeyBetween,
  isoDate,
  formatDue,
  itemPersons,
  itemStatus,
  itemUrl,
  itemPlaces,
  itemFiles,
  placeLabel,
  placeUrl,
  listDefaultStatus,
  listStatuses,
  kanbanShowsDone,
  packingInfo,
  peopleLabel,
  withStatus,
  type CatalogIndex,
  type ItemRow,
  type ListRow,
} from '@shopping/shared';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { setChecked, updateItem } from '../../actions';
import { entryKeys, focusItem } from '../../keyboard';
import { useLinkDrop } from '../../linkDrop';
import { selectedOr, useSelection } from '../../selection';
import { listAt, markList } from '../../listDrop';
import { moveAndTell } from '../MoveDialog';
import { PeopleDots, PersonCheckDialog } from '../People';
import { TaskAdd, TaskHeader } from './TaskTable';
import { useRefSummaries } from '../../refs';
import { RefChips } from '../RefChips';

interface Props {
  list: ListRow;
  items: ItemRow[];
  index: CatalogIndex;
  selected: string | null;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  viewSwitch?: React.ReactNode;
  /** Columns: the list's statuses (Kanban) or the days the tasks are due (Kalender). */
  by?: 'status' | 'day';
  /**
   * Phones: one column (almost) the width of the screen, swiped sideways, with a row of tabs to jump. A tap
   * opens the task; a long press picks the card up to drag it (the board scrolls along at the edges).
   */
  compact?: boolean;
}

/** Phones: how long to press before a card can be dragged (shorter is a tap or the start of a swipe). */
const LONG_PRESS_MS = 350;
/** Phones: how close to an edge the finger has to be for the board to scroll along. */
const EDGE = 48;

/** The column under a point, and before which card (the dragged one not counted). */
function dropAt(x: number, y: number, dragId: string): { column: string; index: number } | null {
  // Right on a column – or below a short one: the column at that x (an empty column is short).
  const col =
    (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('[data-column]') ??
    [...document.querySelectorAll<HTMLElement>('.kanban > [data-column]')].find((c) => {
      const r = c.getBoundingClientRect();
      return r.left <= x && x <= r.right && y >= r.top;
    });
  if (!col) return null;
  const cards = [...col.querySelectorAll<HTMLElement>('[data-item-id]')].filter((c) => c.dataset.itemId !== dragId);
  const index = cards.filter((c) => {
    const r = c.getBoundingClientRect();
    return r.top + r.height / 2 < y;
  }).length;
  return { column: col.dataset.column ?? '', index };
}

const DONE = '__done__';
/** Kalender: the column for tasks without a date. */
const NO_DAY = '__none__';
/** Kalender while dragging: gaps up to this many days open up, so a card can go to any day in between. */
const GAP_OPEN = 7;

const dateOf = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
};
const shiftDay = (iso: string, n: number) => {
  const d = dateOf(iso);
  d.setDate(d.getDate() + n);
  return isoDate(d);
};
const daysBetween = (a: string, b: string) => Math.round((dateOf(b).getTime() - dateOf(a).getTime()) / 86_400_000);

/** Days that have a name of their own (fixed dates only). */
const NAMED_DAYS: Record<string, string> = {
  '01-01': 'Neujahr',
  '05-01': 'Tag der Arbeit',
  '10-03': 'Tag der Dt. Einheit',
  '12-24': 'Heiligabend',
  '12-25': '1. Weihnachtstag',
  '12-26': '2. Weihnachtstag',
  '12-31': 'Silvester',
};

/** "Mi 24.12." and below it "Heute" / "Heiligabend". */
function dayTitle(iso: string, today: string): { title: string; sub: string | null } {
  const d = dateOf(iso);
  const title = d.toLocaleDateString('de-DE', {
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
    ...(d.getFullYear() !== dateOf(today).getFullYear() ? { year: 'numeric' } : {}),
  });
  const diff = daysBetween(today, iso);
  const rel = diff === 0 ? 'Heute' : diff === 1 ? 'Morgen' : diff === -1 ? 'Gestern' : null;
  const named = NAMED_DAYS[iso.slice(5)] ?? null;
  return { title, sub: [rel, named].filter(Boolean).join(' · ') || null };
}

interface Column {
  id: string;
  title: string;
  sub?: string | null;
  items: ItemRow[];
  cls?: string;
  /** Kalender: days left out before this column. */
  gap?: number;
}
/** The done column shows the latest ones; older ones stay in the table. */
const DONE_SHOWN = 30;

/** The attributes with another due date (null: none). */
function withDue(attributes: Record<string, unknown>, due: string | null): Record<string, unknown> {
  const next = { ...attributes };
  if (due) next.due = due;
  else delete next.due;
  return next;
}

/**
 * Kanban (lists with statuses): one column per status, optionally "Erledigt" last. As Kalender (`by="day"`)
 * one column per day something is due – empty days are left out (a narrow gap says how many), "Ohne Datum"
 * comes first. Dragging a card onto a day sets its date; while dragging, short gaps open up. Drag a card to another
 * column or place (Alt + arrow keys do the same), Space ticks off; a click selects, double click / Enter
 * opens the details.
 */
export function KanbanBoard({ list, items, index, selected, onSelect, onOpen, viewSwitch, by = 'status', compact = false }: Props) {
  const byDay = by === 'day';
  const today = isoDate(new Date());
  const statuses = listStatuses(list);
  const picked = useSelection();
  const refSums = useRefSummaries(items);
  const showDone = kanbanShowsDone(list);
  const defaultStatus = listDefaultStatus(list, statuses);
  /** Where a dragged card would land: the column and the place in it. */
  const [over, setOver] = useState<{ column: string; index: number } | null>(null);
  const linkDrop = useLinkDrop(list.id, items);
  /**
   * Dragging with the mouse (or a pen): own pointer handling instead of the browser's drag and drop,
   * which in Chrome can report the previously dragged card after cards moved columns.
   */
  /** `column`: where the card was picked up. */
  type Drag = { id: string; column?: string; x: number; y: number; dx: number; dy: number; width: number };
  const pending = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragged = useRef(false);
  const [checking, setChecking] = useState<string | null>(null);
  /** A card moved by keyboard: give it the focus back after it was re-drawn. */
  // Several updates can follow one move (the local write, then the server's answer); the card may be
  // re-drawn by any of them. So for a moment: whenever the focus got lost, put it back on the card.
  const refocus = useRef<{ id: string; until: number } | null>(null);
  useEffect(() => {
    const r = refocus.current;
    if (!r) return;
    if (Date.now() > r.until) {
      refocus.current = null;
      return;
    }
    const active = document.activeElement;
    if (!active || active === document.body || (active as HTMLElement).dataset?.itemId === r.id) focusItem(r.id);
  }, [items]);

  const dragging = !!drag;
  const columns = useMemo(() => {
    const done = items.filter((i) => i.checked).sort((a, b) => (b.checkedAt ?? '').localeCompare(a.checkedAt ?? ''));
    const open = items.filter((i) => !i.checked);
    const byPosition = (a: ItemRow, b: ItemRow) => comparePositions(a.position, b.position);
    if (!byDay) {
      const byStatus = new Map<string, ItemRow[]>(statuses.map((s) => [s.id, []]));
      for (const i of open) byStatus.get(itemStatus(i, statuses, defaultStatus)!.id)!.push(i);
      // Open columns in the hand-made order (drag a card up or down); new ones come last.
      const cols: Column[] = statuses.map((s) => ({ id: s.id, title: s.name, items: byStatus.get(s.id)!.sort(byPosition) }));
      return { open: cols, done };
    }
    // Kalender: a column for each day something is due – days without anything are left out.
    const byDate = new Map<string, ItemRow[]>();
    const undated: ItemRow[] = [];
    for (const i of open) {
      const due = dueOf(i);
      if (due) byDate.set(due, [...(byDate.get(due) ?? []), i]);
      else undated.push(i);
    }
    let days = [...byDate.keys()].sort();
    if (dragging) {
      // While dragging, short gaps open up and a day after the last one is there: somewhere to drop.
      if (!days.length) days = [today];
      const all = new Set(days);
      for (let k = 1; k < days.length; k++) {
        const gap = daysBetween(days[k - 1]!, days[k]!);
        if (gap > 1 && gap <= GAP_OPEN) for (let n = 1; n < gap; n++) all.add(shiftDay(days[k - 1]!, n));
      }
      all.add(shiftDay(days[days.length - 1]!, 1));
      days = [...all].sort();
    }
    const cols: Column[] = [];
    if (undated.length || dragging) cols.push({ id: NO_DAY, title: 'Ohne Datum', items: undated.sort(byPosition), cls: 'kanban-col--undated' });
    days.forEach((day, k) => {
      const { title, sub } = dayTitle(day, today);
      cols.push({
        id: day,
        title,
        sub,
        items: (byDate.get(day) ?? []).sort(byPosition),
        cls: day === today ? 'kanban-col--today' : day < today ? 'kanban-col--past' : undefined,
        gap: k > 0 ? daysBetween(days[k - 1]!, day) - 1 : 0,
      });
    });
    return { open: cols, done };
  }, [items, list.settings, byDay, dragging, today]);

  /** Into a column (at a place in it): status, done/open and order as one change. */
  const moveTo = (item: ItemRow, column: string, index?: number) => {
    if (column === DONE) {
      if (item.checked) return;
      if (itemPersons(item).length) return setChecking(item.id);
      return void setChecked(item, true);
    }
    const attributes = byDay ? withDue(item.attributes, column === NO_DAY ? null : column) : withStatus(item.attributes, column, statuses, defaultStatus);
    const same = JSON.stringify(attributes) === JSON.stringify(item.attributes);
    let position: string | undefined;
    if (index !== undefined) {
      const cards = columns.open.find((c) => c.id === column)?.items ?? [];
      const others = cards.filter((c) => c.id !== item.id);
      const at = Math.max(0, Math.min(index, others.length));
      const unchanged = !item.checked && cards.indexOf(item) === at && same;
      if (!unchanged) {
        try {
          position = generateKeyBetween(others[at - 1]?.position ?? null, others[at]?.position ?? null);
        } catch {
          // Two entries with the same place (old data): leave the order as it is.
        }
      }
    }
    if (!item.checked && same && !position) return;
    void updateItem(item.id, { ...(item.checked ? { checked: false } : {}), ...(same ? {} : { attributes }), ...(position ? { position } : {}) });
  };
  /** Phones: a finger resting on a card – it becomes a drag once the press is long enough. */
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const endPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  const board = useRef<HTMLDivElement>(null);
  /**
   * A column that must stay where it is on screen while columns come and go (Kalender: "Ohne Datum" and the
   * days in short gaps appear while dragging and go again afterwards).
   */
  const anchor = useRef<{ column: string; left: number; until: number } | null>(null);
  const columnEl = (id: string) => board.current?.querySelector<HTMLElement>(`:scope > [data-column="${CSS.escape(id)}"]`) ?? null;
  const holdColumn = (id: string | undefined) => {
    const el = id ? columnEl(id) : null;
    anchor.current = el && id ? { column: id, left: el.getBoundingClientRect().left, until: Date.now() + 2000 } : null;
  };
  useLayoutEffect(() => {
    const a = anchor.current;
    if (!a || Date.now() > a.until) return void (anchor.current = null);
    // A day that only showed while dragging comes back once the move is saved: wait for it.
    const el = columnEl(a.column);
    if (!el || !board.current) return;
    board.current.scrollLeft += el.getBoundingClientRect().left - a.left;
    anchor.current = null;
  }, [columns]);
  /** Where the finger/pointer is while dragging (for scrolling along at the edges). */
  const pointer = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      // Moved before the long press was over: a swipe or scroll, no drag.
      if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 8) endPress();
      const p = pending.current;
      if (!p) return;
      pointer.current = { x: e.clientX, y: e.clientY };
      if (!dragged.current && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return;
      if (!dragged.current) holdColumn(p.column);
      dragged.current = true;
      setDrag({ ...p, x: e.clientX, y: e.clientY });
      // Over a list in the sidebar: into that list; else a column of the board.
      const toList = listAt(e.clientX, e.clientY, list.id);
      markList(toList?.el ?? null);
      setOver(toList ? null : dropAt(e.clientX, e.clientY, p.id));
    };
    const onUp = (e: PointerEvent) => {
      endPress();
      pointer.current = null;
      const p = pending.current;
      pending.current = null;
      if (p && dragged.current) {
        const toList = listAt(e.clientX, e.clientY, list.id);
        markList(null);
        if (toList) void moveAndTell(selectedOr(p.id), toList);
        else {
          const target = dropAt(e.clientX, e.clientY, p.id);
          const item = items.find((i) => i.id === p.id);
          if (item && target) {
            // The column it went to stays in view when the extra ones go.
            holdColumn(target.column);
            moveTo(item, target.column, target.column === DONE ? undefined : target.index);
            // The other selected cards come along (at the end of that column).
            for (const id of selectedOr(p.id)) {
              const other = id !== p.id ? items.find((i) => i.id === id) : undefined;
              if (other) moveTo(other, target.column);
            }
          }
        }
      }
      setDrag(null);
      setOver(null);
      // The click after a drag must not count; reset after it fired.
      setTimeout(() => (dragged.current = false), 0);
    };
    // The browser took the gesture over (or the call came in): no drop.
    const onCancel = () => {
      endPress();
      pointer.current = null;
      pending.current = null;
      markList(null);
      setDrag(null);
      setOver(null);
      setTimeout(() => (dragged.current = false), 0);
    };
    // Phones: while a card is picked up, the finger moves the card, not the page.
    const onTouchMove = (e: TouchEvent) => {
      if (pending.current && dragged.current) e.preventDefault();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('touchmove', onTouchMove);
    };
  }, [items, list.settings, columns]);

  // While dragging near an edge: the board scrolls sideways (the next column comes in), the page up or down.
  useEffect(() => {
    if (!dragging) return;
    let frame = 0;
    // A card picked up near an edge must not scroll away at once: only after the finger was away from it.
    let armedX = false;
    let armedY = false;
    const step = () => {
      const at = pointer.current;
      const el = board.current;
      const p = pending.current;
      if (at && el && p) {
        const r = el.getBoundingClientRect();
        const dx = at.x < r.left + EDGE ? -1 : at.x > r.right - EDGE ? 1 : 0;
        const dy = at.y < EDGE ? -1 : at.y > window.innerHeight - EDGE ? 1 : 0;
        armedX ||= dx === 0 || Math.abs(at.x - p.x) > EDGE;
        armedY ||= dy === 0 || Math.abs(at.y - p.y) > EDGE;
        const sx = armedX ? dx : 0;
        const sy = armedY ? dy : 0;
        if (sx) el.scrollLeft += sx * 8;
        if (sy) window.scrollBy(0, sy * 10);
        if (sx || sy) setOver(dropAt(at.x, at.y, p.id));
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [dragging]);

  // Phones: the tabs follow the column in view; the Kalender starts at today (or the next day with tasks).
  const [current, setCurrent] = useState<string | null>(null);
  const columnsIn = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(':scope > [data-column]')];
  const onBoardScroll = () => {
    const el = board.current;
    if (!compact || !el) return;
    const left = el.getBoundingClientRect().left;
    let best: HTMLElement | undefined;
    for (const c of columnsIn(el)) if (!best || Math.abs(c.getBoundingClientRect().left - left) < Math.abs(best.getBoundingClientRect().left - left)) best = c;
    setCurrent(best?.dataset.column ?? null);
  };
  const jumpTo = (id: string, smooth = true) => {
    const el = board.current;
    const col = el && columnsIn(el).find((c) => c.dataset.column === id);
    if (!el || !col) return;
    el.scrollTo({ left: el.scrollLeft + col.getBoundingClientRect().left - el.getBoundingClientRect().left, behavior: smooth ? 'smooth' : 'auto' });
    setCurrent(id);
  };
  // The tab of the column in view stays visible (many days in the Kalender).
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    const tab = current && tabs.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(current)}"]`);
    if (tab && tabs.current) tabs.current.scrollTo({ left: tab.offsetLeft - tabs.current.offsetLeft - 16, behavior: 'smooth' });
  }, [current]);
  useEffect(() => {
    if (!compact) return;
    if (byDay) {
      const first = columns.open.find((c) => c.id !== NO_DAY && c.id >= today) ?? columns.open[columns.open.length - 1];
      if (first) return jumpTo(first.id, false);
    }
    onBoardScroll();
    // Only when the board is shown (or the list changes) – not on every change of a task.
  }, [compact, list.id, byDay]);

  const toggle = (item: ItemRow) => {
    if (!item.checked) return moveTo(item, DONE);
    if (byDay) return void setChecked(item, false);
    moveTo(item, defaultStatus!.id);
  };

  /** Alt + arrow keys: ←/→ into the neighbouring column, ↑/↓ one place up or down. The card keeps the focus. */
  const moveByKey = (item: ItemRow, key: string) => {
    const ids = [...statuses.map((s) => s.id), ...(showDone ? [DONE] : [])];
    const columnOf = (it: ItemRow) => (it.checked ? DONE : byDay ? (dueOf(it) ?? NO_DAY) : itemStatus(it, statuses, defaultStatus)!.id);
    const here = columnOf(item);
    if (byDay && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      // Kalender: a day earlier or later (also onto days not shown yet); without a date → today.
      for (const id of selectedOr(item.id)) {
        const it = items.find((i) => i.id === id);
        if (!it || it.checked) continue;
        const due = dueOf(it);
        if (!due) {
          if (key === 'ArrowRight') moveTo(it, today);
        } else moveTo(it, shiftDay(due, key === 'ArrowRight' ? 1 : -1));
      }
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      // Several selected: each one a column further.
      for (const id of selectedOr(item.id)) {
        const it = items.find((i) => i.id === id);
        if (!it) continue;
        const from = columnOf(it);
        const target = ids[ids.indexOf(from) + (key === 'ArrowRight' ? 1 : -1)];
        if (target !== undefined) moveTo(it, target);
      }
    } else if (here !== DONE) {
      const cards = columns.open.find((c) => c.id === here)?.items ?? [];
      const at = cards.indexOf(item) + (key === 'ArrowDown' ? 1 : -1);
      if (at < 0 || at >= cards.length) return;
      moveTo(item, here, at);
    }
    // The card is re-drawn in its new place once the change is in: focus it there (see the effect below).
    refocus.current = { id: item.id, until: Date.now() + 1500 };
  };

  const card = (item: ItemRow) => {
    const due = dueOf(item);
    // Kalender: the column is the date; only done cards still say when they were due.
    const fmt = due && (!byDay || item.checked) ? formatDue(due) : null;
    const status = byDay && statuses.length && !item.checked ? itemStatus(item, statuses, defaultStatus) : null;
    const area = packingInfo(item).container;
    const url = itemUrl(item);
    const place = itemPlaces(item)[0];
    const files = itemFiles(item);
    const keys = entryKeys(
      () => toggle(item),
      () => onOpen(item.id),
    );
    return (
      <article
        key={item.id}
        data-item-id={item.id}
        tabIndex={0}
        className={`kanban-card${item.id === selected ? ' kanban-card--selected' : ''}${picked.has(item.id) ? ' is-picked' : ''}${item.checked ? ' kanban-card--done' : ''}${drag?.id === item.id ? ' kanban-card--dragging' : ''}`}
        aria-selected={item.id === selected}
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest('a')) return;
          const r = e.currentTarget.getBoundingClientRect();
          const column = e.currentTarget.closest<HTMLElement>('[data-column]')?.dataset.column;
          const start = { id: item.id, column, x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, width: r.width };
          if (e.pointerType !== 'touch') {
            pending.current = start;
            return;
          }
          // Touch: only on phones, and only after a long press (a short one is a tap, a moving one a swipe).
          if (!compact) return;
          endPress();
          press.current = {
            x: e.clientX,
            y: e.clientY,
            timer: setTimeout(() => {
              press.current = null;
              pending.current = start;
              holdColumn(start.column);
              dragged.current = true;
              pointer.current = { x: start.x, y: start.y };
              navigator.vibrate?.(15);
              setDrag(start);
            }, LONG_PRESS_MS),
          };
        }}
        onContextMenu={(e) => {
          // The long press is for dragging, not for the browser's menu.
          if (compact) e.preventDefault();
        }}
        onFocus={() => !compact && onSelect(item.id)}
        onClick={() => {
          if (dragged.current) return;
          if (compact) onOpen(item.id);
          else onSelect(item.id);
        }}
        onDoubleClick={() => onOpen(item.id)}
        onKeyDown={(e) => {
          if (e.altKey && e.key.startsWith('Arrow')) {
            e.preventDefault();
            moveByKey(item, e.key);
          } else keys.onKeyDown(e);
        }}
        onKeyUp={keys.onKeyUp}
      >
        <div className="kanban-card__title">{item.name}</div>
        {item.note && <div className="kanban-card__note">{item.note}</div>}
        {(fmt || status || area || url || place || files.length || itemPersons(item).length || peopleLabel(item) || refSums.has(item.id)) && (
          <div className="kanban-card__meta">
            {status && <span className="kanban-card__status">{status.name}</span>}
            <RefChips summaries={refSums.get(item.id)} />
            {fmt && (
              <span className={`kanban-card__due${fmt.overdue && !item.checked ? ' work-row__due--overdue' : fmt.today ? ' work-row__due--today' : ''}`}>
                {fmt.label}
              </span>
            )}
            {area && <span className="work-tag">{area}</span>}
            {itemPersons(item).length ? <PeopleDots item={item} /> : peopleLabel(item) ? <span className="muted">{peopleLabel(item)}</span> : null}
            {url && (
              <a href={url} target="_blank" rel="noopener noreferrer" tabIndex={-1} title={url} onClick={(e) => e.stopPropagation()} aria-label="Link öffnen">
                ↗
              </a>
            )}
            {place && (
              <a
                href={placeUrl(place, mobile)}
                target="_blank"
                rel="noopener noreferrer"
                tabIndex={-1}
                title={placeLabel(place)}
                onClick={(e) => e.stopPropagation()}
                aria-label="Ort öffnen"
              >
                📍
              </a>
            )}
            {files.length > 0 && (
              <span className="work-files" title={files.map((f) => f.name).join(', ')} aria-label={`${files.length} Datei${files.length > 1 ? 'en' : ''}`}>
                📎
              </span>
            )}
          </div>
        )}
      </article>
    );
  };

  /** The cards of a column, with a mark where the dragged card would go (open columns only). */
  const withDropMark = (id: string, cards: ItemRow[]): (ItemRow | 'drop')[] => {
    if (!drag || over?.column !== id || id === DONE) return cards;
    const out: (ItemRow | 'drop')[] = [];
    let n = 0;
    for (const c of cards) {
      if (c.id !== drag.id && n++ === over.index) out.push('drop');
      out.push(c);
    }
    if (!out.includes('drop')) out.push('drop');
    return out;
  };

  const column = (id: string, title: string, cards: ItemRow[], extra?: React.ReactNode, cls?: string, sub?: string | null) => (
    <section
      key={id || 'open'}
      className={`kanban-col${over?.column === id ? ' kanban-col--over' : ''}${id === DONE ? ' kanban-col--done' : ''}${cls ? ` ${cls}` : ''}`}
      aria-label={sub ? `${title}, ${sub}` : title}
      data-column={id}
    >
      <h2 className="kanban-col__title">
        {title} <span className="kanban-col__count">{id === DONE ? columns.done.length : cards.length}</span>
        {sub && <span className="kanban-col__sub">{sub}</span>}
      </h2>
      <div className="kanban-col__cards">
        {withDropMark(id, cards).map((c) => (typeof c === 'string' ? <div key="drop" className="kanban-drop" aria-hidden /> : card(c)))}
        {extra}
      </div>
    </section>
  );

  const checkItem = items.find((i) => i.id === checking);
  const dragItem = drag ? items.find((i) => i.id === drag.id) : undefined;
  const doneShown = columns.done.slice(0, DONE_SHOWN);

  return (
    <section className={`work-tasks work-tasks--kanban${compact ? ' work-tasks--compact' : ''}`} aria-label={list.name} {...linkDrop}>
      <TaskHeader list={list} open={items.length - columns.done.length} done={columns.done.length} viewSwitch={viewSwitch} />
      <TaskAdd list={list} index={index} />
      {compact && (
        <nav ref={tabs} className="kanban-tabs" aria-label="Spalten">
          {[...columns.open, ...(showDone ? [{ id: DONE, title: 'Erledigt', items: columns.done }] : [])].map((c) => (
            <button
              key={c.id}
              data-tab={c.id}
              type="button"
              className={`chip${current === c.id ? ' chip--on' : ''}`}
              aria-pressed={current === c.id}
              onClick={() => jumpTo(c.id)}
            >
              {c.title} <span className="kanban-col__count">{c.items.length}</span>
            </button>
          ))}
        </nav>
      )}
      <div
        ref={board}
        onScroll={onBoardScroll}
        className={`kanban${byDay ? ' kanban--days' : ''}${compact ? ' kanban--swipe' : ''}${drag ? ' kanban--dragging' : ''}`}
      >
        {/* One flat, keyed list: columns that come and go while dragging must not re-create the others
            (the card under a finger would be replaced, and the phone takes the gesture as scrolling). */}
        {columns.open.flatMap((c) => [
          ...(c.gap
            ? [
                <div key={`gap:${c.id}`} className="kanban-gap" title={`${c.gap} ${c.gap === 1 ? 'Tag' : 'Tage'} ohne Aufgaben`} aria-hidden>
                  {c.gap} {c.gap === 1 ? 'Tag' : 'Tage'}
                </div>,
              ]
            : []),
          column(c.id, c.title, c.items, undefined, c.cls, c.sub),
        ])}
        {/* "Erledigt" only when the list settings say so; otherwise done cards just leave the board. */}
        {showDone &&
          column(
            DONE,
            'Erledigt',
            doneShown,
            columns.done.length > DONE_SHOWN ? <p className="muted kanban-col__more">+ {columns.done.length - DONE_SHOWN} ältere (in der Tabelle)</p> : null,
          )}
      </div>
      {drag && dragItem && (
        <div className="kanban-ghost" style={{ left: drag.x - drag.dx, top: drag.y - drag.dy, width: drag.width }} aria-hidden>
          <div className="kanban-card">
            <div className="kanban-card__title">{dragItem.name}</div>
          </div>
        </div>
      )}
      {checkItem && <PersonCheckDialog item={checkItem} verb="erledigt" onClose={() => setChecking(null)} />}
    </section>
  );
}
