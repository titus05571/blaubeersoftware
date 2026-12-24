import * as d3 from "d3";
import { unpackBinaryFromDuckDb, type DbMetaResponse } from "../baseline-analysis/smardDataModel";
import { getCachedEngineResource } from "../../shared/engineResourceCache";

export type PresetKey =
  | "2025"
  | "min_2030"
  | "mittel_2030"
  | "max_2030"
  | "min_2045"
  | "mittel_2045"
  | "max_2045"
  | "custom";

export type UnitMode = "powerGw" | "energyMwh";

export type NetzlastPackage = {
  id: Exclude<PresetKey, "2025" | "custom">;
  name: string;
  shortLabel: string;
  targetTwh: number;
  eeInfoGw: string;
};

export type CsvMetadata = {
  baseYearTwh: number;
  minTwh: number;
  mittelTwh: number;
  maxTwh: number;
  sfMin: number;
  sfMittel: number;
  sfMax: number;
  packages: NetzlastPackage[];
};

export type ParsedNetzlastData = {
  count: number;
  sourceLabel: string;
  starts: Float64Array;
  ends: Float64Array;
  load2025Mwh: Float64Array;
  csvMin2030Mwh: Float64Array | null;
  csvMittel2030Mwh: Float64Array | null;
  csvMax2030Mwh: Float64Array | null;
  sumLoaded2025Twh: number;
  peakIdx: number;
  meta: CsvMetadata;
};

export type ScenarioSetting = {
  preset: PresetKey;
  targetTwh: number;
};

export type EvaluatedScenario = {
  label: string;
  targetTwh: number;
  sf: number;
  seriesMwh: Float64Array;
  peakMwh: number;
  peakGw: number;
  deltaVs2025Twh: number;
  deltaVs2025Pct: number;
  eeInfoGw?: string;
};

const parseDeDateTime = d3.utcParse("%d.%m.%Y %H:%M");
const parseDeDateTimeSec = d3.utcParse("%d.%m.%Y %H:%M:%S");
const parseIsoDateTime = d3.utcParse("%Y-%m-%d %H:%M");

function parseTimestamp(raw: string | undefined): Date | null {
  const t = raw?.trim();
  if (!t) return null;
  return parseDeDateTime(t) ?? parseDeDateTimeSec(t) ?? parseIsoDateTime(t) ?? (Number.isFinite(Date.parse(t)) ? new Date(t) : null);
}

function parseDeFloat(raw: string | undefined): number | null {
  const t = raw?.trim();
  if (!t || t === "-" || t === "–" || t === "—") return null;
  const n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function findColumn(columns: string[], candidates: string[]): string | undefined {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const exactMap = new Map(columns.map((c) => [norm(c), c]));
  for (const cand of candidates) {
    const hit = exactMap.get(norm(cand));
    if (hit !== undefined) return hit;
  }
  for (const cand of candidates) {
    const nc = norm(cand);
    const found = columns.find((c) => norm(c).startsWith(nc));
    if (found !== undefined) return found;
  }
  return undefined;
}

function buildDefaultPackages(min30: number, mittel30: number, max30: number, ms4List: { scenario_id: string; name: string; p_inst_neu_mw: Record<string, number> }[]): NetzlastPackage[] {
  const twhMap: Record<string, { twh: number; short: string; fallbackName: string }> = {
    min_2030: { twh: min30, short: "2030 Min", fallbackName: "2030 — Min (Langsam)" },
    mittel_2030: { twh: mittel30, short: "2030 Mittel (EEG)", fallbackName: "2030 — Mittel (Plan / EEG)" },
    max_2030: { twh: max30, short: "2030 Max", fallbackName: "2030 — Max (Schnell)" },
    min_2045: { twh: 900, short: "2045 Min", fallbackName: "2045 — Min (Langsam)" },
    mittel_2045: { twh: 1050, short: "2045 Mittel", fallbackName: "2045 — Mittel (Plan)" },
    max_2045: { twh: 1267, short: "2045 Max", fallbackName: "2045 — Max (Schnell)" },
  };

  const keys: Exclude<PresetKey, "2025" | "custom">[] = ["min_2030", "mittel_2030", "max_2030", "min_2045", "mittel_2045", "max_2045"];
  return keys.map((k) => {
    const found = ms4List.find((x) => x.scenario_id === k);
    const p = found?.p_inst_neu_mw;
    const eeInfo = p
      ? "PV " + String(Math.round((p.pv ?? 0) / 1000)) + " · Wind " + String(Math.round(((p.wind_onshore ?? 0) + (p.wind_offshore ?? 0)) / 1000)) + " GW"
      : "";
    return {
      id: k,
      name: found?.name ?? twhMap[k].fallbackName,
      shortLabel: twhMap[k].short,
      targetTwh: twhMap[k].twh,
      eeInfoGw: eeInfo,
    };
  });
}

export async function fetchNetzlastFromDuckDb(engineUrl: string): Promise<ParsedNetzlastData | null> {
  return getCachedEngineResource(engineUrl, "netzlast-source", () => loadNetzlastFromDuckDb(engineUrl));
}

async function loadNetzlastFromDuckDb(engineUrl: string): Promise<ParsedNetzlastData | null> {
  let ms4List: { scenario_id: string; name: string; p_inst_neu_mw: Record<string, number> }[] = [];
  try {
    const ms4Res = await fetch(engineUrl + "/ms4/scenarios");
    if (ms4Res.ok) ms4List = (await ms4Res.json()).scenarios || [];
  } catch {
    // Fallback Namen
  }

  try {
    const csvRes = await fetch(engineUrl + "/netzlast/raw");
    if (csvRes.ok) {
      return parseNetzlastCsv(await csvRes.text(), "01-raw/01_Netzlast.csv", ms4List);
    }
  } catch {
    // Fallback DuckDB
  }

  const metaRes = await fetch(engineUrl + "/ist-analyse/meta?nuclear_zero_rule=true");
  if (!metaRes.ok) return null;
  const meta: DbMetaResponse = await metaRes.json();
  if (!meta.loaded || meta.count === 0) return null;

  const binRes = await fetch(engineUrl + "/ist-analyse/binary?nuclear_zero_rule=true");
  if (!binRes.ok) return null;
  const raw = unpackBinaryFromDuckDb(await binRes.arrayBuffer(), meta);
  const targetYear = raw.availableYears.includes(2025) ? 2025 : raw.availableYears.filter((y) => y <= 2025).slice(-1)[0] ?? raw.availableYears[0];

  const idxs: number[] = [];
  for (let i = 0; i < raw.count; i += 1) {
    if (new Date(raw.starts[i]).getUTCFullYear() === targetYear) idxs.push(i);
  }
  if (idxs.length === 0) return null;

  const n = idxs.length;
  const starts = new Float64Array(n);
  const ends = new Float64Array(n);
  const load2025Mwh = new Float64Array(n);
  const sourceLoads = raw.hasConsumption ? raw.consumptionTotals : raw.generationTotals;

  let sumMwh = 0;
  let peakVal = -Infinity;
  let peakIdx = 0;
  for (let k = 0; k < n; k += 1) {
    const i = idxs[k];
    const v = sourceLoads[i];
    starts[k] = raw.starts[i];
    ends[k] = raw.ends[i];
    load2025Mwh[k] = v;
    sumMwh += v;
    if (v > peakVal) {
      peakVal = v;
      peakIdx = k;
    }
  }

  const baseYearTwh = sumMwh / 1_000_000;
  const safeBase = Math.max(1e-9, baseYearTwh);
  return {
    count: n,
    sourceLabel: "DuckDB Parquet (Basisjahr " + String(targetYear) + ")",
    starts,
    ends,
    load2025Mwh,
    csvMin2030Mwh: null,
    csvMittel2030Mwh: null,
    csvMax2030Mwh: null,
    sumLoaded2025Twh: baseYearTwh,
    peakIdx,
    meta: {
      baseYearTwh,
      minTwh: 516,
      mittelTwh: 609,
      maxTwh: 722,
      sfMin: 516 / safeBase,
      sfMittel: 609 / safeBase,
      sfMax: 722 / safeBase,
      packages: buildDefaultPackages(516, 609, 722, ms4List),
    },
  };
}

export function parseNetzlastCsv(
  text: string,
  fileName = "01_Netzlast.csv",
  ms4List: { scenario_id: string; name: string; p_inst_neu_mw: Record<string, number> }[] = []
): ParsedNetzlastData {
  const rows = d3.dsvFormat(";").parse(text.replace(/^\uFEFF/, ""));
  const cols = rows.columns;

  const tsCol = findColumn(cols, ["Datum von", "Zeitstempel"]);
  const baseCol = findColumn(cols, ["Netzlast [MWh]", "Netzlast_2025 [MWh]", "Netzlast_2025", "Gesamt (Netzlast)"]);
  const min2030Col = findColumn(cols, ["Netzlast_2030_Min[MWh]", "Netzlast_2030_Min [MWh]", "Netzlast_2030_Min"]);
  const mittel2030Col = findColumn(cols, ["Netzlast_2030_Mittelwert [MWh]", "Netzlast_2030_Mittelwert[MWh]", "Netzlast_2030_Mittel"]);
  const max2030Col = findColumn(cols, ["Netzlast_2030_Max[MWh]", "Netzlast_2030_Max [MWh]", "Netzlast_2030_Max"]);

  const metaBaseTwhCol = findColumn(cols, ["GesamtJahresverbrauch 2025 Smard_Daten[TWh]", "Netzlast_2025_TWh"]);
  const metaMinTwhCol = findColumn(cols, ["Min_Nettoverbrauch[TWh]", "Min_Nettoverbrauch [TWh]"]);
  const metaMittelTwhCol = findColumn(cols, ["Mittelwert_Nettoverbrauch", "Mittelwert_Nettoverbrauch [TWh]"]);
  const metaMaxTwhCol = findColumn(cols, ["Max_ Nettoverbrauch [TWh]", "Max_Nettoverbrauch [TWh]", "Max_Nettoverbrauch[TWh]"]);
  const metaSfMinCol = findColumn(cols, ["Skalierungsfaktor_min"]);
  const metaSfMittelCol = findColumn(cols, ["Skalierungsfaktor_Mittelwert"]);
  const metaSfMaxCol = findColumn(cols, ["Skalierungsfaktor_max"]);

  if (!tsCol || !baseCol) throw new Error("Pflichtspalten nicht gefunden.");

  type RawEntry = { startMs: number; baseMwh: number; minMwh: number | null; mittelMwh: number | null; maxMwh: number | null };
  const entries: RawEntry[] = [];
  let rawBaseYearTwh: number | null = null;
  let rawMinTwh: number | null = null;
  let rawMittelTwh: number | null = null;
  let rawMaxTwh: number | null = null;
  let rawSfMin: number | null = null;
  let rawSfMittel: number | null = null;
  let rawSfMax: number | null = null;

  for (const r of rows) {
    if (rawBaseYearTwh === null && metaBaseTwhCol) rawBaseYearTwh = parseDeFloat(r[metaBaseTwhCol]);
    if (rawMinTwh === null && metaMinTwhCol) rawMinTwh = parseDeFloat(r[metaMinTwhCol]);
    if (rawMittelTwh === null && metaMittelTwhCol) rawMittelTwh = parseDeFloat(r[metaMittelTwhCol]);
    if (rawMaxTwh === null && metaMaxTwhCol) rawMaxTwh = parseDeFloat(r[metaMaxTwhCol]);
    if (rawSfMin === null && metaSfMinCol) rawSfMin = parseDeFloat(r[metaSfMinCol]);
    if (rawSfMittel === null && metaSfMittelCol) rawSfMittel = parseDeFloat(r[metaSfMittelCol]);
    if (rawSfMax === null && metaSfMaxCol) rawSfMax = parseDeFloat(r[metaSfMaxCol]);

    const dt = parseTimestamp(r[tsCol]);
    const baseMwh = parseDeFloat(r[baseCol]);
    if (!dt || baseMwh === null) continue;
    entries.push({
      startMs: dt.getTime(),
      baseMwh,
      minMwh: min2030Col ? parseDeFloat(r[min2030Col]) : null,
      mittelMwh: mittel2030Col ? parseDeFloat(r[mittel2030Col]) : null,
      maxMwh: max2030Col ? parseDeFloat(r[max2030Col]) : null,
    });
  }

  if (entries.length === 0) throw new Error("Keine gültigen Zeilen erkannt.");
  entries.sort((a, b) => a.startMs - b.startMs);

  const n = entries.length;
  const starts = new Float64Array(n);
  const ends = new Float64Array(n);
  const load2025Mwh = new Float64Array(n);
  const csvMin2030Mwh = entries.every((e) => e.minMwh !== null) ? new Float64Array(n) : null;
  const csvMittel2030Mwh = entries.every((e) => e.mittelMwh !== null) ? new Float64Array(n) : null;
  const csvMax2030Mwh = entries.every((e) => e.maxMwh !== null) ? new Float64Array(n) : null;

  let sumBase = 0;
  let sumMin = 0;
  let sumMittel = 0;
  let sumMax = 0;
  let peakIdx = 0;
  let peakVal = -Infinity;

  for (let i = 0; i < n; i += 1) {
    const it = entries[i];
    starts[i] = it.startMs;
    ends[i] = it.startMs + 900_000;
    load2025Mwh[i] = it.baseMwh;
    sumBase += it.baseMwh;
    if (it.baseMwh > peakVal) {
      peakVal = it.baseMwh;
      peakIdx = i;
    }
    if (csvMin2030Mwh && it.minMwh !== null) {
      csvMin2030Mwh[i] = it.minMwh;
      sumMin += it.minMwh;
    }
    if (csvMittel2030Mwh && it.mittelMwh !== null) {
      csvMittel2030Mwh[i] = it.mittelMwh;
      sumMittel += it.mittelMwh;
    }
    if (csvMax2030Mwh && it.maxMwh !== null) {
      csvMax2030Mwh[i] = it.maxMwh;
      sumMax += it.maxMwh;
    }
  }

  const sumLoaded2025Twh = sumBase / 1_000_000;
  const impliedBase = rawMittelTwh !== null && rawSfMittel !== null && rawSfMittel > 0 ? rawMittelTwh / rawSfMittel : null;
  const baseYearTwh = n >= 34_000 ? sumLoaded2025Twh : impliedBase ?? rawBaseYearTwh ?? sumLoaded2025Twh;
  const safeBase = Math.max(1e-9, baseYearTwh);

  const minTwh = rawMinTwh ?? (csvMin2030Mwh && n >= 34_000 ? sumMin / 1_000_000 : 516);
  const mittelTwh = rawMittelTwh ?? (csvMittel2030Mwh && n >= 34_000 ? sumMittel / 1_000_000 : 609);
  const maxTwh = rawMaxTwh ?? (csvMax2030Mwh && n >= 34_000 ? sumMax / 1_000_000 : 722);

  return {
    count: n,
    sourceLabel: "CSVd: " + fileName,
    starts,
    ends,
    load2025Mwh,
    csvMin2030Mwh,
    csvMittel2030Mwh,
    csvMax2030Mwh,
    sumLoaded2025Twh,
    peakIdx,
    meta: {
      baseYearTwh,
      minTwh,
      mittelTwh,
      maxTwh,
      sfMin: rawSfMin ?? minTwh / safeBase,
      sfMittel: rawSfMittel ?? mittelTwh / safeBase,
      sfMax: rawSfMax ?? maxTwh / safeBase,
      packages: buildDefaultPackages(minTwh, mittelTwh, maxTwh, ms4List),
    },
  };
}

export function evaluateScenario(data: ParsedNetzlastData, setting: ScenarioSetting, labelPrefix: string): EvaluatedScenario {
  const { count, load2025Mwh, meta } = data;
  const safeBase = Math.max(1e-9, meta.baseYearTwh);
  const pkg = meta.packages.find((p) => p.id === setting.preset);

  let sf: number;
  let sourceArr: Float64Array | null = null;
  let presetName: string;

  if (setting.preset === "2025") {
    sf = 1;
    sourceArr = load2025Mwh;
    presetName = "Basis 2025";
  } else if (setting.preset === "min_2030") {
    sf = meta.sfMin;
    sourceArr = data.csvMin2030Mwh;
    presetName = pkg?.name ?? "2030 — Min (Langsam)";
  } else if (setting.preset === "mittel_2030") {
    sf = meta.sfMittel;
    sourceArr = data.csvMittel2030Mwh;
    presetName = pkg?.name ?? "2030 — Mittel (Plan / EEG)";
  } else if (setting.preset === "max_2030") {
    sf = meta.sfMax;
    sourceArr = data.csvMax2030Mwh;
    presetName = pkg?.name ?? "2030 — Max (Schnell)";
  } else if (pkg) {
    sf = pkg.targetTwh / safeBase;
    presetName = pkg.name;
  } else {
    sf = setting.targetTwh / safeBase;
    presetName = "Eigener Wert";
  }

  const seriesMwh = new Float64Array(count);
  let peakMwh = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const val = sourceArr ? sourceArr[i] : load2025Mwh[i] * sf;
    seriesMwh[i] = val;
    if (val > peakMwh) peakMwh = val;
  }

  const deltaVs2025Twh = setting.targetTwh - meta.baseYearTwh;
  return {
    label: labelPrefix ? labelPrefix + ": " + presetName : presetName,
    targetTwh: setting.targetTwh,
    sf,
    seriesMwh,
    peakMwh,
    peakGw: (peakMwh * 4) / 1000,
    deltaVs2025Twh,
    deltaVs2025Pct: (deltaVs2025Twh / safeBase) * 100,
    eeInfoGw: pkg?.eeInfoGw,
  };
}

export function strokeTimeSeries(
  ctx: CanvasRenderingContext2D,
  values: Float64Array,
  unitFactor: number,
  start: number,
  winLen: number,
  pw: number,
  xPos: (idx: number) => number,
  yPos: (val: number) => number
) {
  const end = start + winLen;
  ctx.beginPath();
  if (winLen <= pw * 2) {
    for (let i = start; i < end; i += 1) {
      if (i === start) ctx.moveTo(xPos(i), yPos(values[i] * unitFactor));
      else ctx.lineTo(xPos(i), yPos(values[i] * unitFactor));
    }
  } else {
    const cols = Math.max(1, Math.floor(pw));
    for (let c = 0; c < cols; c += 1) {
      const i0 = start + Math.floor((c / cols) * winLen);
      const i1 = Math.min(end, Math.max(i0 + 1, start + Math.floor(((c + 1) / cols) * winLen)));
      let vMin = Infinity;
      let vMax = -Infinity;
      for (let i = i0; i < i1; i += 1) {
        const v = values[i] * unitFactor;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
      }
      const px = xPos(i0);
      if (c === 0) ctx.moveTo(px, yPos(vMax));
      else ctx.lineTo(px, yPos(vMax));
      if (Math.abs(yPos(vMin) - yPos(vMax)) > 0.5) ctx.lineTo(px, yPos(vMin));
    }
  }
  ctx.stroke();
}
