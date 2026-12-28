import { canReset, type ListRow, type Me } from '@shopping/shared';
import { useEffect } from 'react';
import { checkAll, resetList, archiveList, deleteList, leaveList, saveAsTemplate, setDefaultNotebook, setMainList, shareListAsText } from '../actions';
import { ListAvatars } from './ListAvatars';
import { SyncBadge } from './SyncBadge';
import { db } from '../db';
import { navigate } from '../hooks';

interface ListMenuProps {
  list: ListRow;
  me: Me;
  /** Phones: sync state and the people with access are shown in the menu. */
  compact: boolean;
  membersSeen: number;
  isDefaultNotebook: boolean;
  hasTemplates: boolean;
  onClose: () => void;
  onApplyTemplate: () => void;
  onMembers: () => void;
  onEdit: () => void;
  onMove: () => void;
  onCopied: () => void;
  onNotice: (text: string) => void;
}

export function ListMenu({
  list,
  me,
  compact,
  membersSeen,
  hasTemplates,
  onClose,
  onApplyTemplate,
  onMembers,
  onEdit,
  onMove,
  onCopied,
  onNotice,
  isDefaultNotebook,
}: ListMenuProps) {
  const guest = me.isGuest;
  const notebook = list.listType === 'note';
  const isOwner = list.ownerId === me.id;

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.menu')) onClose();
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [onClose]);

  return (
    <div className="menu__panel" role="menu">
      {compact && (
        <div className="menu__status">
          <SyncBadge guest={guest} always />
        </div>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onEdit();
          onClose();
        }}
      >
        ✏️ Bearbeiten …
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onMembers();
          onClose();
        }}
      >
        <span>👥 Berechtigungen …</span>
        {compact && <ListAvatars listId={list.id} refresh={membersSeen} inline />}
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          void shareListAsText(list, me.categoryOrder).then((r) => r === 'copied' && onCopied());
        }}
      >
        📋 Als Text teilen …
      </button>
      {!list.isTemplate && hasTemplates && !guest && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onApplyTemplate();
            onClose();
          }}
        >
          Mit Vorlage abgleichen …
        </button>
      )}
      {!list.isTemplate && !guest && !notebook && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            const name = prompt('Name der Vorlage', list.name);
            if (name?.trim()) void saveAsTemplate(list, name.trim()).then((id) => navigate({ page: 'list', listId: id }));
            onClose();
          }}
        >
          Als Vorlage speichern
        </button>
      )}
      {!list.isTemplate && !guest && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onMove();
            onClose();
          }}
        >
          In andere Liste verschieben …
        </button>
      )}
      {!list.isTemplate && !guest && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            void archiveList(list.id, !list.archivedAt);
            if (!list.archivedAt) {
              navigate({ page: 'list' });
              onNotice(`„${list.name}“ ist im Archiv – dort lässt sie sich wiederherstellen oder endgültig löschen.`);
            }
            onClose();
          }}
        >
          {list.archivedAt ? 'Aus dem Archiv holen' : 'Archivieren'}
        </button>
      )}
      {notebook && !isDefaultNotebook && !list.isTemplate && !list.archivedAt && !guest && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            void setDefaultNotebook(list.id);
            onClose();
          }}
        >
          ⭐ Als Standard-Notizbuch festlegen
        </button>
      )}
      {list.id !== me.defaultListId && !notebook && !list.isTemplate && !list.archivedAt && !guest && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            void setMainList(list.id);
            onClose();
          }}
        >
          ⭐ Als Hauptliste festlegen
        </button>
      )}
      {!list.isTemplate && !notebook && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            void db.items
              .where('listId')
              .equals(list.id)
              .filter((i) => !i.checked && !i.deleted)
              .count()
              .then((n) => {
                if (n === 0) return onNotice('Es ist schon alles erledigt.');
                if (confirm(`Alle ${n} offenen Einträge als erledigt markieren?`))
                  void checkAll(list.id).then((c) => onNotice(c === 1 ? '1 Eintrag als erledigt markiert.' : `${c} Einträge als erledigt markiert.`));
              });
          }}
        >
          ✓ Alle als erledigt markieren
        </button>
      )}
      {canReset(list) && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            void db.items
              .where('listId')
              .equals(list.id)
              .filter((i) => i.checked && !i.deleted)
              .count()
              .then((n) => {
                if (n === 0) return onNotice('Es ist noch nichts abgehakt.');
                if (confirm(n === 1 ? 'Den abgehakten Eintrag wieder öffnen?' : `Alle ${n} abgehakten Einträge wieder öffnen?`))
                  void resetList(list.id).then((c) => onNotice(c === 1 ? '1 Eintrag wieder offen.' : `${c} Einträge wieder offen.`));
              });
          }}
        >
          ↺ Alles zurücksetzen
        </button>
      )}
      {!isOwner && !guest && (
        <button
          type="button"
          role="menuitem"
          className="danger"
          onClick={() => {
            if (confirm(`„${list.name}“ verlassen? Du brauchst dann wieder den Link.`)) {
              void leaveList(list.id).then(() => navigate({ page: 'list' }));
            }
            onClose();
          }}
        >
          Liste verlassen
        </button>
      )}
      {/* Lists are archived first; only from the archive (and templates) they are deleted for good. */}
      {isOwner && (list.isTemplate || list.archivedAt) && (
        <button
          type="button"
          role="menuitem"
          className="danger"
          onClick={() => {
            if (confirm(`„${list.name}“ endgültig löschen? Das lässt sich nicht rückgängig machen.`)) {
              void deleteList(list.id);
              navigate({ page: 'list' });
            }
            onClose();
          }}
        >
          {list.isTemplate ? 'Vorlage löschen' : 'Endgültig löschen'}
        </button>
      )}
    </div>
  );
}
