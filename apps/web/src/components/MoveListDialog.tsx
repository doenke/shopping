import type { ListRow, ListType, Me } from '@shopping/shared';
import { useEffect, useRef, useState } from 'react';
import { moveList } from '../actions';
import { navigate } from '../hooks';
import { showToast } from '../toast';
import { useMoveTargets } from './MoveDialog';
import { LIST_TYPE_LABEL } from './NewListDialog';

interface Props {
  list: ListRow;
  me: Me;
  onClose: () => void;
}

/** "In andere Liste verschieben …": all entries and all links go to another list; the old one stays or goes. */
export function MoveListDialog({ list, me, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const targets = useMoveTargets(list.id);
  const isMain = list.id === me.defaultListId;
  const isOwner = list.ownerId === me.id;
  const mustKeep = isMain || !isOwner;
  const [targetId, setTargetId] = useState('');
  const [keep, setKeep] = useState(true);
  useEffect(() => ref.current?.showModal(), []);

  const target = targets.find((l) => l.id === targetId);
  // The list's own type first.
  const types = (Object.keys(LIST_TYPE_LABEL) as ListType[]).sort((a, b) => Number(b === list.listType) - Number(a === list.listType));

  const move = async () => {
    if (!target) return;
    const stays = keep || mustKeep;
    ref.current?.close();
    // First to the new list: the old one may be gone in a moment.
    navigate({ page: 'list', listId: target.id });
    const n = await moveList(list, target, stays);
    showToast(`${n === 1 ? '1 Eintrag' : `${n} Einträge`} nach „${target.name}“ verschoben${stays ? '' : `, „${list.name}“ gelöscht`}`);
  };

  return (
    <dialog ref={ref} className="sheet" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <form
        className="sheet__body"
        onSubmit={(e) => {
          e.preventDefault();
          void move();
        }}
      >
        <header className="sheet__header row">
          <h2 className="spacer">„{list.name}“ verschieben</h2>
          <button type="button" className="icon-btn" aria-label="Schließen" onClick={() => ref.current?.close()}>
            ✕
          </button>
        </header>

        {targets.length === 0 ? (
          <p className="muted">Es gibt noch keine andere Liste.</p>
        ) : (
          <>
            <label className="field">
              <span>In welche Liste?</span>
              <select value={targetId} onChange={(e) => setTargetId(e.target.value)} required>
                <option value="" disabled>
                  Liste wählen …
                </option>
                {types.map((t) => {
                  const own = targets.filter((l) => l.listType === t);
                  return (
                    own.length > 0 && (
                      <optgroup key={t} label={LIST_TYPE_LABEL[t]}>
                        {own.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.id === me.defaultListId ? '⭐ ' : ''}
                            {l.name}
                          </option>
                        ))}
                      </optgroup>
                    )
                  );
                })}
              </select>
            </label>
            <label className="check field">
              <input type="checkbox" checked={keep || mustKeep} disabled={mustKeep} onChange={(e) => setKeep(e.target.checked)} /> Ursprüngliche Liste behalten
            </label>
            <p className="muted">
              Alle Einträge ziehen um, auch erledigte. Verknüpfungen auf „{list.name}“ zeigen danach auf die neue Liste.{' '}
              {isMain
                ? 'Die Hauptliste bleibt immer erhalten.'
                : !isOwner
                  ? 'Löschen kann die Liste nur, wem sie gehört.'
                  : !keep && 'Die Liste wird gelöscht – das lässt sich nicht rückgängig machen.'}
            </p>
          </>
        )}

        <footer className="sheet__actions">
          <span className="spacer" />
          <button type="button" className="btn" onClick={() => ref.current?.close()}>
            Abbrechen
          </button>
          <button type="submit" className={`btn ${keep || mustKeep ? 'btn--primary' : 'btn--danger'}`} disabled={!target}>
            {keep || mustKeep ? 'Verschieben' : 'Verschieben und löschen'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
