# Funktionen im Detail

[← zurück zur README](../README.md)

| Listentyp | Wofür | Abgehakt heißt |
| --- | --- | --- |
| 🛒 Einkauf | Wocheneinkauf, Baumarkt, Drogerie | gekauft |
| 🧳 Packliste | Urlaub, Wochenende, Sport | eingepackt |
| 📌 Merkliste | Filme, Bücher, Restaurants | gesehen, gelesen, besucht |
| ✅ ToDo | Aufgaben, privat oder für die Arbeit | erledigt |

## Eingeben

- **Eine Eingabezeile für alles**: „2 kg Kartoffeln“, „500g Hack gemischt bio“, „Milch; Butter; 6 Eier“.
  Menge, Einheit und Eigenschaften werden erkannt, mehrere Einträge trennt ein Semikolon (ein Komma nicht). Wird etwas nur über
  ein Synonym gefunden („Stirnlampe“ → Taschenlampe), gibt es zusätzlich eine Kachel mit genau dem Getippten.
- **Zeichen mit Bedeutung**:

  | Eingabe | Einkauf / Packliste | Merkliste | ToDo |
  | --- | --- | --- | --- |
  | `@Anna` | für Anna | Tipp von Anna | Anna kümmert sich |
  | `@Sönke @Ulli` | ein Eintrag für beide, pro Person abgehakt | – | wie links |
  | `@alle` | in Vorlagen: für jeden (siehe unten) | – | wie links |
  | `#Koffer` | Packstück | Wo („#Netflix“) | Bereich („#Garten“) |
  | `!Fr`, `!morgen`, `!12.11.` | – | – | fällig am |
  | `https://…` | Link am Eintrag | Link am Eintrag | Link am Eintrag |
  | `*` | aktueller Standort als Ort am Eintrag | wie links | wie links |
  | nur `*` | eigener Eintrag „Standort 14:32“, danach benannt wie der Ort („Bahnhofstraße 3“) | wie links | wie links |
  | `*Hornbach Altona` | Ort suchen und anhängen | wie links | wie links |

- **Liste einfügen**: eine kopierte Zutaten- oder Einkaufsliste (mehrere Zeilen) einfügen – jede Zeile wird
  ein Eintrag mit Menge, Einheit und Notiz; vorher lässt sie sich noch bearbeiten.
- **Rezept aus dem Web** (Chefkoch, Lecker, EAT SMARTER, BBC Good Food …): den Link des Rezepts in die
  Eingabezeile einer Einkaufsliste einfügen oder *Teilen → Shopping* wählen. Shopping liest die Zutaten aus
  den Rezeptdaten der Seite und zeigt sie als Checkliste: Portionen anpassen, Vorrat wie Salz und Öl ist
  vorab abgewählt. Ohne Rezept auf der Seite gibt es „Als Eintrag mit Link hinzufügen“.
- **Spracheingabe**: 🎤 in der Eingabezeile aller Listen, auch im Aufgabenfeld der ToDo-Listen
  („Reifen wechseln Freitag“), „zwei Liter Milch und Butter“ – auf Einkaufs- und Packlisten wird „und“ zum
  Trenner (Chrome/Android, Safari; braucht Netz).
- **Doppelte Einträge** werden zusammengeführt (1 l + 2 l Milch = 3 l); zuletzt gekaufte kommen zurück statt
  doppelt.
- **Eigenschaften je Listentyp**: Einkauf „bio“, „TK“, „festkochend“; Packliste „Handgepäck“, „aufladen“,
  „leihen“; ToDo „wichtig“, „dringend“; Merkliste „Highlight“, „Kino“. Merklisten erkennen keine Eigenschaften
  im Text – „Der kleine Prinz“ bleibt der Titel.

## Einkaufslisten

- **Kategorien** nach Supermarkt-Bereichen, in der eigenen Reihenfolge (z. B. dem Weg durch den Laden):
  *⋮ → Bearbeiten … → Kategorien sortieren …* oder *Einstellungen → Reihenfolge*; gilt auf allen eigenen
  Geräten, in der API und in Home Assistant.
- **Eigene Kategorien** (auch für Packlisten, z. B. „Angeln“, „Asia-Laden“): im Editor über
  *Kategorie → + Neue Kategorie …* oder unter *Einstellungen → Eigene Kategorien*; gelten für den Haushalt.
- **Automatisch einsortiert**: Neues, das nicht im Katalog steht, landet nach wenigen Sekunden in der
  passenden Kategorie (wie beim letzten Mal, sonst gewählt von Claude Haiku; abschaltbar).
- **Lernender Katalog** mit Grundkatalog und Import aus Mealie: Was du von Hand einträgst, wird beim nächsten
  Tippen vorgeschlagen. Am Laptop steht rechts der Katalog zum Durchklicken.
- **🏠 Zuhause / 🛒 Einkaufen** (pro Gerät): Zu Hause öffnet Antippen den Eintrag; im Einkaufen-Modus
  (🛒 in der Titelzeile) hakt Antippen ab und der Bildschirm bleibt an. Zurück geht es von selbst, wenn
  alles gekauft ist oder eine Stunde nichts passiert.
- **Hauptliste** ⭐: die Liste, die ohne weitere Angabe gemeint ist (Start der App, Teilen aus anderen Apps,
  Home Assistant, KI-Assistenten). Jede Liste kann es sein, auch eine ToDo-, Pack- oder Merkliste
  (⋮ → *Als Hauptliste festlegen*).
- **Standort merken**: langes Drücken auf das App-Symbol (installierte App) → *Standort merken* legt den
  aktuellen Standort als Eintrag in der Hauptliste an, wie ein einzelnes `*` in der Eingabezeile.
- **Zuletzt verwendet**: Gekauftes wandert nach unten und lässt sich mit einem Tipp zurückholen. Pro Liste
  bleiben die letzten 100 erledigten Einträge (auch in Merk- und ToDo-Listen).
- **Kacheln oder Liste** (runder Knopf neben dem Eingabefeld): am Handy startet die Liste, am Laptop die
  Kacheln; die Wahl merkt sich jedes Gerät.

## Packlisten

- Eigener Katalog (Kleidung, Dokumente, Technik …). Abgehakt bleibt durchgestrichen stehen („Eingepackte
  ausblenden“ pro Liste), Fortschritt „12 von 30 eingepackt“, gruppiert nach Kategorie, **Packstück** oder
  **Person**. Neue Packlisten entstehen aus Packvorlagen, fertige kommen ins Archiv.
- **Auf die Einkaufsliste** (oder eine Vorlage): im Editor *🛒 Auf Einkaufsliste setzen …* – mit passender
  Lebensmittel-Kategorie und dem Vermerk, für welche Packliste. Der Einkauf ist dann mit dem Packlisten-Eintrag verknüpft:
  die Kachel zeigt „🛒 0/1“, gekauft ein grünes „🛒 ✓“ – so sieht man, was erst noch besorgt werden muss.

## Merklisten

- Für Filme, Bücher, Restaurants: **Tipp von** und **Wo** („Dune @Ben #Netflix“), gruppierbar nach Ort oder
  Tippgeber; Erledigtes bleibt unter „Erledigt“. Ein Tipp auf einen Eintrag öffnet wie bei Vorlagen nur die
  Details; abgehakt wird dort mit *☑ Erledigt* (zurück mit *↺ Wieder offen*), am Rechner auch mit Leertaste. Die Beschreibung der Liste („Filme und Serien, die wir sehen
  wollen“) hilft beim Icon jedes Eintrags.

## Notizbücher

- Für kurze Notizen (Titel + Text bis 500 Zeichen), beliebig viele Notizbücher. Standardmäßig **privat**, über
  *⋮ → Berechtigungen* umstellbar; mit Kategorie und im Arbeitsmodus wie ToDo-Listen. Abgehakt wird nichts.
- Das erste Notizbuch ist das **Standard-Notizbuch** (ändern: *⋮ → Als Standard-Notizbuch festlegen*). Dort
  landen Notizen ohne Angabe, z. B. über API und KI-Assistenten. Als **Schnellzugriff** steht es ganz oben in
  der Seitenleiste statt bei den übrigen Notizbüchern (im Arbeitsmodus nur, wenn es ein Arbeits-Notizbuch ist).
- **Neue Notiz**: Titel eintippen, Enter, weiterschreiben. Der Titel bleibt, wie er ist – `@`, `#`, `!`, `*`
  und Semikolon haben hier keine Bedeutung, gleiche Titel werden nicht zusammengelegt.
- **Markdown** mit Vorschau (*Lesen* / *Bearbeiten*) und Werkzeugleiste: Überschriften, fett, kursiv,
  durchgestrichen, Aufzählungen, Zitate, Code, Links. **Checkboxen** (`- [ ]`) lassen sich in der Vorschau
  antippen; Enter führt eine Liste fort.
- Gespeichert wird von selbst, auch offline. Wurde dieselbe Notiz **an zwei Stellen gleichzeitig** geändert,
  geht nichts verloren: Die zuerst gespeicherte Fassung bleibt, die andere liegt als **Konfliktkopie** daneben
  (Hinweis in der Notiz).
- Oben stehen angeheftete 📌 Notizen, dann die zuletzt geänderten. **Anhänge** (Links, Orte, Dateien,
  Verknüpfungen) wie bei Aufgaben, Suche über Titel und Text (`Strg+K`), Verschieben zwischen Notizbüchern.
- Aus anderen Apps: *Teilen → Shopping → Als Notiz*.
- Notizbücher erscheinen nicht in CalDAV/JMAP und nicht in Home Assistant.

## ToDo-Listen

- Standardmäßig **privat**. Aufgaben mit **Fälligkeit**, **Wer** und **Bereich**, gruppiert nach Fälligkeit
  (Überfällig, Heute, Nächste 7 Tage, Später), Bereich, Person oder Status.
- **Kategorien** für die Listen selbst (Arbeit, Hobby, Urlaub …), beim Anlegen oder unter *⋮ → Bearbeiten …*;
  die Seitenleiste gruppiert danach.
- **Wiederkehrend** ↺ (z. B. „Haus verlassen“): *⋮ → ↺ Alles zurücksetzen* öffnet alles wieder (auch in
  Packlisten); bei ToDo-Listen optional automatisch – täglich, wöchentlich (montags) oder monatlich (am 1.),
  um Mitternacht deutscher Zeit. Zurückgesetzte Aufgaben stehen wieder im Standard-Status, auch teilweise
  abgehakte für mehrere Personen.
- **Status** (*⋮ → Bearbeiten …*): eigene Status anlegen und sortieren (Vorschlag: Neu · In Arbeit · Wartet)
  und einen **Standard** wählen, den jeder neue Eintrag bekommt; wechselt der Standard, behalten bestehende
  Aufgaben ihren. „Erledigt“ ist der Haken, kein Status. Ein Klick auf die Status-Pille in der Liste zeigt alle
  Status untereinander zur Auswahl. Umbenennen verliert nichts (gespeichert wird pro Eintrag; REST/MCP:
  `status`; in Aufgaben-Apps „in Bearbeitung“, siehe [api-und-ki.md](api-und-ki.md)).

### Tabelle und Kanban

Jede ToDo-Liste erscheint als **Tabelle** (Status, Fällig, Wer, Bereich, Link – nur die Spalten, die eine
Aufgabe nutzt). Am Rechner steht die gewählte Aufgabe rechts zum direkten Bearbeiten, auf dem Handy sind die
Zeilen kompakt (Angaben in einer zweiten Zeile) und ein Tipp öffnet die Aufgabe als eigene Seite. Oben
rechts wird gruppiert: *Fällig* (Überfällig, Heute, Nächste 7 Tage, Später, Ohne Datum), *Status*,
*Bereich*, *Wer* (eine Aufgabe für mehrere steht bei jeder Person, die noch dran ist; abhaken gilt nur für
diese Person) oder *Alle* – pro Liste und Gerät gemerkt.
Die **Reihenfolge** ändert sich durch **Ziehen** einer Zeile auf eine andere derselben Gruppe (am Rechner
mit der Maus an der ganzen Zeile, auf dem Handy am Griff ⠿ rechts); eine Linie zeigt, wo sie landet. Die
Fälligkeit geht vor: umsortiert wird unter Aufgaben mit demselben Datum (bzw. ohne Datum). Die Reihenfolge
gilt für alle und in jeder Gruppierung.
In den **Details** hakt *☑ Erledigt* ab und *↺ Wieder offen* holt eine erledigte Aufgabe zurück (auch
in Details, die über eine Verknüpfung geöffnet wurden).
Die **Breite der Details** rechts lässt sich am linken Rand mit der Maus ziehen (pro Gerät gemerkt,
Doppelklick stellt den Standard wieder her).

**Design:** Alle Listen teilen ein ruhiges, neutrales Grundgerüst (hell/dunkel nach System). Jeder Listentyp
hat eine eigene Akzentfarbe – Einkauf grün, Packliste blau, Merkliste ocker, ToDo blaugrau, Notizbuch violett –, die Kacheln
sind in der Farbe ihrer Kategorie getönt.

Oben rechts gibt es den Umschalter *Tabelle | Kanban | Kalender* (pro Liste und Gerät gemerkt; *Kanban* nur
bei Listen mit Status). Im **Kanban** ist jeder Status eine Spalte:

- Karten zeigen Fälligkeit, Bereich, Personen und Link.
- **Ziehen** (Maus oder Stift) in eine andere Spalte setzt den Status; innerhalb einer Spalte ändert es die
  Reihenfolge – eine Linie zeigt, wo die Karte landet. Die Reihenfolge gilt für alle.
- **Tastatur**: `Alt+←/→` in die Nachbarspalte, `Alt+↑/↓` einen Platz hoch/runter, Leertaste hakt ab.
- Ein Klick wählt eine Karte nur aus; Doppelklick oder Enter öffnet rechts die Details (✕ oder Esc schließt).
- **„Erledigt“ als Spalte** (die 30 neuesten) nur mit dem Haken *Erledigte als Spalte im Kanban-Board
  anzeigen* in den Listeneinstellungen; sonst verlassen erledigte Karten das Board. Aus „Erledigt“
  zurückgezogen ist eine Aufgabe wieder offen.

Im **Kalender** ist jeder Tag eine Spalte, an dem etwas fällig ist – z. B. die Gerichte der Feiertage:

- Tage ohne Aufgaben fallen weg; ein schmaler Streifen sagt, wie viele („2 Tage“). Vorn steht „Ohne Datum“,
  heute ist hervorgehoben, Vergangenes rot; Feiertage wie Heiligabend oder Silvester stehen unter dem Datum.
- **Ziehen** auf einen Tag setzt die Fälligkeit, auf „Ohne Datum“ nimmt sie weg, innerhalb eines Tages ändert
  es die Reihenfolge. Beim Ziehen gehen kurze Lücken (bis 7 Tage) und der Tag nach dem letzten auf.
- `Alt+←/→` schiebt eine Aufgabe einen Tag früher/später (auch auf Tage, die noch nicht zu sehen sind).
- Karten zeigen den Status als kleines Etikett; „Erledigt“ als Spalte wie im Kanban.

**Auf dem Handy** sind Kanban und Kalender Spalten zum Wischen – eine fast bildschirmbreit, vom Rand der
nächsten sieht man ein Stück. Darüber eine Leiste mit allen Spalten und ihrer Anzahl zum Springen; der
Kalender beginnt bei heute (bzw. dem nächsten Tag mit Aufgaben). Ein Tipp öffnet die Aufgabe; **lange
drücken** hebt die Karte an, dann ziehen – am linken oder rechten Rand rollt das Board zur Nachbarspalte, oben
und unten die Seite.

### Arbeitsmodus

🏢 (Büro-Symbol oben in der Seitenleiste neben dem Titel) oder `Strg+Shift+A` (pro Gerät gemerkt) blendet
Listen aus: Seitenleiste, Suche und Start zeigen nur noch die ToDo-Listen der Kategorie „Arbeit“. Neue
Listen sind dann ToDo-Listen in „Arbeit“, oben links steht „To-Do“. Die installierte App bietet per
Rechtsklick aufs Taskleisten-Icon „Arbeitsmodus“ und „Einkaufslisten“ als Sprungziele.

## Für alle Listen

- **„+ Neu“** für alles: Name, Typ, eine oder **mehrere Vorlagen** (z. B. „Basis“ + „Ski“ + „Kinder“; was in
  mehreren steht, kommt einmal), „Als Vorlage anlegen“, privat, Beschreibung, bei ToDo-Listen die Kategorie.
- **Vorlagen** (◇): nicht abhakbar, füllen neue Listen vor, optionale Einträge. *Mit Vorlage abgleichen* in
  beide Richtungen (was fehlt, abweichende Mengen – einzeln auswählbar). In einer Liste aus Vorlagen fragt die
  Eingabezeile nach dem Hinzufügen, ob das Neue auch in eine Vorlage soll („Nicht mehr fragen“ möglich).
- **Ein Eintrag für mehrere Personen** 👥 (Einkauf, Packliste, ToDo): „Sonnenbrille @Sönke @Ulli“ ist *ein*
  Eintrag mit den Initialen beider; ein Tipp fragt „Für wen?“, „Alle“ hakt alle ab. Gruppiert nach Person
  steht er bei jeder Person einzeln. Kommt jemand dazu, wird der Eintrag erweitert. In Vorlagen heißt es
  „für jeden“ („@alle“): Beim Anlegen aus der Vorlage fragt „+ Neu“, für wen die Liste ist (vorausgewählt:
  der eigene Haushalt). Gleichzeitiges Abhaken von zwei Handys überschreibt sich nicht. Zur Auswahl stehen
  in den Details nur die Personen mit Zugriff auf die Liste und die Namen, die schon eingegeben wurden.
- **Anhänge** 📎: In den Details steht ohne Anhang nur der Knopf *📎 Anhang*, sonst genau die Anhänge, die
  es gibt, und ein dezentes *+ Anhang*. Ein Tipp öffnet sie, × entfernt sie. Gleichzeitiges Anhängen auf
  zwei Geräten überschreibt sich nicht.
  - **Link** 🔗: wie bisher im Text oder per Ziehen; weitere Links kommen als zusätzliche Anhänge dazu.
  - **Ort** 📍: suchen (Enter oder *🔍 Suchen*, Enter noch einmal nimmt den ersten Treffer) oder *Aktueller Standort*; getippt mit `*` (hier) bzw.
    `*Ortsname`. Der Eintrag erscheint sofort, Position und Adresse kommen Sekunden später dazu. Auf dem Handy
    öffnet ein Tipp die Karten-App, am Rechner OpenStreetMap. Ohne `*` wird der Standort nie abgefragt.
    Die Ortssuche läuft über den eigenen Photon-Server (`PHOTON_URL`); ohne ihn gibt es nur „hier“, ohne
    Adresse. In CalDAV-Apps erscheint der erste Ort als Ort der Aufgabe.
  - **Foto** 📷 und **Datei** 📄 (bis 25 MB): *📷 Foto* öffnet auf dem Handy die Kamera, *📄 Datei* nimmt
    beliebige Dateien. Bilder erscheinen als Vorschaubilder, ein Tipp zeigt sie groß (mit *Herunterladen*);
    andere Dateien stehen mit Name und Größe da und öffnen bzw. laden herunter. Offline angehängt ist die
    Datei sofort sichtbar (⏳) und wird hochgeladen, sobald wieder Verbindung da ist.
  - **Verknüpfung** 🧷: eine andere Liste oder einen Eintrag einer Liste suchen und anhängen (z. B. am
    Gericht „Gans“ die Einkaufsliste und das Rezept). Ein Tipp öffnet die Liste bzw. den Eintrag. Der
    verknüpfte Eintrag zeigt das auch – „↩ … verknüpft von“ – und kann die Verknüpfung dort lösen. Namen sind
    immer die aktuellen; wird ein Eintrag verschoben, geht die Verknüpfung mit. Was jemand nicht sehen darf,
    erscheint als „Nicht verfügbar“.
    Verknüpfungen stehen **nach Liste gruppiert**; ist die ganze Liste verknüpft, ist sie der Gruppenkopf und
    hat ein Feld **„+ Auf … setzen“**: Was dort eingetippt wird (wie in der Liste, mit Menge, `;` trennt),
    kommt auf die Liste – mit „Für: <Eintrag>“ – und ist sofort verknüpft. Schon Vorhandenes wird
    zusammengelegt (500 g + 1 kg Äpfel) und verknüpft. Gekauftes/Erledigtes ist durchgestrichen.
    Auf **ToDo-Zeilen und -Karten** steht die Summe je Listenart: 🛒 Einkauf, 🧳 Packliste, ☑ Aufgaben,
    📌 Merkliste – z. B. „🛒 1/5“ (1 von 5 gekauft, alle Einkaufslisten zusammen), ganz abgehakt ein grünes
    „✓“, ebenso auf den Kacheln von **Pack- und Merklisten**. Gezählt werden die verknüpften Einträge einer
    Liste; ist nur die ganze Liste verknüpft, alle ihre Einträge.
  - **Ziehen und Einfügen** (Rechner): Dateien auf einen Eintrag ziehen hängt sie an, auf freie Fläche legt
    je Datei einen neuen Eintrag mit ihrem Namen an (auch im Arbeitsmodus, auch auf die offenen Details).
    `Strg+V` mit einem Bild oder kopierten Dateien hängt sie an die offenen Details bzw. den markierten
    Eintrag, sonst entstehen neue Einträge.
  - **Teilen → Shopping** auf dem Handy nimmt auch Fotos und Dateien: Name und Liste wählen, alle geteilten
    Dateien hängen an dem einen Eintrag.
  - In CalDAV-Apps kommen Dateien als Anhang (`ATTACH`) mit, abgerufen mit demselben API-Token. Dateien, an
    denen kein Eintrag mehr hängt, löscht der Server nach einer Woche.
- **Links** 🔗: im Text („Dune https://…“) oder in den Details als Anhang. Die Kachel zeigt ein 🔗 (und 📍
  bei einem Ort), ein Tipp darauf öffnet die Seite bzw. die Karte, ohne abzuhaken. Nur ein Link eingetippt: Der Eintrag heißt wie die Seite.
  Am Laptop lassen sich Links und Browser-Tabs **auf die Liste ziehen** – auf einen Eintrag (bekommt den Link)
  oder auf freie Fläche (neuer Eintrag).
- **Mehrere markieren und verschieben** (am Rechner): `Shift` + Pfeiltasten oder Shift-/Strg-Klick markiert
  mehrere Einträge. Markierte (oder ein einzelner) lassen sich **auf eine Liste in der Seitenleiste ziehen**
  oder mit `V` („Verschieben nach …“) in eine andere Liste verschieben, im Kanban mit `Alt` + Pfeiltasten in
  die Nachbarspalte; `Entf` löscht alle, `Esc` hebt die Markierung auf. Verschieben und Löschen lassen sich
  rückgängig machen. Der Status geht mit, wenn die neue Liste einen gleichnamigen hat (sonst gilt deren
  Standard). Einen einzelnen Eintrag verschiebt auch **„In andere Liste verschieben …“** in seinen Details,
  ebenso auf dem Handy.
- **⋮ → Bearbeiten …**: Name, Beschreibung, Kategorie, Status, Kanban-Einstellung, Icon.
- **⋮ → Berechtigungen …**: für den Haushalt oder nur für dich, **mit anderen Haushalten oder Personen
  teilen**, Einladungslink sehen, kopieren, teilen, erneuern (oder erst erstellen). In der Seitenleiste: 🔗 per Link, 👥 mit anderen geteilt (🔒 privat steht in der Liste selbst).
- **⋮ → Als Text teilen …**: die offenen Einträge als Text, auf dem Handy in den Teilen-Dialog, am Laptop in
  die Zwischenablage; geht auch offline.
- **⋮ → In andere Liste verschieben …**: alle Einträge (auch erledigte) kommen in die gewählte Liste, und
  alle Verknüpfungen auf die Liste oder ihre Einträge zeigen danach auf die neue; auch das Mealie-Ziel zieht
  mit um. „Ursprüngliche Liste behalten“ ist angehakt; ohne Haken wird die Liste gelöscht. Die Hauptliste
  und Listen anderer Besitzer bleiben immer erhalten. Verknüpfungen in Listen, die du nicht sehen kannst
  (z. B. private Listen anderer), ändern sich nicht.
- **⋮ → Archivieren** (alle Listentypen) statt Löschen: die Liste wandert ins „Archiv“ der Seitenleiste. Dort
  holt *⋮ → Aus dem Archiv holen* sie zurück; *⋮ → Endgültig löschen* gibt es (für den Besitzer) nur im Archiv.
  Vorlagen lassen sich direkt löschen.
- **Reihenfolge der Listen und Abschnitte** in der Seitenleiste: *Einstellungen → Reihenfolge*, je Benutzer.
  Am Rechner lassen sich Listen auch direkt in der Seitenleiste ziehen (innerhalb ihres Abschnitts bzw. ihrer
  Kategorie).
- **Abschnitte und Kategorien zuklappen**: Am Rechner klappt ein Klick auf eine Überschrift in der Seitenleiste
  (▾) sie zu oder auf, pro Gerät gemerkt. „Vorlagen“ und „Archiv“ sind anfangs zugeklappt. Die gerade offene
  Liste bleibt auch in einer zugeklappten Gruppe sichtbar.
- **Seitenleiste am Handy**: große Zeilen für den Daumen; alle Abschnitte sind einfach offen, nur „Vorlagen“ und
  „Archiv“ sind breite Klapp-Zeilen (die Seitenleiste bleibt dabei offen).

## Am Rechner bedienen

- **Maus**: Doppelklick öffnet einen Eintrag (wie langes Drücken auf dem Handy), Rechtsklick ebenso.
- **Tastatur** (überall; `H` oder `?` zeigt die Übersicht, am Laptop steht unten rechts ein dezenter Hinweis):

  | Taste | Wirkung |
  | --- | --- |
  | `N` | neuer Eintrag |
  | Pfeiltasten | zwischen Einträgen wechseln (auch im Kachelraster) |
  | Leertaste | abhaken bzw. wieder öffnen |
  | Enter | öffnen / bearbeiten |
  | Entf | löschen, mit „Rückgängig“ |
  | `Shift` + Pfeiltasten | mehrere markieren (auch Shift-/Strg-Klick) |
  | `V` | Markierte in eine andere Liste verschieben |
  | `Alt` + Pfeiltasten | Kanban: Karte verschieben |
  | `Strg+K` | Listen und Einträge suchen |
  | `Strg+Shift+A` | Arbeitsmodus an/aus |

## Zusammenarbeiten

- **Echtzeit**: Abhaken erscheint bei anderen in etwa 0,1 s, mit „✓ von Anna“.
- **Offline-first**: lokale Datenbank im Browser, Änderungen werden gepuffert und nachgeliefert.
- **Haushalte, Teilen, Gäste**: siehe [haushalte-und-teilen.md](haushalte-und-teilen.md).
- **❓ Hilfe** (Seitenleiste): kurz und mit Beispielen – für Gäste, für alle mit Konto und für Admins.
- Was über ein Token oder einen KI-Assistenten hinzukommt, ist gekennzeichnet („hinzugefügt von Anna über
  Claude“).

## App

- **PWA**: installierbar, läuft offline; neue Versionen kommen von selbst an.
- **Teilen → Shopping** (installierte App auf Android): Geteiltes aus Browser, Netflix & Co. öffnet
  „Hinzufügen“ – Name und Liste wählen (mit Link ist eine Merkliste vorausgewählt; die letzte Wahl wird
  gemerkt). Auf Einkaufslisten gibt es zusätzlich „Zutaten aus dem Rezept“.
- **Profilbilder** aus Pocket ID; **Icons** im einheitlichen Stil, offline verfügbar – siehe [icons.md](icons.md).

## Anbindungen

- **Mealie**: Eingangskorb und Katalog – siehe [mealie.md](mealie.md).
- **Home Assistant**: To-do-Listen, Sensoren, Aktionen – siehe [home-assistant.md](home-assistant.md).
- **Aufgaben-Apps** (CalDAV, JMAP): alle Listen in Apple Erinnerungen, Thunderbird oder DAVx⁵ + jtx Board,
  in beide Richtungen – siehe [api-und-ki.md](api-und-ki.md#aufgaben-apps-caldav-und-jmap).
- **REST-API, MCP-Server, Webhooks**: siehe [api-und-ki.md](api-und-ki.md).
