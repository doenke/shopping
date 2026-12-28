import { NOTE_MAX, conflictOf, isPinned, noteChangedAt, toggleCheckbox, withPinned, type ItemRow, type ListRow, type UserInfo } from '@shopping/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { deleteItem, restoreItem, updateItem } from '../actions';
import { useFileDropOn } from '../files';
import { showToast } from '../toast';
import { Attachments } from './Attachments';
import { Markdown } from './Markdown';
import { MoveDialog, useMoveTargets } from './MoveDialog';

const SAVE_AFTER_MS = 700;

/**
 * The text being edited: saved a moment after the last keystroke, when the field is left and when the note
 * closes. Every save says which text it started from (`noteBase`), so the server notices when someone else
 * changed it meanwhile and keeps both versions.
 */
function useNoteText(item: ItemRow) {
  const stored = item.note ?? '';
  const [text, setText] = useState(stored);
  const current = useRef(stored);
  /** What the edit started from: the text as loaded, or as last saved here. */
  const base = useRef(stored);
  /** Own saves that have not shown up in `item` yet – not to be mistaken for someone else's change. */
  const saving = useRef<string[]>([]);
  const [settled, setSettled] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (current.current === base.current) return;
    const from = base.current;
    base.current = current.current;
    saving.current.push(current.current);
    const text = current.current;
    await updateItem(item.id, { note: text || null, noteBase: from || null });
    // Normally the save has shown up by now; if someone else's text came right on top, stop waiting for it.
    setTimeout(() => {
      const i = saving.current.indexOf(text);
      if (i < 0) return;
      saving.current.splice(i, 1);
      setSettled((n) => n + 1);
    }, 1000);
  }, [item.id]);

  const change = useCallback(
    (next: string) => {
      current.current = next;
      setText(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
    },
    [flush],
  );

  useEffect(() => {
    const own = saving.current.indexOf(stored);
    if (own >= 0) {
      saving.current.splice(0, own + 1);
      return;
    }
    // Changed elsewhere: shown right away, unless something is being typed (then the server sorts it out).
    if (current.current !== base.current || saving.current.length) return;
    base.current = current.current = stored;
    setText(stored);
  }, [stored, settled]);

  useEffect(() => {
    const onHide = () => document.visibilityState === 'hidden' && void flush();
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      void flush();
    };
  }, [flush]);

  return { text, change, flush };
}

interface Tool {
  label: string;
  icon: string;
  /** Around the selection … */
  wrap?: [string, string];
  /** … or in front of its lines. */
  prefix?: string;
}

const TOOLS: Tool[] = [
  { label: 'Fett', icon: 'F', wrap: ['**', '**'] },
  { label: 'Kursiv', icon: 'K', wrap: ['*', '*'] },
  { label: 'Überschrift', icon: 'H', prefix: '## ' },
  { label: 'Aufzählung', icon: '•', prefix: '- ' },
  { label: 'Checkbox', icon: '☑', prefix: '- [ ] ' },
  { label: 'Link', icon: '🔗', wrap: ['[', '](https://)'] },
];

/** Applies a tool to the selection; false if the text would get too long. */
function applyTool(el: HTMLTextAreaElement, tool: Tool): boolean {
  const { selectionStart: from, selectionEnd: to, value } = el;
  if (tool.wrap) {
    const [before, after] = tool.wrap;
    if (value.length + before.length + after.length > NOTE_MAX) return false;
    el.setRangeText(before + value.slice(from, to) + after, from, to, 'end');
    // Without a selection the cursor goes between the signs.
    el.setSelectionRange(from + before.length, to + before.length);
    return true;
  }
  const prefix = tool.prefix!;
  const start = value.lastIndexOf('\n', from - 1) + 1;
  const lines = value.slice(start, to).split('\n');
  const on = lines.every((l) => l.startsWith(prefix));
  const next = lines.map((l) => (on ? l.slice(prefix.length) : prefix + l)).join('\n');
  if (value.length - (to - start) + next.length > NOTE_MAX) return false;
  el.setRangeText(next, start, to, 'end');
  return true;
}

/** Enter in a list goes on with the next item; on an empty item the list ends. */
function continueList(el: HTMLTextAreaElement): boolean {
  const { selectionStart: at, selectionEnd, value } = el;
  if (at !== selectionEnd) return false;
  const start = value.lastIndexOf('\n', at - 1) + 1;
  const m = /^(\s*)([-*+]|(\d{1,3})([.)]))(\s+)(\[[ xX]\]\s+)?(.*)$/.exec(value.slice(start, at));
  if (!m) return false;
  const [, indent, bullet, number, sign, space, box, body] = m;
  if (!body) {
    el.setRangeText('', start, at, 'end');
    return true;
  }
  const next = `\n${indent}${number ? `${Number(number) + 1}${sign}` : bullet}${space}${box ? '[ ] ' : ''}`;
  if (value.length + next.length > NOTE_MAX) return false;
  el.setRangeText(next, at, at, 'end');
  return true;
}

interface Props {
  item: ItemRow;
  list: ListRow;
  items: ItemRow[];
  users: Map<string, UserInfo>;
  /** Just created: straight into the text. */
  isNew: boolean;
  /** Opens another note of the notebook (conflict copy and original). */
  onOpen: (id: string) => void;
  /** Phones: back to the notebook. */
  onClose?: () => void;
}

/** One note: title, text (read formatted or edited as Markdown), attachments. Saves by itself. */
export function NoteEditor({ item, list, items, users, isNew, onOpen, onClose }: Props) {
  const [name, setName] = useState(item.name);
  const { text, change, flush } = useNoteText(item);
  const [editing, setEditing] = useState(isNew || !item.note);
  const [moving, setMoving] = useState(false);
  const moveTargets = useMoveTargets(list.id);
  const fileDrop = useFileDropOn(item.id);
  const titleRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const pinned = isPinned(item);
  const original = conflictOf(item);
  const copy = items.find((i) => conflictOf(i) === item.id);

  useEffect(() => {
    if (document.activeElement !== titleRef.current) setName(item.name);
  }, [item.name]);
  useEffect(() => {
    // After the page around it has opened (on phones that takes the focus first).
    if (isNew) requestAnimationFrame(() => textRef.current?.focus());
  }, [isNew]);

  const saveName = () => {
    if (name.trim() && name.trim() !== item.name) void updateItem(item.id, { name: name.trim() });
    else setName(item.name);
  };
  const edit = () => {
    setEditing(true);
    requestAnimationFrame(() => textRef.current?.focus());
  };
  const read = () => {
    void flush();
    setEditing(false);
  };
  const remove = async () => {
    await flush();
    await deleteItem(item.id);
    showToast(`„${item.name}“ gelöscht`, { label: 'Rückgängig', run: () => void restoreItem({ ...item, note: text || null }) });
    onClose?.();
  };
  const runTool = (tool: Tool) => {
    const el = textRef.current;
    if (!el) return;
    el.focus();
    if (applyTool(el, tool)) change(el.value);
  };
  const keepCopy = () => {
    const { conflictOf: _c, ...attributes } = item.attributes;
    void updateItem(item.id, { attributes });
  };

  const createdBy = item.createdBy ? users.get(item.createdBy) : undefined;

  return (
    <article className="note" aria-label="Notiz" {...fileDrop}>
      <div className="note__head">
        {onClose && (
          <button type="button" className="icon-btn" aria-label="Zurück" onClick={onClose}>
            ‹
          </button>
        )}
        <input
          ref={titleRef}
          className="work-detail__title"
          value={name}
          maxLength={120}
          aria-label="Titel"
          onChange={(e) => setName(e.target.value)}
          onBlur={saveName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              saveName();
              edit();
            } else if (e.key === 'Escape') e.currentTarget.blur();
          }}
        />
        <button
          type="button"
          className={`icon-btn note__pin${pinned ? ' note__pin--on' : ''}`}
          aria-pressed={pinned}
          aria-label="Anheften"
          title={pinned ? 'Nicht mehr anheften' : 'Oben anheften'}
          onClick={() => void updateItem(item.id, { attributes: withPinned(item.attributes, !pinned) })}
        >
          📌
        </button>
      </div>

      {copy && (
        <div className="note__conflict" role="status">
          <span>Diese Notiz wurde an zwei Stellen gleichzeitig geändert. Die andere Fassung ist als Kopie erhalten.</span>
          <button type="button" className="btn" onClick={() => onOpen(copy.id)}>
            Konfliktkopie öffnen
          </button>
        </div>
      )}
      {original && (
        <div className="note__conflict" role="status">
          <span>Konfliktkopie: Übernimm, was fehlt, ins Original und lösche sie dann – oder behalte sie als eigene Notiz.</span>
          {items.some((i) => i.id === original) && (
            <button type="button" className="btn" onClick={() => onOpen(original)}>
              Original öffnen
            </button>
          )}
          <button type="button" className="btn" onClick={keepCopy}>
            Behalten
          </button>
        </div>
      )}

      <div className="note__bar">
        <div className="segmented" role="group" aria-label="Ansicht">
          <button type="button" className={editing ? '' : 'active'} aria-pressed={!editing} onClick={read}>
            Lesen
          </button>
          <button type="button" className={editing ? 'active' : ''} aria-pressed={editing} onClick={edit}>
            Bearbeiten
          </button>
        </div>
        {editing && (
          <div className="note__tools" role="toolbar" aria-label="Formatierung">
            {TOOLS.map((t) => (
              // The text keeps the focus (and the phone its keyboard).
              <button key={t.label} type="button" aria-label={t.label} title={t.label} onPointerDown={(e) => e.preventDefault()} onClick={() => runTool(t)}>
                {t.icon}
              </button>
            ))}
          </div>
        )}
      </div>

      {editing ? (
        <div className="note__edit">
          <textarea
            ref={textRef}
            value={text}
            maxLength={NOTE_MAX}
            aria-label="Text"
            placeholder="Text … (Markdown: **fett**, - Liste, - [ ] Checkbox)"
            onChange={(e) => change(e.target.value)}
            onBlur={() => void flush()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && continueList(e.currentTarget)) {
                e.preventDefault();
                change(e.currentTarget.value);
              } else if (e.key === 'Escape') {
                // Only ends editing, the page stays open.
                e.preventDefault();
                e.stopPropagation();
                read();
              }
            }}
          />
          <small className={`note__count${text.length >= NOTE_MAX ? ' note__count--full' : ''}`}>
            {text.length} / {NOTE_MAX}
          </small>
        </div>
      ) : text ? (
        <Markdown
          text={text}
          onToggle={(line) => {
            change(toggleCheckbox(text, line));
            void flush();
          }}
        />
      ) : (
        <p className="muted">Noch kein Text.</p>
      )}

      <div className="work-field">
        <span>Anhänge</span>
        <Attachments item={item} />
      </div>

      <p className="note__meta">
        Geändert {new Date(noteChangedAt(item)).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}
        {createdBy && ` · angelegt von ${createdBy.displayName}`}
        {typeof item.attributes.via === 'string' && ` über ${item.attributes.via}`}
      </p>

      <div className="work-detail__actions">
        {moveTargets.length > 0 && (
          <button type="button" className="btn" onClick={() => setMoving(true)}>
            ↪ Verschieben …
          </button>
        )}
        <button type="button" className="btn btn--danger-quiet" onClick={() => void remove()}>
          Löschen
        </button>
      </div>
      {moving && <MoveDialog ids={[item.id]} fromListId={list.id} before={flush} onClose={() => setMoving(false)} />}
    </article>
  );
}
