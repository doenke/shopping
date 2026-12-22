import { expect, test, type Page } from '@playwright/test';
import { login, phone, tile } from './helpers';

/** The own Photon server, as the app's server would answer (the e2e server has none). */
async function fakePlaces(page: Page) {
  await page.route('**/api/v1/places/search?**', (r) =>
    r.fulfill({ json: { places: [{ name: 'Hornbach', address: 'Bahnhofstraße 3, 22767 Hamburg', lat: 53.56, lon: 9.93 }] } }),
  );
  await page.route('**/api/v1/places/reverse?**', (r) => {
    const url = new URL(r.request().url());
    return r.fulfill({
      json: { name: 'Parkhaus Mitte', address: '22767 Hamburg', lat: Number(url.searchParams.get('lat')), lon: Number(url.searchParams.get('lon')) },
    });
  });
}

test('attachments: a button without any, a place found by name, a second link – and removed again', async ({ page }, info) => {
  await login(page, `Greta ${info.project.name}`);
  await fakePlaces(page);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Erledigen', type: 'memo' } })).json();
  await page.request.post(`/api/v1/lists/${list.id}/items`, { data: { text: 'Fliesen' } });
  await page.goto(`/#/list/${list.id}`);
  await tile(page, 'Fliesen').click({ button: 'right' });
  const dialog = page.locator('dialog[open]');
  // Nothing attached: just the button.
  await expect(dialog.locator('.attachment')).toHaveCount(0);
  await dialog.getByRole('button', { name: '📎 Anhang' }).click();
  await dialog.getByRole('button', { name: '📍 Ort' }).click();
  // Searched on Enter only – nothing goes to the server while typing.
  let searches = 0;
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/places/search')) searches++;
  });
  const placeInput = dialog.getByRole('searchbox', { name: 'Ort suchen' });
  await placeInput.fill('Hornbach');
  await page.waitForTimeout(700);
  expect(searches).toBe(0);
  await placeInput.press('Enter');
  await dialog.getByRole('option', { name: /Hornbach/ }).click();
  expect(searches).toBe(1);
  await expect(dialog.locator('.attachment--place')).toContainText('Bahnhofstraße 3');
  // More: "+ Anhang".
  await dialog.getByRole('button', { name: '+ Anhang' }).click();
  await dialog.getByRole('button', { name: '🔗 Link' }).click();
  await dialog.getByRole('textbox', { name: 'Link' }).fill('example.org/fliesen');
  await dialog.getByRole('button', { name: 'Hinzufügen' }).click();
  await expect(dialog.locator('.attachment')).toHaveCount(2);
  // The tile shows both, the server has both.
  await page.keyboard.press('Escape');
  await expect(tile(page, 'Fliesen').locator('.tile__link')).toHaveCount(2);
  await expect
    .poll(async () => (await (await page.request.get(`/api/v1/lists/${list.id}`)).json()).items[0].attachments.map((a: { type: string }) => a.type))
    .toEqual(['link', 'place']);
  // Removed again: back to the button.
  await tile(page, 'Fliesen').click({ button: 'right' });
  await dialog.getByRole('button', { name: /Anhang entfernen: Hornbach/ }).click();
  await dialog.getByRole('button', { name: /Anhang entfernen: .*fliesen/ }).click();
  await expect(dialog.locator('.attachment')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '📎 Anhang' })).toBeVisible();
});

test('"*" attaches the current location, with the address', async ({ page, context }, info) => {
  await login(page, `Hanno ${info.project.name}`);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 53.5511, longitude: 9.9937 });
  await fakePlaces(page);
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Merken', type: 'memo' } })).json();
  await page.goto(`/#/list/${list.id}`);
  const input = page.getByRole('searchbox', { name: 'Artikel hinzufügen' });
  await input.fill('Auto geparkt *');
  await input.press('Enter');
  await expect(tile(page, 'Auto geparkt').locator('.tile__link--place')).toBeVisible();
  await expect
    .poll(async () => (await (await page.request.get(`/api/v1/lists/${list.id}`)).json()).items[0]?.attachments)
    .toEqual([expect.objectContaining({ type: 'place', name: 'Parkhaus Mitte', lat: 53.5511, lon: 9.9937 })]);
  // Just "*": an entry of its own, named after the place.
  await input.fill('*');
  await input.press('Enter');
  await expect(tile(page, 'Parkhaus Mitte')).toBeVisible();
  await expect(tile(page, 'Parkhaus Mitte').locator('.tile__link--place')).toBeVisible();
});

test('a ToDo list as main list; "Standort merken" (app shortcut) puts the location there', async ({ page, context }, info) => {
  await login(page, `Ines ${info.project.name}`);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 53.5511, longitude: 9.9937 });
  await fakePlaces(page);
  await page.request.post('/api/v1/lists', { data: { name: 'Einkauf', type: 'shopping' } });
  const list = await (await page.request.post('/api/v1/lists', { data: { name: 'Erledigen', type: 'todo' } })).json();
  await page.goto(`/#/list/${list.id}`);
  await page.getByRole('button', { name: 'Listenmenü' }).click();
  await page.getByRole('menuitem', { name: /Als Hauptliste festlegen/ }).click();
  await expect.poll(async () => (await (await page.request.get(`/api/v1/lists/${list.id}`)).json()).isMain).toBe(true);

  await page.goto('/?action=here');
  await expect(page).toHaveURL(new RegExp(`#/list/${list.id}$`));
  await expect(page.locator('.work-row', { hasText: 'Parkhaus Mitte' })).toBeVisible();
  await expect
    .poll(async () => (await (await page.request.get(`/api/v1/lists/${list.id}`)).json()).items[0]?.attachments)
    .toEqual([expect.objectContaining({ type: 'place', name: 'Parkhaus Mitte', lat: 53.5511, lon: 9.9937 })]);
  // Taken once: reloading does not save it again.
  await page.reload();
  await expect(page.locator('.work-row', { hasText: 'Parkhaus Mitte' })).toHaveCount(1);
});

test('links: an entry links another entry and a list; both entries show it, it survives a move', async ({ page }, info) => {
  await login(page, `Ida ${info.project.name}`);
  const recipes = await (await page.request.post('/api/v1/lists', { data: { name: 'Rezepte', type: 'memo' } })).json();
  const menu = await (await page.request.post('/api/v1/lists', { data: { name: 'Menü', type: 'memo' } })).json();
  await page.request.post('/api/v1/lists', { data: { name: 'Klassiker', type: 'memo' } });
  await page.request.post(`/api/v1/lists/${recipes.id}/items`, { data: { text: 'Gans' } });
  await page.request.post(`/api/v1/lists/${menu.id}/items`, { data: { text: 'Erster Feiertag' } });
  await page.goto(`/#/list/${menu.id}`);
  await tile(page, 'Erster Feiertag').click({ button: 'right' });
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('button', { name: '📎 Anhang' }).click();
  await dialog.getByRole('button', { name: '🧷 Verknüpfung' }).click();
  await dialog.getByRole('searchbox', { name: 'Liste oder Eintrag suchen' }).fill('Gans');
  await dialog.getByRole('option', { name: /Gans/ }).click();
  // Grouped by list: "Rezepte" heads the group (not linked itself), "Gans" in it.
  await expect(dialog.locator('.attachment-group', { hasText: 'Rezepte' })).toContainText('Gans');
  // A whole list, too.
  await dialog.getByRole('button', { name: '+ Anhang' }).click();
  await dialog.getByRole('button', { name: '🧷 Verknüpfung' }).click();
  await dialog.getByRole('searchbox', { name: 'Liste oder Eintrag suchen' }).fill('Klassiker');
  await dialog.getByRole('option', { name: /Klassiker/ }).click();
  await expect(dialog.locator('.attachment-group')).toHaveCount(2);

  // Following the link: the other entry opens – and shows where it is linked from.
  await dialog.locator('.attachment--ref', { hasText: 'Gans' }).locator('.attachment__ref').click();
  await expect(page).toHaveURL(new RegExp(recipes.id));
  const other = page.locator('dialog[open]');
  await expect(other.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Gans');
  await expect(other.locator('.attachment--back')).toContainText('Erster Feiertag');
  await expect(other.locator('.attachment--back')).toContainText('verknüpft von');
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);

  // Moved to another list (desktop: onto the sidebar), the link goes along.
  if (!phone(page)) {
    await tile(page, 'Gans').dragTo(page.locator('.sidebar a', { hasText: 'Klassiker' }));
    await expect(tile(page, 'Gans')).toHaveCount(0);
    await page.goto(`/#/list/${menu.id}`);
    await tile(page, 'Erster Feiertag').click({ button: 'right' });
    // Now in the group of the linked list "Klassiker".
    await expect(page.locator('dialog[open] .attachment-group')).toHaveCount(1);
    await expect(page.locator('dialog[open] .attachment-group')).toContainText('Gans');
  }
});

test('links: typed into a linked list, the entries go onto it and are linked right away', async ({ page }, info) => {
  await login(page, `Jo ${info.project.name}`);
  const shop = await (await page.request.post('/api/v1/lists', { data: { name: 'Einkauf Fest' } })).json();
  const menu = await (await page.request.post('/api/v1/lists', { data: { name: 'Gerichte', type: 'memo' } })).json();
  await page.request.post(`/api/v1/lists/${shop.id}/items`, { data: { text: '1 kg Äpfel' } });
  await page.request.post(`/api/v1/lists/${menu.id}/items`, { data: { text: 'Rotkohl' } });
  await page.goto(`/#/list/${menu.id}`);
  await tile(page, 'Rotkohl').click({ button: 'right' });
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('button', { name: '📎 Anhang' }).click();
  await dialog.getByRole('button', { name: '🧷 Verknüpfung' }).click();
  await dialog.getByRole('searchbox', { name: 'Liste oder Eintrag suchen' }).fill('Einkauf Fest');
  await dialog.getByRole('option', { name: /Einkauf Fest/ }).click();
  const field = dialog.getByRole('textbox', { name: 'Auf „Einkauf Fest“ setzen' });
  await field.fill('1 Rotkohl; 500 g Äpfel');
  await field.press('Enter');
  const group = dialog.locator('.attachment-group', { hasText: 'Einkauf Fest' });
  await expect(group.locator('.attachment--in-group')).toHaveCount(2);
  // Merged with what was there: 1,5 kg Äpfel, one entry.
  await expect(group.locator('.attachment--in-group', { hasText: 'Äpfel' })).toContainText('1,5 kg');
  await expect(dialog).toBeVisible();
  // On the list, "Für: Rotkohl".
  await expect
    .poll(async () => (await (await page.request.get(`/api/v1/lists/${shop.id}`)).json()).items.map((i: { name: string }) => i.name).sort())
    .toEqual(['Rotkohl', 'Äpfel']);
});

test('links: ToDo rows and cards add up the linked lists – 🛒 1/2, a green tick when all is done', async ({ page }, info) => {
  await login(page, `Kai ${info.project.name}`);
  const shop = await (await page.request.post('/api/v1/lists', { data: { name: 'Einkauf Menü' } })).json();
  const todo = await (await page.request.post('/api/v1/lists', { data: { name: 'Menü planen', type: 'todo' } })).json();
  await page.request.post(`/api/v1/lists/${todo.id}/items`, { data: { items: ['Gans braten'] } });
  await page.goto(`/#/list/${todo.id}`);
  const row = page.locator('.work-row', { hasText: 'Gans braten' });
  await row.click();
  const details = page.locator('.work-detail');
  await details.getByRole('button', { name: '📎 Anhang' }).click();
  await details.getByRole('button', { name: '🧷 Verknüpfung' }).click();
  await details.getByRole('searchbox', { name: 'Liste oder Eintrag suchen' }).fill('Einkauf Menü');
  await details.getByRole('option', { name: /Einkauf Menü/ }).click();
  const field = details.getByRole('textbox', { name: 'Auf „Einkauf Menü“ setzen' });
  await field.fill('Gans; Rotkohl');
  await field.press('Enter');
  await expect(details.locator('.attachment--in-group')).toHaveCount(2);
  if (phone(page)) await page.getByRole('button', { name: 'Details schließen' }).click();
  await expect(row.locator('.ref-chip')).toHaveText('🛒 0/2');
  // Bought on the shopping list (here through the API): 1/2, then done.
  const items = (await (await page.request.get(`/api/v1/lists/${shop.id}`)).json()).items as { id: string; name: string }[];
  await page.request.post(`/api/v1/items/${items[0]!.id}/check`);
  await expect(row.locator('.ref-chip')).toHaveText('🛒 1/2');
  await page.request.post(`/api/v1/items/${items[1]!.id}/check`);
  await expect(row.locator('.ref-chip')).toHaveText('🛒 ✓');
  await expect(row.locator('.ref-chip')).toHaveClass(/ref-chip--done/);
  // The cards of the board say the same.
  if (!phone(page)) {
    await page.getByRole('button', { name: 'Kalender' }).click();
    await expect(page.locator('.kanban-card', { hasText: 'Gans braten' }).locator('.ref-chip')).toHaveText('🛒 ✓');
  }
});

test('links: from a packing list onto the shopping list – linked, the tile says when it is bought', async ({ page }, info) => {
  await login(page, `Lou ${info.project.name}`);
  const shop = await (await page.request.post('/api/v1/lists', { data: { name: 'Vor der Reise' } })).json();
  const trip = await (await page.request.post('/api/v1/lists', { data: { name: 'Urlaub', type: 'packing' } })).json();
  await page.request.post(`/api/v1/lists/${trip.id}/items`, { data: { text: 'Sonnencreme' } });
  await page.goto(`/#/list/${trip.id}`);
  const sun = page.locator('.tile', { has: page.locator('.tile__name', { hasText: /^Sonnencreme$/ }) });
  await sun.click({ button: 'right' });
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('button', { name: '🛒 Auf Einkaufsliste setzen …' }).click();
  await dialog.getByRole('combobox', { name: 'Einkaufsliste' }).selectOption(shop.id);
  await dialog.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(dialog).toContainText('Steht jetzt auf „Vor der Reise“');
  await expect(dialog.locator('.attachment-group')).toContainText('Sonnencreme');
  await page.keyboard.press('Escape');
  await expect(sun.locator('.ref-chip')).toHaveText('🛒 0/1');
  // The app shows it before the server has it.
  let bought: { id: string } | undefined;
  await expect
    .poll(async () => {
      [bought] = (await (await page.request.get(`/api/v1/lists/${shop.id}`)).json()).items;
      return !!bought;
    })
    .toBe(true);
  await page.request.post(`/api/v1/items/${bought!.id}/check`);
  await expect(sun.locator('.ref-chip')).toHaveText('🛒 ✓');
});
