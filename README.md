# Blaubeerkuchen

Blaubeerkuchen ist eine lokal ausführbare Desktop-Anwendung zur Analyse und Szenariorechnung für das deutsche Stromsystem. Sie verbindet historische Zeitreihen mit Projektionen für Erzeugung und Verbrauch, Speicher- und Flexibilitätsmodellen sowie einer Kostenübersicht. Die Zeitreihen werden in 15-Minuten-Auflösung verarbeitet.

## Funktionen

- **Dashboard** – Einstieg in die Module und Übersicht der gespeicherten Exporte.
- **Anteil EE (Ist-Analyse)** – Analysiert die in den SMARD-Dateien verfügbaren Zeiträume und zeigt erneuerbare Erzeugung und Verbrauch mit Zeitreihen, Glättung und Histogramm. Ergebnisse lassen sich exportieren.
- **Szenario-Studio** – Bearbeitet Verbrauch, Erzeugungsziele, Speicher, Wasserstoff, Lastverschiebung (DSM) und WACC. Das Modul berechnet Jahresbilanzen und Kosten, simuliert Szenarien und hält deren Versionen und Läufe fest.
- **Erzeugung** – Skaliert historische Wetterjahre auf die installierten Leistungen und Szenarioziele. Die resultierenden Zeitreihen können als CSV exportiert werden.
- **Netzlastmodell** – Zeigt Verbrauchsprofile und Spitzenlasten und unterstützt den Vergleich von Szenarien.
- **Speicher & Dunkelflaute** – Simuliert Speicher und Flexibilität chronologisch. Dazu gehören unter anderem Batterien, Pumpspeicher, DSM, Wasserstoffspeicherung und Rückverstromung. Verfügbar sind Jahresdauerlinie (RLDC), Zeitreihen und Szenariovergleiche.
- **Datenherkunft** – Die Lineage-Schaltfläche in den Modulen zeigt, wie Eingabedateien, Parquet-Daten und Datenbank mit den Modulen zusammenhängen.

## Technik

| Bereich | Technologien |
|---|---|
| Desktop und Oberfläche | Electron, React 18, TypeScript, Vite, Blueprint.js, D3 und HTML Canvas |
| Simulations-Engine | Python, FastAPI und Uvicorn |
| Daten und Berechnung | DuckDB, Polars, NumPy und Apache Parquet |
| Windows-Paket | PyInstaller und Electron Builder |

## Projektstruktur

```text
blaubeersoftware/
├── apps/desktop-cockpit/        # Electron-Anwendung und React-Oberfläche
├── services/simulation-engine/  # Python-API, Datenimport und Simulationen
└── workspace-data/
    ├── 01-raw/                  # Eingabe-CSVs, z. B. SMARD_Daten/, Erzeugung/, Verbrauch/ und Speicher/
    ├── 02-processed/            # Abgeleitete Parquet-Dateien und SMARD-Zeitreihe
    ├── blaubeer.duckdb          # Szenarien, Simulationsläufe und Datenbankansichten
    ├── 04-scenarios/            # Gespeicherte Szenario-Snapshots
    └── 05-exports/              # Im Projektordner gespeicherte Exporte
```

Beim Start prüft die Engine die CSV-Dateien unter `workspace-data/01-raw/` und spiegelt sie mit gleicher Unterordnerstruktur nach `02-processed/raw-parquet/`. Geänderte Dateien werden erneut konvertiert. Aus den SMARD-Zeitreihen wird außerdem `02-processed/smard_15min.parquet` erstellt. Der Parquet-Cache wird automatisch erzeugt und muss nicht manuell gepflegt werden.

## Voraussetzungen

- Node.js mit npm
- Python 3.10 oder neuer
- Für den Installer-Build: Windows und eine eingerichtete Python-Umgebung mit PyInstaller

## Entwicklung starten (Windows / PowerShell)

Abhängigkeiten installieren und eine lokale Python-Umgebung für die Engine einrichten:

```powershell
npm install
npm --prefix apps/desktop-cockpit install
py -3 -m venv services/simulation-engine/.venv
.\services\simulation-engine\.venv\Scripts\python.exe -m pip install -r services/simulation-engine/requirements.txt
```

Anschließend die Desktop-Anwendung mit der lokalen Python-Engine starten:

```powershell
npm run dev
```

Die Eingabedaten liegen im Verzeichnis `workspace-data/01-raw/`. Beim ersten Start werden daraus die benötigten abgeleiteten Dateien erstellt.

## Build und Qualitätssicherung

Der Windows-Build erzeugt zuerst die Python-Engine und danach den Installer. Die Artefakte landen unter `release/`.

```powershell
npm run build
```

Verfügbare Prüf-Befehle:

```powershell
npm run lint
npm --prefix apps/desktop-cockpit test
```
