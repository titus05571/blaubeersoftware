import { useEffect, useState, type CSSProperties } from "react";
import type { ScenarioParams } from "./ScenarioStudioView";

export type VerbrauchSzenario = "Min" | "Mittel" | "Max";
export type VerbrauchKennzahlen = {
  zieljahr: number; basisjahr: number; szenario: VerbrauchSzenario; intervalle: number; gesamt_twh: number;
  ev_anteil: number; flex_anteil: number; lastspitze_gw: number; zeitstempel_geprueft: boolean;
  wp_verfuegbar?: boolean; wp_twh?: number | null; wp_lastspitze_gw?: number | null; wp_anteil?: number | null;
  wp_profiljahr?: number | null; wp_zeitstempel_geprueft?: boolean; wp_anzahl?: number | null;
  wp_waermebedarf_kwh_pro_wp?: number | null; wp_jaz?: number | null; rest_ohne_wp_twh?: number | null;
  ev_max_anteil_mit_wp?: number | null;
};
export type CsvStatus = { ready: boolean; gesamtTwh?: number };

export const BTN: CSSProperties = { padding: "5px 10px", fontSize: 12, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer", fontWeight: 600 };
export const SELECT: CSSProperties = { width: "100%", marginTop: 3, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" };
const f2 = (v: number) => v.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const f0 = (v: number) => v.toLocaleString("de-DE", { maximumFractionDigits: 0 });
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const LBL: CSSProperties = { fontSize: 11.5, color: "#475569" };
const WARN: CSSProperties = { fontSize: 11.5, color: "#b45309" };
const ERR: CSSProperties = { fontSize: 11.5, color: "#b91c1c" };

export function SliderRow({ label, value, min, max, step = 1, unit, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; unit: string; onChange: (v: number) => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#334155" }}>
        <span>{label}</span>
        <strong style={{ color: "#0f172a" }}>{value.toLocaleString("de-DE", { maximumFractionDigits: 2 })} {unit}</strong>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))}
        style={{ width: "100%", height: 14, margin: 0, accentColor: "#2563eb", cursor: "pointer" }} />
    </div>
  );
}

type Props = {
  engineUrl: string;
  draft: ScenarioParams;
  csvWeatherYears: number[];
  weatherYearsConfirmed: boolean;
  csvCostYears: number[];
  onPatch: (patch: Partial<ScenarioParams>) => void;
  onStatus: (s: CsvStatus) => void;
};

export default function VerbrauchCsvBlock({ engineUrl, draft, csvWeatherYears, weatherYearsConfirmed, csvCostYears, onPatch, onStatus }: Props) {
  const [data, setData] = useState<{ year: number; rows: VerbrauchKennzahlen[] } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const target = draft.target_year;

  // Geprüfte Jahreswerte & EV-Standardanteile aus dem Python-Service (keine zweite Skalierung im Renderer)
  useEffect(() => {
    setData(null);
    setError("");
    setLoading(true);
    const ctl = new AbortController();
    fetch(engineUrl + "/verbrauch/validierung?zieljahr=" + target, { signal: ctl.signal })
      .then(async (res) => {
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(typeof d.detail === "string" ? d.detail : "HTTP " + res.status + (res.status === 404 ? " – Endpunkt /verbrauch/validierung fehlt (verbrauch_service.py)" : ""));
        if (d.zieljahr !== target || !Array.isArray(d.szenarien) || d.szenarien.length !== 33) throw new Error("33 Verbrauchsszenarien erwartet.");
        if (!ctl.signal.aborted) setData({ year: target, rows: d.szenarien });
      })
      .catch((e) => { if (!ctl.signal.aborted) setError(String(e)); })
      .finally(() => { if (!ctl.signal.aborted) setLoading(false); });
    return () => ctl.abort();
  }, [engineUrl, target]);

  const basisYear = draft.verbrauch_basisjahr ?? draft.weather_year;
  const k = data?.year === target ? data.rows.find((r) => r.basisjahr === basisYear && r.szenario === draft.verbrauch_szenario) : undefined;
  const evShare = draft.verbrauch_ev_anteil ?? k?.ev_anteil;
  const flexShare = draft.verbrauch_flex_anteil ?? k?.flex_anteil;
  const wpOk = !!k && k.wp_verfuegbar === true && isNum(k.wp_twh) && isNum(k.wp_lastspitze_gw) && isNum(k.ev_max_anteil_mit_wp)
    && isNum(k.wp_anzahl) && isNum(k.wp_waermebedarf_kwh_pro_wp) && isNum(k.wp_jaz) && k.wp_jaz > 0
    && k.wp_profiljahr === basisYear && k.wp_zeitstempel_geprueft === true;
  const maxEv = wpOk ? Math.max(0, Math.min(1, k!.ev_max_anteil_mit_wp!)) : 1;
  const maxEvPct = Math.floor(maxEv * 10000 + 1e-8) / 100;
  const evTooHigh = isNum(evShare) && evShare > maxEv + 1e-10;
  const ready = !!k && !loading && !error && weatherYearsConfirmed && csvWeatherYears.includes(basisYear)
    && basisYear === draft.weather_year && csvCostYears.includes(target)
    && isNum(evShare) && evShare >= 0 && evShare <= 1 && isNum(flexShare) && flexShare >= 0 && flexShare <= 1
    && !evTooHigh && (k.wp_verfuegbar !== true || wpOk);
  const gesamtTwh = k?.gesamt_twh;

  useEffect(() => { onStatus({ ready, gesamtTwh }); }, [ready, gesamtTwh, onStatus]);

  const evTwh = k && isNum(evShare) ? k.gesamt_twh * evShare : undefined;
  const wpTwh = wpOk ? k!.wp_twh! : undefined;

  return (
    <>
      <label style={LBL}>
        Verbrauchsszenario
        <select value={draft.verbrauch_szenario ?? "Mittel"} style={SELECT}
          onChange={(e) => onPatch({ verbrauch_szenario: e.target.value as VerbrauchSzenario, verbrauch_ev_anteil: null, verbrauch_flex_anteil: null })}>
          <option value="Min">Min</option><option value="Mittel">Mittel</option><option value="Max">Max</option>
        </select>
      </label>
      <div style={LBL}>Basisjahr: {basisYear} · Zieljahr: {target} · 15 Minuten</div>
      {!weatherYearsConfirmed && <div style={WARN}>Verfügbare Wetterjahre noch nicht bestätigt. Gekoppelte Simulation erst nach Datenprüfung.</div>}
      {weatherYearsConfirmed && !csvWeatherYears.includes(basisYear) && <div style={WARN}>Für dieses Basisjahr fehlen passende Erzeugungsdaten. Bitte ein verfügbares Wetterjahr wählen.</div>}
      {loading && <div style={{ fontSize: 11.5 }}>Prüfe Verbrauchs-CSV …</div>}
      {error && <div role="alert" style={ERR}>{error}</div>}
      {k && isNum(evShare) && isNum(flexShare) && evTwh !== undefined && (
        <>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}><strong>Gesamtverbrauch</strong><strong>{f2(k.gesamt_twh)} TWh</strong></div>
          <SliderRow label="EV-Anteil am Gesamtverbrauch" value={evShare * 100} min={0} max={maxEvPct} step={0.01} unit="%" onChange={(v) => onPatch({ verbrauch_ev_anteil: v / 100 })} />
          {evTooHigh && <div role="alert" style={ERR}>EV-Anteil zu hoch für dieses WP-Profil. Maximum {f2(maxEvPct)} %. EV-Anteil reduzieren oder CSV-Standardwerte laden.</div>}
          <SliderRow label="Flexibler EV-Anteil" value={flexShare * 100} min={0} max={100} step={1} unit="%" onChange={(v) => onPatch({ verbrauch_flex_anteil: v / 100 })} />
          <button type="button" style={BTN} onClick={() => onPatch({ verbrauch_ev_anteil: null, verbrauch_flex_anteil: null })}>EV-Standardwerte aus CSV</button>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5, fontSize: 11.5 }}>
            <span>EV: <strong>{f2(evTwh)} TWh</strong></span>
            <span>{wpOk ? "Rest ohne EV & WP" : "Rest inkl. WP"}: <strong>{evTooHigh ? "—" : f2(k.gesamt_twh - evTwh - (wpTwh ?? 0)) + " TWh"}</strong></span>
            <span>EV flexibel: <strong>{f2(evTwh * flexShare)} TWh</strong></span>
            <span>EV unflexibel: <strong>{f2(evTwh * (1 - flexShare))} TWh</strong></span>
            <span>Lastspitze: <strong>{f2(k.lastspitze_gw)} GW</strong></span>
            <span>Intervalle: <strong>{f0(k.intervalle)}</strong></span>
          </div>
          <div style={{ background: "#f5f3ff", border: "1px solid #ddd6fe", borderRadius: 8, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 5 }}>
            <strong style={{ color: "#6d28d9", fontSize: 12.5 }}>Wärmepumpen{wpOk ? " · TLP " + basisYear : ""}</strong>
            {wpOk ? (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", fontSize: 12 }}>
                  <span>Jahresstromverbrauch</span><strong style={{ color: "#6d28d9", fontSize: 16 }}>{f2(wpTwh!)} TWh</strong>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5, fontSize: 11.5 }}>
                  <span>Anlagen: <strong>{f2(k.wp_anzahl! / 1e6)} Mio.</strong></span>
                  <span>JAZ: <strong>{f2(k.wp_jaz!)}</strong></span>
                  <span>Wärmebedarf: <strong>{f0(k.wp_waermebedarf_kwh_pro_wp!)} kWh/a je WP</strong></span>
                  <span>WP-Lastspitze: <strong>{f2(k.wp_lastspitze_gw!)} GW</strong></span>
                </div>
                <span style={{ fontSize: 11, color: "#5b21b6" }}>Parameter aus wp_parameter.csv. Temperaturprofil: DWD München-Stadt als regionale Referenz. WP-UTC-Raster geprüft.</span>
              </>
            ) : (
              <span style={LBL}>{k.wp_verfuegbar === true ? "WP-Kennzahlen unvollständig. Bitte CSV-Daten prüfen." : "Kein separates WP-Profil für " + basisYear + ". Wetterprofile nur für 2019 und 2025 vorhanden; Wärmepumpen bleiben im Restverbrauch enthalten."}</span>
            )}
          </div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Jahressumme und Intervallanzahl geprüft. Dieses Profil wird im Netzlastmodul angezeigt.</div>
        </>
      )}
      <div style={{ fontSize: 11, color: "#64748b" }}>EV und verfügbare WP-Profile sind Anteile des Gesamtverbrauchs. Industrie-H₂ bleibt im Rest enthalten. Keine zusätzliche Addition oder Lastverschiebung im CSV-Modus.</div>
    </>
  );
}
