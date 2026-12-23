import { H2 } from "@blueprintjs/core";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import * as d3 from "d3";
import ScenarioBadge from "../../components/layout/ScenarioBadge";
import { fileNameFromPath, saveCanvasPngWithDialog, saveCsvWithDialog } from "../../shared/fileExport";
import { FONT } from "../baseline-analysis/smardDataModel";
import type { ScenarioRecord } from "../scenario-studio/ScenarioStudioView";
import { strokeTimeSeries, type UnitMode } from "./netzlastModel";

type Variant = "Min" | "Mittel" | "Max";
type Summary = { zieljahr: number; basisjahr: number; szenario: Variant; intervalle: number; gesamt_twh: number; ev_anteil: number; flex_anteil: number; lastspitze_gw: number; zeitstempel_geprueft: boolean;
  wp_verfuegbar?: boolean; wp_twh?: number | null; wp_lastspitze_gw?: number | null;
  rest_ohne_wp_twh?: number | null; wp_profiljahr?: number | null; wp_zeitstempel_geprueft?: boolean;
};
const BASE_COMPONENTS = { gesamt_mwh: "Gesamtverbrauch", ev_mwh: "EV-Verbrauch", rest_mwh: "Restverbrauch inkl. WP", ev_flex_mwh: "EV flexibel", ev_unflex_mwh: "EV unflexibel" } as const;
const COMPONENTS = { ...BASE_COMPONENTS, wp_mwh: "Wärmepumpen", rest_ohne_wp_mwh: "Restverbrauch ohne EV & WP" } as const;
type Component = keyof typeof COMPONENTS;
const SECTOR_COLORS: Record<Component, string> = {
  gesamt_mwh: "#1d4ed8", rest_mwh: "#64748b", ev_mwh: "#0f766e",
  ev_flex_mwh: "#16a34a", ev_unflex_mwh: "#d97706", wp_mwh: "#7c3aed", rest_ohne_wp_mwh: "#64748b",
};
const localShortDate = new Intl.DateTimeFormat("de-DE", {
  timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit",
  hour: "2-digit", minute: "2-digit",
});
const localFullDate = new Intl.DateTimeFormat("de-DE", {
  timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric",
  hour: "2-digit", minute: "2-digit", timeZoneName: "short",
});
type BaseComponent = keyof typeof BASE_COMPONENTS;
type WpComponent = "wp_mwh" | "rest_ohne_wp_mwh";
type Profile = { kennzahlen: Summary } & Record<BaseComponent, Float64Array> & Partial<Record<WpComponent, Float64Array>>;
const variants: Variant[] = ["Min", "Mittel", "Max"];
const basisYears = Array.from({length:11}, (_,i)=>2015+i);
const options = [2030, 2045].flatMap(y => variants.map(s => ({ year: y, scenario: s, id: `${y}_${s}`, label: `${y} ${s}` })));
const M = { left: 72, right: 32, top: 26, bottom: 38 };
const shortDate = d3.utcFormat("%d.%m. %H:%M");
const fullDate = d3.utcFormat("%d.%m.%Y %H:%M");
const f2 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const CARD: CSSProperties = { background: "#ffffff", borderRadius: 10, border: "1px solid #e2e8f0", padding: "10px 14px" };
const BTN: CSSProperties = { padding: "4px 9px", fontSize: 11.5, fontFamily: FONT, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", color: "#1e293b", cursor: "pointer" };
const TAB: CSSProperties = { ...BTN, background: "#eff6ff", borderColor: "#93c5fd", color: "#1d4ed8", fontWeight: 700 };
const sum = (values: Float64Array) => values.reduce((a,b) => a+b, 0);
const peak = (values: Float64Array) => values.reduce((a,b) => Math.max(a,b), 0);
const intervals = (year: number) => (Date.UTC(year+1,0,1)-Date.UTC(year,0,1))/900000;

async function json(url: string, signal: AbortSignal) {
  const res = await fetch(url, { signal });
  const body = await res.json();
  if (!res.ok) throw new Error(typeof body?.detail === "string" ? body.detail : `HTTP ${res.status}`);
  return body;
}

// Read the same endpoint used by the scenario simulator. Never scale the CSV twice.
export async function fetchCsvNetzlast(engineUrl: string, year: number, basis: number, variant: Variant, ev: number | undefined, flex: number | undefined, signal: AbortSignal): Promise<Profile> {
  const q = new URLSearchParams({ zieljahr: String(year), basisjahr: String(basis), szenario: variant });
  if (ev !== undefined) q.set("ev_anteil", String(ev));
  if (flex !== undefined) q.set("flex_anteil", String(flex));
  const raw = await json(engineUrl + "/verbrauch/profil?" + q, signal);
  const k: Summary = raw.kennzahlen;
  if (!k || k.zieljahr !== year || k.basisjahr !== basis || k.szenario !== variant || k.intervalle !== intervals(basis)) throw new Error("Verbrauchsprofil: falsches Szenario oder Intervallzahl.");
  const arrays = {} as Record<BaseComponent, Float64Array>;
  for (const name of Object.keys(BASE_COMPONENTS) as BaseComponent[]) {
    const values = raw[name];
    if (!Array.isArray(values) || values.length !== k.intervalle || values.some(v => typeof v !== "number" || !Number.isFinite(v) || v < 0)) throw new Error("Ungültige Verbrauchswerte: " + name);
    arrays[name] = Float64Array.from(values);
  }
  for (let i=0; i<k.intervalle; i++) {
    if (Math.abs(arrays.gesamt_mwh[i]-arrays.ev_mwh[i]-arrays.rest_mwh[i]) > 1e-6 || Math.abs(arrays.ev_mwh[i]-arrays.ev_flex_mwh[i]-arrays.ev_unflex_mwh[i]) > 1e-6) throw new Error("Energiebilanz verletzt, Intervall " + i);
  }
  if (!Number.isFinite(k.gesamt_twh) || !Number.isFinite(k.lastspitze_gw) || Math.abs(sum(arrays.gesamt_mwh)/1e6-k.gesamt_twh)>1e-6 || Math.abs(peak(arrays.gesamt_mwh)*.004-k.lastspitze_gw)>1e-6) throw new Error("Kennzahlen stimmen nicht mit Zeitreihe überein.");
  const wpArrays: Partial<Record<WpComponent, Float64Array>> = {};
  if (k.wp_verfuegbar === true) {
    if (k.wp_profiljahr !== basis || k.wp_zeitstempel_geprueft !== true || (basis !== 2019 && basis !== 2025))
      throw new Error("WP-Profil: Basisjahr oder UTC-Raster ungültig.");
    for (const name of ["wp_mwh","rest_ohne_wp_mwh"] as WpComponent[]) {
      const vals = raw[name];
      if (!Array.isArray(vals) || vals.length !== k.intervalle || vals.some(v=>typeof v!=="number"||!Number.isFinite(v)||v<0))
        throw new Error("Ungültige Wärmepumpen-Aufteilung: "+name);
      wpArrays[name] = Float64Array.from(vals);
    }
    const wp=wpArrays.wp_mwh!, rest=wpArrays.rest_ohne_wp_mwh!;
    for(let i=0;i<k.intervalle;i++) {
      if(Math.abs(arrays.gesamt_mwh[i]-arrays.ev_mwh[i]-wp[i]-rest[i])>1e-6 ||
         Math.abs(arrays.rest_mwh[i]-wp[i]-rest[i])>1e-6)
        throw new Error("WP-Energiebilanz verletzt, Intervall "+i);
    }
    if(typeof k.wp_twh!=="number"||!Number.isFinite(k.wp_twh)||typeof k.wp_lastspitze_gw!=="number"||!Number.isFinite(k.wp_lastspitze_gw)
       ||typeof k.rest_ohne_wp_twh!=="number"||!Number.isFinite(k.rest_ohne_wp_twh)
       ||Math.abs(sum(wp)/1e6-k.wp_twh)>1e-6||Math.abs(peak(wp)*.004-k.wp_lastspitze_gw)>1e-6
       ||Math.abs(sum(rest)/1e6-k.rest_ohne_wp_twh)>1e-6)
      throw new Error("WP-Kennzahlen stimmen nicht mit Zeitreihe überein.");
  }
  return { kennzahlen: k, ...arrays, ...wpArrays };
}

export default function CsvNetzlastView({ engineUrl, scenario, onEditInStudio, onReady }: { engineUrl: string; scenario: ScenarioRecord; onEditInStudio: () => void; onReady?: () => void }) {
  const p = scenario.params;
  const saved = scenario.result.verbrauch;
  const [year, setYear] = useState<2030 | 2045>(() => p.target_year >= 2045 ? 2045 : 2030);
  const [basis, setBasis] = useState(() => basisYears.includes(p.verbrauch_basisjahr ?? p.weather_year) ? (p.verbrauch_basisjahr ?? p.weather_year) : 2025);
  const [variant, setVariant] = useState<Variant>(() => variants.includes(p.verbrauch_szenario as Variant) ? p.verbrauch_szenario as Variant : "Mittel");
  // Use the effective shares from the saved simulation, not changing defaults.
  const ev = saved?.ev_anteil ?? p.verbrauch_ev_anteil ?? undefined;
  const flex = saved?.flex_anteil ?? p.verbrauch_flex_anteil ?? undefined;
  const key = `${year}_${variant}`;
  const mainKey = `${engineUrl}|${p.scenario_id}|${basis}|${key}|${ev}|${flex}|${saved?.gesamt_twh}|${saved?.lastspitze_gw}|${saved?.wp_twh}`;
  const [mainState,setMain] = useState<{key:string; data?:Profile; error?:string} | null>(null);
  const [compareId,setCompareId] = useState("2030_Min");
  const [compareState,setCompare] = useState<{key:string; data?:Profile; error?:string} | null>(null);
  const [summaries,setSummaries] = useState<{key:string; rows:Summary[]; errors:string[]} | null>(null);
  const [component,setComponent] = useState<Component>("gesamt_mwh");
  const [unitMode,setUnitMode] = useState<UnitMode>("powerGw");
  const [tab,setTab] = useState<"timeseries"|"comparison"|"sectors"|"basis">("timeseries");
  const [scenarioMetric,setScenarioMetric] = useState<"energy"|"peak">("energy");
  const [basisCompareId,setBasisCompareId] = useState(key);
  const [sectorFocus,setSectorFocus] = useState<"all"|"ev"|"wp">("all");
  const [winQ,setWinQ] = useState(672);
  const [start,setStart] = useState(0);
  const [peakFocus,setPeakFocus] = useState(false);
  const [hover,setHover] = useState<{x:number;y:number;w:number;h:number}|null>(null);
  const [exportMessage,setExportMessage] = useState("");
  const [exporting,setExporting] = useState(false);
  const canvasRef=useRef<HTMLCanvasElement>(null), wrapRef=useRef<HTMLDivElement>(null);
  const cmp = options.find(o=>o.id===compareId)!;
  const basisCompare = options.find(o=>o.id===basisCompareId) ?? options[1];
  const barGraph = tab==="comparison"||tab==="basis";
  const barMetric = tab==="basis" ? "peak" : scenarioMetric;
  const barUnit = barMetric==="peak"?" GW":" TWh";
  const cmpKey = `${engineUrl}|${basis}|${compareId}`;
  const summaryKey = `${engineUrl}|${basis}`;
  const main = mainState?.key===mainKey ? mainState.data : undefined;
  const comparison = compareState?.key===cmpKey ? compareState.data : undefined;
  const currentSummaries = summaries?.key===summaryKey ? summaries : undefined;
  useEffect(()=>{
    if(mainState?.key===mainKey&&(mainState.data||mainState.error))onReady?.();
  },[mainState,mainKey,onReady]);
  useEffect(()=>{setBasisCompareId(key);},[key]);
  useEffect(()=>{
    setYear(p.target_year >= 2045 ? 2045 : 2030);
    setBasis(basisYears.includes(p.verbrauch_basisjahr ?? p.weather_year) ? (p.verbrauch_basisjahr ?? p.weather_year) : 2025);
    setVariant(variants.includes(p.verbrauch_szenario as Variant) ? p.verbrauch_szenario as Variant : "Mittel");
  },[p.scenario_id,p.target_year,p.weather_year,p.verbrauch_basisjahr,p.verbrauch_szenario]);

  useEffect(()=>{
    const controller=new AbortController();
    fetchCsvNetzlast(engineUrl,year,basis,variant,ev,flex,controller.signal).then(data=>{
      if (saved?.gesamt_twh !== undefined && Math.abs(data.kennzahlen.gesamt_twh-saved.gesamt_twh)>0.01) throw new Error("CSV-Daten stimmen nicht mit dem gespeicherten Verbrauchsergebnis überein.");
      if (saved?.lastspitze_gw !== undefined && Math.abs(data.kennzahlen.lastspitze_gw-saved.lastspitze_gw)>1e-5) throw new Error("CSV-Daten stimmen nicht mit der gespeicherten Lastspitze überein.");
      if (!controller.signal.aborted) { setMain({key:mainKey,data}); setPeakFocus(false); setWinQ(672); const arr=data.gesamt_mwh; let idx=0; for(let i=1;i<arr.length;i++) if(arr[i]>arr[idx]) idx=i; setStart(Math.max(0,Math.min(arr.length-672,idx-336))); }
    }).catch(err=>{if(!controller.signal.aborted)setMain({key:mainKey,error:String(err)});});
    return ()=>controller.abort();
  },[mainKey]);
  useEffect(()=>{
    const controller=new AbortController();
    fetchCsvNetzlast(engineUrl,cmp.year,basis,cmp.scenario,undefined,undefined,controller.signal).then(data=>{if(!controller.signal.aborted)setCompare({key:cmpKey,data});}).catch(err=>{if(!controller.signal.aborted)setCompare({key:cmpKey,error:String(err)});});
    return ()=>controller.abort();
  },[cmpKey]);
  useEffect(()=>{
    const controller=new AbortController();
    Promise.allSettled([2030,2045].map(async y=>{
      const r=await json(engineUrl+"/verbrauch/validierung?zieljahr="+y,controller.signal);
      if(!Array.isArray(r.szenarien))throw new Error("Ungültige Validierungsantwort " + y);
      const rows:Summary[]=r.szenarien;
      const keys=new Set(rows.map(s=>s.basisjahr+"_"+s.szenario));
      if(rows.length!==33||!basisYears.every(b=>variants.every(v=>keys.has(b+"_"+v)))
        ||rows.some(s=>s.zieljahr!==y||!basisYears.includes(s.basisjahr)||!variants.includes(s.szenario)
          ||s.intervalle!==intervals(s.basisjahr)||!Number.isFinite(s.gesamt_twh)||s.gesamt_twh<=0
          ||!Number.isFinite(s.lastspitze_gw)||s.lastspitze_gw<0))throw new Error("Unvollständige Szenarien " + y);
      return rows;
    })).then(results=>{if(!controller.signal.aborted)setSummaries({key:summaryKey,rows:results.flatMap(r=>r.status==="fulfilled"?r.value:[]),errors:results.flatMap(r=>r.status==="rejected"?[String(r.reason)]:[])});});
    return ()=>controller.abort();
  },[summaryKey]);

  const wpAvailable=!!main && main.kennzahlen.wp_verfuegbar===true && !!main.wp_mwh && !!main.rest_ohne_wp_mwh;
  const restComponent: Component = wpAvailable ? "rest_ohne_wp_mwh" : "rest_mwh";
  const componentOptions: Component[] = ["gesamt_mwh",restComponent,"ev_mwh","ev_flex_mwh","ev_unflex_mwh",...(wpAvailable?["wp_mwh" as const]:[])];
  const activeComponent: Component = componentOptions.includes(component) ? component : (component==="rest_mwh"||component==="rest_ohne_wp_mwh"?restComponent:"gesamt_mwh");
  const activeSectorFocus = sectorFocus==="wp"&&!wpAvailable?"all":sectorFocus;
  const values=main?.[activeComponent], cmpValues=comparison?.[activeComponent];
  const count=values?.length??0, win=Math.min(count,winQ), s0=Math.max(0,Math.min(start,count-win));
  const unit=unitMode==="powerGw"?.004:1, unitName=unitMode==="powerGw"?" GW":" MWh";
  // Saved CSV simulations now use a verified physical UTC axis starting at
  // local midnight (CET). Use the actual German clock incl. DST when verified.
  const verifiedAxis = saved?.zeitstempel_geprueft === true;
  const timeAt=(i:number)=>new Date(Date.UTC(basis,0,1)-(verifiedAxis?3600000:0)+i*900000);
  const sectorComponents=useMemo<Component[]>(()=>activeSectorFocus==="ev"
    ? ["ev_mwh","ev_flex_mwh","ev_unflex_mwh"]
    : activeSectorFocus==="wp" ? ["wp_mwh"]
    : [restComponent,"gesamt_mwh","ev_mwh",...(wpAvailable?["wp_mwh" as const]:[]),"ev_flex_mwh","ev_unflex_mwh"],[activeSectorFocus,restComponent,wpAvailable]);
  const plotLines=useMemo(()=>{
    if(!main||!values||tab==="comparison"||tab==="basis")return [];
    if(tab==="sectors")return sectorComponents.flatMap(c=>{
      const data=main[c];
      return data?[{label:COMPONENTS[c],data,color:SECTOR_COLORS[c],width:c==="gesamt_mwh"||c==="ev_mwh"||c==="wp_mwh"?2.2:1.75}]:[];
    });
    const first={label:year+" "+variant+" (aktiv)",data:values,color:"#2563eb",width:2.2};
    return cmpValues?[{label:cmp.label+" (Vergleich)",data:cmpValues,color:"#ea580c",width:1.9},first]:[first];
  },[main,values,cmpValues,tab,sectorComponents,year,variant,cmp.label]);
  const peakComponent: Component = tab==="sectors" ? (activeSectorFocus==="ev"?"ev_mwh":activeSectorFocus==="wp"?"wp_mwh":"gesamt_mwh") : activeComponent;
  const focusValues=main?.[peakComponent];
  const bars=useMemo(()=>options.flatMap(o=>{
    const s=currentSummaries?.rows.find(r=>r.zieljahr===o.year&&r.szenario===o.scenario&&r.basisjahr===basis);
    return s?[{id:o.id,label:o.label,k:s,active:o.id===key}]:[];
  }),[currentSummaries,basis,key]);
  const basisBars=useMemo(()=>basisYears.flatMap(b=>{
    const s=currentSummaries?.rows.find(r=>r.zieljahr===basisCompare.year&&r.szenario===basisCompare.scenario&&r.basisjahr===b);
    return s?[{id:String(b),label:String(b),k:s,active:b===basis}]:[];
  }),[currentSummaries,basisCompare,basis]);
  const chartBars=tab==="basis"?basisBars:bars;
  const basisExtremes=useMemo(()=>{
    if(basisBars.length!==basisYears.length)return null;
    const min=basisBars.reduce((a,b)=>a.k.lastspitze_gw<=b.k.lastspitze_gw?a:b);
    const max=basisBars.reduce((a,b)=>a.k.lastspitze_gw>=b.k.lastspitze_gw?a:b);
    return {min,max,delta:max.k.lastspitze_gw-min.k.lastspitze_gw};
  },[basisBars]);
  const activePeak=useMemo(()=>{let idx=0;if(focusValues)for(let i=1;i<focusValues.length;i++)if(focusValues[i]>focusValues[idx])idx=i;return idx;},[focusValues]);
  const peakInWindow=peakFocus&&!barGraph&&!!focusValues&&activePeak>=s0&&activePeak<s0+win;
  const showPeak=()=>{
    if(!focusValues||!count)return;
    const day=Math.min(96,count);
    setWinQ(day);
    setStart(Math.max(0,Math.min(count-day,activePeak-Math.floor(day/2))));
    setPeakFocus(true);
  };
  useEffect(()=>{
    const canvas=canvasRef.current, wrap=wrapRef.current;
    if(!canvas||!wrap||!values)return;
    const ctx=canvas.getContext("2d");if(!ctx)return;
    const draw=()=>{
      const r=wrap.getBoundingClientRect(), w=Math.max(250,r.width), h=Math.max(150,r.height), dpr=Math.min(2,window.devicePixelRatio||1);
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
      const pw=w-M.left-M.right,ph=h-M.top-M.bottom;
      if(pw<=0||ph<=0)return;
      ctx.font="11px "+FONT;
      const barValue=(k:Summary)=>barMetric==="peak"?k.lastspitze_gw:k.gesamt_twh;
      let max=1;
      if(!barGraph){for(const line of plotLines)for(let i=s0;i<s0+win;i++)max=Math.max(max,line.data[i]*unit);}
      else max=Math.max(1,...chartBars.map(b=>barValue(b.k)));
      max*=1.1;const yPos=(v:number)=>M.top+(max-v)/max*ph;
      for(const tk of d3.scaleLinear().domain([0,max]).nice().ticks(5)){const py=yPos(tk);if(py<M.top)continue;ctx.strokeStyle="#e5e7eb";ctx.beginPath();ctx.moveTo(M.left,py);ctx.lineTo(M.left+pw,py);ctx.stroke();ctx.fillStyle="#64748b";ctx.textAlign="right";ctx.fillText(tk.toLocaleString("de-DE")+(barGraph?barUnit:unitName),M.left-8,py+3);}
      if(!barGraph){
        const xPos=(i:number)=>M.left+(i-s0)/Math.max(1,win-1)*pw;
        for(const line of plotLines){
          ctx.strokeStyle=line.color;ctx.lineWidth=line.width;
          strokeTimeSeries(ctx,line.data,unit,s0,win,pw,xPos,yPos);
        }
        if(peakInWindow&&focusValues){
          const px=xPos(activePeak), py=yPos(focusValues[activePeak]*unit);
          ctx.save();
          ctx.strokeStyle="#be123c";ctx.lineWidth=1.5;ctx.setLineDash([5,4]);
          ctx.beginPath();ctx.moveTo(px,M.top);ctx.lineTo(px,M.top+ph);ctx.stroke();
          ctx.setLineDash([]);ctx.fillStyle="#be123c";
          ctx.beginPath();ctx.arc(px,py,5,0,Math.PI*2);ctx.fill();
          ctx.strokeStyle="#fff";ctx.lineWidth=1.5;ctx.stroke();
          ctx.font="700 11px "+FONT;
          ctx.textAlign=px>M.left+pw*.68?"right":"left";
          ctx.fillText("Peak "+f2.format(focusValues[activePeak]*unit)+unitName,
            px+(px>M.left+pw*.68?-9:9),Math.max(M.top+12,py-10));
          ctx.restore();
        }
        ctx.fillStyle="#64748b";ctx.textAlign="center";
        const step=Math.max(1,Math.ceil(win/Math.max(2,Math.floor(pw/105))));
        for(let i=s0;i<s0+win;i+=step)ctx.fillText(verifiedAxis?localShortDate.format(timeAt(i)):shortDate(timeAt(i)),xPos(i),M.top+ph+22);
      }else if(chartBars.length){
        const slot=pw/chartBars.length,bw=Math.min(64,slot*.56);
        chartBars.forEach((b,i)=>{
          const cx=M.left+(i+.5)*slot, value=barValue(b.k),top=yPos(value);
          ctx.fillStyle=b.active?"#2563eb":"#94a3b8";
          ctx.fillRect(cx-bw/2,top,bw,yPos(0)-top);
          ctx.fillStyle="#0f172a";ctx.textAlign="center";ctx.font="700 11px "+FONT;
          if(slot>=48)ctx.fillText(f2.format(value),cx,top-6);
          ctx.font="10.5px "+FONT;
          if(slot>=35||i%2===0)ctx.fillText(b.label,cx,M.top+ph+16);
          if(tab==="comparison"&&slot>=76){
            ctx.fillStyle="#64748b";
            ctx.fillText(barMetric==="peak"?f2.format(b.k.gesamt_twh)+" TWh":"Peak "+f2.format(b.k.lastspitze_gw)+" GW",cx,M.top+ph+30);
          }
        });
      }
    };
    const ro=new ResizeObserver(draw);ro.observe(wrap);draw();return()=>ro.disconnect();
  },[values,plotLines,tab,s0,win,unit,unitName,chartBars,barGraph,barMetric,barUnit,basis,verifiedAxis,peakInWindow,focusValues,activePeak]);
  const tooltip=useMemo(()=>{
    if(!hover||!values)return null;const pw=hover.w-M.left-M.right,ph=hover.h-M.top-M.bottom;
    if(pw<=0||ph<=0||hover.x<M.left||hover.x>M.left+pw||hover.y<M.top||hover.y>M.top+ph)return null;
    const rel=(hover.x-M.left)/pw;
    if(barGraph){
      const b=chartBars[Math.min(chartBars.length-1,Math.floor(rel*chartBars.length))];
      return b?{title:(tab==="basis"?basisCompare.label+" · Basis ":"")+b.label,
        rows:[["Jahresverbrauch",f2.format(b.k.gesamt_twh)+" TWh"],["Spitzenlast",f2.format(b.k.lastspitze_gw)+" GW"]]}:null;
    }
    const i=s0+Math.round(rel*Math.max(0,win-1));
    return {title:verifiedAxis?localFullDate.format(timeAt(i)):fullDate(timeAt(i))+" (Modellraster)",
      rows:plotLines.map(line=>[line.label,f2.format(line.data[i]*unit)+unitName])};
  },[hover,values,plotLines,tab,barGraph,chartBars,basisCompare,s0,win,basis,verifiedAxis,unit,unitName]);

  if(!main||!values)return <div style={{padding:24,fontFamily:FONT}}><ScenarioBadge scenario={scenario} onEditInStudio={onEditInStudio}/><p role={mainState?.key===mainKey&&mainState.error?"alert":undefined}>{mainState?.key===mainKey&&mainState.error?mainState.error:"Lade CSV-Netzlast …"}</p></div>;
  const total=main.kennzahlen.gesamt_twh, evTwh=sum(main.ev_mwh)/1e6;
  const restTwh=sum(main[restComponent]!)/1e6, flexTwh=sum(main.ev_flex_mwh)/1e6, unflexTwh=sum(main.ev_unflex_mwh)/1e6;
  const wpTwh=wpAvailable?sum(main.wp_mwh!)/1e6:undefined;
  const share=(value:number,denom:number)=>denom>0?100*value/denom:0;
  const sectorItems=[
    {label:wpAvailable?"Restverbrauch ohne EV & WP":"Restverbrauch inkl. WP",value:restTwh,color:SECTOR_COLORS.rest_mwh,share:share(restTwh,total),base:"Gesamt"},
    {label:"E-Auto-Verbrauch",value:evTwh,color:SECTOR_COLORS.ev_mwh,share:share(evTwh,total),base:"Gesamt"},
    ...(wpTwh!==undefined?[{label:"Wärmepumpen",value:wpTwh,color:SECTOR_COLORS.wp_mwh,share:share(wpTwh,total),base:"Gesamt"}]:[]),
    {label:"EV flexibel",value:flexTwh,color:SECTOR_COLORS.ev_flex_mwh,share:share(flexTwh,evTwh),base:"EV"},
    {label:"EV unflexibel",value:unflexTwh,color:SECTOR_COLORS.ev_unflex_mwh,share:share(unflexTwh,evTwh),base:"EV"},
  ];
  const exportCsv=async()=>{
    setExporting(true);setExportMessage("");
    try{
      const components:Component[]=["gesamt_mwh","rest_mwh","ev_mwh","ev_flex_mwh","ev_unflex_mwh",...(wpAvailable?["wp_mwh","rest_ohne_wp_mwh"] as Component[]:[])];
      const compareProfile=comparison;
      const headers=["Zeitstempel",...components.map(c=>COMPONENTS[c]+" [MWh/15 min]"),...(compareProfile?components.map(c=>cmp.label+" · "+COMPONENTS[c]+" [MWh/15 min]"):[])];
      const rows:unknown[][]=[headers];
      for(let i=0;i<count;i++){
        rows.push([timeAt(i).toISOString(),...components.map(c=>main[c]?.[i]??""),...(compareProfile?components.map(c=>compareProfile[c]?.[i]??""):[])]);
      }
      const path=await saveCsvWithDialog("Netzlastmodell als CSV speichern","Netzlastmodell_"+basis+"_"+year+"_"+variant+".csv",rows,"netzlast");
      if(path)setExportMessage("CSV gespeichert: "+fileNameFromPath(path));
    }catch(error){setExportMessage(error instanceof Error?error.message:String(error));}
    finally{setExporting(false);}
  };
  const exportPng=async()=>{
    const canvas=canvasRef.current;if(!canvas)return;
    setExporting(true);setExportMessage("");
    try{
      const path=await saveCanvasPngWithDialog("Netzlastdiagramm als PNG speichern","Netzlastmodell_"+basis+"_"+year+"_"+variant+".png",canvas,"netzlast");
      if(path)setExportMessage("PNG gespeichert: "+fileNameFromPath(path));
    }catch(error){setExportMessage(error instanceof Error?error.message:String(error));}
    finally{setExporting(false);}
  };
  const legendItems=barGraph?[
    {label:tab==="basis"?"Aktuelles Basisjahr "+basis:year+" "+variant+" (aktiv)",color:"#2563eb"},
    {label:tab==="basis"?"Weitere Basisjahre":"Weitere Szenarien",color:"#94a3b8"},
  ]:tab==="timeseries"?[...plotLines].reverse():plotLines;
  return <div style={{padding:"12px 20px",height:"100%",boxSizing:"border-box",display:"flex",flexDirection:"column",gap:10,fontFamily:FONT,color:"#0f172a",overflow:"auto"}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:8,flexShrink:0}}>
      <div style={{display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}}><H2 style={{margin:0,fontSize:17}}>Netzlastmodell</H2><ScenarioBadge scenario={scenario} onEditInStudio={onEditInStudio}/></div>
      <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
        <label style={{fontSize:12,color:"#475569"}}>Profilzieljahr: <select value={year} onChange={e=>setYear(Number(e.target.value) as 2030|2045)} style={BTN}><option value={2030}>2030</option><option value={2045}>2045</option></select></label>
        <label style={{fontSize:12,color:"#475569"}}>Szenario: <select value={variant} onChange={e=>setVariant(e.target.value as Variant)} style={BTN}>{variants.map(v=><option key={v} value={v}>{v}</option>)}</select></label>
        <label style={{fontSize:12,color:"#475569"}}>Basisjahr: <select value={basis} onChange={e=>setBasis(Number(e.target.value))} style={BTN}>{basisYears.map(y=><option key={y} value={y}>{y}</option>)}</select></label>
        <label style={{fontSize:12,color:"#475569"}}>Vergleichen mit: <select value={compareId} onChange={e=>setCompareId(e.target.value)} style={BTN}>{options.map(o=><option key={o.id} value={o.id}>{o.label} (Standard)</option>)}</select></label>
        <button type="button" onClick={()=>void exportCsv()} disabled={exporting} style={{...BTN,background:"#2563eb",color:"#fff",borderColor:"#2563eb",opacity:exporting?0.65:1}}>CSV exportieren</button>
        <button type="button" onClick={()=>void exportPng()} disabled={exporting} style={{...BTN,background:"#0f172a",color:"#fff",borderColor:"#0f172a",opacity:exporting?0.65:1}}>PNG exportieren</button>
      </div>
    </div>
    {exportMessage&&<div role="status" style={{fontSize:11,color:"#475569",flexShrink:0}}>{exportMessage}</div>}
    <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10,flexShrink:0}}>
      <div style={CARD}><div style={{fontSize:11,color:"#64748b"}}>Basisjahr {basis} · CSV</div><div style={{fontSize:20,fontWeight:800}}>{count.toLocaleString("de-DE")}</div><div style={{fontSize:11,color:"#64748b"}}>15-Minuten-Intervalle</div></div>
      <div style={{...CARD,background:"#eff6ff",borderColor:"#bfdbfe"}}><div style={{fontSize:11,color:"#1e40af"}}>Szenario-Verbrauch</div><div style={{fontSize:20,fontWeight:800,color:"#1d4ed8"}}>{f2.format(total)} TWh</div><div style={{fontSize:11,color:"#475569"}}>Peak {f2.format(main.kennzahlen.lastspitze_gw)} GW</div></div>
      <div style={{...CARD,background:"#fff7ed",borderColor:"#fed7aa"}}><div style={{fontSize:11,color:"#9a3412"}}>Vergleich: {cmp.label}</div><div style={{fontSize:20,fontWeight:800,color:"#ea580c"}}>{comparison?f2.format(comparison.kennzahlen.gesamt_twh)+" TWh":"—"}</div><div style={{fontSize:11,color:"#475569"}}>{comparison?"Peak "+f2.format(comparison.kennzahlen.lastspitze_gw)+" GW":"Vergleich noch nicht geladen"}</div></div>
      <div style={CARD}><div style={{fontSize:11,color:"#64748b"}}>Differenz (Szenario − Vergleich)</div><div style={{fontSize:20,fontWeight:800}}>{comparison?f2.format(total-comparison.kennzahlen.gesamt_twh)+" TWh":"—"}</div><div style={{fontSize:11,color:"#64748b"}}>{comparison?"ΔPeak "+f2.format(main.kennzahlen.lastspitze_gw-comparison.kennzahlen.lastspitze_gw)+" GW":""}</div></div>
    </div>
    <section aria-label="Sektorenkopplung" style={{...CARD,flexShrink:0,display:"flex",flexDirection:"column",gap:8}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
        <strong style={{fontSize:13}}>Sektorenkopplung · E-Mobilität{wpAvailable?" & Wärmepumpen":""}</strong>
        <button type="button" onClick={()=>{setTab("sectors");setPeakFocus(false);}} style={tab==="sectors"?TAB:BTN}>Lastkurven anzeigen</button>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:10}}>
        {sectorItems.map(item=><div key={item.label} style={{borderLeft:"3px solid "+item.color,paddingLeft:9}}>
          <div style={{fontSize:11,color:"#475569"}}>{item.label}</div>
          <div style={{fontWeight:800,fontSize:17,color:item.color}}>{f2.format(item.value)} TWh</div>
          <div style={{fontSize:11,color:"#64748b"}}>{f2.format(item.share)} % von {item.base==="EV"?"EV":"Gesamt"}</div>
        </div>)}
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:14}}>
        <div>
          <div style={{fontSize:11,color:"#475569",marginBottom:4}}>Gesamt = Rest + E-Autos{wpAvailable?" + Wärmepumpen":""}</div>
          <div role="img" aria-label={wpAvailable?"Gesamtverbrauch: Rest, E-Autos und Wärmepumpen":"Gesamtverbrauch: Rest und E-Autos"} style={{height:8,display:"flex",overflow:"hidden",borderRadius:4,background:"#e2e8f0"}}>
            <div style={{width:share(restTwh,total)+"%",background:SECTOR_COLORS.rest_mwh}}/>
            <div style={{width:share(evTwh,total)+"%",background:SECTOR_COLORS.ev_mwh}}/>
            {wpTwh!==undefined&&<div style={{width:share(wpTwh,total)+"%",background:SECTOR_COLORS.wp_mwh}}/>}
          </div>
        </div>
        <div>
          <div style={{fontSize:11,color:"#475569",marginBottom:4}}>E-Autos = flexibel + unflexibel</div>
          <div role="img" aria-label="EV-Verbrauch: flexibel und unflexibel" style={{height:8,display:"flex",overflow:"hidden",borderRadius:4,background:"#e2e8f0"}}>
            <div style={{width:share(flexTwh,evTwh)+"%",background:SECTOR_COLORS.ev_flex_mwh}}/>
            <div style={{width:share(unflexTwh,evTwh)+"%",background:SECTOR_COLORS.ev_unflex_mwh}}/>
          </div>
        </div>
      </div>
      <div style={{fontSize:11,color:"#64748b"}}>EV-Teilkurven: proportionale Modellanteile, kein gemessenes Ladeprofil. {wpAvailable?"WP-Teilkurve: temperaturabhängiges TLP mit regionalem DWD-Referenzwetter München-Stadt.":"Wärmepumpen für dieses Basisjahr nicht separat aufgeteilt (Profile nur 2019 und 2025)."} Elektrolyse bleibt im Restverbrauch. Keine Lastverschiebung.</div>
    </section>
    <div style={{...CARD,flex:1,minHeight:260,display:"flex",flexDirection:"column",gap:8}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",flexShrink:0}}>
        <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}><button type="button" onClick={()=>{setTab("timeseries");setPeakFocus(false);}} style={tab==="timeseries"?TAB:BTN}>15-Minuten-Verlauf</button><button type="button" onClick={()=>{setTab("sectors");setPeakFocus(false);}} style={tab==="sectors"?TAB:BTN}>Sektorenkopplung</button><button type="button" onClick={()=>{setTab("comparison");setPeakFocus(false);}} style={tab==="comparison"?TAB:BTN}>6 Szenarien (TWh & Peak)</button><button type="button" onClick={()=>{setTab("basis");setPeakFocus(false);}} style={tab==="basis"?TAB:BTN}>Basisjahre 2015–2025</button>
          {tab==="comparison"&&<><button type="button" onClick={()=>setScenarioMetric("energy")} style={scenarioMetric==="energy"?TAB:BTN}>Jahresverbrauch [TWh]</button><button type="button" onClick={()=>setScenarioMetric("peak")} style={scenarioMetric==="peak"?TAB:BTN}>Lastspitze [GW]</button></>}
          {tab==="basis"&&<label style={{fontSize:12,color:"#475569"}}>Verbrauchsszenario: <select aria-label="Szenario für Basisjahrvergleich" value={basisCompare.id} onChange={e=>setBasisCompareId(e.target.value)} style={BTN}>{options.map(o=><option key={o.id} value={o.id}>{o.label}</option>)}</select></label>}
          {tab==="timeseries"&&<select aria-label="Verbrauchsbereich" value={activeComponent} onChange={e=>{setComponent(e.target.value as Component);setPeakFocus(false);}} style={BTN}>{componentOptions.map(c=><option key={c} value={c}>{COMPONENTS[c]}</option>)}</select>}
          {tab==="sectors"&&<><button type="button" onClick={()=>{setSectorFocus("all");setPeakFocus(false);}} style={activeSectorFocus==="all"?TAB:BTN}>Alle Komponenten</button><button type="button" onClick={()=>{setSectorFocus("ev");setPeakFocus(false);}} style={activeSectorFocus==="ev"?TAB:BTN}>Nur E-Autos</button>{wpAvailable&&<button type="button" onClick={()=>{setSectorFocus("wp");setPeakFocus(false);}} style={activeSectorFocus==="wp"?TAB:BTN}>Nur Wärmepumpen</button>}</>}
          {!barGraph&&<>{([["1 Tag",96],["7 Tage",672],["30 Tage",2880],["Gesamtjahr",count]] as [string,number][]).map(([label,q])=><button key={label} type="button" onClick={()=>{setWinQ(q);setPeakFocus(false);}} style={winQ===q&&!peakFocus?TAB:BTN}>{label}</button>)}<button type="button" style={peakFocus?TAB:BTN} aria-pressed={peakFocus} onClick={showPeak}>Spitzenlast-Fokus</button></>}
        </div>
        {!barGraph&&<div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>{count>win&&<input aria-label="Zeitraum verschieben" type="range" min={0} max={count-win} value={s0} onChange={e=>{setStart(Number(e.target.value));setPeakFocus(false);}} style={{width:130,accentColor:"#2563eb"}}/>}<button type="button" onClick={()=>setUnitMode("powerGw")} style={unitMode==="powerGw"?TAB:BTN}>Mittlere Leistung [GW]</button><button type="button" onClick={()=>setUnitMode("energyMwh")} style={unitMode==="energyMwh"?TAB:BTN}>Energie je 15 min [MWh]</button></div>}
      </div>
      <div role="group" aria-label="Diagrammlegende" style={{display:"flex",flexWrap:"wrap",alignItems:"center",gap:"6px 14px",fontSize:11,color:"#475569",flexShrink:0}}>
        {legendItems.map(item=><span key={item.label} style={{display:"inline-flex",alignItems:"center",gap:5}}>
          <span style={{width:barGraph?12:18,height:barGraph?12:3,background:item.color,display:"inline-block",flexShrink:0}}/>
          {item.label}
        </span>)}
        {peakInWindow&&<span style={{display:"inline-flex",alignItems:"center",gap:5}}><span style={{width:18,borderTop:"2px dashed #be123c",display:"inline-block"}}/>Jahresspitze</span>}
        {tab==="timeseries"&&<span>{COMPONENTS[activeComponent]} · Peak {f2.format(peak(values)*.004)} GW</span>}
        {tab==="sectors"&&<span>Aktives Szenario: {year} {variant} · Basis {basis}</span>}
        {tab==="comparison"&&<span>Basisjahr {basis} · {barMetric==="peak"?"Lastspitze":"Jahresverbrauch"} · {currentSummaries?`${bars.length}/6 geladen`:"Lade Szenarien …"}</span>}
        {tab==="basis"&&<span>{basisCompare.label} · Lastspitzenvergleich · {currentSummaries?`${basisBars.length}/11 Basisjahre`:"Lade Basisjahre …"}</span>}
      </div>
      {tab==="basis"&&basisExtremes&&<div style={{display:"flex",gap:"6px 20px",flexWrap:"wrap",padding:"7px 10px",background:"#f8fafc",border:"1px solid #e2e8f0",borderRadius:6,fontSize:12,flexShrink:0}}>
        <span>Niedrigste Spitze: <strong>{f2.format(basisExtremes.min.k.lastspitze_gw)} GW</strong> ({basisExtremes.min.label})</span>
        <span>Höchste Spitze: <strong>{f2.format(basisExtremes.max.k.lastspitze_gw)} GW</strong> ({basisExtremes.max.label})</span>
        <span>Differenz: <strong>{f2.format(basisExtremes.delta)} GW</strong></span>
      </div>}
      {peakInWindow&&focusValues&&<div role="status" style={{borderRadius:6,border:"1px solid #fda4af",background:"#fff1f2",padding:"7px 10px",color:"#9f1239",fontSize:12,display:"flex",gap:12,flexWrap:"wrap",alignItems:"center",flexShrink:0}}>
        <strong>Jahresspitze: {COMPONENTS[peakComponent]}</strong>
        <strong>{f2.format(focusValues[activePeak]*.004)} GW</strong>
        <span>{f2.format(focusValues[activePeak])} MWh / 15 min</span>
        <span>{verifiedAxis?localFullDate.format(timeAt(activePeak)):fullDate(timeAt(activePeak))+" (Modellraster)"}</span>
      </div>}
      {tab==="timeseries"&&compareState?.key===cmpKey&&compareState.error&&<div role="alert" style={{fontSize:11,color:"#b91c1c"}}>Vergleich: {compareState.error}</div>}
      {barGraph&&currentSummaries?.errors.map(e=><div key={e} role="alert" style={{fontSize:11,color:"#b91c1c"}}>{e}</div>)}
      <div ref={wrapRef} onMouseMove={(e:ReactMouseEvent<HTMLDivElement>)=>{const r=wrapRef.current?.getBoundingClientRect();if(r)setHover({x:e.clientX-r.left,y:e.clientY-r.top,w:r.width,h:r.height});}} onMouseLeave={()=>setHover(null)} style={{position:"relative",flex:1,minHeight:180,cursor:"crosshair"}}><canvas ref={canvasRef} style={{width:"100%",height:"100%",display:"block"}}/>{tooltip&&hover&&<div style={{position:"absolute",top:Math.max(8,Math.min(hover.y-12,150)),left:hover.x>hover.w*.56?Math.max(8,hover.x-285):hover.x+14,width:270,background:"rgba(15,23,42,.96)",color:"#f8fafc",borderRadius:8,padding:"9px 12px",pointerEvents:"none"}}><strong style={{fontSize:12}}>{tooltip.title}</strong>{tooltip.rows.map(([label,value])=><div key={label} style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:11,marginTop:4}}><span>{label}</span><strong>{value}</strong></div>)}</div>}</div>
      <div style={{fontSize:11,color:"#64748b"}}>Quelle: Verbrauchs-CSV. {barGraph?"Kennzahlen der Verbrauchsprofile; Vergleichswerte sind keine separat ausgeführten Gesamtsimulationen.":verifiedAxis?"Zeitachse: deutsche Ortszeit (MEZ/MESZ); aktives Szenario mit SMARD-Referenz abgeglichen.":"Zeitachse: rechnerisches 15-Minuten-Raster; noch kein gespeicherter Originalzeitstempel-Abgleich."}</div>
    </div>
  </div>;
}
