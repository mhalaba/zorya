/**
 * Generates `server/cameras-catalog.json` combining:
 * 1. 14 Eastern & Northern frontier municipal cameras
 * 2. All active outdoor WebCamera.pl streams across Poland (especially Śląsk & Małopolska)
 * 3. TOPR Tatry high-mountain weather stations
 * 4. SkylineWebcams 24/7 HD cameras in Śląsk & Małopolska
 * 5. Curated SpotCameras.com & ZDW Kraków PIDK / ITS civilian cameras in Śląsk & Małopolska
 *
 * Every entry is validated against `gminaAt(lat, lon)` so `voivodeship` and `powiat`
 * match exact TERYT boundaries in `server/admin.mjs`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gminaAt } from "../server/admin.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, "../server/cameras-catalog.json");

const FRONTIER_CAMERAS = [
  {
    id: "cam-przemysl",
    name: "Przemyśl — Rynek",
    lat: 49.782,
    lon: 22.769,
    azimuth_deg: 95,
    view_label: "widok na wschód (panorama miasta)",
    operator: "UM Przemyśl",
    url: "https://przemysl.pl/kamery/",
    kind: "city",
  },
  {
    id: "cam-hrebenne",
    name: "Hrebenne / Lubycza Królewska (DK17)",
    lat: 50.28,
    lon: 23.58,
    azimuth_deg: 120,
    view_label: "trasa DK17 w stronę granicy",
    operator: "granica.gov.pl / GDDKiA",
    url: "https://granica.gov.pl/",
    kind: "road",
  },
  {
    id: "cam-zamosc",
    name: "Zamość — Rynek Wielki",
    lat: 50.717,
    lon: 23.252,
    azimuth_deg: 90,
    view_label: "panorama centrum",
    operator: "UM Zamość",
    url: "https://www.zamosc.pl/",
    kind: "city",
  },
  {
    id: "cam-chelm",
    name: "Chełm — pas wschodni (DK12)",
    lat: 51.143,
    lon: 23.471,
    azimuth_deg: 85,
    view_label: "horyzont wschodni (kierunek Dorohusk)",
    operator: "UM Chełm",
    url: "https://www.chelm.pl/",
    kind: "city",
  },
  {
    id: "cam-wlodawa",
    name: "Włodawa — Bug / Okuninka",
    lat: 51.55,
    lon: 23.552,
    azimuth_deg: 75,
    view_label: "dolina Bugu i niebo wschodnie",
    operator: "Powiat Włodawski",
    url: "https://www.powiatwlodawski.pl/",
    kind: "weather",
  },
  {
    id: "cam-terespol",
    name: "Terespol / Biała Podlaska (DK2)",
    lat: 52.076,
    lon: 23.616,
    azimuth_deg: 80,
    view_label: "wylot DK2 w stronę granicy",
    operator: "granica.gov.pl / GDDKiA",
    url: "https://granica.gov.pl/",
    kind: "road",
  },
  {
    id: "cam-hajnowka",
    name: "Hajnówka — Puszcza Białowieska",
    lat: 52.743,
    lon: 23.581,
    azimuth_deg: 95,
    view_label: "kamera pogodowa / panorama",
    operator: "UM Hajnówka",
    url: "https://www.hajnowka.pl/",
    kind: "weather",
  },
  {
    id: "cam-bialystok",
    name: "Białystok — Rynek Kościuszki",
    lat: 53.132,
    lon: 23.164,
    azimuth_deg: 70,
    view_label: "kamera miejska (centrum)",
    operator: "UM Białystok",
    url: "https://www.bialystok.pl/",
    kind: "city",
  },
  {
    id: "cam-suwalki",
    name: "Suwałki — Pl. Marii Konopnickiej",
    lat: 54.099,
    lon: 22.93,
    azimuth_deg: 45,
    view_label: "kamera miejska (Przesmyk Suwalski)",
    operator: "UM Suwałki",
    url: "https://um.suwalki.pl/",
    kind: "city",
  },
  {
    id: "cam-goldap",
    name: "Gołdap — kamera uzdrowiskowa",
    lat: 54.306,
    lon: 22.303,
    azimuth_deg: 15,
    view_label: "widok północny (pogoda)",
    operator: "UM Gołdap",
    url: "https://www.goldap.pl/",
    kind: "weather",
  },
  {
    id: "cam-bartoszyce",
    name: "Bartoszyce — Plac Boh. Westerplatte",
    lat: 54.253,
    lon: 20.808,
    azimuth_deg: 10,
    view_label: "kamera miejska (DK51)",
    operator: "UM Bartoszyce",
    url: "https://bartoszyce.pl/",
    kind: "city",
  },
  {
    id: "cam-braniewo",
    name: "Braniewo / Gronowo (S22)",
    lat: 54.38,
    lon: 19.824,
    azimuth_deg: 35,
    view_label: "północna granica / Zalew Wiślany",
    operator: "UM Braniewo",
    url: "https://braniewo.pl/",
    kind: "city",
  },
  {
    id: "cam-rzeszow",
    name: "Rzeszów — Rynek",
    lat: 50.041,
    lon: 21.999,
    azimuth_deg: 110,
    view_label: "kamera miejska (centrum)",
    operator: "UM Rzeszów",
    url: "https://erzeszow.pl/",
    kind: "city",
  },
  {
    id: "cam-lublin",
    name: "Lublin — Plac Litewski",
    lat: 51.246,
    lon: 22.568,
    azimuth_deg: 100,
    view_label: "kamera miejska (centrum)",
    operator: "UM Lublin",
    url: "https://lublin.eu/",
    kind: "city",
  },
];

const TOPR_CAMERAS = [
  {
    id: "cam-mp-topr-kasprowy",
    name: "Tatry — Kasprowy Wierch (1987 m, TOPR)",
    lat: 49.232,
    lon: 19.982,
    azimuth_deg: 180,
    view_label: "wysokogórska stacja pogodowa TOPR",
    operator: "TOPR (pogoda.topr.pl)",
    url: "https://pogoda.topr.pl/",
    kind: "weather",
  },
  {
    id: "cam-mp-topr-morskieoko",
    name: "Tatry — Morskie Oko (TOPR)",
    lat: 49.201,
    lon: 20.071,
    azimuth_deg: 180,
    view_label: "wysokogórska stacja pogodowa TOPR",
    operator: "TOPR (pogoda.topr.pl)",
    url: "https://pogoda.topr.pl/",
    kind: "weather",
  },
  {
    id: "cam-mp-topr-piecstawow",
    name: "Tatry — Dolina Pięciu Stawów (TOPR)",
    lat: 49.213,
    lon: 20.049,
    azimuth_deg: 160,
    view_label: "wysokogórska stacja pogodowa TOPR",
    operator: "TOPR (pogoda.topr.pl)",
    url: "https://pogoda.topr.pl/",
    kind: "weather",
  },
  {
    id: "cam-mp-topr-gasienicowa",
    name: "Tatry — Hala Gąsienicowa (TOPR)",
    lat: 49.244,
    lon: 20.006,
    azimuth_deg: 180,
    view_label: "wysokogórska stacja pogodowa TOPR",
    operator: "TOPR (pogoda.topr.pl)",
    url: "https://pogoda.topr.pl/",
    kind: "weather",
  },
  {
    id: "cam-mp-topr-chocholowska",
    name: "Tatry — Dolina Chochołowska (TOPR)",
    lat: 49.237,
    lon: 19.791,
    azimuth_deg: 180,
    view_label: "wysokogórska stacja pogodowa TOPR",
    operator: "TOPR (pogoda.topr.pl)",
    url: "https://pogoda.topr.pl/",
    kind: "weather",
  },
  {
    id: "cam-mp-topr-kiry",
    name: "Tatry — Kościelisko / Kiry (TOPR)",
    lat: 49.277,
    lon: 19.869,
    azimuth_deg: 180,
    view_label: "stacja pogodowa TOPR (Dolina Kościeliska)",
    operator: "TOPR (pogoda.topr.pl)",
    url: "https://pogoda.topr.pl/",
    kind: "weather",
  },
];

const SKYLINE_CAMERAS = [
  {
    id: "cam-sky-pszczyna-rynek",
    name: "Pszczyna — Rynek",
    lat: 49.9784,
    lon: 18.9422,
    azimuth_deg: 90,
    view_label: "kamera 24/7 — Rynek w Pszczynie",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/silesian-voivodeship/pszczyna/main-square.html",
    kind: "city",
  },
  {
    id: "cam-sky-ruda-slaska",
    name: "Ruda Śląska — Centrum",
    lat: 50.2584,
    lon: 18.8563,
    azimuth_deg: 90,
    view_label: "kamera 24/7 — Ruda Śląska",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/silesian-voivodeship/ruda-l-ska/ruda-slaska.html",
    kind: "city",
  },
  {
    id: "cam-sky-nowy-sacz",
    name: "Nowy Sącz — Centrum",
    lat: 49.6249,
    lon: 20.6919,
    azimuth_deg: 90,
    view_label: "kamera 24/7 — Nowy Sącz",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/lesser-poland-voivodeship/nowy-sacz/streets.html",
    kind: "city",
  },
  {
    id: "cam-sky-niedzica-zamek",
    name: "Niedzica — Zamek i Jezioro Czorsztyńskie",
    lat: 49.4222,
    lon: 20.3198,
    azimuth_deg: 180,
    view_label: "kamera 24/7 — Zamek w Niedzicy",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/lesser-poland-voivodeship/nowy-targ-county/niedzica.html",
    kind: "weather",
  },
  {
    id: "cam-sky-niedzica-camping",
    name: "Niedzica — Jezioro Czorsztyńskie (Brzeg)",
    lat: 49.4195,
    lon: 20.3245,
    azimuth_deg: 150,
    view_label: "panorama Jeziora Czorsztyńskiego",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/lesser-poland-voivodeship/nowy-targ-county/niedzica-camping.html",
    kind: "weather",
  },
  {
    id: "cam-sky-wierzchoslawice",
    name: "Wierzchosławice — Rondo (pow. tarnowski)",
    lat: 50.0114,
    lon: 20.8768,
    azimuth_deg: 90,
    view_label: "kamera 24/7 — Wierzchosławice",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/lesser-poland-voivodeship/wierzchoslawice/wierzchoslawice-rondo.html",
    kind: "road",
  },
  {
    id: "cam-sky-krakow-grodzka",
    name: "Kraków — ul. Grodzka",
    lat: 50.0566,
    lon: 19.9384,
    azimuth_deg: 180,
    view_label: "kamera 24/7 — Stare Miasto",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/lesser-poland-voivodeship/krakow/grodzka-kosciol-sw-apostolow-piotra-i-pawla.html",
    kind: "city",
  },
  {
    id: "cam-sky-krakow-wawel",
    name: "Kraków — Wawel i Wisła (HD)",
    lat: 50.0539,
    lon: 19.9332,
    azimuth_deg: 140,
    view_label: "kamera 24/7 — Wawel i Wisła",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/lesser-poland-voivodeship/krakow/krakow.html",
    kind: "city",
  },
  {
    id: "cam-sky-zakopane-giewont",
    name: "Zakopane — Panorama Giewontu",
    lat: 49.295,
    lon: 19.949,
    azimuth_deg: 180,
    view_label: "kamera 24/7 — Tatry i Giewont",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/lesser-poland-voivodeship/zakopane/giewont.html",
    kind: "weather",
  },
  {
    id: "cam-sky-poronin-skisuche",
    name: "Poronin — SkiSuche (Tatry)",
    lat: 49.3356,
    lon: 19.9812,
    azimuth_deg: 180,
    view_label: "kamera 24/7 — SkiSuche",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/lesser-poland-voivodeship/poronin/skisuche-stacja-narciarska.html",
    kind: "weather",
  },
  {
    id: "cam-sky-jurgow",
    name: "Jurgów — Panorama Tatr",
    lat: 49.3178,
    lon: 20.1565,
    azimuth_deg: 180,
    view_label: "kamera 24/7 — Jurgów",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/lesser-poland-voivodeship/jurgow/ski-area.html",
    kind: "weather",
  },
  {
    id: "cam-sky-gdansk-motlawa",
    name: "Gdańsk — Stare Miasto i Motława",
    lat: 54.3485,
    lon: 18.6592,
    azimuth_deg: 90,
    view_label: "kamera 24/7 — Stare Miasto i Motława",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/pomerania/gdansk/gdansk.html",
    kind: "city",
  },
  {
    id: "cam-sky-sopot-plaza",
    name: "Sopot — Plaża i Zatoka Gdańska",
    lat: 54.4461,
    lon: 18.5714,
    azimuth_deg: 60,
    view_label: "kamera 24/7 — Plaża w Sopocie",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/pomerania/sopot/sopot-beach.html",
    kind: "weather",
  },
  {
    id: "cam-sky-lodz-piotrowska",
    name: "Łódź — ul. Piotrowska",
    lat: 51.7669,
    lon: 19.4562,
    azimuth_deg: 90,
    view_label: "kamera 24/7 — ul. Piotrowska",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/lodz-voivodeship/lodz/lodz.html",
    kind: "city",
  },
  {
    id: "cam-sky-elblag-starowka",
    name: "Elbląg — Stare Miasto",
    lat: 54.1583,
    lon: 19.3961,
    azimuth_deg: 90,
    view_label: "kamera 24/7 — Stare Miasto w Elblągu",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/warmian-masurian-voivodeship/elblag/stare-miasto.html",
    kind: "city",
  },
  {
    id: "cam-sky-sandomierz-rynek",
    name: "Sandomierz — Rynek Starego Miasta",
    lat: 50.6791,
    lon: 21.7495,
    azimuth_deg: 90,
    view_label: "kamera 24/7 — Rynek w Sandomierzu",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/swietokrzyskie-voivodeship/sandomierz/rynek-starego-miasta.html",
    kind: "city",
  },
  {
    id: "cam-sky-jelenia-gora-ratusz",
    name: "Jelenia Góra — Plac Ratuszowy",
    lat: 50.9035,
    lon: 15.7344,
    azimuth_deg: 90,
    view_label: "kamera 24/7 — Plac Ratuszowy",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/lower-silesian-voivodeship/jelenia-gora/plac-ratuszowy.html",
    kind: "city",
  },
  {
    id: "cam-sky-spalona",
    name: "Spalona — Góry Bystrzyckie",
    lat: 50.2647,
    lon: 16.5356,
    azimuth_deg: 180,
    view_label: "kamera 24/7 — Góry Bystrzyckie",
    operator: "SkylineWebcams",
    url: "https://www.skylinewebcams.com/pl/webcam/poland/lower-silesian-voivodeship/spalona/ski-resort-spalona.html",
    kind: "weather",
  },
];

const CURATED_EXTRA_CAMERAS = [
  // ---- Śląsk (SpotCameras / municipal / ITS) ----
  {
    id: "cam-sl-cieszyn-rynek",
    name: "Cieszyn — Rynek (PL/CZ)",
    lat: 49.749,
    lon: 18.633,
    azimuth_deg: 270,
    view_label: "kamera miejska — Rynek w Cieszynie",
    operator: "OgladajCieszyn.pl",
    url: "https://ogladajcieszyn.pl/",
    kind: "city",
  },
  {
    id: "cam-sl-cieszyn-gorny-rynek",
    name: "Cieszyn — Górny Rynek",
    lat: 49.7484,
    lon: 18.6352,
    azimuth_deg: 90,
    view_label: "widok na Górny Rynek w Cieszynie",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Cieszyn/23287-Cieszyn-Wojew%C3%B3dztwo-%C5%9Bl%C4%85skie-Polska-Widok-na-G%C3%B3rny-Rynek",
    kind: "city",
  },
  {
    id: "cam-sl-cieszyn-teatralny",
    name: "Cieszyn — Plac Teatralny",
    lat: 49.7475,
    lon: 18.6348,
    azimuth_deg: 120,
    view_label: "Plac Teatralny i centrum Cieszyna",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Cieszyn/23288-Cieszyn-Wojew%C3%B3dztwo-%C5%9Bl%C4%85skie-Polska-Widok-na-Teatr-im.-Adama-Mickiewicza-przy-Placu-Teatralnym",
    kind: "city",
  },
  {
    id: "cam-sl-chorzow-panorama",
    name: "Chorzów — Panorama miasta",
    lat: 50.297,
    lon: 18.954,
    azimuth_deg: 90,
    view_label: "panorama centrum Chorzowa",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Chorz%C3%B3w/9305-Panorama-miasta-Chorz%C3%B3w",
    kind: "city",
  },
  {
    id: "cam-sl-chorzow-drogowe",
    name: "Chorzów — Kamery drogowe",
    lat: 50.293,
    lon: 18.95,
    azimuth_deg: 180,
    view_label: "ruch drogowy w Chorzowie",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Chorz%C3%B3w/9304-Kamery-drogowe-Chorz%C3%B3w",
    kind: "road",
  },
  {
    id: "cam-sl-jastrzebie-pilsudskiego",
    name: "Jastrzębie-Zdrój — Al. Piłsudskiego",
    lat: 49.95,
    lon: 18.576,
    azimuth_deg: 200,
    view_label: "kamera miejska (centrum Jastrzębia-Zdroju)",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Jastrz%C4%99bie-Zdr%C3%B3j/9300-Aleja-Pi%C5%82sudskiego-Jastrz%C4%99bie-Zdr%C3%B3j",
    kind: "city",
  },
  {
    id: "cam-sl-jaworzno-rynek",
    name: "Jaworzno — Rynek",
    lat: 50.205,
    lon: 19.275,
    azimuth_deg: 90,
    view_label: "kamera miejska — Rynek w Jaworznie",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Jaworzno/8841-Rynek-Jaworzno",
    kind: "city",
  },
  {
    id: "cam-sl-lubliniec-rynek",
    name: "Lubliniec — Rynek",
    lat: 50.669,
    lon: 18.685,
    azimuth_deg: 90,
    view_label: "kamera miejska — Rynek w Lublińcu",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Lubliniec/9801-Rynek-Lubliniec",
    kind: "city",
  },
  {
    id: "cam-sl-lubliniec-panorama",
    name: "Lubliniec — Panorama",
    lat: 50.671,
    lon: 18.688,
    azimuth_deg: 315,
    view_label: "panorama Lublińca",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Lubliniec/18996-Lubliniec-Wojew%C3%B3dztwo-%C5%9Bl%C4%85skie-Polska-Panorama",
    kind: "weather",
  },
  {
    id: "cam-sl-mikolow-rynek",
    name: "Mikołów — Rynek",
    lat: 50.172,
    lon: 18.904,
    azimuth_deg: 180,
    view_label: "kamera miejska — Rynek w Mikołowie",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Miko%C5%82%C3%B3w/10225-Rynek-Miko%C5%82%C3%B3w",
    kind: "city",
  },
  {
    id: "cam-sl-myslowice-most",
    name: "Mysłowice — Most Niepodległości",
    lat: 50.242,
    lon: 19.142,
    azimuth_deg: 90,
    view_label: "kamera drogowo-miejska w Mysłowicach",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Mys%C5%82owice/8921-Most-Niepodleg%C5%82o%C5%9Bci-Mys%C5%82owice",
    kind: "road",
  },
  {
    id: "cam-sl-myslowice-slupna",
    name: "Mysłowice — Park Słupna",
    lat: 50.238,
    lon: 19.151,
    azimuth_deg: 120,
    view_label: "panorama okolic Parku Słupna",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Mys%C5%82owice/8922-Park-S%C5%82upna-Mys%C5%82owice",
    kind: "weather",
  },
  {
    id: "cam-sl-myslowice-ak",
    name: "Mysłowice — ul. Mikołowska / AK",
    lat: 50.236,
    lon: 19.138,
    azimuth_deg: 210,
    view_label: "skrzyżowanie ul. Mikołowskiej i Armii Krajowej",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Mys%C5%82owice/14137-Mys%C5%82owice-Widok-na-skrzy%C5%BCowanie-ulic-Miko%C5%82owska-and-Armii-Krajowej",
    kind: "road",
  },
  {
    id: "cam-sl-raciborz-studzienna",
    name: "Racibórz — Studzienna (Panorama)",
    lat: 50.072,
    lon: 18.187,
    azimuth_deg: 225,
    view_label: "panorama Raciborza i Bramy Morawskiej",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Racib%C3%B3rz/14709-Polska-Wojew%C3%B3dztwo-%C5%9Bl%C4%85skie-Racib%C3%B3rz-Studzienna-Panorama",
    kind: "weather",
  },
  {
    id: "cam-sl-raciborz-rondo",
    name: "Racibórz — Rondo AK / Zamkowa",
    lat: 50.092,
    lon: 18.219,
    azimuth_deg: 180,
    view_label: "kamera miejska (skrzyżowanie w centrum)",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Racib%C3%B3rz/14778-Polska-Wojew%C3%B3dztwo-%C5%9Bl%C4%85skie-Racib%C3%B3rz-Widok-na-nowe-rondo-na-skrzy%C5%BCowaniu-ulic-Armii-Krajowej-and-Bosackiej-and-Zamkowej",
    kind: "road",
  },
  {
    id: "cam-sl-rybnik-jezioro",
    name: "Rybnik — Jezioro Rybnickie",
    lat: 50.141,
    lon: 18.508,
    azimuth_deg: 240,
    view_label: "panorama Jeziora Rybnickiego",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Rybnik/8974-Jezioro-Rybnickie-Rybnik",
    kind: "weather",
  },
  {
    id: "cam-sl-rybnik-miasto",
    name: "Rybnik — Kamery miejskie",
    lat: 50.097,
    lon: 18.546,
    azimuth_deg: 90,
    view_label: "podgląd miejski w Rybniku",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Rybnik/8970-Zbi%C3%B3r-kamer-Rybnik",
    kind: "city",
  },
  {
    id: "cam-sl-sosnowiec-pilsudskiego",
    name: "Sosnowiec — ul. Piłsudskiego",
    lat: 50.286,
    lon: 19.104,
    azimuth_deg: 90,
    view_label: "kamera miejska w Sosnowcu",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Sosnowiec/10209-ul.-Pi%C5%82sudskiego-Sosnowiec",
    kind: "city",
  },
  {
    id: "cam-sl-tychy-wilkowyje",
    name: "Tychy — Wilkowyje Panorama",
    lat: 50.137,
    lon: 18.938,
    azimuth_deg: 180,
    view_label: "panorama Tychów (Wilkowyje)",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Tychy/13976-Polska-Tychy-Wilkowyje-Panorama",
    kind: "weather",
  },
  {
    id: "cam-sl-tychy-cyganerii",
    name: "Tychy — ul. Cyganerii",
    lat: 50.123,
    lon: 18.976,
    azimuth_deg: 90,
    view_label: "kamera miejska w Tychach",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Tychy/10334-ul.-Cyganerii-Tychy",
    kind: "city",
  },
  {
    id: "cam-sl-zabrze-miasto",
    name: "Zabrze — Widok na miasto",
    lat: 50.325,
    lon: 18.786,
    azimuth_deg: 270,
    view_label: "panorama Zabrza",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Zabrze/9962-Widok-na-miasto-Zabrze",
    kind: "city",
  },
  {
    id: "cam-sl-zabrze-brysza",
    name: "Zabrze — ul. Brysza",
    lat: 50.305,
    lon: 18.781,
    azimuth_deg: 180,
    view_label: "kamera miejska w Zabrzu",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Zabrze/9961-ul.-Brysza-Zabrze",
    kind: "city",
  },
  {
    id: "cam-sl-zory-rynek",
    name: "Żory — Rynek",
    lat: 50.045,
    lon: 18.694,
    azimuth_deg: 90,
    view_label: "kamera miejska — Rynek w Żorach",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/%C5%BBory/9084-Rynek-%C5%BBory",
    kind: "city",
  },
  {
    id: "cam-sl-bedzin-psary",
    name: "Będzin / Psary — okolice",
    lat: 50.381,
    lon: 19.115,
    azimuth_deg: 90,
    view_label: "kamera regionalna w pow. będzińskim",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/B%C4%99dzin/10014-Psary-Plac-zabaw-B%C4%99dzin",
    kind: "city",
  },
  {
    id: "cam-sl-tarnowskie-gory",
    name: "Tarnowskie Góry / Aglomeracja (ITS)",
    lat: 50.444,
    lon: 18.861,
    azimuth_deg: 0,
    view_label: "korytarz północny GZM (ITS / pogoda)",
    operator: "ITS Katowice / GZM",
    url: "https://its.katowice.eu/",
    kind: "road",
  },
  // ---- Małopolska (SpotCameras + ZDW Kraków PIDK) ----
  {
    id: "cam-mp-bochnia-rynek",
    name: "Bochnia — Rynek",
    lat: 49.969,
    lon: 20.43,
    azimuth_deg: 90,
    view_label: "kamera miejska — Rynek w Bochni",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Bochnia/11097-Bochnia-Rynek-miasta",
    kind: "city",
  },
  {
    id: "cam-mp-brzesko-rynek",
    name: "Brzesko — Pl. Kazimierza Wielkiego",
    lat: 49.969,
    lon: 20.606,
    azimuth_deg: 90,
    view_label: "kamera miejska — centrum Brzeska",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Brzesko/9696-Plac-Kazimierza-Wielkiego-Brzesko",
    kind: "city",
  },
  {
    id: "cam-mp-brzesko-okocim",
    name: "Brzesko — Okocim Panorama",
    lat: 49.946,
    lon: 20.614,
    azimuth_deg: 180,
    view_label: "panorama okolic Brzeska i Pogórza",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Brzesko/9695-Okocim-Panorama-Brzesko",
    kind: "weather",
  },
  {
    id: "cam-mp-chrzanow-centrum",
    name: "Chrzanów — Starostwo Powiatowe",
    lat: 50.136,
    lon: 19.402,
    azimuth_deg: 180,
    view_label: "kamera miejska w Chrzanowie",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Chrzan%C3%B3w-woj.-ma%C5%82opolskie-/9700-Starostwo-Powiatowe-Chrzan%C3%B3w-woj.-ma%C5%82opolskie",
    kind: "city",
  },
  {
    id: "cam-mp-trzebinia-rynek",
    name: "Trzebinia — Rynek",
    lat: 50.159,
    lon: 19.471,
    azimuth_deg: 90,
    view_label: "kamera miejska — Rynek w Trzebini",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Trzebinia/8761-Rynek-Trzebinia",
    kind: "city",
  },
  {
    id: "cam-mp-gorlice-panorama",
    name: "Gorlice — Panorama miasta",
    lat: 49.655,
    lon: 21.16,
    azimuth_deg: 120,
    view_label: "panorama Gorlic i Beskidu Niskiego",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Gorlice/9093-Panorama-miasta-Gorlice",
    kind: "city",
  },
  {
    id: "cam-mp-limanowa-rynek",
    name: "Limanowa — Rynek",
    lat: 49.702,
    lon: 20.42,
    azimuth_deg: 90,
    view_label: "kamera miejska — Rynek w Limanowej",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Limanowa/10085-Rynek-Limanowa",
    kind: "city",
  },
  {
    id: "cam-mp-limanowa-rondo",
    name: "Limanowa — Rondo Turbinowe",
    lat: 49.708,
    lon: 20.415,
    azimuth_deg: 180,
    view_label: "widok drogowo-miejski w Limanowej",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Limanowa/48296-Limanowa-Wojew%C3%B3dztwo-ma%C5%82opolskie-Polska-Widok-na-rondo-turbinowe",
    kind: "road",
  },
  {
    id: "cam-mp-miechow-rynek",
    name: "Miechów — Rynek",
    lat: 50.357,
    lon: 20.032,
    azimuth_deg: 90,
    view_label: "kamera miejska — Rynek w Miechowie",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Miech%C3%B3w/9155-Rynek-Miech%C3%B3w",
    kind: "city",
  },
  {
    id: "cam-mp-rabka-koninki",
    name: "Koninki / Poręba Wielka — Ostoja Górska",
    lat: 49.589,
    lon: 20.075,
    azimuth_deg: 180,
    view_label: "Gorce — kamera pogodowa",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Rabka-Zdr%C3%B3j/9222-Ostoja-G%C3%B3rska-Koninki-Stok-narciarski-Rabka-Zdr%C3%B3j",
    kind: "weather",
  },
  {
    id: "cam-mp-tarnow-solidarnosci",
    name: "Tarnów — Al. Solidarności",
    lat: 50.017,
    lon: 20.991,
    azimuth_deg: 90,
    view_label: "kamera miejska w Tarnowie",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Tarn%C3%B3w/9238-Aleja-Solidarno%C5%9Bci-Tarn%C3%B3w",
    kind: "city",
  },
  {
    id: "cam-mp-wieliczka-planty",
    name: "Wieliczka — Planty",
    lat: 49.987,
    lon: 20.064,
    azimuth_deg: 90,
    view_label: "kamera miejska — Wieliczka Planty",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Wieliczka/10643-Planty-Wieliczka",
    kind: "city",
  },
  {
    id: "cam-mp-wieliczka-biskupice",
    name: "Biskupice k. Wieliczki — Panorama",
    lat: 49.956,
    lon: 20.123,
    azimuth_deg: 180,
    view_label: "Pogórze Wielickie — pogoda",
    operator: "SpotCameras.com",
    url: "https://spotcameras.com/pl/kamery/Polska/Wieliczka/10645-Biskupice-Gr%C3%B3d-Byczyna-Wieliczka",
    kind: "weather",
  },
  {
    id: "cam-mp-olkusz-zdw",
    name: "Olkusz — DW791 / DK94 (ZDW Kraków)",
    lat: 50.279,
    lon: 19.56,
    azimuth_deg: 270,
    view_label: "kamery drogowo-pogodowe ZDW Kraków",
    operator: "ZDW Kraków (PIDK)",
    url: "https://pidk.malopolska.pl/kamery.html",
    kind: "road",
  },
  {
    id: "cam-mp-dabrowa-tarnowska-zdw",
    name: "Dąbrowa Tarnowska / Żabno — DW975 (ZDW)",
    lat: 50.174,
    lon: 20.986,
    azimuth_deg: 45,
    view_label: "kamery drogowo-pogodowe ZDW Kraków",
    operator: "ZDW Kraków (PIDK)",
    url: "https://pidk.malopolska.pl/kamery.html",
    kind: "road",
  },
  {
    id: "cam-mp-proszowice-zdw",
    name: "Proszowice / Nowe Brzesko — DW775 (ZDW)",
    lat: 50.194,
    lon: 20.289,
    azimuth_deg: 90,
    view_label: "kamery drogowo-pogodowe ZDW Kraków",
    operator: "ZDW Kraków (PIDK)",
    url: "https://pidk.malopolska.pl/kamery.html",
    kind: "road",
  },
];

function classifyKind(cam, name) {
  const s = `${cam} ${name}`;
  if (/rondo|droga|skrzyż|skrzyz|trasa|\bdk\d|\bdw\d|\bs\d{1,2}\b|most/i.test(s)) return "road";
  if (/rynek|plac|ul\.|ulic|miasto|centrum|spodek|wawel|krupówk|krupowk|deptak|ratusz|stare miasto|brama|bulwar|molo|promenad/i.test(s)) {
    return "city";
  }
  return "weather";
}

const OPSEC_AND_INDOOR_SKIP_RE =
  /parafia|msza|kościół|kosciol|sanktuarium|bazylik|kaplic|pszczo|przedszkol|karmnik|bocian|gniazd|żubr|zubr|zwierz|sokol|sokół|orzeł|orzel|cmentarz|lotnisk|elektrown|blok energet|rafineri|wojsk|poligon|baza|jednostk|radar/i;

function distMeters(lat1, lon1, lat2, lon2) {
  const R = 6_371_000;
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function finalizeEntry(raw) {
  const g = gminaAt(raw.lat, raw.lon);
  if (!g) {
    throw new Error(`Coordinates outside Poland for ${raw.id}: ${raw.lat}, ${raw.lon}`);
  }
  const u = new URL(raw.url);
  if (u.protocol !== "https:") {
    throw new Error(`Non-https camera url for ${raw.id}: ${raw.url}`);
  }
  return {
    id: raw.id,
    name: raw.name,
    lat: raw.lat,
    lon: raw.lon,
    voivodeship: g.woj,
    powiat: g.pow,
    azimuth_deg: raw.azimuth_deg,
    view_label: raw.view_label,
    operator: raw.operator,
    url: u.href,
    snapshot_url: null,
    kind: raw.kind,
  };
}

async function fetchWebCameraMap() {
  const res = await fetch("https://www.webcamera.pl/mapa", { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching webcamera.pl/mapa`);
  const html = await res.text();
  const re = /"([a-z0-9-]+)":\{"cam":"([^"]+)","tags":\[[^\]]*\],"url":"([^"]+)","name":"([^"]+)","is_new":(?:true|false),"is_inactive":(true|false)[^}]*"lat":"([0-9.-]+)","lng":"([0-9.-]+)"\}/g;

  const out = [];
  for (const m of html.matchAll(re)) {
    const [, , cam, rawUrl, rawName, inactive, latS, lngS] = m;
    if (inactive === "true") continue;
    const lat = Number(latS);
    const lon = Number(lngS);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    let url = rawUrl.replace(/\\\//g, "/").trim();
    if (url.startsWith("http://")) url = "https://" + url.slice(7);
    if (!url.startsWith("https://")) continue;

    let name = JSON.parse(`"${rawName}"`).replace(/\s*NOWOŚĆ\s*/gi, " ").replace(/\s*-\s*$/g, "").replace(/\s+/g, " ").trim();
    if (!name || OPSEC_AND_INDOOR_SKIP_RE.test(name) || OPSEC_AND_INDOOR_SKIP_RE.test(cam)) continue;

    const g = gminaAt(lat, lon);
    if (!g) continue;
    const kind = classifyKind(cam, name);
    out.push({
      id: `cam-wc-${cam}`,
      name,
      lat: Number(lat.toFixed(4)),
      lon: Number(lon.toFixed(4)),
      azimuth_deg: kind === "city" ? 90 : 180,
      view_label: kind === "city" ? `kamera miejska (${g.name})` : kind === "road" ? `podgląd drogowy (${g.name})` : `kamera pogodowa / panorama (${g.name})`,
      operator: "WebCamera.pl",
      url,
      kind,
    });
  }
  return out;
}

async function fetchKamerki24Map() {
  const res = await fetch("https://kamerki24.com/api/mapa.json", { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching kamerki24.com/api/mapa.json`);
  const { m, k } = await res.json();
  if (!Array.isArray(m) || !Array.isArray(k)) throw new Error("Unexpected kamerki24 payload");

  const out = [];
  for (const [lngRaw, latRaw, idNum, labelRaw, slug, townIdx] of k) {
    const lat = Number(latRaw);
    const lon = Number(lngRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const relPath = String(m[townIdx]?.[1] || "") + String(slug || "") + ".html";
    if (!relPath.startsWith("/Polska/")) continue;

    const g = gminaAt(lat, lon);
    if (!g) continue;

    const town = String(m[townIdx]?.[0] || g.name).trim();
    const sub = String(labelRaw || "").replace(/\s+/g, " ").trim();
    if (OPSEC_AND_INDOOR_SKIP_RE.test(`${town} ${sub} ${relPath}`)) continue;

    const fullName = sub && !sub.toLowerCase().includes(town.toLowerCase()) ? `${town} — ${sub}` : (sub || town);
    const kind = classifyKind(String(slug || ""), fullName);
    out.push({
      id: `cam-k24-${idNum}`,
      name: fullName.slice(0, 100),
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
      azimuth_deg: kind === "city" ? 90 : 180,
      view_label: kind === "city" ? `kamera miejska (${g.name})` : kind === "road" ? `podgląd drogowy (${g.name})` : `kamera pogodowa / panorama (${g.name})`,
      operator: "Kamerki24",
      url: `https://kamerki24.com${encodeURI(relPath)}`,
      kind,
    });
  }
  return out;
}

async function main() {
  const [wcCams, k24Cams] = await Promise.all([fetchWebCameraMap(), fetchKamerki24Map()]);
  const seenIds = new Set();
  const pts = [];
  const all = [];

  const pushCamera = (raw) => {
    if (seenIds.has(raw.id)) return false;
    const entry = finalizeEntry(raw);
    seenIds.add(entry.id);
    pts.push([entry.lat, entry.lon]);
    all.push(entry);
    return true;
  };

  for (const raw of [...FRONTIER_CAMERAS, ...wcCams, ...TOPR_CAMERAS, ...SKYLINE_CAMERAS, ...CURATED_EXTRA_CAMERAS]) {
    pushCamera(raw);
  }

  let skippedNear = 0;
  for (const raw of k24Cams) {
    if (seenIds.has(raw.id)) continue;
    const isNear = pts.some(
      ([plat, plon]) => Math.abs(plat - raw.lat) < 0.0006 && Math.abs(plon - raw.lon) < 0.0009 && distMeters(plat, plon, raw.lat, raw.lon) < 60
    );
    if (isNear) {
      skippedNear++;
      continue;
    }
    pushCamera(raw);
  }

  fs.writeFileSync(OUT_PATH, JSON.stringify(all, null, 2) + "\n", "utf8");

  const byWoj = {};
  for (const c of all) byWoj[c.voivodeship] = (byWoj[c.voivodeship] || 0) + 1;
  console.log(`Wrote ${all.length} validated civilian cameras (skipped ${skippedNear} <60m dupes) -> ${OUT_PATH}`);
  console.log("By voivodeship:", byWoj);
  console.log("Śląsk powiaty:", new Set(all.filter((c) => c.voivodeship === "slaskie").map((c) => c.powiat)).size);
  console.log("Małopolska powiaty:", new Set(all.filter((c) => c.voivodeship === "malopolskie").map((c) => c.powiat)).size);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
