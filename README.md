# Zorya

**czuwanie świtu** — niekomercyjna mapa zagrożeń z powietrza dla Polski z otwartych źródeł: NEPTUN (OSINT z Ukrainy, nie radar), alarmy powietrzne UA, ADS-B (adsb.lol), RSO / Alert RCB (komunikaty.tvp.pl) i media RSS (RMF24, PAP). Ocena co minutę dla każdego województwa i — dokładniej — dla każdego z 380 powiatów; kliknięcie w gminę lub wyszukanie adresu pokazuje sytuację dla tej gminy. Strona „O projekcie”: `/o-projekcie` (EN: `/en/about`).

**Produkcja:** [https://zorya.website](https://zorya.website) — HTTPS, PWA. Krawędź: Cloudflare Tunnel na `http://127.0.0.1:8787`.

**To nie jest oficjalny system ostrzegania.** Nie zastępuje syren, Alertu RCB ani RSO. W razie realnego zagrożenia kieruj się kanałami oficjalnymi.

Projekt Fundacji Terra Incognita. Wpis do KRS w toku.

Pakiet tożsamości i specyfikacji UX: [`brand/`](brand/) (zaczynaj od `brand/GROK-BRIEF.md`).

## Uruchomienie

```bash
npm install
npm run dev
```

- Strona: [http://127.0.0.1:5173/](http://127.0.0.1:5173/)
- Aplikacja: [http://127.0.0.1:5173/app](http://127.0.0.1:5173/app) — mapa na żywo: [/app/mapa](http://127.0.0.1:5173/app/mapa)
- Tryb makiety (dane z `brand/04-ux/sample-data/`): [http://127.0.0.1:5173/app?fixture=1](http://127.0.0.1:5173/app?fixture=1)

Scenariusze makiety: `?fixture=1` (alarm), `?fixture=obserwacja`, `?fixture=ostrzezenie`, `?fixture=odwolanie`, `?fixture=cisza`, `?fixture=stale`, `?fixture=offline`. Motyw: Ustawienia → Dostępność, albo `data-theme` na `html` (`noc` / `dzien`).

Produkcja:

```bash
npm run build
npm start
```

API (nowe + zachowane):

- `GET /api/status`, `GET /api/horizon`, `GET /api/events/:id`, `GET /api/sources/:id`, `GET /api/reports`, `GET /api/reports/challenge`, `POST /api/reports`
- `GET /api/state`, `GET /api/history/bundle?hours=12`, `WS /api/ws` (stan fuzji + ramki rewizji warstw `rev`)
- Push: `GET /api/push/key`, `POST /api/push/subscribe` (wsparcie ciszy nocnej `Europe/Warsaw` i powiadomień `ODWOŁANIE`), `POST /api/push/test`
- `GET /api/local-alerts` — alerty lokalne (Tauron, PGE, Energa-Operator, Enea Operator, RSO, IMGW ostrzeżenia i wodowskazy na żywo), `GET /api/airspace` — AUP/UUP + DRA + NOTAM (Autorouter / FAA) + strefy stałe
- `GET /api/ua-threats` — własny silnik OSINT UA + warstwa uzupełniająca MAPA.UA
- `GET /api/gnss` — zakłócenia i podejrzenie spoofingu GPS na siatce H3 (`gpsjam.org` + `adsb.lol`/`adsb.fi`), `GET /api/net-outages` — awarie sieci (IODA / Cloudflare Radar)
- `GET /api/pse` — bilans mocy Krajowego Systemu Elektroenergetycznego (PSE), `GET /api/baltic` — ostrzeżenia morskie dla Bałtyku (BHMW / Urzędy Morskie) oraz opcjonalny monitoring AIS (`AISSTREAM_API_KEY` / `ZORYA_AIS_URL`), `GET /api/environment` — sytuacja radiacyjna (PAA PMS), jakość powietrza i smugi dymowe (`ZORYA_AIR_ENABLED`), sejsmika i wstrząsy górnicze EMSC/IGPAS (`ZORYA_SEISMIC_ENABLED`), burze/wyładowania oraz anomalie termiczne (NASA FIRMS)
- `GET /api/border`, `GET /api/shelters` — 1 624 kamery cywilne z auto-OPSEC (`ZORYA_CAMERAS_HEALTHCHECK=1`), transport drogowy/kolejowy (`ZORYA_KPD_DATEX_URL`, PKP PLK), przejścia graniczne, METAR oraz baza 72+ punktów SOR/MDS
- `GET /api/context` — pogoda kosmiczna (NOAA SWPC, indeks Kp i skala G) i wpisy CERT Polska; tylko kontekst, 0 pkt
- `GET /api/metrics` — metryki operacyjne i strażnik degradacji źródeł (tylko LAN, chronione przed DNS Rebinding)

Testy serwera: `npm test` (parsery RSO/NOTAM, walidacja, limity; bez sieci).

Serwer od startu czyta źródła na żywo (co 60 s). Nasłuch: `HOST` (domyślnie `0.0.0.0`) i `PORT` (8787). UI trzyma fuzję przez `GET /api/state` i `WS /api/ws` (mapa) oraz mapuje ją na horyzont. Makieta (`?fixture=`) nie zastępuje warstw live.

W produkcji ustaw `VAPID_SUBJECT` (np. `mailto:ty@twojadomena.pl`).

## Docker

```bash
docker compose up -d --build
```

- Aplikacja: [http://127.0.0.1:8787/](http://127.0.0.1:8787/); produkcja (Sietch) wystawia ją przez kontener `zorya-tunnel` (Cloudflare, `CF_TUNNEL_TOKEN` tylko w `.env`).
- Dane (archiwum dronów SQLite, klucze VAPID, subskrypcje push) leżą w `./data` montowanym jako `/app/data` (`ZORYA_DATA_DIR`) — przetrwają rebuild i restart.
- `VAPID_SUBJECT`, `MAPAUA_ENABLED` i token tunelu przekaż przez zmienne środowiskowe lub plik `.env` obok `docker-compose.yml` (nie commitować).
- Port 8787 jest wystawiony tylko na `127.0.0.1` (tunel `zorya-tunnel` działa w sieci hosta, więc go widzi); z LAN-u — przez SSH (`ssh -L 8787:127.0.0.1:8787 …`).
- Kontener działa jako użytkownik `node` (uid/gid 1000): przed pierwszym startem `chown -R 1000:1000 data`.
- Obraz `cloudflare/cloudflared` jest przypięty do wersji; podbijaj świadomie.
- Pliki Docker z PR #4 (wieloetapowy obraz alpine, użytkownik `node`, healthcheck, wolumen `zorya-data`) są w historii (19183f6); produkcja zostaje przy wersji z `./data` i tunelem, przejście wymaga migracji danych.

## Publikacja (Oracle / Caddy — wariant)

Live **zorya.website** idzie tunelem Cloudflare na Node (`npm start`, port 8787). Skrypty w `deploy/` zostają jako wariant Caddy + Let's Encrypt.

```bash
git clone https://github.com/mhalaba/zorya.git && cd zorya
sudo ZORYA_HOST=zorya.website bash deploy/setup.sh
```

Aktualizacja: `sudo bash /opt/zorya/deploy/update.sh`. Kluczy VAPID w `/opt/zorya/server/vapid.json` nie kasować.

## Prywatność

Brak kont, reklam, ciasteczek i skryptów trzecich. Fonty Atkinson Hyperlegible są self-hostowane (`public/fonts/`). Serwer dostaje nazwy subskrybowanych gmin, token push i zgłoszenia (miejsce zaokrąglone do 500 m).

## Powiaty, gminy i wyszukiwanie

**Granice.** PRG (Państwowy Rejestr Granic, Geoportal, sierpień 2025, domena publiczna) w wersji WGS84 z repozytorium waszkiewiczja/GeoJSON-Polska-Wojewodztwa-Powiaty-Gminy; `node scripts/build-admin-geo.mjs` upraszcza gminy raz i z nich „rozpuszcza” powiaty i województwa (jedna topologia, granice się pokrywają). Wynik: `public/geo/pl-admin.topojson` (województwa + 380 powiatów, ~117 KB gzip, ładowane z mapą) i `public/geo/gminy/<województwo>.topojson` (2479 gmin, 13–47 KB gzip, ładowane dopiero po przybliżeniu). `public/geo/pl-voivodeships.geojson` celowo się nie zmienia — fuzja mierzy na nim odległość od granicy.

**Poziom powiatu.** Ocena województw liczy się dokładnie jak dotąd (te same punkty, progi, push dla subskrypcji województw, historia, archiwum). Obok fuzja liczy poziom każdego powiatu: NEPTUN i alarmy w obwodach UA mierzone od środka powiatu (ta sama funkcja odległości, limity i progi 2/4 pkt), RSO/RCB i media — jak dla całego województwa (źródło nie podaje dokładniej). Bezpiecznik: powiat najwyżej o stopień wyżej niż jego województwo (chyba że RCB) i nie niżej niż „uwaga”, gdy województwo ma „priorytet”. Gmina dziedziczy poziom powiatu — żadne źródło nie jest dokładniejsze niż ~25 km. Od przybliżenia 5 mapa koloruje powiaty, obrys województw zostaje. W ramce WS tylko powiaty z poziomem (`state.powiaty = { why: [...], list: [[teryt, "w"|"p", pkt, why#]] }`), kilka KB przy dużym ataku.

**Gmina.** Od przybliżenia 7 widać granice gmin, a dotknięcie mapy otwiera panel gminy: poziom powiatu i województwa, obiekty w promieniu 400 km (odległość, kierunek, „kurs w stronę gminy”, czas przy obecnym kursie), komunikaty dotyczące gminy (punkt operatora, gmina z TERYT/treści, ostrzeżenie dla całego powiatu), w innych gminach powiatu i tylko z województwem, strefy AUP/NOTAM nad gminą. Przycisk „powiadamiaj o tej gminie” zapisuje subskrypcję push z kodem gminy — serwer zna z niego tylko powiat i województwo i powiadamia według poziomu powiatu (co najwyżej raz na 30 min dla danego poziomu). Link `/app/mapa?g=<TERYT gminy>` otwiera gminę (tak też otwiera się powiadomienie). `GET /api/place?lat=&lon=` lub `?gmina=` — gmina, powiat, województwo punktu.

**Dokładność alertów.** Każdy alert lokalny i strefa ma `gminy` (TERYT 7), `powiaty` (TERYT 4), `point`, `at` i `precision` (`point` | `gmina` | `powiat` | `voivodeship`): Tauron/PGE — punkt i gmina z współrzędnych/TERYT adresu, IMGW — powiaty z TERYT, RSO i kanały — nazwy gmin/powiatów z treści szukane tylko w województwie komunikatu (nazwy powtarzające się w kilku powiatach są pomijane), AUP/NOTAM — gminy pod obszarem. Po przybliżeniu mapa pokazuje alerty w ich miejscu (z grupowaniem), a znaczki przy województwie zostają tylko dla komunikatów bez dokładniejszego miejsca.

**Wyszukiwanie.** Pole „Gmina, miejscowość, adres…”: podczas pisania podpowiada gminy i powiaty z własnego indeksu (zapytanie nie wychodzi poza serwer; „Osiek oświęcimski” rozróżnia imienniczki). Enter szuka dokładnego adresu: serwer zamienia wpis na składnię GUGiK UUG („Miejscowość, Ulica Numer”, bez kodu pocztowego i numeru lokalu, miasto na początek) i pyta `services.gugik.gov.pl/uug` (`srid=4326`, punkty adresowe PRG), a gdy nic nie znajdzie — OpenStreetMap Nominatim (najwyżej 1 zapytanie/s, nigdy przy pisaniu). Wynik dostaje pinezkę, gminę i panel. Przycisk celownika — „moje położenie” (zaokrąglone do ~100 m, tylko do własnego serwera). Limit 20 wyszukiwań adresu/min na IP, cache 10 min. `ZORYA_GEOCODER_ENABLED=0` wyłącza geokodowanie, `ZORYA_UUG_URL` / `ZORYA_NOMINATIM_URL` (pusty = bez OSM) — lustra.

## Archiwum dronów (180 dni)

Serwer zapisuje każdy dron do SQLite `data/drones.sqlite` (`ZORYA_DATA_DIR`, w Dockerze wolumen `./data:/app/data`):

- `drone_tracks` — jeden wiersz na ślad NEPTUN typu `drone`/`shahed` (`ZORYA_ARCHIVE_TYPES`): pierwsze/ostatnie wykrycie, pozycje, maksima pewności/potwierdzeń, województwa, koniec śladu;
- `drone_points` — pierwsze wykrycie + każda zmiana pozycji ≥ 0,3 km lub typu/tytułu/cyklu życia/jakości lokalizacji/pewności/potwierdzeń (wszystkie pola obiektu + JSON);
- `drone_reports` — zgłoszenia użytkowników `dron_samolot` (`ZORYA_ARCHIVE_REPORT_KINDS`), wycofane zostają ze stanem `withdrawn`.

Retencja `ZORYA_ARCHIVE_DAYS` (domyślnie 180), czyszczenie przy starcie i co 24 h. Klucze VAPID i subskrypcje push też leżą w `data/` (`vapid.json`, `push-subs.json`).

Odczyt tylko z LAN (brak logowania w aplikacji; żądania przez tunel Cloudflare / zorya.website dostają 403):
`GET /api/archive?what=tracks|points|reports&from=&to=&limit=`, `GET /api/archive.csv?...`, `GET /api/archive/stats`. Test: `node --test server/archive.test.mjs`.

## Przestrzeń powietrzna: NOTAM i strefy

Serwer co 30 min (`ZORYA_NOTAM_EVERY_MIN`, nie mniej niż 15) pobiera NOTAM-y dla FIR EPWW z publicznej wyszukiwarki FAA (`notams.aim.faa.gov/notamSearch`, format ICAO) i podaje je pod `GET /api/airspace`. Z każdego NOTAM-u: kod Q (rodzaj: strefa P/R/D, czasowa, TSA/TRA, ćwiczenia, strzelania, drony…), ważność B/C, harmonogram D, wysokości F/G oraz obszar — wielokąt lub okrąg z treści E, a gdy go brak — okrąg z linii Q oznaczony jako przybliżenie. NOTAM-y dezaktywujące/odwołane są na liście, ale nie na mapie; NOTAM bez obszaru (np. cały FIR) nie jest przypisywany do województwa.

Na mapie: obowiązujące strefy wypełnione i obrysowane ciągłą linią, zapowiedziane i przybliżone — linią przerywaną. Przycisk „NOTAM” w lewym górnym rogu otwiera listę; dotknięcie strefy pokazuje wszystkie NOTAM-y w tym miejscu. Warstwa informacyjna: **nie zmienia poziomu województw** i nie służy do planowania lotów.

Zmienne: `ZORYA_NOTAM_ENABLED=0` wyłącza, `ZORYA_NOTAM_LOCATIONS=EPWW,EPWA` (kody ICAO), `ZORYA_NOTAM_URL` (np. lustro/test). Opcjonalnie `OPENAIP_API_KEY` (darmowy klucz openaip.net) włącza warstwę stref stałych P/R/D/TSA/TRA (odświeżana raz na dobę).

**PAŻP AUP/UUP.** Niezależnie od NOTAM-ów serwer co 20 min czyta publiczną mapę planu użycia przestrzeni PAŻP (`airspace.pansa.pl/map-configuration/uup` — bieżący UUP, oraz `…/nextAup` — AUP na jutro, gdy już opublikowany): rezerwacje TSA/TRA, D, R, stref ad hoc i ATZ z granicami strefy, wysokościami (GND / `A061` = 6100 ft AMSL / `F145` = FL145), godzinami (UTC w API, na stronie Europa/Warszawa), jednostką i uwagami. Trafiają do tej samej listy `notam.items` w `/api/airspace` (`geometry_source: "aup"`, ATZ tylko na liście), a wiersz `pazp` w `/api/status` pokazuje stan źródła. Rezerwacje **nie są punktowane** (nie wchodzą do fuzji). `ZORYA_AUP_ENABLED=0` wyłącza, `ZORYA_AUP_BASE` — lustro/test.

**Źródło NOTAM.** Publiczna wyszukiwarka FAA (`notams.aim.faa.gov`) od wiosny 2026 odpowiada 403 (FAA przeszło na NMS). Działające ścieżki wymagają rejestracji, więc nie są wbudowane: FAA NMS API (wniosek o dostęp: 7-AWA-NAIMES@faa.gov, potem `client_id`/`client_secret`), ICAO API Data Service (klucz z api.icao.int), autorouter.aero API (konto + OAuth) lub EUROCONTROL EAD Basic (konto; NOTAM-y PL wg AIS PAŻP). Do czasu dostępu ustaw `ZORYA_NOTAM_ENABLED=0` — warstwa przestrzeni działa wtedy na AUP/UUP.

## Alerty lokalne: woda, prąd, gaz, ćwiczenia, ostrzeżenia IMGW

Z tego samego pobrania RSO (co minutę) serwer wybiera komunikaty o awariach i planowanych wyłączeniach wody, prądu i gazu oraz o ćwiczeniach i testach syren, przypisuje je do województw (pole RSO, a w razie braku — nazwy w treści) i odczytuje z treści okno czasowe („15.10.2026 w godz. 8:00–14:00”, „14–15 października”). Bez daty w treści komunikat jest pokazywany przez 24 h (awaria) lub 3 dni (planowane, ćwiczenia) od publikacji. Komunikaty, które zniknęły z pierwszej strony RSO, zostają do końca swojego okna (`data/local-alerts.json`). Ostrzeżenia IMGW, hydrologiczne, smog i kąpieliska z RSO są pomijane (ostrzeżenia IMGW przychodzą wprost z API IMGW, niżej).

Na mapie: znaczki pod środkiem województwa (żółty — prąd, niebieski — woda, pomarańczowy — gaz, fioletowy — ćwiczenia, jasnoniebieski — pogoda IMGW, granatowy — hydro IMGW; przygaszony = zaplanowane), liczba przy znaczku. Przycisk „Lokalne” otwiera listę z filtrem rodzajów; panel województwa ma sekcje „Lokalne” i „NOTAM nad województwem”. Nie zmieniają poziomu zagrożenia.

Dodatkowe kanały (operatorzy sieci, wodociągi, BIP gmin) przez `ZORYA_LOCAL_FEEDS` — tablica JSON RSS/Atom, czytana co 10 min:

```bash
ZORYA_LOCAL_FEEDS='[{"url":"https://example.pl/wylaczenia.rss","name":"Operator X","category":"power","voivodeships":["wielkopolskie"]}]'
```

`category` (`power|water|gas|exercise`) przypisuje wszystkie wpisy kanału do jednego rodzaju; bez niej wpisy są klasyfikowane jak komunikaty RSO.

Kanały z kategorią mają skrócony opis (300 znaków) i tylko wpisy zaczynające się w najbliższych `ZORYA_OPERATOR_HORIZON_H` godzinach (domyślnie 72); limit wpisów na kanał: `ZORYA_FEED_ITEM_LIMIT` (domyślnie 250).

**Operatorzy sieci (JSON).** Wbudowane adaptery list wyłączeń z serwisów operatorów (kategoria „prąd”, okno czasowe wprost ze źródła, każdy odczyt zastępuje poprzedni — wycofane wyłączenia znikają):

- TAURON Dystrybucja — `www.tauron-dystrybucja.pl/waapi/outages/items?fromDate=…&toDate=…`, co 15 min; cały obszar Taurona (śląskie z Zabrzem i Gliwicami, małopolskie, opolskie, dolnośląskie, część podkarpackiego); województwo z współrzędnych wpisu. `ZORYA_TAURON_ENABLED=0` wyłącza, `ZORYA_TAURON_URL` — lustro.
- PGE Dystrybucja — `power-outage.gkpge.pl/api/power-outage` (lista za pgedystrybucja.pl/wylaczenia), co 30 min; ~3,5 MB i bywa wolne (timeout 150 s), wycofane (`revoked`) pomijane, województwo z TERYT adresów lub współrzędnych. `ZORYA_PGE_ENABLED=0` wyłącza, `ZORYA_PGE_URL` — lustro.
- Energa-Operator — oficjalne kanały RSS `rss.energa-operator.pl/rss/wylaczenia_{biezace,planowane}?id=2,3,4,5,6,8` (oddziały Gdańsk, Kalisz, Koszalin, Olsztyn, Płock, Toruń), co 20 min; dopasowanie gmin do kodów TERYT PRG. `ZORYA_ENERGA_ENABLED=0` wyłącza.
- Enea Operator — `wylaczenia.operator.enea.pl` (aktywne rejony wyłączeń w zachodniej i północno-zachodniej Polsce), co 30 min. `ZORYA_ENEA_ENABLED=0` wyłącza.
- Stoen Operator (Warszawa) — opcjonalny strumień `ZORYA_STOEN_URL` + bieżące komunikaty RSO dla m.st. Warszawy.
- PSE (KSE) — bilans zapotrzebowania, generacji i OZE z oficjalnego API `api.raporty.pse.pl/api/his-wlk-cal` oraz Energetyczny Kompas (`…/pdgsz`, zalecenia godzinowe na dziś i jutro), co 15 min (`GET /api/pse`). `ZORYA_PSE_ENABLED=0` wyłącza.

Do `/api/local-alerts` trafiają tylko wyłączenia trwające lub zaczynające się w horyzoncie (`ZORYA_OPERATOR_HORIZON_H`), z opisem przyciętym do 300 znaków.

**Ostrzeżenia IMGW-PIB.** Co 10 min z publicznego API `danepubliczne.imgw.pl/api/data/warningsmeteo` i `…/warningshydro`: ostrzeżenia meteorologiczne (zjawisko, stopień 1–3, prawdopodobieństwo, okno, powiaty TERYT → województwa) i hydrologiczne (wezbrania 1–3, susza hydrologiczna „do odwołania”, zlewnie → województwa). Kategorie „pogoda” i „hydro” w warstwie lokalnej, link do meteo.imgw.pl / hydro.imgw.pl. **Tylko informacyjnie**: nie zmieniają poziomu województw, nie wchodzą do alertu RCB/RSO ani do powiadomień (również bota SimpleX). Repostów IMGW z RSO parser nie bierze, więc nie ma duplikatów. `ZORYA_IMGW_ENABLED=0` wyłącza.

## Alarmy o awariach dla operatora

Zorya powiadamia właściciela (nie użytkowników), gdy źródło albo sam serwis przestaje działać. Kod: `server/ops.mjs`, panel: `/app/operator`.

1. Wygeneruj klucz (co najmniej 16 znaków), wpisz go do `.env` jako `ZORYA_OPS_KEY=…` i uruchom `docker compose up -d --build`:

   ```bash
   openssl rand -hex 24
   ```

2. Na telefonie otwórz `https://zorya.website/app/operator`, wklej klucz, dotknij „Powiadamiaj mnie o awariach” i wyślij próbny alarm. iPhone: najpierw dodaj Zoryę do ekranu początkowego i wejdź przez Status → Panel operatora.

Zasady: ważne elementy (NEPTUN, RSO/RCB, silnik Ukraina, silnik oceny, odpowiedzi API) alarmują po 15 min o każdej porze. Pozostałe po co najmniej 30 min, zależnie od tego, jak często są odpytywane, i nie w nocy (`ZORYA_OPS_QUIET`, domyślnie `22:00-07:00`, `0` wyłącza ciszę). Jeden alarm na awarię i jeden cichy komunikat po 10 min poprawnej pracy, także po restarcie serwera. Wykrywane są też awarie „ciche”: 0 samolotów nad Polską, 0 zdarzeń z Telegrama w ciągu doby, odpowiedź API ze starą datą.

- `ZORYA_PUBLIC_URL` (w compose: `https://zorya.website`) — sprawdza co 5 min, czy strona odpowiada z internetu i ma świeże dane.
- `ZORYA_HEARTBEAT_URL` — opcjonalny adres usługi typu „dead man's switch”, odpytywany co 5 min, dopóki silnik działa. Bez tego nikt nie powiadomi o wyłączeniu całego serwera.

Bez `ZORYA_OPS_KEY` panel i alarmy są wyłączone. Urządzenia i trwające awarie: `data/ops.json`.

## Kontekst: pogoda kosmiczna i cyberbezpieczeństwo

`server/context.mjs`, `GET /api/context`. Tylko informacyjnie: nie zmienia poziomu województw ani powiadomień.

- NOAA SWPC — `services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json`, co 30 min. `ZORYA_SPACE_ENABLED=0` wyłącza, `ZORYA_KP_URL` — lustro.
- CERT Polska — `cert.pl/rss.xml`, co 60 min, bez not CVE, wpisy z ostatnich 45 dni. `ZORYA_CYBER_ENABLED=0` wyłącza, `ZORYA_CERT_URL` — lustro.

## Cloudflare: pamięć podręczna

Reguła typu „Cache Everything” obejmująca całą domenę przetrzymuje `/api/*`, `sw.js` i strony HTML przez godziny, mimo nagłówków `no-cache` z serwera. Aplikacja dokleja do zapytań o dane na żywo znacznik czasu (`_t`, `src/net.ts`), więc sama się przed tym broni, ale nowe wdrożenie dociera do użytkowników z opóźnieniem. Zalecane: Cache Rules → „Bypass cache” dla `/api/*`, `/sw.js` i `/app*` oraz Browser Cache TTL: „Respect Existing Headers”.

ADS-B: serwer pyta `adsb.lol`, a po HTTP 429 przechodzi na `adsb.fi`; zablokowane źródło odpoczywa 10 minut.

## Bezpieczeństwo

- Zapisy (`POST /api/reports`, `DELETE /api/reports/:id`, push) tylko z tej samej domeny (bez nagłówków CORS), z limitami na IP; publiczne odczyty `GET` mają CORS `*`.
- Zgłoszenia: biała lista rodzajów, położenie tylko w Polsce i zaokrąglane do 500 m **na serwerze**, notatka do 500 znaków, losowy identyfikator (128 bit), pamięć ograniczona (2000 / 24 h).
- Push: tylko endpointy usług Web Push, walidacja kluczy, województw i kodów gmin, TTL 15–30 min (stary alarm nie dochodzi po godzinach), zapis na dysk tylko przy zmianie.
- Nagłówki: CSP (produkcja), `X-Content-Type-Options`, `X-Frame-Options`/`frame-ancestors`, `Referrer-Policy`, `Permissions-Policy`. Błędy jako krótki JSON, bez stosu.
- WebSocket: ramki od klientów ≤ 1 KiB, limit połączeń (`ZORYA_WS_MAX_CLIENTS`), heartbeat co 30 s.
- Źródła zewnętrzne: limit rozmiaru odpowiedzi (8 MB), timeouty, linki tylko `http(s)`.
- Archiwum: dodatkowo `ZORYA_ARCHIVE_TOKEN` (nagłówek `Authorization: Bearer …` lub `?token=`); CSV neutralizuje formuły arkusza.
- Zalecane: w `docker-compose.yml` publikować port tylko w LAN (np. `"192.168.1.10:8787:8787"`), przypiąć wersję obrazu `cloudflared` zamiast `latest`.

## Kryptografia postkwantowa (PQC)

- **Transport (TLS 1.3):** W produkcji przez **Cloudflare Tunnel** brzeg sieci negocjuje hybrydową wymianę kluczy **`X25519MLKEM768`** (NIST FIPS 203 ML-KEM + X25519), chroniąc ruch przed atakiem *harvest now, decrypt later*. Własny reverse proxy (Nginx / Caddy / HAProxy) powinien używać **OpenSSL 3.5+** (lub Go 1.24+) z włączonym `X25519MLKEM768`, a kontener Node — aktualnego obrazu `node:22-bookworm-slim` (Node 22.20+ / OpenSSL 3.5+ dla połączeń wychodzących `fetch`).
- **Aplikacja (HMAC-SHA256 PoW):** Bezstanowy mechanizm anty-spam Proof-of-Work i porównania `timingSafeEqual` w `server/security.mjs` bazują na SHA-256 (~128-bitowe bezpieczeństwo kwantowe przed algorytmem Grovera).
- **Web Push (VAPID / P-256):** Standard W3C Push (`web-push`) nadal wymaga krzywych P-256 (`p256dh`), które nie są postkwantowe — jest to ograniczenie specyfikacji przeglądarek. Zorya minimalizuje ekspozycję dzięki architekturze *zero-account* i *zero-PII* (brak kont, haseł i wrażliwych danych użytkownika w bazie ani w powiadomieniach).

## Warstwa rakiet MAPA.UA

Serwer co 30 s (nigdy częściej, z backoffem przy błędach) pobiera `https://mapa.ua/api/v1/current` i podaje przycięte dane pod `GET /api/ua-threats` (obiekty starsze niż 60 min są odrzucane). Nazwy miejscowości z `/api/v1/geo/cities` (cache 1 dzień), liczba naruszeń przestrzeni PL z `/api/v1/countries?hours=12` (co 5 min). Na mapie: warstwa „Rakiety (UA)” (domyślnie włączona) oraz opcjonalnie KAB i drony. Wyłączenie: `MAPAUA_ENABLED=0` w `.env`, potem `docker compose up -d`. Uwaga: robots.txt MAPA.UA ma `Disallow: /api/`; jeśli MAPA.UA zgłosi sprzeciw, wyłączyć flagą.
