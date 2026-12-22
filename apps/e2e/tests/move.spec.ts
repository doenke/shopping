import { expect, test, type Page } from '@playwright/test';
import { login, tile } from './helpers';

type Json = Record<string, any>;
const newList = async (page: Page, name: string, type: string): Promise<Json> => (await page.request.post('/api/v1/lists', { data: { name, type } })).json();
const add = (page: Page, listId: string, text: string) => page.request.post(`/api/v1/lists/${listId}/items`, { data: { text } });
/** The lists and entries as the server has them. */
const state = async (page: Page): Promise<{ lists: Json[]; items: Json[] }> => {
  const cs = await (await page.request.get('/api/v1/sync/pull?since=0')).json();
  return { lists: cs.lists.filter((l: Json) => !l.deleted), items: cs.items.filter((i: Json) => !i.deleted) };
};
const entry = async (page: Page, name: string, listId: string) => (await state(page)).items.find((i) => i.name === name && i.listId === listId);
const link = (page: Page, itemId: string, refs: Json[]) =>
  page.evaluate(
    async ([id, list]) => {
      const { hlc } = { hlc: `${String(Date.now()).padStart(13, '0')}-0000-e2e` };
      const attachments = Object.fromEntries((list as any[]).map((r, i) => [`r${i}`, { id: `r${i}`, type: 'ref', at: new Date().toISOString(), ...r }]));
      const res = await fetch('/api/v1/sync/push', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mutations: [{ mid: crypto.randomUUID(), entity: 'item', id, hlc, patch: { attachments } }] }),
      });
      const body = await res.json();
      if (body.rejected.length) throw new Error(JSON.stringify(body.rejected));
    },
    [itemId, refs] as const,
  );

test('a whole list moves into another one: entries, links, and the old list goes', async ({ page }, info) => {
  await login(page, `Mona ${info.project.name}`);
  const main = await newList(page, 'Einkauf', 'shopping');
  const old = await newList(page, 'Weihnachten', 'shopping');
  const todo = await newList(page, 'Essen', 'todo');
  await add(page, main.id, '1 kg Mehl');
  for (const text of ['Gans', 'Rotkohl', '500 g Mehl']) await add(page, old.id, text);
  await add(page, todo.id, 'Festessen');
  await page.goto(`/#/list/${old.id}`);
  const gans = (await entry(page, 'Gans', old.id))!;
  const mehl = (await entry(page, 'Mehl', old.id))!;
  const essen = (await entry(page, 'Festessen', todo.id))!;
  await link(page, essen.id, [{ listId: old.id }, { listId: old.id, itemId: gans.id }, { listId: old.id, itemId: mehl.id }]);
  await expect(tile(page, 'Gans')).toBeVisible();
  // Done entries come along as well.
  await page
    .getByRole('button', { name: /Einkaufen/ })
    .first()
    .click();
  await tile(page, 'Rotkohl').click();
  await expect.poll(async () => (await entry(page, 'Rotkohl', old.id))?.checked).toBe(true);

  await page.getByRole('button', { name: 'Listenmenü' }).click();
  await page.getByRole('menuitem', { name: /In andere Liste verschieben/ }).click();
  const dialog = page.locator('dialog[open]');
  const keep = dialog.getByRole('checkbox', { name: /Ursprüngliche Liste behalten/ });
  await expect(keep).toBeChecked();
  await keep.uncheck();
  await dialog.getByRole('combobox').selectOption(main.id);
  await dialog.getByRole('button', { name: 'Verschieben und löschen' }).click();

  await expect(page.locator('.topbar__title')).toContainText('Einkauf');
  await expect(tile(page, 'Gans')).toBeVisible();
  await expect.poll(async () => (await state(page)).lists.map((l) => l.name).sort()).toEqual(['Einkauf', 'Essen']);
  expect((await entry(page, 'Rotkohl', main.id))?.checked).toBe(true);
  // Merged with what was there, and the link points to the entry that stayed.
  const flour = (await state(page)).items.filter((i) => i.name === 'Mehl');
  expect(flour).toHaveLength(1);
  const refs = (await entry(page, 'Festessen', todo.id))!.attributes.attachments as Json[];
  const newGans = (await entry(page, 'Gans', main.id))!;
  expect(refs.map((r) => [r.listId, r.itemId])).toEqual([
    [main.id, undefined],
    [main.id, newGans.id],
    [main.id, flour[0]!.id],
  ]);
});

test('the main list always stays', async ({ page }, info) => {
  await login(page, `Nils ${info.project.name}`);
  const main = await newList(page, 'Einkauf', 'shopping');
  const other = await newList(page, 'Party', 'shopping');
  await add(page, main.id, 'Chips');
  await page.goto(`/#/list/${main.id}`);
  await expect(tile(page, 'Chips')).toBeVisible();
  await page.getByRole('button', { name: 'Listenmenü' }).click();
  await page.getByRole('menuitem', { name: /In andere Liste verschieben/ }).click();
  const dialog = page.locator('dialog[open]');
  const keep = dialog.getByRole('checkbox', { name: /Ursprüngliche Liste behalten/ });
  await expect(keep).toBeChecked();
  await expect(keep).toBeDisabled();
  await dialog.getByRole('combobox').selectOption(other.id);
  await dialog.getByRole('button', { name: 'Verschieben', exact: true }).click();
  await expect(page.locator('.topbar__title')).toContainText('Party');
  await expect.poll(async () => !!(await entry(page, 'Chips', other.id))).toBe(true);
  expect((await state(page)).lists.map((l) => l.name).sort()).toEqual(['Einkauf', 'Party']);
});

test('a single entry moves from its details, with what was just edited', async ({ page }, info) => {
  await login(page, `Olga ${info.project.name}`);
  const a = await newList(page, 'Einkauf', 'shopping');
  const b = await newList(page, 'Baumarkt', 'shopping');
  await add(page, a.id, 'Schrauben');
  await page.goto(`/#/list/${a.id}`);
  await tile(page, 'Schrauben').click({ button: 'right' });
  await page.locator('dialog[open]').getByRole('textbox', { name: /Notiz/ }).fill('4x40');
  await page
    .locator('dialog[open]')
    .getByRole('button', { name: /In andere Liste verschieben/ })
    .click();
  await page.getByRole('option', { name: /Baumarkt.*Einkauf/ }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(tile(page, 'Schrauben')).toHaveCount(0);
  await expect.poll(async () => (await entry(page, 'Schrauben', b.id))?.note).toBe('4x40');
  // And back again.
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(tile(page, 'Schrauben')).toBeVisible();
});

test('a task moves from its details', async ({ page }, info) => {
  await login(page, `Paul ${info.project.name}`);
  const a = await newList(page, 'Haus', 'todo');
  const b = await newList(page, 'Garten', 'todo');
  await add(page, a.id, 'Hecke schneiden');
  await page.goto(`/#/list/${a.id}`);
  const row = page.getByText('Hecke schneiden').first();
  await row.click();
  await page
    .getByRole('button', { name: /erschieben …/ })
    .last()
    .click();
  await page.getByRole('option', { name: /Garten/ }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect.poll(async () => !!(await entry(page, 'Hecke schneiden', b.id))).toBe(true);
  expect(await entry(page, 'Hecke schneiden', a.id)).toBeUndefined();
});
