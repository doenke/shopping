import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { NOTE_MAX } from '@shopping/shared';
import { ApiError } from '../api/errors.js';
import type { ApiItem, ApiNote } from '../api/format.js';
import { actorContext, type ShoppingApi } from '../api/service.js';
import type { Principal, Scope } from '../auth/principal.js';

const listParam = z.string().optional().describe('Liste: Name, ID oder weglassen für die Hauptliste');

function itemLine(i: ApiItem, type = 'shopping'): string {
  const spec = i.specification ? ` – ${i.specification}` : '';
  const from = i.sources.length ? ` (für ${i.sources.join(', ')})` : '';
  const packing =
    type === 'memo'
      ? [i.tipFrom && `Tipp von ${i.tipFrom}`, i.where && `bei ${i.where}`, i.note].filter(Boolean).join(', ')
      : type === 'todo'
        ? [i.status && `[${i.status}]`, i.due && `fällig ${i.due}`, i.assignee && `@${i.assignee}`, i.area && `#${i.area}`, i.note].filter(Boolean).join(', ')
        : [i.person && `@${i.person}`, i.container && `#${i.container}`].filter(Boolean).join(' ');
  // Several people: who is done already ("✓ Ulli").
  const partly = !i.checked && i.donePersons.length ? ` (✓ ${i.donePersons.join(', ')})` : '';
  const link = i.url ? ` <${i.url}>` : '';
  return `- ${i.checked ? '~~' : ''}${i.name}${spec}${i.checked ? '~~' : ''}${packing ? ` ${packing}` : ''}${partly}${link}${from}`;
}

/** A list as Markdown, grouped by category – easy to read for models and people. */
function listMarkdown(list: { name: string; type: string; description: string | null; isMain: boolean; items: ApiItem[] }): string {
  if (list.type === 'note') {
    const notes = list.items.map((i) => `## ${i.name}${i.note ? `\n\n${i.note}` : ''}\n\n(id: ${i.id})`);
    return [`# ${list.name} (Notizbuch)`, ...(list.description ? [`_${list.description}_`] : []), ...(notes.length ? notes : ['_Noch keine Notizen._'])].join(
      '\n\n',
    );
  }
  const kind =
    list.type === 'packing'
      ? ' (Packliste, durchgestrichen = eingepackt)'
      : list.type === 'memo'
        ? ' (Merkliste, durchgestrichen = erledigt)'
        : list.type === 'todo'
          ? ' (ToDo-Liste, durchgestrichen = erledigt)'
          : '';
  const lines = [`# ${list.name}${list.isMain ? ' (Hauptliste)' : ''}${kind}`];
  if (list.description) lines.push('', `_${list.description}_`);
  if (list.items.length === 0) lines.push('', '_Nichts auf der Liste._');
  let cat = '';
  for (const i of list.items) {
    if (i.category.name !== cat) {
      cat = i.category.name;
      lines.push('', `## ${cat}`);
    }
    lines.push(itemLine(i, list.type));
  }
  return lines.join('\n');
}

function noteMarkdown(n: ApiNote): string {
  const about = [n.notebook, n.pinned && 'angeheftet', n.conflictOf && 'Konfliktkopie', n.changedAt.slice(0, 10), `id: ${n.id}`].filter(Boolean).join(' · ');
  return `## ${n.title}\n_${about}_${n.text ? `\n\n${n.text}` : ''}`;
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

/** Builds an MCP server bound to one user (stateless: one per request). */
export function createMcpServer(api: ShoppingApi, principal: Principal): McpServer {
  const server = new McpServer(
    { name: 'shopping', title: 'Shopping – Einkaufslisten', version: '1.0.0' },
    {
      instructions:
        'Einkaufslisten und Packlisten des Haushalts. Ohne Angabe einer Liste ist immer die Hauptliste (Einkauf) gemeint. Artikel am besten als natürlichen Text übergeben („2 kg Kartoffeln festkochend“) – Menge, Einheit und Eigenschaften werden erkannt. Gleiche Artikel werden zusammengeführt statt doppelt angelegt. In Packlisten bedeutet abgehakt „eingepackt“; „@Anna“ im Text ordnet einer Person zu, „#Koffer“ einem Packstück. Neue Packlisten am besten aus einer Packvorlage anlegen. Merklisten (Typ memo) sammeln Filme, Bücher, Restaurants usw.: „@Anna“ heißt dort „Tipp von Anna“, „#Netflix“ heißt „gibt es bei Netflix“; abgehakt = erledigt (gesehen, gelesen, besucht). ToDo-Listen (Typ todo, standardmäßig privat) enthalten Aufgaben: „@Anna“ = wer, „#Garten“ = Bereich, „!morgen“, „!Fr“ oder „!12.11.“ = fällig am. In jeder Liste hängt „*Ortsname“ einen Ort an (z. B. „Baumarkt *Hornbach Altona“). Notizbücher (Typ note, standardmäßig privat) enthalten Notizen mit Titel und Text (Markdown, höchstens 500 Zeichen); dafür add_note, search_notes und update_note verwenden, ohne Angabe gilt das Standard-Notizbuch.',
    },
  );
  const userId = principal.userId;

  /** Wraps a tool: checks the scope and turns API errors into readable tool errors. */
  const guard =
    <A>(scope: Scope, fn: (args: A) => Promise<ReturnType<typeof text>>) =>
    async (args: A) => {
      if (!principal.scopes.has(scope)) return { ...text(`Dafür fehlt die Berechtigung „${scope}“.`), isError: true };
      try {
        // New items remember the assistant ("hinzugefügt über Claude").
        return await actorContext.run({ via: principal.tokenName ?? (principal.via === 'token' ? 'KI-Assistent' : null) }, () => fn(args));
      } catch (err) {
        if (err instanceof ApiError) {
          const candidates = err instanceof ApiError && err.extra.candidates ? `\nKandidaten: ${JSON.stringify(err.extra.candidates)}` : '';
          return { ...text(`${err.message}${candidates}`), isError: true };
        }
        throw err;
      }
    };

  const added = (r: { added: { name: string; specification: string; action: string }[] }) =>
    r.added.length
      ? r.added
          .map(
            (a) =>
              `- ${a.name}${a.specification ? ` – ${a.specification}` : ''} (${a.action === 'created' ? 'neu' : a.action === 'merged' ? 'zusammengeführt' : 'wieder auf der Liste'})`,
          )
          .join('\n')
      : 'Nichts hinzugefügt.';

  // ---- reading ---------------------------------------------------------------

  server.registerTool(
    'list_lists',
    {
      title: 'Listen anzeigen',
      description: 'Alle Listen (und optional Vorlagen, archivierte Listen) mit Anzahl offener Artikel.',
      inputSchema: {
        include_templates: z.boolean().default(false),
        type: z
          .enum(['shopping', 'packing', 'memo', 'todo', 'note'])
          .optional()
          .describe('Nur Einkaufslisten (shopping), Packlisten (packing), Merklisten (memo), ToDo-Listen (todo) oder Notizbücher (note)'),
        include_archived: z.boolean().default(false),
      },
      annotations: { readOnlyHint: true },
    },
    guard(
      'read',
      async ({
        include_templates,
        type,
        include_archived,
      }: {
        include_templates: boolean;
        type?: 'shopping' | 'packing' | 'memo' | 'todo' | 'note';
        include_archived: boolean;
      }) => {
        const lists = await api.lists(userId, include_templates ? 'include' : 'exclude', { type, archived: include_archived });
        return text(
          lists
            .map(
              (l) =>
                `- ${l.isTemplate ? '◇ ' : ''}${l.name}${l.type === 'packing' ? ' [Packliste]' : l.type === 'memo' ? ' [Merkliste]' : l.type === 'todo' ? ` [ToDo${l.group ? ` · ${l.group}` : ''}]` : l.type === 'note' ? ` [Notizbuch${l.group ? ` · ${l.group}` : ''}]` : ''}${l.visibility === 'private' ? ' 🔒 privat' : ''}${l.isMain ? ' ⭐ Hauptliste' : ''}${l.archived ? ' (archiviert)' : ''} – ${l.openItems} ${l.type === 'note' ? 'Notizen' : 'offen'}${l.description ? ` – ${l.description}` : ''} (id: ${l.id})`,
            )
            .join('\n') || 'Keine Listen.',
        );
      },
    ),
  );

  server.registerTool(
    'get_list',
    {
      title: 'Liste lesen',
      description: 'Inhalt einer Liste, nach Kategorien sortiert. Erledigtes ist durchgestrichen.',
      inputSchema: { list: listParam, include_checked: z.boolean().default(false).describe('Auch zuletzt gekaufte Artikel zeigen') },
      annotations: { readOnlyHint: true },
    },
    guard('read', async ({ list, include_checked }: { list?: string; include_checked: boolean }) =>
      text(listMarkdown(await api.list(userId, list, include_checked ? 'all' : 'open'))),
    ),
  );

  server.registerTool(
    'search_catalog',
    {
      title: 'Lebensmittel suchen',
      description: 'Sucht im Lebensmittel-Katalog (mit Tippfehlertoleranz).',
      inputSchema: { query: z.string().min(1) },
      annotations: { readOnlyHint: true },
    },
    guard('read', async ({ query }: { query: string }) => {
      const hits = await api.searchCatalog(query, 10);
      return text(hits.map((h) => `- ${h.name} (${h.category})`).join('\n') || 'Nichts gefunden.');
    }),
  );

  server.registerTool(
    'get_history',
    {
      title: 'Zuletzt gekauft',
      description: 'Zuletzt gekaufte Artikel – hilfreich für „was kaufen wir normalerweise?“.',
      inputSchema: { list: listParam, limit: z.number().int().min(1).max(100).default(30) },
      annotations: { readOnlyHint: true },
    },
    guard('read', async ({ list, limit }: { list?: string; limit: number }) => {
      const items = await api.history(userId, list, limit);
      return text(items.map((i) => `- ${i.name}${i.checkedAt ? ` (${i.checkedAt.slice(0, 10)})` : ''}`).join('\n') || 'Noch nichts gekauft.');
    }),
  );

  // ---- writing -----------------------------------------------------------------

  server.registerTool(
    'add_items',
    {
      title: 'Artikel hinzufügen',
      description: 'Fügt Artikel hinzu. Jeder Eintrag ist natürlicher Text, z. B. „2 l Milch laktosefrei“ oder „500g Hack gemischt bio“.',
      inputSchema: { items: z.array(z.string().min(1)).min(1).max(100), list: listParam },
    },
    guard('write', async ({ items, list }: { items: string[]; list?: string }) => text(added(await api.addItems(userId, list, items)))),
  );

  server.registerTool(
    'update_item',
    {
      title: 'Artikel ändern',
      description: 'Ändert Menge, Einheit, Eigenschaften, Notiz oder Kategorie eines Artikels (per Name oder ID); hängt mit place einen Ort an.',
      inputSchema: {
        item: z.string().describe('Artikelname oder ID'),
        list: listParam,
        name: z.string().optional(),
        quantity: z.number().positive().nullable().optional(),
        unit: z.string().nullable().optional(),
        properties: z.array(z.string()).optional(),
        note: z.string().nullable().optional(),
        category: z.string().optional().describe('z. B. „Milch & Käse“'),
        person: z.string().nullable().optional().describe('Für wen (leer = niemand); mehrere mit „+“, z. B. „Sönke + Ulli“'),
        container: z.string().nullable().optional().describe('Packliste: Packstück, z. B. „Koffer“'),
        tipFrom: z.string().nullable().optional().describe('Merkliste: von wem der Tipp kommt'),
        url: z.string().url().nullable().optional().describe('Link, z. B. zum Film oder Rezept (null = entfernen)'),
        place: z.string().optional().describe('Ort als Anhang hinzufügen, per Name gesucht, z. B. „Hornbach Altona“'),
        status: z.string().nullable().optional().describe('ToDo-Liste: Status, z. B. „In Arbeit“ (aus den Status der Liste)'),
        where: z.string().nullable().optional().describe('Merkliste: wo es das gibt, z. B. „Netflix“'),
        due: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .optional()
          .describe('ToDo-Liste: fällig am (JJJJ-MM-TT), null entfernt'),
        assignee: z.string().nullable().optional().describe('ToDo-Liste: wer sich kümmert'),
        area: z.string().nullable().optional().describe('ToDo-Liste: Bereich'),
      },
    },
    guard('write', async ({ item, list, ...patch }: { item: string; list?: string } & Record<string, unknown>) => {
      const updated = await api.updateItem(userId, item, patch, list);
      return text(`Geändert: ${updated.name}${updated.specification ? ` – ${updated.specification}` : ''}`);
    }),
  );

  for (const [name, checked, title] of [
    ['check_items', true, 'Abhaken (gekauft bzw. eingepackt)'],
    ['uncheck_items', false, 'Wieder auf die Liste'],
  ] as const) {
    server.registerTool(
      name,
      { title, description: `${title} – Artikel per Name oder ID.`, inputSchema: { items: z.array(z.string()).min(1), list: listParam } },
      guard('write', async ({ items, list }: { items: string[]; list?: string }) => {
        const done = await api.setChecked(userId, items, checked, list);
        return text(`${checked ? 'Abgehakt' : 'Wieder offen'}: ${done.map((i) => i.name).join(', ')}`);
      }),
    );
  }

  server.registerTool(
    'remove_items',
    {
      title: 'Artikel entfernen',
      description: 'Entfernt Artikel ganz von der Liste (statt sie abzuhaken).',
      inputSchema: { items: z.array(z.string()).min(1), list: listParam },
      annotations: { destructiveHint: true },
    },
    guard('write', async ({ items, list }: { items: string[]; list?: string }) => text(`${await api.removeItems(userId, items, list)} Artikel entfernt.`)),
  );

  server.registerTool(
    'create_list',
    {
      title: 'Liste anlegen',
      description: 'Legt eine neue Einkaufs-, Pack-, Merk- oder ToDo-Liste oder ein Notizbuch an, optional vorbefüllt aus einer Vorlage (dann gilt deren Typ).',
      inputSchema: {
        name: z.string().min(1).max(80),
        template: z.string().optional().describe('Name einer Vorlage'),
        type: z
          .enum(['shopping', 'packing', 'memo', 'todo', 'note'])
          .optional()
          .describe('Ohne Vorlage: Einkaufsliste (Standard), Packliste, Merkliste, ToDo-Liste oder Notizbuch'),
        description: z
          .string()
          .max(300)
          .optional()
          .describe('Worum es geht, z. B. „Filme und Serien, die wir sehen wollen“ (wichtig für die Icons von Merklisten)'),
        group: z.string().max(40).optional().describe('Nur ToDo-Listen und Notizbücher: Kategorie, z. B. Arbeit, Hobby, Urlaub'),
        private: z
          .boolean()
          .optional()
          .describe('Nur für mich – sonst sieht der ganze Haushalt die Liste (ToDo-Listen und Notizbücher sind ohne Angabe privat)'),
      },
    },
    guard(
      'write',
      async ({
        name,
        template,
        type,
        description,
        group,
        private: priv,
      }: {
        name: string;
        template?: string;
        type?: 'shopping' | 'packing' | 'memo' | 'todo' | 'note';
        description?: string;
        group?: string;
        private?: boolean;
      }) => {
        const l = await api.createList(userId, name, { template, type, description, group, private: priv });
        return text(
          `${l.type === 'packing' ? 'Packliste' : l.type === 'memo' ? 'Merkliste' : l.type === 'todo' ? 'ToDo-Liste' : l.type === 'note' ? 'Notizbuch' : 'Liste'} „${l.name}“ angelegt (${l.openItems} Einträge${l.visibility === 'private' ? ', privat' : ', für den ganzen Haushalt'}).`,
        );
      },
    ),
  );

  const notebookParam = z.string().optional().describe('Notizbuch: Name oder ID; weglassen für das Standard-Notizbuch');
  server.registerTool(
    'add_note',
    {
      title: 'Notiz anlegen',
      description: 'Legt eine Notiz mit Titel und Text (Markdown, auch „- [ ] …“ für Checkboxen) in einem Notizbuch an.',
      inputSchema: { title: z.string().min(1).max(120), text: z.string().max(NOTE_MAX).optional(), notebook: notebookParam },
    },
    guard('write', async (note: { title: string; text?: string; notebook?: string }) => {
      const n = await api.addNote(userId, note);
      return text(`Notiz „${n.title}“ in „${n.notebook}“ angelegt (id: ${n.id}).`);
    }),
  );

  server.registerTool(
    'search_notes',
    {
      title: 'Notizen lesen',
      description: 'Liest Notizen mit Text, optional nur die zu einem Suchwort (Titel oder Text). Ohne Notizbuch aus allen.',
      inputSchema: {
        query: z.string().optional().describe('Suchwort; weglassen für alle'),
        notebook: z.string().optional().describe('Nur dieses Notizbuch: Name oder ID'),
        limit: z.number().int().min(1).max(100).default(20),
      },
      annotations: { readOnlyHint: true },
    },
    guard('read', async (opts: { query?: string; notebook?: string; limit: number }) =>
      text((await api.notes(userId, opts)).map(noteMarkdown).join('\n\n') || 'Keine Notizen gefunden.'),
    ),
  );

  server.registerTool(
    'update_note',
    {
      title: 'Notiz ändern',
      description: `Ändert Titel oder Text einer Notiz (per Titel oder ID), hängt mit append etwas an oder heftet sie an. Der Text fasst ${NOTE_MAX} Zeichen.`,
      inputSchema: {
        note: z.string().min(1).describe('Titel oder ID der Notiz'),
        notebook: z.string().optional().describe('Notizbuch, falls der Titel mehrfach vorkommt'),
        title: z.string().min(1).max(120).optional(),
        text: z.string().max(NOTE_MAX).nullable().optional().describe('Neuer Text, ersetzt den alten'),
        append: z.string().min(1).max(NOTE_MAX).optional().describe('Am Ende in einer neuen Zeile anhängen (statt text)'),
        pinned: z.boolean().optional().describe('Oben anheften'),
      },
    },
    guard(
      'write',
      async ({ note, notebook, ...change }: { note: string; notebook?: string; title?: string; text?: string | null; append?: string; pinned?: boolean }) =>
        text(`Geändert:\n\n${noteMarkdown(await api.updateNote(userId, note, change, notebook))}`),
    ),
  );

  server.registerTool(
    'archive_list',
    {
      title: 'Liste archivieren',
      description: 'Archiviert eine Liste (jeder Typ; statt Löschen) oder holt sie mit archived=false zurück.',
      inputSchema: { list: z.string().min(1), archived: z.boolean().default(true) },
    },
    guard('write', async ({ list, archived }: { list: string; archived: boolean }) => {
      await api.archiveList(userId, list, archived);
      return text(archived ? 'Archiviert.' : 'Wieder aktiv.');
    }),
  );

  server.registerTool(
    'apply_template',
    {
      title: 'Vorlage übernehmen',
      description: 'Übernimmt eine Vorlage (z. B. „Grillabend“) in eine Liste.',
      inputSchema: { template: z.string().min(1), list: listParam, include_optional: z.boolean().default(false) },
    },
    guard('write', async ({ template, list, include_optional }: { template: string; list?: string; include_optional: boolean }) =>
      text(added(await api.applyTemplate(userId, list, template, include_optional))),
    ),
  );

  // ---- resources & prompts ----------------------------------------------------------

  server.registerResource(
    'list',
    new ResourceTemplate('shopping://lists/{id}', {
      list: async () => ({
        resources: (await api.lists(userId, 'include')).map((l) => ({ uri: `shopping://lists/${l.id}`, name: l.name, mimeType: 'text/markdown' })),
      }),
    }),
    { title: 'Einkaufsliste', description: 'Eine Liste als Markdown', mimeType: 'text/markdown' },
    async (uri, { id }) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: listMarkdown(await api.list(userId, String(id), 'open')) }],
    }),
  );

  server.registerPrompt(
    'wocheneinkauf',
    {
      title: 'Wocheneinkauf planen',
      description: 'Hauptliste, Basis-Vorlage und Verlauf zu einem Wocheneinkauf zusammenführen',
    },
    () => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: 'Plane unseren Wocheneinkauf: Schau dir mit get_list die Hauptliste an, prüfe mit list_lists, ob es eine Basis-Vorlage gibt, und schlag mir anhand von get_history vor, was sonst noch fehlen könnte. Frag nach, bevor du etwas hinzufügst.',
          },
        },
      ],
    }),
  );

  return server;
}

/** MCP over Streamable HTTP at /mcp (stateless: a fresh server per request). */
export async function mcpRoutes(
  app: FastifyInstance,
  opts: { api: ShoppingApi; requireUser: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown> },
): Promise<void> {
  app.post('/mcp', { preHandler: opts.requireUser }, async (request, reply) => {
    const server = createMcpServer(opts.api, request.principal);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(request.raw, reply.raw, request.body);
  });

  // Stateless server: no server-initiated streams, no sessions to end.
  const notAllowed = async (_request: FastifyRequest, reply: FastifyReply) =>
    reply
      .code(405)
      .header('Allow', 'POST')
      .send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  app.get('/mcp', notAllowed);
  app.delete('/mcp', notAllowed);
}
