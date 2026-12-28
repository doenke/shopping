import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ChangeSet, ItemRow, Mutation } from '@shopping/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, FakeClient } from './helpers.js';

type TestApp = Awaited<ReturnType<typeof createTestApp>>;
let t: TestApp;
let cookie: string;
let ben: string;
const req = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object, as = cookie) =>
  t.app.inject({ method, url, headers: { cookie: as }, ...(payload ? { payload } : {}) });
const pull = async (as = cookie): Promise<ChangeSet> => (await req('GET', '/api/v1/sync/pull?since=0', undefined, as)).json();
const push = async (...mutations: Mutation[]) =>
  (await req('POST', '/api/v1/sync/push', { mutations })).json() as { acked: string[]; rejected: { reason: string }[] };

beforeAll(async () => {
  t = await createTestApp();
  cookie = (await t.login('Anna')).cookie;
  ben = (await t.login('Ben')).cookie;
});
afterAll(async () => t?.close());

describe('notebooks', () => {
  it('a note without a notebook makes the first one: private, and the default', async () => {
    expect((await req('GET', '/api/v1/notes')).json()).toEqual([]);
    const note = (await req('POST', '/api/v1/notes', { title: 'WLAN', text: '- [ ] Gastzugang' })).json();
    expect(note).toMatchObject({ title: 'WLAN', text: '- [ ] Gastzugang', notebook: 'Notizen', pinned: false, conflictOf: null });
    const mine = await pull();
    expect(mine.lists).toMatchObject([{ name: 'Notizen', listType: 'note', visibility: 'private' }]);
    expect(mine.me).toMatchObject({ defaultNotebookId: note.notebookId, defaultListId: null });
    expect((await pull(ben)).lists).toEqual([]);
    expect((await req('GET', `/api/v1/notes/${note.id}`, undefined, ben)).statusCode).toBe(404);
  });

  it('the default can be changed; a second notebook does not take over by itself', async () => {
    const haus = (await req('POST', '/api/v1/lists', { name: 'Haus', type: 'note', group: 'Haushalt' })).json();
    expect((await req('POST', '/api/v1/notes', { title: 'A' })).json().notebook).toBe('Notizen');
    const phone = new FakeClient('anna-me');
    const set = (id: string) => push({ mid: randomUUID(), entity: 'me', id: 'me', hlc: phone.clock.tick(), patch: { defaultNotebookId: id } } as Mutation);
    expect((await set(haus.id)).rejected).toEqual([]);
    expect((await req('POST', '/api/v1/notes', { title: 'B' })).json().notebook).toBe('Haus');
    expect((await set(randomUUID())).rejected).toMatchObject([{ reason: 'forbidden' }]);
  });

  it('keeps notes as typed, never merges them and never ticks them off', async () => {
    const list = (await req('POST', '/api/v1/lists', { name: 'Ideen', type: 'note' })).json();
    for (let i = 0; i < 2; i++) await req('POST', `/api/v1/lists/${list.id}/items`, { text: '2 l Farbe; Pinsel #Keller\nMatt' });
    const phone = new FakeClient('anna-dup');
    await push(phone.item(randomUUID(), { listId: list.id, name: '2 l Farbe; Pinsel #Keller' }));
    const notes = (await req('GET', '/api/v1/notes?notebook=Ideen')).json();
    expect(notes.map((n: { title: string; text: string | null }) => [n.title, n.text])).toEqual([
      ['2 l Farbe; Pinsel #Keller', null],
      ['2 l Farbe; Pinsel #Keller', 'Matt'],
      ['2 l Farbe; Pinsel #Keller', 'Matt'],
    ]);
    expect((await req('POST', `/api/v1/items/${notes[0].id}/check`)).statusCode).toBe(409);
  });

  it('searches, appends, pins and limits the text', async () => {
    expect((await req('GET', '/api/v1/notes?q=gastzu')).json()).toMatchObject([{ title: 'WLAN' }]);
    const changed = await req('PATCH', '/api/v1/notes/wlan', { append: '- [x] Router', pinned: true });
    expect(changed.json()).toMatchObject({ text: '- [ ] Gastzugang\n- [x] Router', pinned: true });
    expect((await req('GET', '/api/v1/notes')).json()[0].title).toBe('WLAN');
    expect((await req('PATCH', '/api/v1/notes/WLAN', { append: 'x'.repeat(490) })).body).toMatch(/höchstens 500/);
    expect((await req('PATCH', '/api/v1/notes/gibtsnicht', { title: 'x' })).statusCode).toBe(404);
    expect((await req('GET', '/api/v1/notes?notebook=Unbekannt')).statusCode).toBe(404);
  });

  it('is no task list for CalDAV, but has its MCP tools', async () => {
    const token = (await req('POST', '/api/v1/tokens', { name: 'mcp', scopes: ['read', 'write'] })).json().token;
    const auth = { authorization: `Basic ${Buffer.from(`anna:${token}`).toString('base64')}`, depth: '1' };
    const dav = await t.app.inject({ method: 'PROPFIND' as never, url: '/dav/lists/', headers: auth });
    expect(dav.statusCode).toBe(207);
    expect(dav.body).not.toContain('Ideen');

    const base = await t.app.listen({ port: 0, host: '127.0.0.1' });
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const call = async (name: string, args: Record<string, unknown>) =>
      ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0]!.text;
    expect(await call('add_note', { title: 'Zählerstand', text: 'Strom **1234**', notebook: 'Haus' })).toContain('„Haus“');
    expect(await call('update_note', { note: 'Zählerstand', append: 'Gas 99' })).toContain('Strom **1234**\nGas 99');
    expect(await call('search_notes', { query: 'gas 99' })).toContain('## Zählerstand');
    expect(await call('get_list', { list: 'Haus' })).toContain('# Haus (Notizbuch)');
    expect(await call('list_lists', { type: 'note' })).toContain('Haus [Notizbuch · Haushalt]');
    await client.close();
  });
});

describe('the same note changed in two places', () => {
  let listId: string;
  let id: string;
  let phone: FakeClient;
  let laptop: FakeClient;
  const notes = async (): Promise<ItemRow[]> => (await pull()).items.filter((i) => i.listId === listId && !i.deleted);
  const original = async () => (await notes()).find((i) => i.id === id)!;
  const copies = async () => (await notes()).filter((i) => i.attributes.conflictOf === id);
  let n = 0;
  const start = async () => {
    listId = (await req('POST', '/api/v1/lists', { name: `Konflikt ${++n}`, type: 'note' })).json().id;
    id = randomUUID();
    phone = new FakeClient(`phone-${n}`);
    laptop = new FakeClient(`laptop-${n}`);
    await push(laptop.item(id, { listId, name: 'Plan', note: 'alt' }));
  };

  it('one after the other: no copy', async () => {
    await start();
    await push(laptop.item(id, { note: 'eins', noteBase: 'alt' }), laptop.item(id, { note: 'zwei', noteBase: 'eins' }));
    await push(phone.item(id, { note: 'drei', noteBase: 'zwei' }));
    expect(await original()).toMatchObject({ note: 'drei' });
    expect(await copies()).toEqual([]);
  });

  it('offline changes go into one copy, the text on the server stays and wins on the device', async () => {
    await start();
    const offline = [phone.item(id, { note: 'P1', noteBase: 'alt', name: 'Plan B' }), phone.item(id, { note: 'P2', noteBase: 'P1' })];
    await push(laptop.item(id, { note: 'L1', noteBase: 'alt' }));
    const last = phone.item(id, { note: 'P3', noteBase: 'P2' });
    await push(...offline, last);
    const row = await original();
    expect(row).toMatchObject({ note: 'L1', name: 'Plan B' });
    expect(row.hlc.note! > last.hlc).toBe(true);
    expect(await copies()).toMatchObject([{ name: 'Plan (Konfliktkopie)', note: 'P3' }]);
    // The answer got lost and everything is sent again: nothing changes.
    await push(...offline);
    expect(await original()).toMatchObject({ note: 'L1' });
    expect(await copies()).toMatchObject([{ note: 'P3' }]);
    // Having seen the server's text, the device simply goes on.
    await push(phone.item(id, { note: 'L1 + P', noteBase: 'L1' }));
    expect(await original()).toMatchObject({ note: 'L1 + P' });
    expect(await copies()).toHaveLength(1);
  });

  it('sent twice after further changes, or the same text on both: no copy', async () => {
    await start();
    const a = phone.item(id, { note: 'P1', noteBase: 'alt' });
    await push(a, phone.item(id, { note: 'P2', noteBase: 'P1' }));
    await push(a);
    await push(laptop.item(id, { note: 'P2', noteBase: 'alt' }));
    expect(await original()).toMatchObject({ note: 'P2' });
    expect(await copies()).toEqual([]);
  });

  it('a change based on the current text counts, even if the clock was moved on meanwhile', async () => {
    await start();
    const early = laptop.item(id, { note: 'L2', noteBase: 'L1' });
    await push(laptop.item(id, { note: 'L1', noteBase: 'alt' }));
    await push(phone.item(id, { note: 'P1', noteBase: 'alt' }));
    const tablet = { ...early, mid: randomUUID(), hlc: early.hlc.replace(/laptop/, 'tablet') };
    await push(tablet);
    expect(await original()).toMatchObject({ note: 'L2' });
    expect(await copies()).toMatchObject([{ note: 'P1' }]);
  });

  it('emptying it loses to someone else’s text, without a copy', async () => {
    await start();
    await push(laptop.item(id, { note: 'L1', noteBase: 'alt' }));
    await push(phone.item(id, { note: null, noteBase: 'alt' }));
    expect(await original()).toMatchObject({ note: 'L1' });
    expect(await copies()).toEqual([]);
  });
});
