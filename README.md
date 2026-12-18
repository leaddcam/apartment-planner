# Apartment planner

Planlegg leiligheten: plantegning med rom og møbler, 3D-visning, handleliste med budsjett, fargepaletter og moodboards.

## Kom i gang

Du trenger Node.js (versjon 20 eller nyere).

```
npm install
npm run dev
```

Åpne adressen Vite skriver ut, vanligvis http://localhost:5173.

## Lagring

Alt lagres som filer i `saved-data/` i denne mappen, på samme måte som i interior_design:

| Fil | Innhold |
| --- | --- |
| `plan.json` | Rom, møbler, handleliste, paletter og moodboards |
| `ui.json` | Hvilken fane som er åpen, zoom og lignende |
| `images.json` | Bildene på moodboardene |

Slik henger det sammen:

1. `server/savedData.js` er et lite tillegg til Vite-serveren. Det legger til adressen `/api/saved`: `GET /api/saved` leser alle filene, og `PUT /api/saved/plan` (osv.) skriver én fil. Bare sider fra localhost slipper til.
2. `src/storage.js` laster alt fra disk før appen starter (`connectStorage`). Hver endring legges straks i nettleserens localStorage og sendes til disk 300 ms senere. Går det galt, prøver den igjen hvert 5. sekund og viser et oransje varsel øverst. Bildene lagres bare på disk.
3. Serveren skriver først til en midlertidig fil og bytter den inn, så en krasj midt i lagringen ikke ødelegger filen.

**Sikkerhetskopier:** Før hver lagring kopieres den gamle filen til `saved-data/backups/`. `plan` får én kopi i timen, de andre én om dagen. De 30 nyeste av hver beholdes. For å gå tilbake: stopp `npm run dev`, kopier en fil fra `backups/` over `plan.json` (gi den navnet `plan.json`), og start igjen.

Vil du ha dataene et annet sted, sett miljøvariabelen `APARTMENT_PLANNER_DATA` til en mappe før du starter.

Lagringen virker bare når appen kjører med `npm run dev` eller `npm run preview`. Åpner du `dist/index.html` direkte, finnes ikke `/api/saved`, og endringene blir bare i nettleseren.

## GitHub Pages

`.github/workflows/pages.yml` bygger appen med `npm run build:pages` og legger den ut på `https://leaddcam.github.io/apartment-planner/` ved hver push til `main`. Første gang må **Settings → Pages → Source** settes til **GitHub Actions**.

Den versjonen har ingen server, så alt lagres bare i nettleseren, også bildene, og hver nettleser har sin egen kopi. Bruk **Backup** for å flytte en plan mellom enheter eller ta vare på den. Siden er offentlig, men planene ligger ikke i repoet (`saved-data/` er utelatt), så de som åpner den, får eksempelleiligheten.

## Flytte data fra Claude-versjonen

Planleggeren i Claude lagrer i nettleseren der. Åpne den, trykk **Backup → Copy backup**, åpne denne versjonen, trykk **Backup**, lim inn i feltet og trykk **Restore**. Da havner alt, også bildene, i `saved-data/`.

## Filene

```
index.html            Oppsettet: toppfelt, faner og 3D-vinduet
src/main.js           Starter lagringen, så appen
src/storage.js        Lagring til disk med kopi i nettleseren
src/app.js            Selve appen (se seksjonene under)
src/styles.css        Alt utseende; fargene ligger øverst i :root
server/savedData.js   Vite-tillegget som leser og skriver filene
vite.config.js        Kobler tillegget til Vite
```

`src/app.js` er delt i seksjoner med kommentarer som `/* ---------- 3D ---------- */`:

| Seksjon | Hva den gjør | Typiske endringer |
| --- | --- | --- |
| catalogue | Møbelkatalogen `P` (navn, mål i cm, farge), gulv- og veggfarger, og `shape()` som tegner hvert møbel ovenfra | Legge til et møbel: én linje i `P` og en `case` i `shape()` |
| data | Eksempelleiligheten (`sample()`), angre/gjør om (`change`, `undo`, `redo`) og `persist()` | |
| floor plan | Tegning av plantegningen, inspektørpanelet til høyre, dra/rotere/zoome | |
| shopping | Handlelisten, budsjett og filtre | Statuser og kategorier ligger i `ST` og `CATS` i catalogue |
| dialog | Skjemaet for handlelisteelementer og Backup-vinduet | |
| palettes | Fargepaletter, harmonier (`HARM`) og farger fra bilde | |
| mood boards | Moodboards, bilder, notater og fargeprøver | |
| 3D | 3D-visningen med three.js. Hvert møbel bygges av bokser og sylindre i `build3()` | Nytt møbel i 3D: en `case` i bryteren i `build3()` |
| app | Fanebytte, tastatursnarveier og oppstart (`boot`) | |

Alle mål er i centimeter. Rom lagres som hjørnepunkter (`pts: [[x, y], …]`), møbler som øvre venstre hjørne (`x`, `y`), bredde `w`, dybde `d` og rotasjon `r` i grader. Et rom som er delt med bare en stiplet linje (åpen løsning, som kjøkken og stue), er ett rom med vegger i `shells`: omrisset (`pts`) og delelinjene (`cuts`, hver gjennom punktet `p` i retning `d`). Hver del er et eget rom i `rooms`, med eget navn, gulv og egne møbler; `shell` peker på omrisset og `sig` sier hvilken side av hver linje delen ligger på. Hjørnene til delene regnes ut fra omrisset og linjene.
