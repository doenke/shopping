import { expect, test, type Page } from '@playwright/test';
import { login, phone } from './helpers';

const notebook = async (page: Page, name: string) =>
  (await (await page.request.post('/api/v1/lists', { data: { name, type: 'note' } })).json()) as { id: string };
const card = (page: Page, title: string) => page.locator('.note-card', { has: page.locator('.note-card__title', { hasText: new RegExp(`^${title}$`) }) });
const serverText = async (page: Page, title: string) =>
  (await (await page.request.get(`/api/v1/notes/${encodeURIComponent(title)}`)).json()).text as string | null;
const back = async (page: Page) => {
  if (phone(page)) await page.getByRole('button', { name: 'Zurück' }).click();
};

test('a new notebook: write a note, format it, tick a box, pin it, delete and undo', async ({ page }, info) => {
  await login(page, `Nora ${info.project.name}`);
  await page.goto('/');
  if (phone(page)) await page.getByRole('button', { name: 'Listen', exact: true }).click();
  await page.locator('.sidebar__new').click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('button', { name: /Notizbuch/ }).click();
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Notizen');
  await expect(dialog.getByRole('checkbox', { name: /Privat/ })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: /Vorlage/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Anlegen' }).click();

  await page.getByRole('textbox', { name: 'Neue Notiz' }).fill('Heizung; 2 l Öl');
  await page.keyboard.press('Enter');
  const text = page.getByRole('textbox', { name: 'Text', exact: true });
  await expect(text).toBeFocused();
  await page.keyboard.type('Wichtig');
  await text.selectText();
  await page.getByRole('button', { name: 'Fett' }).click();
  await expect(text).toHaveValue('**Wichtig**');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Checkbox' }).click();
  await page.keyboard.type('entlüften');
  // Enter goes on with the list.
  await page.keyboard.press('Enter');
  await page.keyboard.type('Druck prüfen');
  await expect(text).toHaveValue('**Wichtig**\n- [ ] entlüften\n- [ ] Druck prüfen');

  await page.getByRole('button', { name: 'Lesen' }).click();
  await expect(page.locator('.md strong')).toHaveText('Wichtig');
  await page.getByRole('checkbox', { name: 'entlüften' }).check();
  await expect.poll(() => serverText(page, 'Heizung; 2 l Öl')).toBe('**Wichtig**\n- [x] entlüften\n- [ ] Druck prüfen');
  await page.getByRole('button', { name: 'Anheften' }).click();
  await back(page);

  await page.getByRole('textbox', { name: 'Neue Notiz' }).fill('Später');
  await page.keyboard.press('Enter');
  await back(page);
  await expect(page.locator('.note-card__title')).toHaveText(['Heizung; 2 l Öl', 'Später']);
  await expect(card(page, 'Heizung; 2 l Öl')).toContainText('☑ entlüften · ☐ Druck prüfen');

  await card(page, 'Heizung; 2 l Öl').click();
  await page.getByRole('button', { name: 'Löschen' }).click();
  await expect(card(page, 'Heizung; 2 l Öl')).toHaveCount(0);
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(card(page, 'Heizung; 2 l Öl')).toContainText('entlüften');
});

test('changed offline and elsewhere: both texts stay, someone else’s change shows up live', async ({ page, context }, info) => {
  await login(page, `Olaf ${info.project.name}`);
  const book = await notebook(page, 'Haus');
  await page.request.post('/api/v1/notes', { data: { title: 'Plan', text: 'alt' } });
  await page.goto(`/#/list/${book.id}`);
  await card(page, 'Plan').click();
  await expect(page.locator('.md')).toHaveText('alt');
  await page.request.patch('/api/v1/notes/Plan', { data: { text: 'neu vom Server' } });
  await expect(page.locator('.md')).toHaveText('neu vom Server');

  await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  await context.setOffline(true);
  await page.getByRole('textbox', { name: 'Text', exact: true }).fill('offline geschrieben');
  await page.getByRole('button', { name: 'Lesen' }).click();
  await expect(card(page, 'Plan')).toContainText('offline geschrieben');
  // page.request goes offline with the context – the other device does not.
  const cookies = await context.cookies();
  const res = await fetch(new URL('/api/v1/notes/Plan', page.url()), {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') },
    body: JSON.stringify({ text: 'inzwischen woanders' }),
  });
  expect(res.ok).toBeTruthy();
  await context.setOffline(false);

  await expect(page.locator('.md')).toHaveText('inzwischen woanders', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Konfliktkopie öffnen' }).click();
  await expect(page.locator('.md')).toHaveText('offline geschrieben');
  await page.getByRole('button', { name: 'Behalten' }).click();
  await expect(page.locator('.note__conflict')).toHaveCount(0);
});

test('a task becomes a note, the default notebook gets shared text, the search opens a note', async ({ page }, info) => {
  await login(page, `Pia ${info.project.name}`);
  await notebook(page, 'Erstes');
  const second = await notebook(page, 'Zweites');
  await page.goto(`/#/list/${second.id}`);
  await page.getByRole('button', { name: 'Listenmenü' }).click();
  await expect(page.getByRole('menuitem', { name: /erledigt markieren|Vorlage|Hauptliste/ })).toHaveCount(0);
  await page.getByRole('menuitem', { name: /Standard-Notizbuch/ }).click();
  await expect.poll(async () => (await (await page.request.get('/api/v1/sync/pull?since=0')).json()).me.defaultNotebookId).toBe(second.id);

  // The default one is at the top of the sidebar, not among the other notebooks.
  if (phone(page)) await page.getByRole('button', { name: 'Listen', exact: true }).click();
  const sidebar = page.locator('.sidebar');
  const quick = sidebar.getByRole('group', { name: 'Schnellzugriff' }).getByRole('link');
  await expect(quick).toHaveCount(1);
  await expect(quick).toContainText('Zweites');
  await expect(quick).not.toContainText('⭐');
  await expect(sidebar.getByRole('link', { name: /Zweites/ })).toHaveCount(1);
  await expect(sidebar.getByRole('link', { name: /Erstes/ })).toHaveCount(1);
  await quick.click();
  await expect(page).toHaveURL(new RegExp(second.id));

  await page.goto(`/?share_title=${encodeURIComponent('Rezept')}&share_text=${encodeURIComponent('Mehl; Salz\nkneten')}`);
  const dialog = page.locator('dialog[open]');
  const asNote = dialog.getByRole('button', { name: 'Als Notiz' });
  if (await asNote.count()) await asNote.click();
  await dialog.getByRole('combobox').selectOption(second.id);
  await dialog.getByRole('button', { name: 'Hinzufügen' }).click();
  await expect(card(page, 'Rezept')).toContainText('Mehl; Salz kneten');

  // Ticked off in the ToDo list – a note is never done.
  const todo = await (await page.request.post('/api/v1/lists', { data: { name: 'Aufgaben', type: 'todo' } })).json();
  const added = await (await page.request.post(`/api/v1/lists/${todo.id}/items`, { data: { items: [{ name: 'Rezept', note: 'aus Aufgabe' }] } })).json();
  await page.request.post(`/api/v1/items/${added.added[0].id}/check`);
  await page.goto(`/#/list/${todo.id}`);
  await page.getByRole('button', { name: 'Listenmenü' }).click();
  await page.getByRole('menuitem', { name: /In andere Liste verschieben/ }).click();
  await page.locator('dialog[open]').getByRole('combobox').selectOption(second.id);
  await page.locator('dialog[open]').getByRole('button', { name: 'Verschieben' }).click();
  await expect(card(page, 'Rezept')).toHaveCount(2);

  await page.goto('/#/help');
  await page.keyboard.press('Control+k');
  await page.getByRole('textbox', { name: 'Suchen' }).fill('aus aufgabe');
  // The entries are read from the device's database when the search opens.
  await expect(page.getByRole('option', { name: /Rezept/ }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('.md')).toHaveText('aus Aufgabe');
});
