# Blaubeerkuchen — Energiesystem- & Szenariosimulation (2025–2050)

Vollständig lokal ausführbare Desktop-Plattform zur deterministischen Simulation und Bewertung der deutschen Klimaziele im Stromsektor (**80 % EE bis 2030**, **Klimaneutralität 2045**) in **15-Minuten-Auflösung** auf Basis historischer SMARD-Marktdaten, Leitstudien und PyPSA-Speicherkostendaten.

## Module

- **Szenario-Studio** — Zentraler Parameter-Hub für Verbrauch, Erzeugung, gekoppelten Groß-/Heimspeicher-Mix (inkl. CSV-Rückschreibung), Kurz-/Langzeitspeicher, DSM & WACC sowie energetische Jahresbilanz und CSV-Speicherkosten
- **Anteil EE (Ist-Analyse)** — Auswertung historischer SMARD-Zeitreihen (2020–2026) mit Flächendarstellung, Glättung, Histogramm und Export
- **Erzeugung** — Skalierung der zehn Wetterjahre 2016–2025 auf Szenarioziele (`Erzeugung/03_Erzeugung_Zielleistung.csv`, konstante Jahresmengen aus `Erzeugung/04_Erzeugung_Konstante_Jahreserzeugung.csv`) inkl. CSV-Export
- **Netzlastmodell** — 15-Min-Verbrauchsprojektion (`01_Netzlast.csv`), Spitzenlast-Fokus und Szenariovergleich
- **Speicher & Dunkelflaute** — Chronologische Kaskadensimulation (Water-Filling-DSM, Batterie, PHS, Elektrolyse/H₂-Kaverne, CCGT), Jahresdauerlinie (RLDC), PyPSA-Speicherkosten und CSV-Inspektor
- **Datenherkunft (Data Lineage)** — Über die Schaltfläche in jedem Modul als Popup verfügbar; zeigt den Abhängigkeitsgraphen von `01-raw` über Parquet/DuckDB bis zum ausgewählten Modul

## Tech Stack

| Layer | Tech |
|---|---|
| Desktop & UI | Electron, React 18, TypeScript, Vite (`electron-vite`), Blueprint.js, D3 & HTML5 Dual-Canvas |
| Backend Sidecar | Python, FastAPI, Uvicorn |
| Data & Compute | DuckDB, Polars, NumPy, Apache Parquet |
| Packaging | Electron-Builder & PyInstaller (Standalone Windows `.exe`) |

## Projektstruktur

```text
blaubeersoftware/
├── apps/desktop-cockpit/       # Electron (Python-Sidecar) + React/TypeScript Frontend
├── services/simulation-engine/ # FastAPI, Polars-Ingest, DuckDB & Simulationsmodelle
└── workspace-data/
    ├── 01-raw/                 # Eingaben in SMARD_Daten/, Erzeugung/, Verbrauch/ und Speicher/
    ├── 02-processed/           # Rohdaten-Parquets, 15-Min-Zeitreihen & blaubeer.duckdb
    ├── 04-scenarios/           # Gespeicherte Szenario-Snapshots (JSON)
    └── 05-exports/             # Exportierte Ergebnis- und Kosten-CSVs
```

Alle CSV-Dateien aus `01-raw/` werden beim Start automatisch als Parquet-Dateien
mit derselben Unterordnerstruktur nach `02-processed/raw-parquet/` gespiegelt.
Geänderte CSV-Dateien werden beim nächsten Zugriff neu konvertiert; die Engine
liest die Rohdaten für Berechnungen aus diesen Parquet-Dateien.

## Quickstart

```powershell
npm run dev     # Entwicklungsmodus starten
npm run build   # Python-Engine + Windows-Installer (.exe) komplett bauen
```
