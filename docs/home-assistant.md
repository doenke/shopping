# Home Assistant

[← zurück zur README](../README.md)

## Installieren

1. In der App: *Einstellungen → API & Integrationen* ein Token mit „Lesen“ und „Ändern“ erzeugen (für
   Mealie-Aktionen zusätzlich „Mealie-Import“).
2. Marketplace (früher HACS) → ⋮ → *Benutzerdefinierte Repositories* → diese URL eintragen, Typ **Integration**:

   ```
   https://github.com/doenke/shopping
   ```

   Dann „Shopping“ im Marketplace suchen, installieren und Home Assistant neu starten.
3. *Einstellungen → Geräte & Dienste → Integration hinzufügen → Shopping*: Adresse und Token.
4. Bei der Integration **„Liste hinzufügen“** – für jede Liste, die du in Home Assistant brauchst. Es wird
   nichts automatisch angelegt; entfernen geht über ⋮ bei der Liste.

Voraussetzung ist Home Assistant 2025.6; das Integrations-Icon zeigt Home Assistant ab 2026.3.

### Angaben beim Einrichten

| Feld | Bedeutung |
| --- | --- |
| Adresse | Wo Shopping läuft, z. B. `https://einkauf.example.org` (ohne `/` am Ende ist egal) |
| API-Token | Beginnt mit `shp_`; Home Assistant sieht und ändert damit genau das, was der Benutzer des Tokens darf |
| Liste (bei „Liste hinzufügen“) | Welche Liste eine To-do-Liste werden soll; bereits hinzugefügte werden nicht mehr angeboten |

Optionen gibt es keine. Adresse oder Token ändern: bei der Integration ⋮ → **Neu konfigurieren** (es muss
dasselbe Shopping-Konto bleiben). Lehnt Shopping das Token ab (widerrufen), fragt Home Assistant von selbst
nach einem neuen.

## Entfernen

1. *Einstellungen → Geräte & Dienste → Shopping* → ⋮ → **Löschen**. Damit verschwinden alle To-do-Listen,
   Sensoren und Geräte der Integration; die Listen in Shopping bleiben unberührt.
2. Wer sie ganz loswerden will: im Marketplace „Shopping“ → ⋮ → **Entfernen**, dann Home Assistant neu starten.
3. In der App unter *Einstellungen → API & Integrationen* das Token widerrufen.

## Was du bekommst

Jede hinzugefügte Liste wird eine **To-do-Liste** (`todo.einkauf`) plus **Sensor** mit der Zahl offener
Artikel. Änderungen kommen per Push sofort an. Über Assist geht „Füge Milch zur Einkaufsliste hinzu“; freier
Text läuft durch denselben Parser wie in der App („2 Liter Milch“ wird Milch · 2 l). ToDo-Listen haben
Fälligkeitsdaten, bei ToDo- und Merklisten ist die Notiz die Beschreibung. Notizbücher
werden nicht angeboten – dort gibt es nichts abzuhaken.

Wer die Integration schon vor „Liste hinzufügen“ eingerichtet hatte, behält seine bisherigen Listen mit
denselben Entitäten; neue kommen nur noch von Hand dazu.

Die Home-Assistant-Instanz sieht dieselben Listen wie der Benutzer, dem das Token gehört – in dessen
Reihenfolge.

### Im Einzelnen

| Was | Entität | Kann |
| --- | --- | --- |
| Liste | `todo.<liste>` | Einträge anzeigen, hinzufügen, umbenennen, abhaken, löschen; Beschreibung (Menge/Eigenschaften bzw. Notiz); Fälligkeit bei ToDo-Listen. Attribute `list_id`, `main_list` |
| Offene Einträge | `sensor.<liste>_open_items` | Zahl der nicht abgehakten Einträge |

Jede Liste ist ein eigenes Gerät (Typ Dienst) mit Link zur Liste in der App. Einkaufs-, Pack-, Merk- und
ToDo-Listen gehen alle; Vorlagen nicht. Archivierte Listen bleiben erhalten.

Abgehakte Einträge stehen als „erledigt“ in der To-do-Liste (bei Einkaufslisten: „Zuletzt verwendet“).

### Wie aktualisiert wird

Shopping schickt jede Änderung sofort über einen Event-Stream (Server-Sent Events) – kein Abfragen im
Takt. Bricht die Verbindung ab, verbindet sich die Integration nach 2, 5, 10, 30, dann alle 60 Sekunden neu
und holt nach, was inzwischen passiert ist. Zur Sicherheit wird außerdem alle 15 Minuten neu geladen. Ist
Shopping nicht erreichbar, sind die Entitäten „nicht verfügbar“, bis es wieder geht.

### Beispiele

Wenn die Milch alle ist (Knopf, NFC-Tag, Sprachbefehl):

```yaml
action: shopping.add_items
data:
  items:
    - 2 l Milch
    - Butter
```

Vor dem Wochenende die Grillvorlage auf die Hauptliste:

```yaml
triggers:
  - trigger: time
    at: "09:00:00"
conditions:
  - condition: time
    weekday: fri
actions:
  - action: shopping.apply_template
    data:
      template: Grillabend
```

Erinnerung, wenn beim Heimkommen noch etwas auf der Liste steht:

```yaml
triggers:
  - trigger: zone
    entity_id: person.anna
    zone: zone.supermarkt
    event: enter
conditions:
  - condition: numeric_state
    entity_id: sensor.einkauf_open_items
    above: 0
actions:
  - action: todo.get_items
    target:
      entity_id: todo.einkauf
    data:
      status: needs_action
    response_variable: liste
  # …die Einträge z. B. auf einem Display oder per Sprachausgabe nennen
```

### Wofür das gut ist

- Per Sprache (Assist) auf die Einkaufsliste setzen, ohne das Handy zu zücken.
- Die Einkaufsliste auf dem Wanddisplay im Flur oder in der Küche (To-do-Karte).
- Haushalts-ToDos mit Fälligkeit im Home-Assistant-Kalender bzw. in Automationen.
- Verbrauchsmaterial automatisch nachbestellen lassen, z. B. wenn ein Sensor sagt, dass Salz für die
  Enthärtungsanlage fehlt.

## Aktionen

| Aktion | Was sie tut |
| --- | --- |
| `shopping.add_items` | Artikel als freien Text hinzufügen („2 l Milch“) |
| `shopping.apply_template` | Eine Vorlage auf eine Liste übernehmen |
| `shopping.clear_checked` | „Zuletzt verwendet“ leeren |

Die Liste wird per Name oder ID angegeben, leer heißt Hauptliste.

## Bekannte Einschränkungen

- Personen, Packstücke, Status, Anhänge und Verknüpfungen aus der App gibt es in Home Assistant nicht;
  sie bleiben aber erhalten, wenn ein Eintrag in Home Assistant geändert wird.
- Die Reihenfolge der Einträge kommt aus Shopping und lässt sich in Home Assistant nicht ändern.
- Neue Listen erscheinen nicht von selbst, sondern über „Liste hinzufügen“.
- Shopping wird nicht im Netzwerk gefunden (keine Discovery) – Adresse und Token gibt man einmal ein.

## Fehlersuche

| Problem | Lösung |
| --- | --- |
| „Shopping nicht erreichbar“ beim Einrichten | Adresse im Browser von dem Rechner aus öffnen, auf dem Home Assistant läuft; bei HTTPS muss das Zertifikat gültig sein |
| „Token ungültig“ | Token neu in der App erzeugen, Rechte „Lesen“ und „Ändern“ |
| Entitäten „nicht verfügbar“ | Shopping läuft nicht oder ist nicht erreichbar; nach dem Neustart kommt alles von selbst wieder |
| Reparatur-Hinweis „Liste gibt es nicht mehr“ | Die Liste wurde in Shopping gelöscht oder nicht mehr geteilt. Bestätigen entfernt sie aus Home Assistant; taucht sie wieder auf, verschwindet der Hinweis |
| Änderungen kommen erst nach Minuten an | Ein Proxy puffert den Event-Stream: für `/api/v1/events` Buffering ausschalten (nginx macht das dank `X-Accel-Buffering` von selbst) |
| Etwas anderes | *Geräte & Dienste → Shopping → ⋮ → Diagnose herunterladen* (ohne Token und Adresse) und mit dem Debug-Log an ein Issue hängen |

## Updates

Die Integration erscheint im Marketplace als Release `v…` mit eigener Versionsnummer; ein neues Release gibt es nur,
wenn sich die Integration geändert hat.
