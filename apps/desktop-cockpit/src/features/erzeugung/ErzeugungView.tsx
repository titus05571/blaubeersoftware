import { Code, H2, HTMLTable } from "@blueprintjs/core";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import ScenarioBadge from "../../components/layout/ScenarioBadge";
import { fileNameFromPath, saveCanvasPngWithDialog, saveCsvTextWithDialog } from "../../shared/fileExport";
import { clearEngineResourceCache } from "../../shared/engineResourceCache";
import type { ScenarioRecord } from "../scenario-studio/ScenarioStudioView";
import Ms4InteractiveChart from "./Ms4InteractiveChart";

type TechMap = {
  pv: number;
  wind_onshore: number;
  wind_offshore: number;
  biomass: number;
  hydro: number;
  other_ee: number;
};

type StudyScenarioMeta = {
  scenario_id: string;
  name: string;
  target_year: number;
  variant: string;
  p_inst_neu_mw: TechMap;
};

type YearSummary = {
  weather_year: number;
  intervals: number;
  total_ee_twh: number;
  min_power_gw: number;
  max_power_gw: number;
  sf: TechMap;
  p_alt_mw: TechMap;
  p_neu_mw: TechMap;
  energy_twh: TechMap;
  vlh_h: TechMap;
};

type EvalResponse = {
  ready: boolean;
  message?: string;
  scenarios: StudyScenarioMeta[];
  available_weather_years: number[];
  active_weather_year: number;
  detail: YearSummary;
  weather_check_all_years: YearSummary[];
};

const STUDY_TECHS: readonly { key: "pv" | "wind_onshore" | "wind_offshore"; label: string }[] = [
  { key: "pv", label: "Photovoltaik (PV)" },
  { key: "wind_onshore", label: "Wind Onshore" },
  { key: "wind_offshore", label: "Wind Offshore" },
];

const TECH_ROWS: readonly { key: keyof TechMap; label: string; hint: string; inStudienziele: boolean }[] = [
  { key: "pv", label: "Photovoltaik (PV)", hint: "", inStudienziele: true },
  { key: "wind_onshore", label: "Wind Onshore", hint: "", inStudienziele: true },
  { key: "wind_offshore", label: "Wind Offshore", hint: "", inStudienziele: true },
  { key: "biomass", label: "Biomasse (Basis 2025)", hint: "SF = 1", inStudienziele: false },
  { key: "hydro", label: "Wasserkraft (Basis 2025)", hint: "SF = 1", inStudienziele: false },
  { key: "other_ee", label: "Sonstige EE (Basis 2025)", hint: "SF = 1", inStudienziele: false },
];

const CARD: CSSProperties = { background: "#ffffff", border: "1px solid #e2e8f0", borderRadius: 10, padding: "10px 14px" };
const BTN: CSSProperties = { padding: "5px 11px", fontSize: 12, fontWeight: 600, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer" };
const TAB_BTN: CSSProperties = { padding: "3px 9px", fontSize: 11.5, fontWeight: 600, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", color: "#475569", cursor: "pointer" };
const TAB_ACTIVE: CSSProperties = { ...TAB_BTN, background: "#eff6ff", borderColor: "#93c5fd", color: "#1d4ed8", fontWeight: 700 };

const de = (v: number, digits = 2) => v.toLocaleString("de-DE", { maximumFractionDigits: digits });

export default function ErzeugungView({
  engineUrl,
  scenario,
  onEditInStudio,
  onReady,
}: {
  engineUrl: string;
  scenario?: ScenarioRecord;
  onEditInStudio: () => void;
  onReady?: () => void;
}) {
  const scenarioId = scenario?.params.scenario_id ?? "";
  const [weatherYear, setWeatherYear] = useState<number | null>(scenario?.params.weather_year ?? null);
  const [studyYear, setStudyYear] = useState<2030 | 2045>((scenario?.params.target_year ?? 2030) >= 2040 ? 2045 : 2030);
  const [rightTab, setRightTab] = useState<"study" | "weather">("study");
  const [data, setData] = useState<EvalResponse | null>(null);
  const [liveExtremes, setLiveExtremes] = useState<{ minGw: number; maxGw: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState("");
  const chartCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setWeatherYear(scenario?.params.weather_year ?? null);
    if (scenario) {
      setStudyYear(scenario.params.target_year >= 2040 ? 2045 : 2030);
    }
  }, [scenarioId, scenario?.params.target_year, scenario?.params.weather_year]);

  // Basis-Normierung immer ueber Referenz mittel_2030 holen und exakt mit den Szenario-GW skalieren!
  const load = useCallback(async () => {
    if (!engineUrl) return;
    setLoading(true);
    let url = engineUrl + "/ms4/evaluate?scenario_id=mittel_2030";
    if (weatherYear !== null) url += "&weather_year=" + String(weatherYear);
    try {
      setData(await (await fetch(url)).json());
    } finally {
      setLoading(false);
    }
  }, [engineUrl, weatherYear]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!loading && scenario && (!data || !data.ready)) onReady?.();
  }, [loading, data, scenario, onReady]);

  const handleExtremes = useCallback((minGw: number, maxGw: number) => {
    setLiveExtremes({ minGw, maxGw });
  }, []);

  const registerChartCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
    chartCanvasRef.current = canvas;
  }, []);

  const exportCsv = async () => {
    setExporting(true);
    setNote("");
    try {
      const year = data?.active_weather_year ?? weatherYear;
      const res = await fetch(
        engineUrl + "/ms4/export-csv?scenario_id=" + encodeURIComponent(scenarioId) + "&weather_year=" + encodeURIComponent(String(year)),
        { method: "POST" }
      );
      if (!res.ok) throw new Error("Der CSV-Export ist fehlgeschlagen (HTTP " + res.status + ").");
      const contents = await res.text();
      const path = await saveCsvTextWithDialog("Erzeugung als CSV speichern", "OUTPUT1_Erzeugung_" + scenarioId + "_wetter_" + year + ".csv", contents, "erzeugung");
      if (path) setNote("CSV gespeichert: " + fileNameFromPath(path));
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  };

  const exportPng = async () => {
    const canvas = chartCanvasRef.current;
    if (!canvas) return;
    setExporting(true);
    setNote("");
    try {
      const year = data?.active_weather_year ?? weatherYear;
      const path = await saveCanvasPngWithDialog("Erzeugungsdiagramm als PNG speichern", "Erzeugung_" + scenarioId + "_wetter_" + year + ".png", canvas, "erzeugung");
      if (path) setNote("PNG gespeichert: " + fileNameFromPath(path));
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  };

  const reingest = async () => {
    setNote("Lese CSVs neu ein …");
    const info = await (await fetch(engineUrl + "/ingest-smard", { method: "POST" })).json();
    if (info.status === "ok") clearEngineResourceCache(engineUrl);
    setNote(info.status === "ok" ? "CSVs aktualisiert." : info.message || "Fehler beim Import.");
    await load();
  };

  if (!scenario) {
    return (
      <div style={{ padding: 24 }}>
        <ScenarioBadge scenario={scenario} onEditInStudio={onEditInStudio} />
      </div>
    );
  }
  if (loading && !data) return <div style={{ padding: 24 }}>Berechne Erzeugung für „{scenario.params.name}“ …</div>;
  if (!data || !data.ready) {
    return (
      <div style={{ padding: 24 }}>
        <p>{data?.message}</p>
        <button type="button" onClick={reingest} style={{ ...BTN, background: "#2563eb", color: "#fff", border: "none" }}>
          CSVs aus 01-raw/ einlesen
        </button>
      </div>
    );
  }

  const base = data.detail;
  const sp = scenario.params;

  // Exakte MW-Werte deines aktiven Szenarios aus dem Szenario-Studio!
  const scenMwMap: TechMap = {
    pv: sp.pv_gw * 1000,
    wind_onshore: sp.wind_onshore_gw * 1000,
    wind_offshore: sp.wind_offshore_gw * 1000,
    biomass: base.p_neu_mw.biomass,
    hydro: base.p_neu_mw.hydro,
    other_ee: base.p_neu_mw.other_ee,
  };

  const pvRatio = base.p_neu_mw.pv > 0 ? scenMwMap.pv / base.p_neu_mw.pv : 1;
  const windOnRatio = base.p_neu_mw.wind_onshore > 0 ? scenMwMap.wind_onshore / base.p_neu_mw.wind_onshore : 1;
  const windOffRatio = base.p_neu_mw.wind_offshore > 0 ? scenMwMap.wind_offshore / base.p_neu_mw.wind_offshore : 1;

  const scaleYearSummary = (wy: YearSummary) => {
    const ePv = wy.energy_twh.pv * (wy.p_neu_mw.pv > 0 ? scenMwMap.pv / wy.p_neu_mw.pv : 0);
    const eWon = wy.energy_twh.wind_onshore * (wy.p_neu_mw.wind_onshore > 0 ? scenMwMap.wind_onshore / wy.p_neu_mw.wind_onshore : 0);
    const eWoff = wy.energy_twh.wind_offshore * (wy.p_neu_mw.wind_offshore > 0 ? scenMwMap.wind_offshore / wy.p_neu_mw.wind_offshore : 0);
    const eBio = wy.energy_twh.biomass;
    const eHyd = wy.energy_twh.hydro;
    const eOth = wy.energy_twh.other_ee;
    return {
      weather_year: wy.weather_year,
      intervals: wy.intervals,
      total_ee_twh: ePv + eWon + eWoff + eBio + eHyd + eOth,
      min_power_gw: wy.min_power_gw,
      energy: { pv: ePv, wind_onshore: eWon, wind_offshore: eWoff, biomass: eBio, hydro: eHyd, other_ee: eOth },
    };
  };

  const curScaled = scaleYearSummary(base);
  const allYearsScaled = data.weather_check_all_years.map(scaleYearSummary);
  const weakestScenarioYear = allYearsScaled.reduce((a, b) => (b.total_ee_twh < a.total_ee_twh ? b : a), allYearsScaled[0]);

  const pkgs = data.scenarios || [];
  const pkgMin = pkgs.find((s) => s.scenario_id === "min_" + String(studyYear));
  const pkgMittel = pkgs.find((s) => s.scenario_id === "mittel_" + String(studyYear));
  const pkgMax = pkgs.find((s) => s.scenario_id === "max_" + String(studyYear));

  const calcPkgTwh = (pkg?: StudyScenarioMeta): number => {
    if (!pkg) return 0;
    const keys: (keyof TechMap)[] = ["pv", "wind_onshore", "wind_offshore", "biomass", "hydro", "other_ee"];
    let sum = 0;
    for (const k of keys) {
      const bMw = base.p_neu_mw[k];
      const stMw = pkg.p_inst_neu_mw[k] ?? 0;
      if (bMw > 0) sum += base.energy_twh[k] * (stMw / bMw);
    }
    return sum;
  };

  const twhMin = calcPkgTwh(pkgMin);
  const twhMittel = calcPkgTwh(pkgMittel);
  const twhMax = calcPkgTwh(pkgMax);
  const deltaVsMittelTwh = curScaled.total_ee_twh - twhMittel;

  const minGwDisplay = liveExtremes ? liveExtremes.minGw : base.min_power_gw;
  const maxGwDisplay = liveExtremes ? liveExtremes.maxGw : base.max_power_gw;

  return (
    <div style={{ padding: "12px 20px", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 10, overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <H2 style={{ margin: 0, fontSize: 17 }}>Erzeugung</H2>
          <ScenarioBadge scenario={scenario} onEditInStudio={onEditInStudio} />
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <select
            value={studyYear}
            onChange={(e) => setStudyYear(Number(e.target.value) as 2030 | 2045)}
            style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #93c5fd", background: "#eff6ff", fontWeight: 700, fontSize: 12 }}
          >
            <option value={2030}>Vergleich: Studienziele (2030)</option>
            <option value={2045}>Vergleich: Studienziele (2045)</option>
          </select>

          <select
            value={data.active_weather_year}
            onChange={(e) => setWeatherYear(Number(e.target.value))}
            style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #cbd5e1", fontWeight: 700, fontSize: 12 }}
          >
            {data.available_weather_years.map((y) => (
              <option key={y} value={y}>
                Wetterjahr {y} {y === weakestScenarioYear?.weather_year ? "(Schwächstes EE-Jahr)" : ""}
              </option>
            ))}
          </select>

          <button type="button" onClick={() => void exportCsv()} disabled={exporting} style={{ ...BTN, border: "none", background: "#2563eb", color: "#fff", opacity: exporting ? 0.65 : 1 }}>
            CSV exportieren
          </button>
          <button type="button" onClick={() => void exportPng()} disabled={exporting} style={{ ...BTN, border: "none", background: "#0f172a", color: "#fff", opacity: exporting ? 0.65 : 1 }}>
            PNG exportieren
          </button>
        </div>
      </div>

      {note && (
        <div style={{ background: "#dcfce7", color: "#166534", padding: "5px 12px", borderRadius: 7, fontSize: 12, fontWeight: 600, flexShrink: 0 }}>{note}</div>
      )}

      {/* 4 KPI-Karten mit den echten Werten deines aktiven Szenarios */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, flexShrink: 0 }}>
        <div style={{ ...CARD, background: "#eff6ff", borderColor: "#bfdbfe" }}>
          <div style={{ fontSize: 11, color: "#1e40af" }}>Gesamt-Ökostrom (Szenario)</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#1d4ed8" }}>{de(curScaled.total_ee_twh)} TWh</div>
          <div style={{ fontSize: 11, color: "#475569" }}>Wetterbasis {base.weather_year} ({de(base.intervals, 0)} Intervalle)</div>
        </div>

        <div style={{ ...CARD, background: deltaVsMittelTwh >= -0.05 ? "#f0fdf4" : "#fff7ed", borderColor: deltaVsMittelTwh >= -0.05 ? "#bbf7d0" : "#fed7aa" }}>
          <div style={{ fontSize: 11, color: "#475569" }}>Δ ggü. Mittel {studyYear} (Studienziele)</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: deltaVsMittelTwh >= -0.05 ? "#16a34a" : "#ea580c" }}>
            {(deltaVsMittelTwh >= 0 ? "+" : "") + de(deltaVsMittelTwh, 1)} TWh
          </div>
          <div style={{ fontSize: 11, color: "#64748b" }}>
            Studien-Korridor: {de(twhMin, 0)} · {de(twhMittel, 0)} · {de(twhMax, 0)} TWh
          </div>
        </div>

        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Niedrigste / Höchste Leistung (Szenario)</div>
          <div style={{ fontSize: 20, fontWeight: 800 }}>
            <span style={{ color: "#dc2626" }}>{de(minGwDisplay, 1)}</span>
            <span style={{ color: "#94a3b8", fontWeight: 400 }}> / </span>
            <span style={{ color: "#16a34a" }}>{de(maxGwDisplay, 1)} GW</span>
          </div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Dunkelflaute vs. Einspeisespitze</div>
        </div>

        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Schwächstes Wetterjahr</div>
          <div style={{ fontSize: 20, fontWeight: 800 }}>{weakestScenarioYear?.weather_year ?? base.weather_year}</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Referenz für Dunkelflauten</div>
        </div>
      </div>

      {/* Mitte: Links Haupttabelle | Rechts Korridor-Balken ohne inneren Scrollbalken */}
      <div style={{ display: "grid", gridTemplateColumns: "1.3fr 0.7fr", gap: 10, flexShrink: 0 }}>
        <div style={CARD}>
          <strong style={{ display: "block", marginBottom: 6, fontSize: 13 }}>
            Skalierungsfaktoren &amp; Vergleich mit Studienziele ({studyYear})
          </strong>
          <HTMLTable style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
            <thead>
              <tr style={{ borderBottom: "2px solid #e2e8f0", textAlign: "left", color: "#475569" }}>
                <th style={{ padding: 4 }}>Anlage</th>
                <th style={{ padding: 4 }}>P_alt</th>
                <th style={{ padding: 4 }}>Szenario</th>
                <th style={{ padding: 4 }}>Studienziele (Min · Mittel · Max)</th>
                <th style={{ padding: 4 }}>Δ zu Mittel</th>
                <th style={{ padding: 4 }}>SF</th>
                <th style={{ padding: 4 }}>E_Ziel</th>
                <th style={{ padding: 4 }}>VLH</th>
              </tr>
            </thead>
            <tbody>
              {TECH_ROWS.map((t) => {
                const altMw = base.p_alt_mw[t.key];
                const scenMw = scenMwMap[t.key];
                const scenGw = scenMw / 1000;
                const sf = t.inStudienziele ? (altMw > 0 ? scenMw / altMw : 0) : 1;
                const eTwh = curScaled.energy[t.key];
                const vlh = scenMw > 0 ? (eTwh * 1e6) / scenMw : 0;

                const minGw = (pkgMin?.p_inst_neu_mw[t.key] ?? 0) / 1000;
                const midGw = (pkgMittel?.p_inst_neu_mw[t.key] ?? 0) / 1000;
                const maxGw = (pkgMax?.p_inst_neu_mw[t.key] ?? 0) / 1000;
                const diffMid = scenGw - midGw;
                const inRange = scenGw >= minGw - 0.05 && scenGw <= maxGw + 0.05;

                return (
                  <tr key={t.key} style={{ borderBottom: "1px solid #f1f5f9" }}>
                    <td style={{ padding: 4, fontWeight: 600 }}>{t.label}</td>
                    <td style={{ padding: 4 }}>{de(altMw / 1000, 1)} GW</td>
                    <td style={{ padding: 4, fontWeight: 700, color: "#6d28d9" }}>{de(scenGw, 1)} GW</td>
                    <td style={{ padding: 4, color: "#475569" }}>
                      {t.inStudienziele
                        ? de(minGw, 0) + " · " + de(midGw, 0) + " · " + de(maxGw, 0) + " GW"
                        : "Basis 2025 (konstant)"}
                    </td>
                    <td
                      style={{
                        padding: 4,
                        fontWeight: 700,
                        color: !t.inStudienziele
                          ? "#94a3b8"
                          : inRange
                            ? "#16a34a"
                            : scenGw < minGw
                              ? "#dc2626"
                              : "#2563eb",
                      }}
                    >
                      {t.inStudienziele
                        ? (diffMid > 0 ? "+" : "") + de(diffMid, 1) + " GW" + (scenGw > maxGw ? " (>Max)" : scenGw < minGw ? " (<Min)" : "")
                        : "–"}
                    </td>
                    <td style={{ padding: 4, color: "#2563eb", fontWeight: 700 }}>{de(sf, 3)}×</td>
                    <td style={{ padding: 4, fontWeight: 600 }}>{de(eTwh)} TWh</td>
                    <td style={{ padding: 4 }}>
                      <strong>{de(vlh, 0)} h</strong>
                      {t.hint ? <span style={{ color: "#94a3b8", fontSize: 10.5 }}> ({t.hint})</span> : null}
                    </td>

                  </tr>
                );
              })}
            </tbody>
          </HTMLTable>
        </div>

        <div style={{ ...CARD, maxHeight: 222, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <div style={{ display: "flex", gap: 5, marginBottom: 6, flexShrink: 0 }}>
            <button type="button" onClick={() => setRightTab("study")} style={rightTab === "study" ? TAB_ACTIVE : TAB_BTN}>
              Studien-Korridor {studyYear}
            </button>
            <button type="button" onClick={() => setRightTab("weather")} style={rightTab === "weather" ? TAB_ACTIVE : TAB_BTN}>
              10-Jahres-Check
            </button>
          </div>

          <div style={{ flex: 1, overflowY: rightTab === "weather" ? "auto" : "hidden" }}>
            {rightTab === "study" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                {STUDY_TECHS.map((st) => {
                  const scenMw = scenMwMap[st.key];
                  const minMw = pkgMin?.p_inst_neu_mw[st.key] ?? 0;
                  const midMw = pkgMittel?.p_inst_neu_mw[st.key] ?? 0;
                  const maxMw = pkgMax?.p_inst_neu_mw[st.key] ?? 1;
                  const scaleMax = Math.max(maxMw, scenMw, 1) * 1.08;

                  const leftPct = (minMw / scaleMax) * 100;
                  const widthPct = Math.max(1.5, ((maxMw - minMw) / scaleMax) * 100);
                  const midPct = (midMw / scaleMax) * 100;
                  const scenPct = Math.min(98.5, (scenMw / scaleMax) * 100);

                  return (
                    <div key={st.key} style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 7, padding: "5px 8px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 3 }}>
                        <strong>{st.label}</strong>
                        <span>
                          <strong style={{ color: "#6d28d9" }}>Szenario: {de(scenMw / 1000, 0)} GW</strong>{" "}
                          <span style={{ color: "#64748b", fontSize: 10.5 }}>
                            ({de(minMw / 1000, 0)} · {de(midMw / 1000, 0)} · {de(maxMw / 1000, 0)} GW)
                          </span>
                        </span>
                      </div>

                      <div style={{ position: "relative", height: 9, borderRadius: 999, background: "#e2e8f0" }}>
                        <div
                          style={{
                            position: "absolute",
                            left: String(leftPct) + "%",
                            width: String(widthPct) + "%",
                            top: 0,
                            bottom: 0,
                            borderRadius: 999,
                            background: "#93c5fd",
                          }}
                        />
                        <div style={{ position: "absolute", left: String(midPct) + "%", top: -2, bottom: -2, width: 2, background: "#1d4ed8" }} />
                        <div
                          style={{
                            position: "absolute",
                            left: "calc(" + String(scenPct) + "% - 5px)",
                            top: -1.5,
                            width: 12,
                            height: 12,
                            borderRadius: "50%",
                            background: "#7c3aed",
                            border: "2px solid #ffffff",
                            boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
                <div style={{ fontSize: 10, color: "#64748b" }}>
                  Hellblau = Min–Max aus <Code>Studienziele</Code> · Strich = Mittel · Lila Punkt = Dein Szenario
                </div>
              </div>
            ) : (
              <HTMLTable style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
                <thead>
                  <tr style={{ borderBottom: "2px solid #e2e8f0", textAlign: "left", color: "#475569" }}>
                    <th style={{ padding: 4 }}>Wetterjahr</th>
                    <th style={{ padding: 4 }}>Szenario E_EE</th>
                  </tr>
                </thead>
                <tbody>
                  {allYearsScaled.map((w) => (
                    <tr
                      key={w.weather_year}
                      onClick={() => setWeatherYear(w.weather_year)}
                      style={{
                        borderBottom: "1px solid #f1f5f9",
                        cursor: "pointer",
                        background: w.weather_year === data.active_weather_year ? "#eff6ff" : "transparent",
                      }}
                    >
                      <td style={{ padding: 4, fontWeight: 700 }}>{w.weather_year}</td>
                      <td style={{ padding: 4, fontWeight: 600 }}>{de(w.total_ee_twh)} TWh</td>
                    </tr>
                  ))}
                </tbody>
              </HTMLTable>
            )}
          </div>
        </div>
      </div>

      {/* Unten: 15-Min-Erzeugungsverlauf skaliert exakt mit deinem aktiven Szenario! */}
      <Ms4InteractiveChart
        engineUrl={engineUrl}
        scenarioName={sp.name}
        targetYear={sp.target_year}
        weatherYear={data.active_weather_year}
        pvRatio={pvRatio}
        windOnRatio={windOnRatio}
        windOffRatio={windOffRatio}
        onExtremesComputed={handleExtremes}
        onReady={onReady}
        onCanvasReady={registerChartCanvas}
      />

    </div>
  );
}
