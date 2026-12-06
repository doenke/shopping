import { expect, test } from '@playwright/test';
import { login, phone, takeSuggestedStatuses } from './helpers';

/** ToDo lists on the desktop: Arbeitsmodus, table, statuses, Kanban. */
test('Arbeitsmodus hides lists; ToDo lists on the desktop are a table', async ({ page }, info) => {
  test.skip(phone(page), 'the table is for the desktop');
  await login(page, `Hanna ${info.project.name}`);
  const work = await (await page.request.post('/api/v1/lists', { data: { name: 'Projekt X', type: 'todo', group: 'Arbeit' } })).json();
  const home = await (await page.request.post('/api/v1/lists', { data: { name: 'Haus', type: 'todo' } })).json();
  await page.request.post('/api/v1/lists', { data: { name: 'Wocheneinkauf' } });
  await page.request.post(`/api/v1/lists/${work.id}/items`, { data: { items: ['Angebot schicken'] } });
  // Any ToDo list gets the table – no mode needed.
  await page.goto(`/#/list/${home.id}`);
  await expect(page.locator('.work-table, .work-empty').first()).toBeVisible();
  await page.goto(`/#/list/${work.id}`);
  await page.keyboard.press('n');
  await page.keyboard.type('Vertrag senden !morgen');
  await page.keyboard.press('Enter');
  const row = page.locator('.work-row', { hasText: 'Vertrag senden' });
  await expect(row).toContainText('Morgen');
  await row.click();
  await expect(page.getByRole('textbox', { name: 'Titel' })).toHaveValue('Vertrag senden');
  await page.keyboard.press(' ');
  await expect(page.locator('.work-table')).toContainText('Erledigt (1)');
  // The Arbeitsmodus only hides the other lists.
  await page.getByRole('button', { name: 'Arbeitsmodus' }).click();
  await expect(page.locator('.sidebar')).toContainText('Projekt X');
  await expect(page.locator('.sidebar')).not.toContainText('Wocheneinkauf');
  await expect(page.locator('.sidebar')).not.toContainText('Haus');
  await page.getByRole('button', { name: 'Arbeitsmodus' }).click();
  await expect(page.locator('.sidebar')).toContainText('Wocheneinkauf');
});

test('a ToDo list gets statuses; tasks get one', async ({ page }, info) => {
  test.skip(phone(page), 'table and details on the desktop');
  await login(page, `Jan ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Projekt', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, { data: { items: ['Konzept'] } });
  await page.goto(`/#/list/${list.id}`);
  await page.getByRole('button', { name: 'Listenmenü' }).click();
  await page.getByRole('menuitem', { name: /Bearbeiten/ }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('button', { name: /übernehmen/ }).click();
  await expect(dialog.getByRole('textbox', { name: 'Status 2' })).toHaveValue('In Arbeit');
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.locator('.work-table th', { hasText: 'Status' })).toBeVisible();
  await page.locator('.work-row', { hasText: 'Konzept' }).click();
  await page.locator('.work-detail').getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Wartet' });
  await expect(page.locator('.work-row', { hasText: 'Konzept' })).toContainText('Wartet');
  // In the table: click the status pill, pick from the pills underneath.
  await page
    .locator('.work-row', { hasText: 'Konzept' })
    .getByRole('button', { name: /Status: Wartet/ })
    .click();
  await page.getByRole('listbox', { name: 'Status wählen' }).getByRole('option', { name: 'Neu' }).click();
  await expect(page.getByRole('listbox', { name: 'Status wählen' })).toHaveCount(0);

  // Default "In Arbeit": new entries get it, existing ones keep theirs.
  await page.getByRole('button', { name: 'Listenmenü' }).click();
  await page.getByRole('menuitem', { name: /Bearbeiten/ }).click();
  await page.locator('dialog[open]').getByRole('radio', { name: 'In Arbeit als Standard' }).check();
  await page.locator('dialog[open]').getByRole('button', { name: 'Speichern' }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.keyboard.press('n');
  await page.keyboard.type('Umsetzung');
  await page.keyboard.press('Enter');
  await expect(page.locator('.work-row', { hasText: 'Umsetzung' })).toContainText('In Arbeit');
  await expect(page.locator('.work-row', { hasText: 'Konzept' })).toContainText('Neu');
});

test('Kanban: cards move between status columns and to Erledigt', async ({ page }, info) => {
  test.skip(phone(page), 'the board is for the desktop');
  await login(page, `Kim ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Board', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, { data: { items: ['Konzept', 'Rechnung'] } });
  await page.goto(`/#/list/${list.id}`);
  // Without statuses there is no Kanban (it needs columns): no switch.
  await expect(page.getByRole('button', { name: 'Kanban' })).toHaveCount(0);
  await takeSuggestedStatuses(page, { doneColumn: true });
  await page.getByRole('button', { name: 'Kanban' }).click();
  await expect(page.locator('.kanban-col__title')).toHaveText(['Neu 2', 'In Arbeit 0', 'Wartet 0', 'Erledigt 0']);
  const col = (name: string) => page.locator('.kanban-col', { has: page.locator('.kanban-col__title', { hasText: name }) });
  await page.locator('.kanban-card', { hasText: 'Konzept' }).dragTo(col('In Arbeit').locator('.kanban-col__cards'));
  await expect(col('In Arbeit')).toContainText('Konzept');
  await page.locator('.kanban-card', { hasText: 'Rechnung' }).dragTo(col('Erledigt').locator('.kanban-col__cards'));
  await expect(col('Erledigt')).toContainText('Rechnung');
  // And back: open again, in the column it was dropped on.
  await page.locator('.kanban-card', { hasText: 'Rechnung' }).dragTo(col('Wartet').locator('.kanban-col__cards'));
  await expect(col('Wartet')).toContainText('Rechnung');
  // The board shows it at once; the server has it once the change is synced.
  await expect
    .poll(async () => {
      const items = (await (await page.request.get(`/api/v1/lists/${list.id}?items=all`)).json()).items as { name: string; status: string; checked: boolean }[];
      const r = items.find((i) => i.name === 'Rechnung');
      return r && { status: r.status, checked: r.checked };
    })
    .toEqual({ status: 'Wartet', checked: false });
});

test('Kanban: the order within a column is set by hand', async ({ page }, info) => {
  test.skip(phone(page), 'the board is for the desktop');
  await login(page, `Lea ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Reihenfolge', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, { data: { items: ['Erstens', 'Zweitens', 'Drittens'] } });
  await page.goto(`/#/list/${list.id}`);
  await takeSuggestedStatuses(page);
  await page.getByRole('button', { name: 'Kanban' }).click();
  const titles = page.locator('.kanban-col').first().locator('.kanban-card__title');
  await expect(titles).toHaveText(['Erstens', 'Zweitens', 'Drittens']);
  // "Drittens" onto the upper half of "Erstens": it goes first.
  await page.locator('.kanban-card', { hasText: 'Drittens' }).dragTo(page.locator('.kanban-card', { hasText: 'Erstens' }), { targetPosition: { x: 20, y: 4 } });
  await expect(titles).toHaveText(['Drittens', 'Erstens', 'Zweitens']);
  // Kept after a reload (it is synced).
  await page.reload();
  await expect(page.locator('.kanban-col').first().locator('.kanban-card__title')).toHaveText(['Drittens', 'Erstens', 'Zweitens']);
  // A click only selects; the details open on double click.
  await page.locator('.kanban-card', { hasText: 'Erstens' }).click();
  await expect(page.locator('.work-detail')).toHaveCount(0);
  await page.locator('.kanban-card', { hasText: 'Erstens' }).dblclick();
  await expect(page.getByRole('textbox', { name: 'Titel' })).toHaveValue('Erstens');
});

test('the task table: rows are put in another order by dragging', async ({ page }, info) => {
  await login(page, `Rike ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Sortieren', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, { data: { items: ['Erstens', 'Zweitens', 'Drittens', 'Später !12.12.2099'] } });
  await page.goto(`/#/list/${list.id}`);
  const titles = page.locator('.work-row .work-row__title');
  await expect(titles).toHaveText(['Später', 'Erstens', 'Zweitens', 'Drittens']);
  // Phones drag at the grip, the desktop anywhere on the row.
  const handle = (name: string) => {
    const row = page.locator('.work-row', { hasText: name });
    return phone(page) ? row.locator('[data-drag-grip]') : row;
  };
  // "Drittens" onto the upper half of "Erstens": it goes first.
  await handle('Drittens').dragTo(page.locator('.work-row', { hasText: 'Erstens' }), { targetPosition: { x: 60, y: 3 } });
  await expect(titles).toHaveText(['Später', 'Drittens', 'Erstens', 'Zweitens']);
  // Kept after a reload (it is synced).
  await page.reload();
  await expect(titles).toHaveText(['Später', 'Drittens', 'Erstens', 'Zweitens']);
  // The due date decides first: a task without one does not go among the dated ones.
  await handle('Zweitens').dragTo(page.locator('.work-row', { hasText: 'Später' }), { targetPosition: { x: 60, y: 3 } });
  await expect(titles).toHaveText(['Später', 'Drittens', 'Erstens', 'Zweitens']);
});

test('Kalender: a column for each day with tasks, dragging sets the date', async ({ page }, info) => {
  test.skip(phone(page), 'the board is for the desktop');
  await login(page, `Wim ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Weihnachtsessen', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, {
    data: { items: ['Gans !25.12.2099', 'Rotkohl !25.12.2099', 'Plätzchen !21.12.2099', 'Raclette'] },
  });
  await page.goto(`/#/list/${list.id}`);
  // Also without statuses: Tabelle and Kalender.
  await page.getByRole('button', { name: 'Kalender' }).click();
  const titles = page.locator('.kanban-col__title');
  await expect(titles).toHaveCount(3);
  await expect(titles.nth(0)).toContainText('Ohne Datum');
  await expect(titles.nth(1)).toContainText('21.12.');
  await expect(titles.nth(2)).toContainText('25.12.');
  await expect(titles.nth(2)).toContainText('1. Weihnachtstag');
  // The days in between are left out; a narrow gap says how many.
  await expect(page.locator('.kanban-gap')).toHaveText('3 Tage');
  // Dragging opens the short gap: "Raclette" onto the 24th.
  const raclette = page.locator('.kanban-card', { hasText: 'Raclette' });
  const box = (await raclette.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + 30, { steps: 3 });
  const eve = page.locator('.kanban-col', { hasText: 'Heiligabend' });
  await expect(eve).toBeVisible();
  const target = (await eve.boundingBox())!;
  await page.mouse.move(target.x + 40, target.y + 60, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.kanban-col', { hasText: 'Heiligabend' })).toContainText('Raclette');
  await expect(page.locator('.kanban-col__title', { hasText: 'Ohne Datum' })).toHaveCount(0);
  // Alt + → moves a card a day later – the 26th shows up.
  await page.locator('.kanban-card', { hasText: 'Rotkohl' }).click();
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.locator('.kanban-col', { hasText: '2. Weihnachtstag' })).toContainText('Rotkohl');
  // The date is the task's own: the table shows it too.
  await page.getByRole('button', { name: 'Tabelle' }).click();
  await expect(page.locator('.work-row', { hasText: 'Raclette' })).toContainText('24.12.');
});

test('Kanban by keyboard: Alt + arrows move a card', async ({ page }, info) => {
  test.skip(phone(page), 'the board is for the desktop');
  await login(page, `Mo ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Tastatur-Board', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, { data: { items: ['Eins', 'Zwei'] } });
  await page.goto(`/#/list/${list.id}`);
  await takeSuggestedStatuses(page);
  await page.getByRole('button', { name: 'Kanban' }).click();
  const col = (name: string) => page.locator('.kanban-col', { has: page.locator('.kanban-col__title', { hasText: name }) });
  await page.locator('.kanban-card', { hasText: 'Zwei' }).focus();
  // Up one place, then one column to the right – the card keeps the focus.
  const focused = page.locator('.kanban-card:focus');
  // Each move re-draws the card in its new place; it gets the focus back before the next key.
  await page.keyboard.press('Alt+ArrowUp');
  await expect(col('Neu').locator('.kanban-card__title')).toHaveText(['Zwei', 'Eins']);
  await expect(focused).toContainText('Zwei');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(col('In Arbeit')).toContainText('Zwei');
  await expect(focused).toContainText('Zwei');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(col('Wartet')).toContainText('Zwei');
  await expect(focused).toContainText('Zwei');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(col('In Arbeit')).toContainText('Zwei');
});

test('several entries move into another list: dragged onto the sidebar or with V', async ({ page }, info) => {
  test.skip(phone(page), 'mouse and keyboard on the desktop');
  await login(page, `Nora ${info.project.name} ${info.repeatEachIndex}`);
  const from = await (await page.request.post('/api/v1/lists', { data: { name: 'Quelle', type: 'todo' } })).json();
  const to = await (await page.request.post('/api/v1/lists', { data: { name: 'Ziel', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${from.id}/items`, { data: { items: ['Eins', 'Zwei', 'Drei'] } });
  await page.goto(`/#/list/${from.id}`);
  // Columns nobody uses are not shown.
  await expect(page.locator('.work-table th')).toHaveText(['', 'Aufgabe']);
  await page.locator('.work-row', { hasText: 'Eins' }).click();
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('.work-row.is-picked')).toHaveCount(2);
  await page.locator('.work-row', { hasText: 'Zwei' }).dragTo(page.locator('.sidebar a', { hasText: 'Ziel' }));
  await expect(page.locator('.work-row')).toHaveText([/Drei/]);
  await expect(page.locator('.snackbar--toast')).toContainText('2 Einträge nach „Ziel“ verschoben');
  // V: "Verschieben nach …", then undo.
  await page.locator('.work-row', { hasText: 'Drei' }).click();
  await page.keyboard.press('v');
  await page.getByRole('textbox', { name: 'Liste suchen' }).fill('Ziel');
  await expect(page.getByRole('option')).toHaveText([/Ziel/]);
  await page.keyboard.press('Enter');
  await expect(page.locator('.work-row')).toHaveCount(0);
  await page.locator('.snackbar--toast').getByRole('button', { name: 'Rückgängig' }).click();
  await expect(page.locator('.work-row')).toHaveText([/Drei/]);
  // The undo reaches the server through sync – wait for it.
  await expect
    .poll(async () => (await (await page.request.get(`/api/v1/lists/${to.id}`)).json()).items.map((i: { name: string }) => i.name).sort())
    .toEqual(['Eins', 'Zwei']);
});

test('phones: ToDo lists as a compact table, a tap opens the task', async ({ page }, info) => {
  test.skip(!phone(page), 'the phone layout');
  await login(page, `Ole ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Handy', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, { data: { text: 'Vertrag senden !morgen #Kunde' } });
  await page.goto(`/#/list/${list.id}`);
  const row = page.locator('.work-row', { hasText: 'Vertrag senden' });
  await expect(row).toContainText('Morgen');
  await row.click();
  await expect(page.getByRole('textbox', { name: 'Titel' })).toHaveValue('Vertrag senden');
  await page.getByRole('button', { name: 'Details schließen' }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  // Typing a task shows no suggestion tiles.
  await page.getByRole('textbox', { name: 'Neue Aufgabe' }).fill('Report');
  await expect(page.locator('.addbar__results .tile')).toHaveCount(0);
});

test('the task table groups by Fällig, Bereich and Wer (one row per person)', async ({ page }, info) => {
  await login(page, `Pia ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Gruppen', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, {
    data: { items: ['Vertrag senden !heute #Kunde', 'Hecke schneiden @Anna @Ben #Garten', 'Steuer machen'] },
  });
  await page.goto(`/#/list/${list.id}`);
  const titles = page.locator('.work-table__title');
  const group = page.getByRole('group', { name: 'Gruppieren nach' });
  await expect(group.getByRole('button', { name: 'Fällig' })).toHaveAttribute('aria-pressed', 'true');
  await expect(titles).toHaveText([/Heute/, /Ohne Datum/]);
  await group.getByRole('button', { name: 'Bereich' }).click();
  await expect(titles).toHaveText([/Garten/, /Kunde/, /Ohne Bereich/]);
  // "Wer": a task for two people shows up with each of them.
  await group.getByRole('button', { name: 'Wer' }).click();
  await expect(titles).toHaveText([/Anna/, /Ben/, /Ohne Zuständigkeit/]);
  await expect(page.locator('.work-row', { hasText: 'Hecke schneiden' })).toHaveCount(2);
  // Ticking off Anna's part leaves Ben's.
  await page
    .locator('tbody', { has: page.locator('.work-table__title', { hasText: 'Anna' }) })
    .getByRole('button', { name: 'Erledigt' })
    .click();
  await expect(titles).toHaveText([/Ben/, /Ohne Zuständigkeit/]);
  await group.getByRole('button', { name: 'Alle' }).click();
  await expect(titles).toHaveCount(0);
  await expect(page.locator('.work-row')).toHaveCount(3);
  // Remembered for this list.
  await page.reload();
  await expect(group.getByRole('button', { name: 'Alle' })).toHaveAttribute('aria-pressed', 'true');
});

test('sidebar groups fold away and stay folded', async ({ page }, info) => {
  test.skip(phone(page), 'the sidebar is always there on the desktop');
  await login(page, `Lea ${info.project.name}`);
  await page.request.post('/api/v1/lists', { data: { name: 'Projekt Y', type: 'todo', group: 'Arbeit' } });
  await page.request.post('/api/v1/lists', { data: { name: 'Rasen', type: 'todo', group: 'Haus' } });
  await page.request.post('/api/v1/lists', { data: { name: 'Urlaub', type: 'packing' } });
  const garden = await (await page.request.post('/api/v1/lists', { data: { name: 'Gartenarbeit', type: 'todo', group: 'Haus' } })).json();
  await page.goto(`/#/list/${garden.id}`);
  const sidebar = page.locator('.sidebar');
  await expect(sidebar).toContainText('Projekt Y');
  // A ToDo Kategorie folds on its own …
  await sidebar.getByRole('button', { name: 'Arbeit', exact: true }).click();
  await expect(sidebar).not.toContainText('Projekt Y');
  await expect(sidebar).toContainText('Rasen');
  // … a whole section too, and it stays so after a reload.
  await sidebar.getByRole('button', { name: 'Packlisten', exact: true }).click();
  await expect(sidebar).not.toContainText('Urlaub');
  await page.reload();
  await expect(sidebar).toContainText('Rasen');
  await expect(sidebar).not.toContainText('Urlaub');
  await expect(sidebar).not.toContainText('Projekt Y');
  // The open list stays visible in a folded group.
  await sidebar.getByRole('button', { name: 'Haus', exact: true }).click();
  await expect(sidebar).toContainText('Gartenarbeit');
  await expect(sidebar).not.toContainText('Rasen');
  await sidebar.getByRole('button', { name: 'Arbeit', exact: true }).click();
  await expect(sidebar).toContainText('Projekt Y');
});

test('lists are sorted by dragging them in the sidebar', async ({ page }, info) => {
  test.skip(phone(page), 'dragging with the mouse on the desktop');
  await login(page, `Mia ${info.project.name}`);
  for (const name of ['Alpha', 'Beta', 'Gamma']) await page.request.post('/api/v1/lists', { data: { name, type: 'packing' } });
  await page.goto('/');
  const names = page.locator('.sidebar li[data-sort-id]', { hasText: /Alpha|Beta|Gamma/ });
  await expect(names).toHaveText([/Alpha/, /Beta/, /Gamma/]);
  // Gamma onto the top half of Alpha: first.
  const from = (await names.nth(2).boundingBox())!;
  const to = (await names.nth(0).boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, from.y - 10, { steps: 4 });
  await page.mouse.move(to.x + 20, to.y + 4, { steps: 6 });
  await page.mouse.up();
  await expect(names).toHaveText([/Gamma/, /Alpha/, /Beta/]);
  // It was a drag, not a click, and the order is kept.
  await page.reload();
  await expect(names).toHaveText([/Gamma/, /Alpha/, /Beta/]);
});

test('the task details get wider or narrower with the mouse', async ({ page }, info) => {
  test.skip(phone(page), 'the details column is for the desktop');
  await login(page, `Noah ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Projekt Z', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, { data: { items: ['Konzept'] } });
  await page.goto(`/#/list/${list.id}`);
  await page.locator('.work-row', { hasText: 'Konzept' }).click();
  const side = page.locator('.task-board__side');
  const before = (await side.boundingBox())!.width;
  const handle = (await page.getByRole('separator', { name: 'Breite der Details' }).boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 200);
  await page.mouse.down();
  await page.mouse.move(handle.x - 150, handle.y + 200, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await side.boundingBox())!.width).toBeGreaterThan(before + 100);
  // Kept after a reload; a double click goes back to the default.
  await page.reload();
  await page.locator('.work-row', { hasText: 'Konzept' }).click();
  expect((await side.boundingBox())!.width).toBeGreaterThan(before + 100);
  await page.getByRole('separator', { name: 'Breite der Details' }).dblclick();
  await expect.poll(async () => Math.round((await side.boundingBox())!.width)).toBe(Math.round(before));
});

test('tasks by voice: 🎤 in the field for new tasks', async ({ page }, info) => {
  // The browser's speech recognition, answering with a fixed sentence.
  await page.addInitScript(() => {
    class FakeRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      start() {
        setTimeout(() => {
          this.onresult?.({ results: [[{ transcript: 'Reifen wechseln !morgen' }]] });
          this.onend?.();
        }, 50);
      }
      stop() {
        this.onend?.();
      }
      abort() {}
    }
    const w = window as unknown as { SpeechRecognition: unknown; webkitSpeechRecognition: unknown };
    w.SpeechRecognition = w.webkitSpeechRecognition = FakeRecognition;
  });
  await login(page, `Uwe ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Zuhause', type: 'todo' } })).json();
  await page.goto(`/#/list/${list.id}`);
  await page.getByRole('button', { name: 'Sprechen' }).click();
  const field = page.getByRole('textbox', { name: 'Neue Aufgabe' });
  await expect(field).toHaveValue('Reifen wechseln !morgen');
  await field.press('Enter');
  await expect(page.locator('.work-row', { hasText: 'Reifen wechseln' })).toContainText('Morgen');
});

test('task details: done, and open again', async ({ page }, info) => {
  await login(page, `Ulla ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Fest', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, { data: { items: ['Tisch decken'] } });
  await page.goto(`/#/list/${list.id}`);
  await page.locator('.work-row', { hasText: 'Tisch decken' }).click();
  const details = page.locator('.work-detail');
  await details.getByRole('button', { name: '☑ Erledigt' }).click();
  await expect(page.locator('.work-table')).toContainText('Erledigt (1)');
  await details.getByRole('button', { name: '↺ Wieder offen' }).click();
  await expect(page.locator('.work-table')).not.toContainText('Erledigt (1)');
  await expect(page.locator('.work-row', { hasText: 'Tisch decken' })).not.toHaveClass(/work-row--done/);
});

test('phones: Kanban and Kalender as columns to swipe, a long press drags a card', async ({ page }, info) => {
  test.skip(!phone(page), 'the swipe board is for phones');
  await login(page, `Pia ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Handy-Board', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, { data: { items: ['Konzept', 'Rechnung !12.12.2099'] } });
  await page.goto(`/#/list/${list.id}`);
  await takeSuggestedStatuses(page);
  await page.getByRole('button', { name: 'Kanban' }).click();
  const tabs = page.locator('.kanban-tabs button');
  await expect(tabs).toHaveText(['Neu 2', 'In Arbeit 0', 'Wartet 0']);
  await expect(tabs.first()).toHaveAttribute('aria-pressed', 'true');

  // A tab jumps to its column.
  await tabs.nth(2).click();
  await expect(tabs.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await tabs.first().click();
  await expect(tabs.first()).toHaveAttribute('aria-pressed', 'true');

  // A tap opens the task.
  await page.locator('.kanban-card', { hasText: 'Konzept' }).click();
  await expect(page.locator('dialog.task-page[open]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.task-page[open]')).toHaveCount(0);

  // A long press picks the card up; at the right edge the next column comes in.
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const box = (await page.locator('.kanban-card', { hasText: 'Konzept' }).boundingBox())!;
  const width = page.viewportSize()!.width;
  const y = box.y + box.height / 2;
  await touch('touchStart', box.x + 20, y);
  await page.waitForTimeout(500);
  await touch('touchMove', box.x + 40, y);
  await expect(page.locator('.kanban-ghost')).toBeVisible();
  await touch('touchMove', width - 10, y);
  const inArbeit = page.locator('.kanban-col', { has: page.locator('.kanban-col__title', { hasText: 'In Arbeit' }) });
  await expect.poll(async () => (await inArbeit.boundingBox())!.x).toBeLessThan(width / 2);
  // Away from the edge: the board stops.
  await touch('touchMove', width / 2, y);
  const target = (await inArbeit.boundingBox())!;
  await touch('touchMove', target.x + 60, y);
  await touch('touchEnd', target.x + 60, y);
  await expect(inArbeit).toContainText('Konzept');
  await expect(tabs.nth(1)).toHaveText('In Arbeit 1');

  // Kalender: starts at the next day with tasks.
  await page.getByRole('button', { name: 'Kalender' }).click();
  await expect(page.locator('.kanban-tabs button[aria-pressed="true"]')).toContainText('12.12.2099');
});

test('phones: in the Kalender a card can be dragged again and again (the columns stay put)', async ({ page }, info) => {
  test.skip(!phone(page), 'the swipe board is for phones');
  await login(page, `Ole ${info.project.name}`);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Festtage', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, { data: { items: ['Gans !20.12.2099', 'Ente !24.12.2099'] } });
  await page.goto(`/#/list/${list.id}`);
  await page.getByRole('button', { name: 'Kalender' }).click();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const width = page.viewportSize()!.width;
  const day = (d: string) => page.locator(`.kanban > [data-column="2099-12-${d}"]`);
  const columnAt = (x: number, y: number) =>
    page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest<HTMLElement>('[data-column]')?.dataset.column ?? null, [x, y]);

  // Twice: a day later each time.
  for (const [from, to] of [
    ['20', '21'],
    ['21', '22'],
  ] as const) {
    const card = day(from).locator('.kanban-card', { hasText: 'Gans' });
    await card.scrollIntoViewIfNeeded();
    const box = (await card.boundingBox())!;
    const y = box.y + box.height / 2;
    await touch('touchStart', box.x + 20, y);
    await page.waitForTimeout(500);
    await touch('touchMove', box.x + 30, y);
    await expect(page.locator('.kanban-ghost')).toBeVisible();
    // "Ohne Datum" and the days in between showed up – the day under the finger is still the same.
    await expect(page.locator('.kanban > [data-column="__none__"]')).toHaveCount(1);
    expect(await columnAt(box.x + 30, y)).toBe(`2099-12-${from}`);
    await touch('touchMove', width - 10, y);
    await expect.poll(async () => (await day(to).boundingBox())?.x ?? width).toBeLessThan(width / 2);
    await touch('touchMove', width / 2, y);
    const target = (await day(to).boundingBox())!;
    await touch('touchMove', target.x + 40, y);
    await touch('touchEnd', target.x + 40, y);
    await expect(day(to)).toContainText('Gans');
  }
  const items = (await (await page.request.get(`/api/v1/lists/${list.id}?items=all`)).json()).items as { name: string; due: string }[];
  expect(items.find((i) => i.name === 'Gans')!.due).toBe('2099-12-22');
});
