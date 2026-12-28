import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { NOTE_MAX } from '@shopping/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { withIdempotency } from './idempotency.js';
import type { SyncHub } from '../sync/hub.js';
import type { SyncService } from '../sync/service.js';
import { toApiItem, toApiList } from './format.js';
import { buildOpenApi, type RouteDoc } from './openapi.js';
import { actorContext, type ShoppingApi } from './service.js';

const ItemObject = z.object({
  name: z.string().trim().min(1).max(120).describe('Artikelname, z. B. „Milch“'),
  quantity: z.number().positive().nullable().optional().describe('Menge, z. B. 2'),
  unit: z.string().max(32).nullable().optional().describe('Einheit, z. B. „l“, „kg“, „Stk“, „Dose“'),
  properties: z.array(z.string().max(40)).max(20).optional().describe('Eigenschaften, z. B. ["bio", "laktosefrei"]'),
  note: z.string().max(NOTE_MAX).nullable().optional(),
  category: z.string().max(40).nullable().optional().describe('Kategorie-ID oder -Name, z. B. „Milch & Käse“'),
  person: z.string().max(40).nullable().optional().describe('Für wen, z. B. „Anna“; mehrere mit „+“: „Sönke + Ulli“ (wird pro Person abgehakt)'),
  container: z.string().max(40).nullable().optional().describe('Packliste: Packstück, z. B. „Koffer“'),
  tipFrom: z.string().max(40).nullable().optional().describe('Merkliste: von wem der Tipp kommt'),
  where: z.string().max(80).nullable().optional().describe('Merkliste: wo es das gibt, z. B. „Netflix“'),
  due: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional()
    .describe('ToDo-Liste: fällig am (JJJJ-MM-TT)'),
  assignee: z.string().max(40).nullable().optional().describe('ToDo-Liste: wer sich kümmert'),
  area: z.string().max(40).nullable().optional().describe('ToDo-Liste: Bereich, z. B. „Garten“'),
  url: z.string().url().max(2000).nullable().optional().describe('Link, z. B. zum Film, Rezept oder Produkt (leer = keiner)'),
  place: z.string().max(200).nullable().optional().describe('Ort als Anhang, per Name gesucht, z. B. „Hornbach Altona“'),
  status: z.string().max(60).nullable().optional().describe('ToDo-Liste: Status einer offenen Aufgabe, z. B. „In Arbeit“ (aus den Status der Liste)'),
});
const ListType = z
  .enum(['shopping', 'packing', 'memo', 'todo', 'note'])
  .describe(
    '„shopping“ (Einkaufsliste), „packing“ (Packliste), „memo“ (Merkliste), „todo“ (ToDo-Liste) oder „note“ (Notizbuch); die letzten beiden sind standardmäßig privat',
  );
const Description = z.string().max(300).nullable().describe('Worum es geht, z. B. „Filme und Serien, die wir sehen wollen“');
const ItemInput = z.union([z.string().trim().min(1).max(2300).describe('Freitext, z. B. „2 kg Kartoffeln festkochend“ oder „Dune https://…“'), ItemObject]);

const ListRef = z.object({ id: z.string().min(1).max(100).describe('Listen-ID, Name oder „default“ für die Hauptliste') });
const ItemRef = z.object({ id: z.string().min(1).max(120).describe('Artikel-ID') });

const NoteRef = z.object({ id: z.string().min(1).max(120).describe('Notiz: ID oder Titel') });

const AddItemsBody = z
  .object({
    text: z
      .string()
      .max(2000)
      .optional()
      .describe('Ein oder mehrere Artikel als Text, mehrere mit Semikolon getrennt, z. B. „Milch; 6 Eier; 500g Hack bio“ (ein Komma trennt nicht)'),
    items: z.array(ItemInput).max(200).optional(),
  })
  .refine((b) => b.text || b.items?.length, 'text oder items angeben');

const ItemPatchBody = ItemObject.partial().extend({ checked: z.boolean().optional() });

interface Options {
  config: Config;
  db: Db;
  api: ShoppingApi;
  sync: SyncService;
  hub: SyncHub;
  requireUser: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/**
 * The REST API for Home Assistant, n8n and scripts (Bearer token) – and
 * anything else that is not the app's own sync protocol.
 */
export async function apiRoutes(app: FastifyInstance, opts: Options): Promise<void> {
  const { config, db, api, sync, hub, requireUser } = opts;
  const docs: RouteDoc[] = [];

  /** Registers a route and documents it in the OpenAPI description. */
  function route<P extends z.ZodTypeAny, Q extends z.ZodTypeAny, B extends z.ZodTypeAny>(
    method: Method,
    url: string,
    doc: { summary: string; tag: string; params?: P; query?: Q; body?: B; description?: string },
    handler: (ctx: { userId: string; params: z.infer<P>; query: z.infer<Q>; body: z.infer<B>; request: FastifyRequest }) => Promise<unknown>,
  ) {
    docs.push({ method, url, ...doc });
    app.route({
      method,
      url,
      preHandler: requireUser,
      handler: async (request, reply) =>
        withIdempotency(db, request, reply, () =>
          // Items added with a token remember it ("über Home Assistant").
          actorContext.run({ via: request.principal.tokenName ?? null }, () =>
            handler({
              userId: request.userId,
              params: (doc.params ? doc.params.parse(request.params) : {}) as z.infer<P>,
              query: (doc.query ? doc.query.parse(request.query) : {}) as z.infer<Q>,
              body: (doc.body ? doc.body.parse(request.body ?? {}) : {}) as z.infer<B>,
              request,
            }),
          ),
        ),
    });
  }

  // ---- lists ---------------------------------------------------------------

  route(
    'GET',
    '/api/v1/lists',
    {
      summary: 'Alle Listen',
      tag: 'Listen',
      query: z.object({
        templates: z.enum(['exclude', 'include', 'only']).default('exclude'),
        type: ListType.optional(),
        archived: z.enum(['true', 'false']).default('false').describe('Auch archivierte Listen'),
      }),
    },
    ({ userId, query }) => api.lists(userId, query.templates, { type: query.type, archived: query.archived === 'true' }),
  );

  route(
    'POST',
    '/api/v1/lists',
    {
      summary: 'Liste anlegen (optional aus einer Vorlage)',
      description: 'Aus einer Vorlage übernimmt die Liste deren Typ (Packliste oder Einkaufsliste).',
      tag: 'Listen',
      body: z.object({
        name: z.string().trim().min(1).max(80),
        type: ListType.optional(),
        description: Description.optional(),
        group: z.string().trim().max(40).optional().describe('ToDo-Listen und Notizbücher: Kategorie, z. B. Arbeit, Hobby, Urlaub'),
        private: z.boolean().optional().describe('Nur für mich – sonst sieht der ganze Haushalt die Liste (ToDo-Listen und Notizbücher: standardmäßig privat)'),
        template: z.string().optional(),
        isTemplate: z.boolean().optional(),
      }),
    },
    ({ userId, body }) =>
      api.createList(userId, body.name, {
        template: body.template,
        isTemplate: body.isTemplate,
        type: body.type,
        description: body.description,
        private: body.private,
        group: body.group,
      }),
  );

  route(
    'GET',
    '/api/v1/lists/:id',
    {
      summary: 'Liste mit Artikeln',
      tag: 'Listen',
      params: ListRef,
      query: z.object({ items: z.enum(['open', 'done', 'all']).default('open') }),
    },
    ({ userId, params, query }) => api.list(userId, params.id, query.items),
  );

  route(
    'PATCH',
    '/api/v1/lists/:id',
    {
      summary: 'Liste umbenennen, beschreiben, einordnen (ToDo-Kategorie) oder archivieren',
      tag: 'Listen',
      params: ListRef,
      body: z.object({
        name: z.string().trim().min(1).max(80).optional(),
        description: Description.optional(),
        group: z.string().trim().max(40).nullable().optional().describe('ToDo-Listen und Notizbücher: Kategorie; leer/null = Allgemein'),
        archived: z.boolean().optional(),
        visibility: z.enum(['household', 'private']).optional().describe('Nur der Besitzer: mit dem Haushalt teilen oder privat'),
      }),
    },
    async ({ userId, params, body }) => {
      if (body.visibility) await api.setVisibility(userId, params.id, body.visibility);
      if (body.name) await api.renameList(userId, params.id, body.name);
      if (body.description !== undefined) await api.describeList(userId, params.id, body.description);
      if (body.group !== undefined) await api.groupList(userId, params.id, body.group);
      if (body.archived !== undefined) await api.archiveList(userId, params.id, body.archived);
      return api.list(userId, params.id);
    },
  );

  route(
    'DELETE',
    '/api/v1/lists/:id',
    {
      summary: 'Liste endgültig löschen (nur Besitzer, nur aus dem Archiv – vorher mit PATCH archived=true archivieren; Vorlagen direkt)',
      tag: 'Listen',
      params: ListRef,
    },
    async ({ userId, params }) => {
      await api.deleteList(userId, params.id);
      return { ok: true };
    },
  );

  route(
    'GET',
    '/api/v1/lists/:id/items',
    { summary: 'Artikel einer Liste', tag: 'Artikel', params: ListRef, query: z.object({ items: z.enum(['open', 'done', 'all']).default('open') }) },
    async ({ userId, params, query }) => (await api.list(userId, params.id, query.items)).items,
  );

  route(
    'POST',
    '/api/v1/lists/:id/items',
    {
      summary: 'Artikel hinzufügen',
      description: 'Vorhandene offene Artikel bekommen die Menge dazu, zuletzt gekaufte kommen zurück, alles andere wird neu angelegt.',
      tag: 'Artikel',
      params: ListRef,
      body: AddItemsBody,
    },
    ({ userId, params, body }) => api.addItems(userId, params.id, [...(body.text ? [body.text] : []), ...(body.items ?? [])]),
  );

  route('POST', '/api/v1/lists/:id/clear-checked', { summary: '„Zuletzt verwendet“ leeren', tag: 'Artikel', params: ListRef }, async ({ userId, params }) => ({
    removed: await api.clearChecked(userId, params.id),
  }));

  route(
    'POST',
    '/api/v1/lists/:id/apply-template',
    {
      summary: 'Vorlage in die Liste übernehmen',
      tag: 'Vorlagen',
      params: ListRef,
      body: z.object({ template: z.string().min(1).describe('Vorlagen-ID oder -Name'), includeOptional: z.boolean().default(false) }),
    },
    ({ userId, params, body }) => api.applyTemplate(userId, params.id, body.template, body.includeOptional),
  );

  // ---- items ---------------------------------------------------------------

  route('GET', '/api/v1/items/:id', { summary: 'Einzelner Artikel', tag: 'Artikel', params: ItemRef }, ({ userId, params }) => api.item(userId, params.id));

  route(
    'PATCH',
    '/api/v1/items/:id',
    { summary: 'Artikel ändern (Menge, Einheit, Eigenschaften, Notiz, Kategorie, abgehakt)', tag: 'Artikel', params: ItemRef, body: ItemPatchBody },
    ({ userId, params, body }) => api.updateItem(userId, params.id, body),
  );

  route(
    'POST',
    '/api/v1/items/:id/check',
    { summary: 'Abhaken (gekauft)', tag: 'Artikel', params: ItemRef },
    async ({ userId, params }) => (await api.setChecked(userId, [params.id], true))[0],
  );

  route(
    'POST',
    '/api/v1/items/:id/uncheck',
    { summary: 'Wieder auf die Liste', tag: 'Artikel', params: ItemRef },
    async ({ userId, params }) => (await api.setChecked(userId, [params.id], false))[0],
  );

  route('DELETE', '/api/v1/items/:id', { summary: 'Artikel entfernen', tag: 'Artikel', params: ItemRef }, async ({ userId, params }) => ({
    removed: await api.removeItems(userId, [params.id]),
  }));

  // ---- notes ---------------------------------------------------------------

  route(
    'GET',
    '/api/v1/notes',
    {
      summary: 'Notizen lesen und durchsuchen',
      description: 'Aus allen Notizbüchern oder einem; angeheftete zuerst, dann die zuletzt geänderten. Der Text ist Markdown.',
      tag: 'Notizen',
      query: z.object({
        q: z.string().max(100).optional().describe('Nur Notizen, die das in Titel oder Text haben'),
        notebook: z.string().max(100).optional().describe('Notizbuch: ID oder Name'),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      }),
    },
    ({ userId, query }) => api.notes(userId, { query: query.q, notebook: query.notebook, limit: query.limit }),
  );

  route(
    'POST',
    '/api/v1/notes',
    {
      summary: 'Notiz anlegen',
      description: 'Ohne Notizbuch kommt sie ins Standard-Notizbuch; gibt es noch keins, wird „Notizen“ angelegt.',
      tag: 'Notizen',
      body: z.object({
        title: z.string().trim().min(1).max(120),
        text: z.string().max(NOTE_MAX).nullable().optional().describe('Markdown'),
        notebook: z.string().max(100).optional().describe('Notizbuch: ID oder Name'),
      }),
    },
    ({ userId, body }) => api.addNote(userId, body),
  );

  route('GET', '/api/v1/notes/:id', { summary: 'Einzelne Notiz', tag: 'Notizen', params: NoteRef }, ({ userId, params }) => api.note(userId, params.id));

  route(
    'PATCH',
    '/api/v1/notes/:id',
    {
      summary: 'Notiz ändern oder ergänzen',
      description: `Höchstens ${NOTE_MAX} Zeichen Text. Löschen geht mit DELETE /api/v1/items/:id.`,
      tag: 'Notizen',
      params: NoteRef,
      body: z.object({
        title: z.string().trim().min(1).max(120).optional(),
        text: z.string().max(NOTE_MAX).nullable().optional().describe('Neuer Text (ersetzt den alten)'),
        append: z.string().min(1).max(NOTE_MAX).optional().describe('Am Ende in einer neuen Zeile anhängen'),
        pinned: z.boolean().optional().describe('Oben anheften'),
      }),
    },
    ({ userId, params, body }) => api.updateNote(userId, params.id, body),
  );

  // ---- helpers -------------------------------------------------------------

  route(
    'GET',
    '/api/v1/catalog/search',
    {
      summary: 'Lebensmittel (oder Packartikel) im Katalog suchen',
      tag: 'Katalog',
      query: z.object({ q: z.string().min(1).max(100), kind: z.enum(['shopping', 'packing']).default('shopping') }),
    },
    ({ query }) => api.searchCatalog(query.q, 15, query.kind),
  );

  route(
    'POST',
    '/api/v1/parse',
    {
      summary: 'Text in Artikel zerlegen (ohne zu speichern)',
      description: 'Packlisten: „@Anna“ ist die Person, „#Koffer“ das Packstück.',
      tag: 'Katalog',
      body: z.object({ text: z.string().min(1).max(2000), kind: z.enum(['shopping', 'packing']).default('shopping') }),
    },
    ({ body }) => api.parse(body.text, body.kind),
  );

  route(
    'GET',
    '/api/v1/history',
    {
      summary: 'Zuletzt gekaufte Artikel',
      tag: 'Artikel',
      query: z.object({ list: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(30) }),
    },
    ({ userId, query }) => api.history(userId, query.list, query.limit),
  );

  // ---- real-time events (Server-Sent Events) ----------------------------------

  docs.push({
    method: 'GET',
    url: '/api/v1/events',
    summary: 'Änderungen in Echtzeit (Server-Sent Events)',
    description:
      'Liefert `list.changed`, `list.removed`, `item.changed` und `item.removed`, jeweils mit dem Objekt als JSON. Kommentarzeilen alle 25 s halten die Verbindung offen.',
    tag: 'Echtzeit',
    stream: true,
  });
  app.get('/api/v1/events', { preHandler: requireUser }, async (request, reply) => {
    const userId = request.userId;
    const since = (await sync.pull(userId, 0)).seq;
    const main = async () => (await api.lists(userId, 'include')).find((l) => l.isMain)?.id ?? null;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const write = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    write('ready', { seq: since });
    const detach = hub.attachStream(userId, since, {
      isOpen: () => !res.destroyed,
      ping: () => res.write(': ping\n\n'),
      close: () => res.end(),
      send: (msg) => {
        if (msg.t !== 'changes') return;
        void (async () => {
          const names = new Map(msg.users.map((u) => [u.id, u.displayName]));
          const mainId = await main();
          for (const l of msg.lists) write('list.changed', toApiList(l, userId, mainId, -1));
          for (const id of msg.removedLists) write('list.removed', { id });
          for (const i of msg.items) {
            if (i.deleted) write('item.removed', { id: i.id, listId: i.listId });
            else write('item.changed', toApiItem(i, names));
          }
        })();
      },
    });
    request.raw.on('close', detach);
  });

  // ---- description ---------------------------------------------------------------

  app.get('/api/v1/openapi.json', async () => buildOpenApi(docs, config.PUBLIC_URL));
  app.get('/api/docs', async (_request, reply) =>
    reply.type('text/html').send(`<!doctype html>
<html lang="de"><head><meta charset="utf-8"><title>Shopping API</title><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><script id="api-reference" data-url="/api/v1/openapi.json"></script>
<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.25.0"></script></body></html>`),
  );
}
