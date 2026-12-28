import type { RefSummary } from '../refs';

const ICON: Record<RefSummary['listType'], string> = { shopping: '🛒', packing: '🧳', todo: '☑', memo: '📌', note: '📝' };
const DONE_WORD: Record<RefSummary['listType'], string> = { shopping: 'gekauft', packing: 'eingepackt', todo: 'erledigt', memo: 'erledigt', note: '' };
const KIND: Record<RefSummary['listType'], string> = { shopping: 'Einkauf', packing: 'Packliste', todo: 'Aufgaben', memo: 'Merkliste', note: 'Notizen' };

/** On ToDo cards and rows: what the linked lists add up to – "🛒 1/5", or a green tick when all is done. */
export function RefChips({ summaries }: { summaries: RefSummary[] | undefined }) {
  if (!summaries?.length) return null;
  return (
    <span className="ref-chips">
      {summaries.map((s) => {
        const all = s.done === s.total;
        const label = `${KIND[s.listType]}: ${s.done} von ${s.total} ${DONE_WORD[s.listType]}`;
        return (
          <span key={s.listType} className={`ref-chip${all ? ' ref-chip--done' : ''}`} title={label} aria-label={label}>
            <span aria-hidden>{ICON[s.listType]}</span> {all ? '✓' : `${s.done}/${s.total}`}
          </span>
        );
      })}
    </span>
  );
}
