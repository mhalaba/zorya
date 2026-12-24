/** "O projekcie" / "About" page copy. Plain data; Site.tsx renders it. **bold** is supported inline. */

export type AboutBlock =
  | { t: "lead"; text: string }
  | { t: "h2"; text: string }
  | { t: "p"; text: string }
  | { t: "ul"; items: string[] }
  | { t: "warn"; text: string };

export interface AboutCopy {
  title: string;
  switchLabel: string;
  switchHref: string;
  blocks: AboutBlock[];
}

export const ABOUT_PL: AboutCopy = {
  title: "O projekcie Zorya",
  switchLabel: "English",
  switchHref: "/en/about",
  blocks: [
    {
      t: "lead",
      text: "**Zorya** („czuwanie świtu”) to bezpłatna, niekomercyjna mapa sytuacyjna zagrożeń z powietrza dla Polski, pokazująca też kontekst z Ukrainy. Zbiera w jednym miejscu publicznie dostępne informacje: obserwacje dronów i pocisków nad Ukrainą, alarmy w obwodach ukraińskich, ruch lotniczy nad Polską oraz polskie komunikaty o zagrożeniach. Na tej podstawie co minutę ocenia, czy coś może dotyczyć Twojego województwa.",
    },
    { t: "h2", text: "Problem" },
    {
      t: "p",
      text: "Kiedy nad wschodnią Polską pojawiają się drony albo pociski, informacje są rozproszone: ukraińskie kanały OSINT, komunikaty RSO i Alert RCB, media, serwisy śledzące samoloty. Trudno szybko ocenić, czy zdarzenie dotyczy mojego regionu, a pojedyncze, niepotwierdzone doniesienia łatwo wywołują niepokój. Zorya ma zebrać te sygnały, uporządkować je i jasno pokazać, skąd pochodzi każda informacja i jak bardzo jest pewna.",
    },
    { t: "h2", text: "Jak to działa" },
    { t: "p", text: "**1. Zbieranie danych.** Co 60 sekund serwer pobiera dane wyłącznie z otwartych, publicznych źródeł:" },
    {
      t: "ul",
      items: [
        "**NEPTUN** (neptun.in.ua): śledzenie zagrożeń powietrznych nad Ukrainą (drony typu Shahed, pociski, lotnictwo) oparte na OSINT. To nie są dane radarowe.",
        "**Alarmy powietrzne w obwodach Ukrainy**, pobierane przez NEPTUN.",
        "**ADS-B** (adsb.lol, zapasowo adsb.fi): samoloty nad Polską, które same nadają swoją pozycję, w tym statki powietrzne oznaczone w tym serwisie jako wojskowe w rejonie wschodniej flanki.",
        "**RSO / Alert RCB** (komunikaty.tvp.pl): oficjalne komunikaty dotyczące zagrożeń z powietrza.",
        "**Media**: kanały RSS RMF24 i PAP, filtrowane pod kątem treści o zagrożeniach powietrznych. Ćwiczenia, smog i informacje drogowe są odrzucane.",
        "**Własny silnik Zorya (Ukraina)**: czyta publiczne kanały Telegram z rejestru źródeł opublikowanego przez NEPTUN (neptun.in.ua): Siły Powietrzne ZSU @kpszsu, kanały rozpoznania, regionalnych obserwatorów i agregatory. Rozpoznaje typ celu, miejscowość i kierunek regułami (bez AI) i szacuje trasy dronów, rakiet i bomb KAB. **MAPA.UA** (mapa.ua) tylko uzupełnia obiekty, których silnik nie wychwycił; każdy obiekt ma oznaczone źródło. Osobna warstwa, nie wpływa na ocenę województw.",
        "**GeoNames** (geonames.org, licencja CC BY 4.0): nazwy i współrzędne miejscowości Ukrainy używane przez własny silnik do lokalizacji komunikatów.",
        "**NOTAM** (FAA NOTAM Search, FIR EPWW, co 30 minut): komunikaty dla polskiej przestrzeni powietrznej — strefy zakazane, ograniczone i niebezpieczne, ćwiczenia, strzelania, loty dronów. Obszar jest rysowany z treści NOTAM, a gdy jej brak — jako przybliżony okrąg. Warstwa informacyjna: nie wpływa na ocenę województw i nie służy do planowania lotów.",
        "**Komunikaty lokalne RSO** (komunikaty.tvp.pl): awarie i planowane wyłączenia wody, prądu i gazu oraz zapowiedziane ćwiczenia i testy syren, przypisane do województw. Wybierane automatycznie po treści, z oknem czasowym odczytanym z komunikatu. Nie wpływają na ocenę województw.",
        "**NOAA SWPC** (swpc.noaa.gov, domena publiczna): indeks geomagnetyczny Kp teraz i w ciągu 24 godzin. Pomaga odróżnić skutki burzy na Słońcu od celowego zakłócania GPS. Nie wpływa na ocenę województw.",
        "**CERT Polska** (cert.pl): najnowsze ostrzeżenia i publikacje o cyberbezpieczeństwie, bez technicznych not o podatnościach. Nie wpływa na ocenę województw.",
        "**PSE** (raporty.pse.pl): bilans mocy krajowego systemu i Energetyczny Kompas, czyli godzinowe zalecenia, kiedy oszczędzać prąd. Nie wpływa na ocenę województw.",
      ],
    },
    { t: "p", text: "Każde źródło ma własny wskaźnik stanu. Dane starsze niż 15 minut nie są brane pod uwagę." },
    {
      t: "p",
      text: "**2. Ocena.** Dla każdego z 16 województw Zorya liczy punkty w oknie 60 minut. Liczą się: typ obiektu, odległość od polskiej granicy, kierunek lotu względem Polski, wiek i jakość lokalizacji, pewność i liczba potwierdzeń podawane przez źródło, alarmy w przygranicznych obwodach Ukrainy oraz doniesienia medialne. Obiekty oddalone o ponad 250 km od granicy są tylko pokazywane i nie wpływają na ocenę. Oficjalny komunikat o zagrożeniu z powietrza dla danego województwa od razu daje najwyższy poziom. Mapa pokazuje trzy stany: spokój, **uwaga** i **priorytet**. Dokładniej Zorya ocenia też każdy z 380 powiatów: drony i pociski oraz alarmy w obwodach Ukrainy liczone są od środka powiatu, a komunikaty RSO/RCB i media — dla całego województwa, bo tylko tyle mówią. Powiat może być najwyżej o stopień wyżej niż jego województwo. Gmina ma poziom swojego powiatu: dokładniejszych danych o zagrożeniach z powietrza nie ma. Po kliknięciu gminy albo wyszukaniu adresu widać odległość i kierunek najbliższych obiektów oraz komunikaty i strefy dotyczące tej gminy.",
    },
    {
      t: "p",
      text: "**3. Mapa na żywo.** Pokazuje województwa w kolorach poziomu, obwody Ukrainy z aktywnym alarmem, obiekty z NEPTUN z kołem niepewności położenia i śladem oraz samoloty z ADS-B. Mapę można oddalić i zobaczyć cały region: Polskę, Ukrainę i kraje bałtyckie. Podkład mapy: OpenFreeMap / OpenStreetMap.",
    },
    {
      t: "p",
      text: "**4. Archiwum.** Każdy ślad drona lub Shaheda z NEPTUN jest zapisywany w lokalnym archiwum przez 180 dni, a potem automatycznie usuwany. Archiwum nie jest publiczne: w całości można je odczytać tylko z sieci lokalnej serwera, a na mapie widać jedynie trasę obiektu, który jest właśnie śledzony. Służy do analizy wzorców, np. kiedy i gdzie zagrożenia najczęściej zbliżają się do granicy.",
    },
    { t: "h2", text: "Dla kogo" },
    {
      t: "ul",
      items: [
        "Mieszkańcy Polski, zwłaszcza województw wschodnich, którzy chcą szybko sprawdzić, czy coś dzieje się w ich regionie.",
        "Osoby, które mają bliskich w Ukrainie i śledzą sytuację po drugiej stronie granicy.",
        "Dziennikarze, samorządowcy, służby kryzysowe i badacze, którzy potrzebują uporządkowanego obrazu z otwartych źródeł.",
      ],
    },
    { t: "h2", text: "Zasady" },
    {
      t: "ul",
      items: [
        "**Niekomercyjnie.** Bez reklam i bez sprzedaży danych. Projekt Fundacji Terra Incognita (wpis do KRS w toku).",
        "**Tylko otwarte źródła.** Zorya pokazuje wyłącznie informacje, które już są publicznie dostępne, i zawsze podaje ich pochodzenie.",
        "**Prywatność.** Bez kont, ciasteczek i reklam, bez zewnętrznych skryptów. Czcionki są hostowane lokalnie.",
        "**Bezpieczeństwo informacji (OPSEC).** Zorya nie ma własnych czujników i nie publikuje pozycji polskich ani sojuszniczych sił, lokalizacji infrastruktury krytycznej ani danych operacyjnych. Nie dodaje niczego, czego nie ma już w otwartych źródłach.",
        "**Infrastruktura.** Serwer działa w Polsce. Ruch do strony przechodzi przez Cloudflare.",
      ],
    },
    { t: "h2", text: "Ograniczenia: przeczytaj, zanim zaufasz" },
    {
      t: "warn",
      text: "**Zorya nie jest oficjalnym systemem ostrzegania.** Nie zastępuje syren, Alertu RCB, RSO ani komunikatów służb. W razie zagrożenia stosuj się do poleceń władz, a w nagłej sytuacji dzwoń pod 112.",
    },
    {
      t: "ul",
      items: [
        "Dane NEPTUN pochodzą z OSINT, nie z radaru. Pozycje są przybliżone (stąd koła niepewności), mogą być opóźnione, niepełne albo błędne.",
        "Zorya nie ma dostępu do polskich ani natowskich danych radarowych.",
        "Poziomy uwaga/priorytet wynikają z prostej, jawnej heurystyki, a nie z oceny wojskowej.",
        "Źródło może przestać działać. Wtedy jego wskaźnik gaśnie, a ocena opiera się na pozostałych.",
      ],
    },
    { t: "h2", text: "O projekcie i kontakt" },
    { t: "p", text: "**Projekt Fundacji Terra Incognita**." },
    { t: "p", text: "Kontakt: **m@zorya.website**" },
  ],
};

export const ABOUT_EN: AboutCopy = {
  title: "About Zorya",
  switchLabel: "Polski",
  switchHref: "/o-projekcie",
  blocks: [
    {
      t: "lead",
      text: "**Zorya** (\"watch before dawn\") is a free, non-commercial situational-awareness map of air threats for Poland, with context from Ukraine. It brings publicly available information into one place: sightings of drones and missiles over Ukraine, air-raid alerts in Ukrainian oblasts, air traffic over Poland, and Polish official threat notices. Every minute it uses them to assess whether anything may concern your voivodeship (Polish province).",
    },
    { t: "h2", text: "The problem" },
    {
      t: "p",
      text: "When drones or missiles approach eastern Poland, the information is scattered across Ukrainian OSINT channels, Polish RSO notices and RCB Alerts, the media and flight trackers. It is hard to tell quickly whether an event concerns your region, and single unconfirmed reports easily cause alarm. Zorya collects these signals, puts them in order, and shows clearly where each piece of information comes from and how certain it is.",
    },
    { t: "h2", text: "How it works" },
    { t: "p", text: "**1. Collection.** Every 60 seconds the server pulls data from open, public sources only:" },
    {
      t: "ul",
      items: [
        "**NEPTUN** (neptun.in.ua): OSINT-based tracking of aerial threats over Ukraine (Shahed-type drones, missiles, aircraft). This is not radar data.",
        "**Air-raid alerts in Ukrainian oblasts**, fetched via NEPTUN.",
        "**ADS-B** (adsb.lol, with adsb.fi as fallback): aircraft over Poland that broadcast their own position, including aircraft that service flags as military near the eastern flank.",
        "**RSO / RCB Alert** (komunikaty.tvp.pl): Polish official notices about air threats.",
        "**Media**: RMF24 and PAP RSS feeds, filtered for air-threat content. Drills, smog and traffic news are discarded.",
        "**Zorya's own engine (Ukraine)**: reads the public Telegram channels listed in the source registry published by NEPTUN (neptun.in.ua): the Ukrainian Air Force @kpszsu, reconnaissance channels, regional observers and aggregators. It extracts target type, place and direction with rules (no AI) and estimates tracks of drones, missiles and KAB glide bombs. **MAPA.UA** (mapa.ua) only fills in objects the engine missed; every object is labelled with its source. Separate layer; it does not affect the voivodeship score.",
        "**GeoNames** (geonames.org, CC BY 4.0 licence): names and coordinates of Ukrainian settlements used by the own engine to locate reports.",
        "**NOTAMs** (FAA NOTAM Search, FIR EPWW, every 30 minutes): notices for Polish airspace — prohibited, restricted and danger areas, exercises, firing, drone flights. The area is drawn from the NOTAM text, or as an approximate circle when the text gives none. Informational layer: it does not affect the voivodeship score and is not for flight planning.",
        "**Local RSO notices** (komunikaty.tvp.pl): water, power and gas failures and planned outages, plus announced exercises and siren tests, assigned to voivodeships. Selected automatically by content, with the time window read from the notice. They do not affect the voivodeship score.",
        "**NOAA SWPC** (swpc.noaa.gov, public domain): the Kp geomagnetic index now and over the next 24 hours. It helps to tell the effects of a solar storm from deliberate GPS jamming. It does not affect the voivodeship score.",
        "**CERT Polska** (cert.pl): the latest cybersecurity warnings and publications, without technical vulnerability notices. It does not affect the voivodeship score.",
        "**PSE** (raporty.pse.pl): the national power balance and the Energy Compass, hourly advice on when to save electricity. It does not affect the voivodeship score.",
      ],
    },
    { t: "p", text: "Each source has its own health indicator. Data older than 15 minutes is ignored." },
    {
      t: "p",
      text: "**2. Assessment.** For each of Poland's 16 voivodeships, Zorya scores a rolling 60-minute window. The score takes into account object type, distance from the Polish border, heading relative to Poland, the age and quality of the location, the confidence and confirmation count reported by the source, alerts in Ukrainian oblasts near the border, and media reports. An official air-threat notice for a voivodeship sets the highest level immediately. Objects more than 250 km from the border are displayed but not scored. The map shows three states: calm, **watch** and **priority**. Zorya also rates each of the 380 powiaty (counties): drones, missiles and Ukrainian oblast alerts are measured from the county's centre, while RSO/RCB notices and media count for the whole voivodeship, because that is all they say. A county can be at most one step above its voivodeship. A gmina takes its county's level: no source on air threats is more precise. Clicking a gmina or searching an address shows the distance and direction of the nearest objects and the notices and airspace zones for that gmina.",
    },
    {
      t: "p",
      text: "**3. Live map.** It shows voivodeships coloured by level, Ukrainian oblasts with active alerts, NEPTUN objects with a location-uncertainty circle and track, and ADS-B aircraft. You can zoom out to see the whole region: Poland, Ukraine and the Baltic states. Basemap: OpenFreeMap / OpenStreetMap.",
    },
    {
      t: "p",
      text: "**4. Archive.** Every NEPTUN drone or Shahed track is kept in a local archive for 180 days and then deleted automatically. The archive is not public: in full it can be read only from the server's local network; the map shows only the route of an object that is being tracked right now. It is used to analyse patterns, such as when and where threats most often approach the border.",
    },
    { t: "h2", text: "Who it is for" },
    {
      t: "ul",
      items: [
        "People in Poland, especially the eastern voivodeships, who want to check quickly whether something is happening in their region.",
        "People with family in Ukraine who follow the situation across the border.",
        "Journalists, local officials, emergency-management staff and researchers who need an orderly picture from open sources.",
      ],
    },
    { t: "h2", text: "Principles" },
    {
      t: "ul",
      items: [
        "**Non-commercial.** No ads, no selling of data. A project of the Terra Incognita Foundation (registration in the Polish National Court Register, KRS, is in progress).",
        "**Open sources only.** Zorya shows only information that is already public, and always says where it came from.",
        "**Privacy.** No accounts, cookies or ads, and no third-party scripts. Fonts are self-hosted.",
        "**OPSEC.** Zorya has no sensors of its own. It does not publish positions of Polish or allied forces, locations of critical infrastructure, or any operational data. It adds nothing that is not already in open sources.",
        "**Infrastructure.** The server runs in Poland. Traffic to the site passes through Cloudflare.",
      ],
    },
    { t: "h2", text: "Limitations: read before you rely on it" },
    {
      t: "warn",
      text: "**Zorya is not an official warning system.** It does not replace sirens, RCB Alerts, RSO or official announcements. In a threat, follow the authorities' instructions, and in an emergency call 112.",
    },
    {
      t: "ul",
      items: [
        "NEPTUN data comes from OSINT, not radar. Positions are approximate (hence the uncertainty circles) and may be delayed, incomplete or wrong.",
        "Zorya has no access to Polish or NATO radar data.",
        "The watch and priority levels come from a simple, published heuristic, not a military assessment.",
        "A source may go down. Its indicator then goes dark and the assessment relies on the others.",
      ],
    },
    { t: "h2", text: "About the project and contact" },
    { t: "p", text: "**A Fundacja Terra Incognita project**." },
    { t: "p", text: "Contact: **m@zorya.website**" },
  ],
};
