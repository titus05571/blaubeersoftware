# Blaubeerkuchen – Software- und Infrastrukturübersicht

## Zweck

Blaubeerkuchen ist eine lokal laufende Desktop-Anwendung zur Analyse und Simulation des deutschen Stromsystems. Sie verbindet historische Erzeugungs- und Verbrauchsdaten mit editierbaren Szenarien für Zieljahre wie 2030 und 2045. Viele Zeitreihen und Berechnungen arbeiten mit Viertelstundenwerten. Die Anwendung benötigt im normalen Betrieb keinen externen Webserver: Oberfläche, Python-Engine und Datendateien liegen lokal auf dem Rechner.

## Architektur

```text
Electron-Hauptprozess
  ├─ startet und überwacht die Python-Engine
  └─ sichere IPC-Brücke (Preload)
       └─ React-/TypeScript-Oberfläche
             └─ HTTP an 127.0.0.1
                  └─ FastAPI (Python)
                       ├─ Polars / NumPy: Einlesen und Berechnungen
                       ├─ Parquet: aufbereitete Zeitreihen und CSV-Cache
                       └─ DuckDB: SQL-Zugriff und Szenario-Speicherung
```

**Desktop und Oberfläche:** `apps/desktop-cockpit/` enthält Electron, React 18, TypeScript und Vite. `electron/main.ts` verwaltet das einzelne App-Fenster und startet die Engine. `electron/preload.ts` stellt dem Renderer über eine eingeschränkte IPC-Brücke die lokale Engine-Adresse bereit. Die Oberfläche ruft die Python-API anschließend direkt per HTTP ab. Die Seitennavigation und die Ansichten liegen unter `src/components/` und `src/features/`.

**Backend:** `services/simulation-engine/` enthält eine FastAPI-Anwendung. Sie wird im Entwicklungsbetrieb mit Python und im installierten Paket als gebündelte ausführbare Datei gestartet. Der Dienst bindet an `127.0.0.1` (Entwicklung: Port 8000, Paket: Port 8001). Electron wartet beim Start auf eine erfolgreiche Antwort von `/health`. Ist bereits eine passende Engine auf dem Port erreichbar, kann sie wiederverwendet werden.

**Daten und Rechenarbeit:** Polars liest und verarbeitet CSV- und Parquet-Dateien, NumPy wird für numerische Simulationen verwendet und DuckDB stellt SQL-Abfragen über lokale Daten bereit. Die SMARD-Zeitreihe wird DuckDB als View `timeseries_smard_15min` zur Verfügung gestellt. Das Datenverzeichnis kann über `BLAUBEER_DATA_DIR` festgelegt werden; ansonsten liegt es im Projekt unter `workspace-data/`.

## Start- und Datenablauf

1. Electron startet zuerst die Python-Engine und prüft ihren Health-Endpunkt. Erst danach lädt es die Oberfläche. Im Entwicklungsmodus verwendet Electron die Vite-Renderer-Adresse, im Paket die gebaute HTML-Datei.
2. Beim Start durchsucht die Engine `workspace-data/01-raw/` rekursiv nach CSV-Dateien. `ensure_raw_parquet_cache()` spiegelt sie nach `02-processed/raw-parquet/`. Ein Manifest mit Dateigröße und Zeitstempeln erkennt geänderte Dateien; nur neue oder geänderte CSVs werden neu konvertiert.
3. Die SMARD-Ingestion normalisiert deutsche Zahlenformate und Zeitspalten. Sie erzeugt `smard_15min.parquet` für die Ist-Analyse und, sofern passende Erzeugungsdaten vorliegen, `ms4_15min.parquet` für die Erzeugungsanalyse über Wetterjahre. Für die SMARD-Ist-Analyse werden Erzeugung und Verbrauch über gemeinsame Zeitintervalle verbunden. Die Ingestion arbeitet mit den lokalen Quelldateien; sie lädt keine Daten aus dem Internet.
4. DuckDB wird initialisiert. Die Engine richtet außerdem ihre vordefinierten Szenarien ein. Beim Speichern eines benutzerdefinierten Szenarios werden Parameter und Simulationsergebnis sowohl in DuckDB als auch als JSON-Snapshot unter `04-scenarios/` abgelegt.
5. Die React-Module laden Daten und Berechnungsergebnisse über API-Endpunkte. Zeitreihen für Charts können als kompakte Binärantwort übertragen werden, um große JSON-Antworten zu vermeiden.

## Datenverzeichnis

| Pfad | Inhalt und Verwendung |
|---|---|
| `workspace-data/01-raw/` | Eingabedaten: SMARD-CSV-Dateien, historische Erzeugung, Netzlast, Verbrauchsprofile, installierte Leistungen, Studienziele und Speicherkosten. |
| `workspace-data/02-processed/` | Generierte Parquet-Dateien (`raw-parquet/`, `smard_15min.parquet`, `ms4_15min.parquet`) und `blaubeer.duckdb`. |
| `workspace-data/04-scenarios/` | JSON-Snapshots gespeicherter Szenarien. |
| `workspace-data/05-exports/` | Exportierte CSV-Ergebnisse und Speicherkostendateien. |

Der Ordner `02-processed/raw-parquet/` wird aus den CSV-Dateien erzeugt und ist kein primärer Eingabeordner. Die CSVs in `01-raw/` bleiben die Quellen. Eine Ausnahme mit Schreibwirkung ist das Speicherkostenmodul: Beim Ändern des Batterie-Mixes aktualisiert es die betreffende Kostendatei auch in `01-raw/` und legt eine Kopie in `05-exports/` ab.

## Funktionsbereiche

- **Anteil EE (Ist-Analyse):** liest historische SMARD-Erzeugung und Verbrauch, zeigt Zeitreihen und Auswertungen und erlaubt Exporte.
- **Erzeugung:** skaliert historische Wetterjahre anhand installierter Leistungen und Studienzielen für Szenarien bis 2030/2045. Die API stellt Szenarien, Viertelstundenreihen und CSV-Exporte bereit.
- **Szenario-Studio:** verwaltet Nachfrage-, Erzeugungs-, Speicher- und Flexibilitätsparameter. Die Python-Simulation berechnet Szenarioergebnisse chronologisch auf einem Viertelstundenprofil und verwendet dafür unter anderem die Kosten-CSV des Zieljahres.
- **Netzlastmodell:** bietet CSV-basierte Verbrauchsprofile und eine Ansicht gemessener Netzlast. Die Verbrauchsprofile werden mit Angaben zu Basisjahr, Zieljahr und Szenario geprüft und aufgeteilt.
- **Speicher & Dunkelflaute:** wertet Erzeugung, Nachfrage, Speicher und Flexibilität für Szenarien aus. Die Modell- und Darstellungslogik liegt überwiegend in der React-Oberfläche; sie bezieht Zeitreihen und Kostendaten über die API.
- **Data Lineage:** baut einen interaktiven Überblick über erkannte Quelldateien, verarbeitete Datensätze, Module und Exporte auf. Die Ansicht kann die SMARD-Ingestion anstoßen.

## Wichtige API-Gruppen

Die Endpunkte sind in `services/simulation-engine/src/simulation_engine/main.py` definiert; Verbrauchsprofile kommen aus `domain/verbrauch_service.py`.

| Endpunkte | Aufgabe |
|---|---|
| `/health`, `/ingest-smard` | Engine-Status und manueller Datenimport |
| `/ist-analyse/*` | Metadaten und Binärdaten der SMARD-Ist-Analyse |
| `/ms4/*` | Erzeugungsszenarien, Auswertung, Binärdaten und CSV-Export |
| `/verbrauch/*`, `/netzlast/*` | Validierung/Profile sowie lokale Netzlast-CSV-Dateien |
| `/scenarios/*`, `/storage-costs/*` | Szenarien speichern, laden und löschen; Speicherkosten lesen oder Batterie-Mix aktualisieren |
| `/platform/lineage` | Datenflussgraph für die Lineage-Ansicht |

## Entwicklung und Paketierung

Im Projektstamm startet `npm run dev` die Electron-Vite-Entwicklungsumgebung. `npm run lint` prüft TypeScript-Dateien mit ESLint. `npm run build` baut zuerst die Python-Engine mit PyInstaller und danach über Electron Builder das Windows-Installationspaket (NSIS). Die Paketierung nimmt außerdem das `workspace-data/`-Verzeichnis in die Anwendungsressourcen auf.

Die Build-Skripte sind derzeit auf Windows ausgerichtet: Der PyInstaller-Aufruf erwartet `services/simulation-engine/.venv/Scripts/pyinstaller.exe`; Electron Builder ist auf ein Windows-Installationspaket konfiguriert. Für eine neue Python-Umgebung müssen neben den Paketen aus `requirements.txt` auch die im Quellcode verwendeten Bibliotheken DuckDB, Polars und NumPy verfügbar sein; diese drei sind aktuell nicht in `requirements.txt` aufgeführt.
