import {
  conflictOf,
  isPinned,
  itemAttachments,
  listDescription,
  markdownExcerpt,
  noteChangedAt,
  sortNotes,
  type ItemRow,
  type ListRow,
  type UserInfo,
} from '@shopping/shared';
import { forwardRef, useEffect, useMemo, useRef, useState } from 'react';
import { addItems } from '../actions';
import { useLinkDrop } from '../linkDrop';
import { setOpenRequest, useOpenRequest } from '../refs';
import { NoteEditor } from './NoteEditor';

interface Props {
  list: ListRow;
  items: ItemRow[];
  users: Map<string, UserInfo>;
  /** Phones: the open note is a page of its own. */
  compact: boolean;
}

/** "14:32" today, else the date. */
function changedLabel(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/** A notebook: its notes as cards (pinned first, then the last changed), the open one next to them. */
export const NotesView = forwardRef<HTMLInputElement, Props>(function NotesView({ list, items, users, compact }, addRef) {
  const linkDrop = useLinkDrop(list.id, items);
  const [title, setTitle] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  /** The note just created here: opens ready to write. */
  const [created, setCreated] = useState<string | null>(null);
  const notes = useMemo(() => sortNotes(items), [items]);
  const open = notes.find((i) => i.id === selected);
  const description = listDescription(list);

  // Reached through the search or a link: open that note.
  const requested = useOpenRequest();
  const isHere = !!requested && items.some((i) => i.id === requested);
  useEffect(() => {
    if (!isHere) return;
    setSelected(requested);
    setOpenRequest(null);
  }, [isHere, requested]);

  const add = async () => {
    const name = title.trim();
    if (!name) return;
    setTitle('');
    const [change] = await addItems(list.id, [{ name, catalogItemId: null, categoryId: null, amounts: [], properties: [], note: null }]);
    if (!change) return;
    setCreated(change.id);
    setSelected(change.id);
  };

  const editor = open && (
    <NoteEditor
      key={open.id}
      item={open}
      list={list}
      items={items}
      users={users}
      isNew={created === open.id}
      onOpen={setSelected}
      onClose={compact ? () => setSelected(null) : undefined}
    />
  );

  return (
    <div className={`notes${compact ? ' notes--compact' : ''}`}>
      <section className="notes__list" {...linkDrop}>
        {description && <p className="muted notes__description">{description}</p>}
        <form
          className="work-add"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input
            ref={addRef}
            data-add-input
            value={title}
            maxLength={120}
            enterKeyHint="done"
            aria-label="Neue Notiz"
            placeholder="Neue Notiz: Titel …"
            onChange={(e) => setTitle(e.target.value)}
          />
          <button type="submit" className="icon-btn" aria-label="Notiz anlegen" disabled={!title.trim()}>
            +
          </button>
        </form>
        {notes.length === 0 && <p className="muted notes__empty">Noch keine Notizen. Titel eintippen und Enter drücken.</p>}
        <ul>
          {notes.map((n) => {
            const attached = itemAttachments(n).length;
            const excerpt = markdownExcerpt(n.note);
            return (
              <li key={n.id}>
                <div
                  role="button"
                  tabIndex={0}
                  data-item-id={n.id}
                  aria-current={n.id === selected}
                  className={`note-card${n.id === selected && !compact ? ' note-card--active' : ''}`}
                  onClick={() => setSelected(n.id)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' && e.key !== ' ') return;
                    e.preventDefault();
                    setSelected(n.id);
                  }}
                >
                  <span className="note-card__head">
                    <span className="note-card__title task__title">{n.name}</span>
                    {isPinned(n) && (
                      <span role="img" aria-label="angeheftet">
                        📌
                      </span>
                    )}
                  </span>
                  {excerpt && <span className="note-card__text">{excerpt}</span>}
                  <span className="note-card__meta">
                    {changedLabel(noteChangedAt(n))}
                    {attached > 0 && ` · 📎 ${attached}`}
                    {conflictOf(n) && ' · ⚠ Konfliktkopie'}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
      {compact ? (
        open && (
          <NotePage key={open.id} label={open.name} onClose={() => setSelected(null)}>
            {editor}
          </NotePage>
        )
      ) : (
        <div className="notes__side">{editor ?? <p className="work-empty">Eine Notiz auswählen oder links eine neue anlegen.</p>}</div>
      )}
    </div>
  );
});

/** The open note as a full-screen page (phones); the back gesture closes it. */
function NotePage({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog
      ref={ref}
      className="task-page"
      aria-label={label}
      // Dialogs inside (moving, links) close on their own.
      onClose={(e) => e.target === ref.current && onClose()}
    >
      {children}
    </dialog>
  );
}
