import {
  addLinkPatch,
  addRefPatch,
  formatAmounts,
  itemAttachments,
  itemRefs,
  parseInput,
  type AttachmentChanges,
  placeLabel,
  placeUrl,
  removeAttachmentPatch,
  withUrl,
  itemUrl,
  isImage,
  formatSize,
  type Attachment,
  type FileAttachment,
  type ItemRow,
  type PlaceData,
  type RefAttachment,
} from '@shopping/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { addItems, updateItem } from '../actions';
import { useCatalog } from '../hooks';
import { attachFiles, useFileSrc, usePendingUpload } from '../files';
import { attachHere, attachPlace, mobile, searchPlaces } from '../places';
import { openRef, refCandidates, useBacklinks, useRefTarget } from '../refs';
import { LIST_TYPE_LABEL } from './NewListDialog';

type Adding = null | 'menu' | 'link' | 'place' | 'ref';

const attachmentLabel = (a: Attachment) =>
  a.type === 'link' ? (a.title ?? a.url) : a.type === 'place' ? placeLabel(a) : a.type === 'ref' ? 'Verknüpfung' : a.name;

/**
 * The attachments of an entry in its details: without any just a button, otherwise exactly the ones there
 * are (pictures as previews, links, places, files) and a small "+ Anhang". Changes save right away.
 * Files can also be dropped onto the details or pasted (Strg+V).
 */
export function Attachments({ item }: { item: ItemRow }) {
  const all = itemAttachments(item);
  const backlinks = useBacklinks(item.id);
  const pictures = all.filter((a): a is FileAttachment => a.type === 'file' && isImage(a));
  const rest = all.filter((a) => !(a.type === 'file' && isImage(a)) && a.type !== 'ref');
  const groups = refGroups(all.filter((a): a is RefAttachment => a.type === 'ref'));
  const [adding, setAdding] = useState<Adding>(null);
  const [viewing, setViewing] = useState<FileAttachment | null>(null);
  const closeView = useCallback(() => setViewing(null), []);
  const photo = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);

  const remove = (a: Attachment) => void updateItem(item.id, removeAttachmentPatch(item, a.id));
  const take = (files: FileList | null) => {
    if (files?.length) void attachFiles(item.id, Array.from(files));
    setAdding(null);
  };

  // Strg+V with a picture or file while the details are open.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (!files.length) return;
      e.preventDefault();
      void attachFiles(item.id, files);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [item.id]);

  return (
    <div className="attachments" aria-label="Anhänge">
      {pictures.length > 0 && (
        <ul className="attachments__pictures" aria-label="Bilder">
          {pictures.map((a) => (
            <Picture key={a.id} file={a} onOpen={() => setViewing(a)} onRemove={() => remove(a)} />
          ))}
        </ul>
      )}
      {(rest.length > 0 || groups.length > 0 || backlinks.length > 0) && (
        <ul className="attachments__list">
          {rest.map((a) => (
            <li key={a.id} className={`attachment attachment--${a.type}`}>
              {a.type === 'link' ? (
                <a href={a.url} target="_blank" rel="noopener noreferrer" className="attachment__main" title={a.url}>
                  <span aria-hidden>🔗</span>
                  <span className="attachment__text">
                    <span className="attachment__title">{a.title ?? hostOf(a.url)}</span>
                    <span className="attachment__sub">{a.url.replace(/^https?:\/\/(www\.)?/, '')}</span>
                  </span>
                </a>
              ) : a.type === 'file' ? (
                <FileLink file={a} />
              ) : a.type === 'ref' ? null : (
                <a href={placeUrl(a, mobile)} target="_blank" rel="noopener noreferrer" className="attachment__main">
                  <span aria-hidden>📍</span>
                  <span className="attachment__text">
                    <span className="attachment__title">{placeLabel(a)}</span>
                    {a.address && <span className="attachment__sub">{a.address}</span>}
                  </span>
                </a>
              )}
              <button type="button" className="attachment__remove" aria-label={`Anhang entfernen: ${attachmentLabel(a)}`} onClick={() => remove(a)}>
                ×
              </button>
            </li>
          ))}
          {/* Links to lists and their entries, by list: a linked list heads its group. */}
          {groups.map((g) => (
            <RefGroup key={g.listId} item={item} group={g} onRemove={remove} />
          ))}
          {/* Links other entries have to this one: shown here too, removed from there. */}
          {backlinks.map(({ from, ref }) => (
            <li key={`${from.id}:${ref.id}`} className="attachment attachment--ref attachment--back">
              <RefLink target={{ listId: from.listId, itemId: from.id }} back />
              <button
                type="button"
                className="attachment__remove"
                aria-label={`Verknüpfung lösen: ${from.name}`}
                onClick={() => void updateItem(from.id, removeAttachmentPatch(from, ref.id))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      {adding === null && (
        <button type="button" className={all.length ? 'link attachments__more' : 'btn attachments__add'} onClick={() => setAdding('menu')}>
          {all.length ? '+ Anhang' : '📎 Anhang'}
        </button>
      )}
      {adding === 'menu' && (
        <div className="attachments__menu" role="group" aria-label="Anhang hinzufügen">
          <button type="button" className="chip" onClick={() => setAdding('link')}>
            🔗 Link
          </button>
          <button type="button" className="chip" onClick={() => setAdding('place')}>
            📍 Ort
          </button>
          <button type="button" className="chip" onClick={() => photo.current?.click()}>
            📷 Foto
          </button>
          <button type="button" className="chip" onClick={() => file.current?.click()}>
            📄 Datei
          </button>
          <button type="button" className="chip" onClick={() => setAdding('ref')}>
            🧷 Verknüpfung
          </button>
          <button type="button" className="link" onClick={() => setAdding(null)}>
            Abbrechen
          </button>
        </div>
      )}
      {adding === 'link' && <LinkForm item={item} onDone={() => setAdding(null)} />}
      {adding === 'place' && <PlaceForm item={item} onDone={() => setAdding(null)} />}
      {adding === 'ref' && <RefForm item={item} onDone={() => setAdding(null)} />}
      {/* On phones "Foto" offers the camera; both pick several at once. */}
      <input
        ref={photo}
        type="file"
        accept="image/*"
        capture={mobile ? 'environment' : undefined}
        multiple
        hidden
        aria-label="Foto"
        onChange={(e) => take(e.target.files)}
      />
      <input ref={file} type="file" multiple hidden aria-label="Datei" onChange={(e) => take(e.target.files)} />
      {viewing && <PictureView file={viewing} onClose={closeView} />}
    </div>
  );
}

function Picture({ file, onOpen, onRemove }: { file: FileAttachment; onOpen: () => void; onRemove: () => void }) {
  const src = useFileSrc(file.fileId, true);
  const pending = usePendingUpload(file.fileId);
  return (
    <li className={`attachment-picture${pending ? ' is-pending' : ''}`}>
      <button type="button" className="attachment-picture__open" onClick={onOpen} aria-label={`Bild ansehen: ${file.name}`} title={file.name}>
        <img src={src} alt="" loading="lazy" />
      </button>
      {pending && (
        <span className="attachment-picture__pending" title="Wird hochgeladen, sobald eine Verbindung da ist">
          ⏳
        </span>
      )}
      <button type="button" className="attachment-picture__remove" aria-label={`Anhang entfernen: ${file.name}`} onClick={onRemove}>
        ×
      </button>
    </li>
  );
}

function FileLink({ file }: { file: FileAttachment }) {
  const src = useFileSrc(file.fileId);
  const pending = usePendingUpload(file.fileId);
  return (
    <a href={src} target="_blank" rel="noopener noreferrer" download={pending ? file.name : undefined} className="attachment__main" title={file.name}>
      <span aria-hidden>📄</span>
      <span className="attachment__text">
        <span className="attachment__title">{file.name}</span>
        <span className="attachment__sub">
          {formatSize(file.size)}
          {pending ? ' · wird hochgeladen, sobald eine Verbindung da ist' : ''}
        </span>
      </span>
    </a>
  );
}

/**
 * A picture large, over everything; a tap or Esc closes it. Not a dialog of its own: inside the details (a
 * modal dialog) a second one would be closed together with them by the same Esc.
 */
function PictureView({ file, onClose }: { file: FileAttachment; onClose: () => void }) {
  const src = useFileSrc(file.fileId);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Keeps the details open (their Esc is the default action of this key).
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      before?.focus();
    };
  }, [onClose]);
  return (
    <div className="picture-view" role="dialog" aria-modal="true" aria-label={file.name} onClick={onClose}>
      <img src={src} alt={file.name} />
      <div className="picture-view__bar" onClick={(e) => e.stopPropagation()}>
        <span className="picture-view__name">{file.name}</span>
        <a className="btn" href={`${src}${src.startsWith('blob:') ? '' : '?download=1'}`} download={file.name}>
          Herunterladen
        </a>
        <button ref={close} type="button" className="btn" onClick={onClose}>
          Schließen
        </button>
      </div>
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function LinkForm({ item, onDone }: { item: ItemRow; onDone: () => void }) {
  const [url, setUrl] = useState('');
  const valid = itemUrl({ attributes: withUrl({}, url) });
  const add = () => {
    if (!valid) return;
    void updateItem(item.id, addLinkPatch(item, valid));
    onDone();
  };
  return (
    // No <form>: the details themselves are one (a form in a form would save the whole entry).
    <div className="attachments__form">
      <input
        type="url"
        inputMode="url"
        autoFocus
        aria-label="Link"
        placeholder="https://…"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            add();
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            onDone();
          }
        }}
      />
      <button type="button" className="btn" disabled={!valid} onClick={add}>
        Hinzufügen
      </button>
      <button type="button" className="link" onClick={onDone}>
        Abbrechen
      </button>
    </div>
  );
}

function PlaceForm({ item, onDone }: { item: ItemRow; onDone: () => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<PlaceData[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  /** The text the hits belong to; Enter on it again takes the first hit. */
  const [searched, setSearched] = useState<string | null>(null);
  const asking = useRef<AbortController | null>(null);
  useEffect(() => () => asking.current?.abort(), []);

  // Searched on Enter (or the button) only, not while typing: Photon may be slow, one question per search.
  const search = async () => {
    const query = q.trim();
    if (!query) return;
    asking.current?.abort();
    const ctrl = new AbortController();
    asking.current = ctrl;
    setSearched(query);
    setHits([]);
    setNote('Suche …');
    const res = await searchPlaces(query, undefined, ctrl.signal);
    if (ctrl.signal.aborted) return;
    setHits(res.places);
    setNote(res.unavailable ?? (res.places.length ? null : 'Nichts gefunden'));
  };

  const pick = (p: PlaceData) => {
    void attachPlace(item.id, p);
    onDone();
  };
  const here = async () => {
    setLocating(true);
    const ok = await attachHere(item.id);
    setLocating(false);
    if (ok !== null) onDone();
  };

  return (
    <div className="attachments__form attachments__form--place">
      <div className="attachments__row">
        <input
          type="search"
          autoFocus
          aria-label="Ort suchen"
          placeholder="Ort suchen, z. B. Hornbach Altona"
          enterKeyHint="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              if (q.trim() === searched && hits[0]) pick(hits[0]);
              else void search();
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              onDone();
            }
          }}
        />
        <button type="button" className="btn" onClick={() => void search()} disabled={!q.trim()}>
          🔍 Suchen
        </button>
        <button type="button" className="btn" onClick={() => void here()} disabled={locating}>
          {locating ? 'Suche Standort …' : '📍 Aktueller Standort'}
        </button>
        <button type="button" className="link" onClick={onDone}>
          Abbrechen
        </button>
      </div>
      {hits.length > 0 && (
        <ul className="attachments__hits" role="listbox" aria-label="Gefundene Orte">
          {hits.map((p, i) => (
            <li key={`${p.lat},${p.lon},${i}`}>
              <button type="button" role="option" aria-selected={i === 0} className="attachments__hit" onClick={() => pick(p)}>
                <span className="attachment__title">{placeLabel(p)}</span>
                {p.address && <span className="attachment__sub">{p.address}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {note && <p className="muted attachments__note">{note}</p>}
    </div>
  );
}

/** A link to a list or entry: its current name, where it is; a tap goes there (an entry opens). */
function RefLink({ target, back = false, inGroup = false }: { target: Pick<RefAttachment, 'listId' | 'itemId'>; back?: boolean; inGroup?: boolean }) {
  const found = useRefTarget(target);
  if (found === undefined) return <span className="attachment__main" />;
  const { list, item } = found;
  const gone = !list || (!!target.itemId && !item);
  const title = gone ? 'Nicht verfügbar' : item ? item.name : list!.name;
  const sub = gone
    ? 'gelöscht oder nicht geteilt'
    : [
        back ? 'verknüpft von' : null,
        // In a group the list is the head: an entry says how much instead.
        item ? (inGroup ? formatAmounts(item.amounts) || null : list!.name) : `${LIST_TYPE_LABEL[list!.listType]}${list!.isTemplate ? ' · Vorlage' : ''}`,
        item?.checked ? (list!.listType === 'shopping' ? '✓ gekauft' : list!.listType === 'packing' ? '✓ eingepackt' : '✓ erledigt') : null,
      ]
        .filter(Boolean)
        .join(' · ');
  return (
    <button
      type="button"
      className={`attachment__main attachment__ref${gone ? ' is-gone' : ''}${item?.checked ? ' is-checked' : ''}`}
      disabled={gone}
      onClick={() => openRef({ listId: list!.id, ...(item ? { itemId: item.id } : {}) })}
    >
      <span aria-hidden>{back ? '↩' : inGroup ? '·' : '🧷'}</span>
      <span className="attachment__text">
        <span className="attachment__title">{title}</span>
        <span className="attachment__sub">{sub}</span>
      </span>
    </button>
  );
}

/** Search a list or an entry (any list this device knows) and link it. */
function RefForm({ item, onDone }: { item: ItemRow; onDone: () => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Awaited<ReturnType<typeof refCandidates>>>([]);
  useEffect(() => {
    let current = true;
    void refCandidates(q, item).then((h) => current && setHits(h));
    return () => {
      current = false;
    };
  }, [q, item.id]);
  const pick = (h: (typeof hits)[number]) => {
    const patch = addRefPatch(item, { listId: h.list.id, ...(h.item ? { itemId: h.item.id } : {}) });
    if (patch) void updateItem(item.id, patch);
    onDone();
  };
  return (
    <div className="attachments__form attachments__form--place">
      <div className="attachments__row">
        <input
          type="search"
          autoFocus
          aria-label="Liste oder Eintrag suchen"
          placeholder="Liste oder Eintrag suchen, z. B. Gans"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              if (hits[0]) pick(hits[0]);
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              onDone();
            }
          }}
        />
        <button type="button" className="link" onClick={onDone}>
          Abbrechen
        </button>
      </div>
      {hits.length > 0 ? (
        <ul className="attachments__hits" role="listbox" aria-label="Gefundene Listen und Einträge">
          {hits.map((h, i) => (
            <li key={h.item?.id ?? h.list.id}>
              <button type="button" role="option" aria-selected={i === 0} className="attachments__hit" onClick={() => pick(h)}>
                <span className="attachment__title">
                  {h.item ? '' : '☰ '}
                  {h.item?.name ?? h.list.name}
                </span>
                <span className="attachment__sub">{h.item ? h.list.name : LIST_TYPE_LABEL[h.list.listType]}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        q.trim() && <p className="muted attachments__note">Nichts gefunden</p>
      )}
    </div>
  );
}

interface RefGroupData {
  listId: string;
  /** The link to the whole list, if there is one: it heads the group. */
  list: RefAttachment | null;
  items: RefAttachment[];
}

/** Links by list, in the order they were made. */
function refGroups(refs: RefAttachment[]): RefGroupData[] {
  const groups = new Map<string, RefGroupData>();
  for (const r of refs) {
    const g = groups.get(r.listId) ?? { listId: r.listId, list: null, items: [] };
    if (r.itemId) g.items.push(r);
    else g.list ??= r;
    groups.set(r.listId, g);
  }
  return [...groups.values()];
}

/**
 * One list and the linked entries of it. A linked list gets a field: what is typed there goes onto that
 * list ("Für: <this entry>") and is linked here right away.
 */
function RefGroup({ item, group, onRemove }: { item: ItemRow; group: RefGroupData; onRemove: (a: Attachment) => void }) {
  const target = useRefTarget({ listId: group.listId });
  const index = useCatalog().index;
  const [text, setText] = useState('');
  const list = target?.list;
  const add = async () => {
    if (!list || !text.trim()) return;
    const parsed = parseInput(text, index, list.listType).map((p) => ({ ...p, sources: [{ type: 'list' as const, label: item.name }] }));
    if (!parsed.length) return;
    setText('');
    const changes = await addItems(list.id, parsed);
    // Link what was added (or what it was merged into), each entry once.
    const linked = new Set(itemRefs(item).map((r) => r.itemId));
    const attachments: AttachmentChanges = {};
    for (const c of changes) {
      if (linked.has(c.id)) continue;
      linked.add(c.id);
      Object.assign(attachments, addRefPatch({ attributes: {} }, { listId: list.id, itemId: c.id })!.attachments);
    }
    if (Object.keys(attachments).length) await updateItem(item.id, { attachments });
  };
  return (
    <li className="attachment-group" aria-label={list ? `Verknüpft: ${list.name}` : 'Verknüpfte Liste'}>
      <div className={`attachment attachment-group__head${group.list ? ' attachment--ref' : ''}`}>
        <RefLink target={{ listId: group.listId }} />
        {group.list && (
          <button type="button" className="attachment__remove" aria-label={`Anhang entfernen: ${list?.name ?? 'Liste'}`} onClick={() => onRemove(group.list!)}>
            ×
          </button>
        )}
      </div>
      {group.items.length > 0 && (
        <ul className="attachment-group__items">
          {group.items.map((r) => (
            <RefRow key={r.id} target={r} onRemove={() => onRemove(r)} />
          ))}
        </ul>
      )}
      {group.list && list && !list.archivedAt && (
        <input
          className="attachment-group__add"
          aria-label={`Auf „${list.name}“ setzen`}
          placeholder={`+ Auf „${list.name}“ setzen …`}
          value={text}
          enterKeyHint="done"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              // Not the details' own form.
              e.preventDefault();
              e.stopPropagation();
              void add();
            } else if (e.key === 'Escape' && text) {
              e.stopPropagation();
              setText('');
            }
          }}
        />
      )}
    </li>
  );
}

function RefRow({ target, onRemove }: { target: RefAttachment; onRemove: () => void }) {
  const found = useRefTarget(target);
  return (
    <li className="attachment attachment--ref attachment--in-group">
      <RefLink target={target} inGroup />
      <button type="button" className="attachment__remove" aria-label={`Verknüpfung lösen: ${found?.item?.name ?? 'Eintrag'}`} onClick={onRemove}>
        ×
      </button>
    </li>
  );
}
