import { Icon } from "@blueprintjs/core";
import { useMemo, useState } from "react";
import type { ModuleId } from "../../components/layout/Sidebar";
import { saveCsvWithDialog } from "../../shared/fileExport";
import { getCalculatorsForModule, type CalculationResult, type ModuleCalculator } from "./unitTestSuites";

type RunSnapshot = {
  result: CalculationResult;
  values: Record<string, string>;
  completedAt: string;
};
type CalculatorState = { a?: RunSnapshot; b?: RunSnapshot; error?: string; exportMessage?: string };

function makeDefaultValues(calculator: ModuleCalculator): Record<string, string> {
  return Object.fromEntries(calculator.fields.map((field) => [field.key, field.initialValue]));
}

function makeReportRows(calculator: ModuleCalculator, state: CalculatorState, expectedValue: string): unknown[][] {
  const rows: unknown[][] = [
    ["Rechenbericht"],
    ["Modul", calculator.title],
    ["Erstellt am", new Date().toLocaleString("de-DE")],
    ["Datenquelle", calculator.source],
    ["Rechenweg", state.a?.result.formula ?? "siehe Zwischenergebnisse"],
    ["Rundung", calculator.rounding],
    [],
  ];
  const appendRun = (label: "A" | "B", snapshot?: RunSnapshot) => {
    if (!snapshot) return;
    rows.push([`Testsatz ${label}`], ["Berechnet am", new Date(snapshot.completedAt).toLocaleString("de-DE")]);
    for (const field of calculator.fields) rows.push([field.label, snapshot.values[field.key], field.unit ?? ""]);
    rows.push(["Zwischenergebnis / Kennzahl", "Wert"]);
    for (const resultRow of snapshot.result.rows) rows.push([resultRow.label, resultRow.value]);
    if (snapshot.result.primary) {
      rows.push([`Sollwert für ${snapshot.result.primary.label}`, expectedValue || "nicht angegeben", snapshot.result.primary.unit]);
      if (expectedValue.trim()) {
        const expected = Number(expectedValue.replace(",", "."));
        if (Number.isFinite(expected)) {
          const difference = snapshot.result.primary.value - expected;
          rows.push(["Abweichung Ist - Soll", difference, snapshot.result.primary.unit]);
          rows.push(["Abweichung relativ", expected === 0 ? "nicht definiert (Sollwert 0)" : `${(difference / Math.abs(expected) * 100).toLocaleString("de-DE", { maximumFractionDigits: 2 })} %`]);
        }
      }
    }
    rows.push(["Formel", snapshot.result.formula ?? ""] , []);
  };
  appendRun("A", state.a);
  appendRun("B", state.b);
  if (state.a?.result.primary && state.b?.result.primary) {
    rows.push(["A/B Vergleich", state.b.result.primary.value - state.a.result.primary.value, state.a.result.primary.unit]);
  }
  return rows;
}

export default function UnitTestView({
  moduleId,
  engineUrl,
  onOpenLineage,
}: {
  moduleId: ModuleId;
  engineUrl: string;
  onOpenLineage: (moduleId: ModuleId) => void;
}) {
  const calculators = useMemo(() => getCalculatorsForModule(moduleId), [moduleId]);
  const [valuesA, setValuesA] = useState<Record<string, Record<string, string>>>(() =>
    Object.fromEntries(calculators.map((calculator) => [calculator.id, makeDefaultValues(calculator)]))
  );
  const [valuesB, setValuesB] = useState<Record<string, Record<string, string>>>(() =>
    Object.fromEntries(calculators.map((calculator) => [calculator.id, makeDefaultValues(calculator)]))
  );
  const [expectedValues, setExpectedValues] = useState<Record<string, string>>({});
  const [states, setStates] = useState<Record<string, CalculatorState>>({});
  const [running, setRunning] = useState<string | null>(null);
  const [compareEnabled, setCompareEnabled] = useState(false);

  const calculateSnapshot = async (calculator: ModuleCalculator, inputValues: Record<string, string>): Promise<RunSnapshot> => ({
    result: await calculator.calculate(inputValues, engineUrl),
    values: { ...inputValues },
    completedAt: new Date().toISOString(),
  });

  const runCalculator = async (calculator: ModuleCalculator) => {
    try {
      const a = await calculateSnapshot(calculator, valuesA[calculator.id] ?? makeDefaultValues(calculator));
      const b = compareEnabled
        ? await calculateSnapshot(calculator, valuesB[calculator.id] ?? makeDefaultValues(calculator))
        : undefined;
      setStates((current) => ({ ...current, [calculator.id]: { a, b } }));
    } catch (cause) {
      setStates((current) => ({
        ...current,
        [calculator.id]: { error: cause instanceof Error ? cause.message : String(cause) },
      }));
    }
  };

  const runAll = async () => {
    if (running) return;
    setRunning("all");
    setStates({});
    for (const calculator of calculators) await runCalculator(calculator);
    setRunning(null);
  };

  const runOne = async (calculator: ModuleCalculator) => {
    if (running) return;
    setRunning(calculator.id);
    await runCalculator(calculator);
    setRunning(null);
  };

  const updateValue = (setTarget: typeof setValuesA, calculatorId: string, key: string, value: string) => {
    setTarget((current) => ({
      ...current,
      [calculatorId]: { ...current[calculatorId], [key]: value },
    }));
  };

  const toggleComparison = (enabled: boolean) => {
    if (enabled) {
      setValuesB(Object.fromEntries(calculators.map((calculator) => [
        calculator.id,
        { ...(valuesA[calculator.id] ?? makeDefaultValues(calculator)) },
      ])));
    }
    setCompareEnabled(enabled);
  };

  const exportReport = async (calculator: ModuleCalculator) => {
    const state = states[calculator.id];
    if (!state?.a) return;
    try {
      const savedPath = await saveCsvWithDialog(
        "Rechenbericht speichern",
        `Rechenbericht_${moduleId}_${calculator.id}.csv`,
        makeReportRows(calculator, state, expectedValues[calculator.id] ?? ""),
        moduleId
      );
      setStates((current) => ({
        ...current,
        [calculator.id]: { ...current[calculator.id], exportMessage: savedPath ? `Bericht gespeichert: ${savedPath}` : "Speichern abgebrochen." },
      }));
    } catch (cause) {
      setStates((current) => ({
        ...current,
        [calculator.id]: { ...current[calculator.id], exportMessage: cause instanceof Error ? cause.message : String(cause) },
      }));
    }
  };

  const renderFields = (calculator: ModuleCalculator, values: Record<string, string>, setTarget: typeof setValuesA, setLabel: string) => (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8 }}>
      {calculator.fields.map((field) => (
        <label key={field.key} style={{ display: "grid", gap: 4, color: "#475569", fontSize: 10.5 }}>
          <span>{field.label}{field.unit ? ` (${field.unit})` : ""}</span>
          <input
            aria-label={`${setLabel}: ${field.label}`}
            type={field.kind === "text" ? "text" : "number"}
            step={field.kind === "text" ? undefined : "any"}
            value={values[field.key] ?? field.initialValue}
            onChange={(event) => updateValue(setTarget, calculator.id, field.key, event.target.value)}
            style={{ width: "100%", boxSizing: "border-box", padding: "7px 8px", borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", color: "#0f172a", fontSize: 12 }}
          />
        </label>
      ))}
    </div>
  );

  const renderSnapshot = (snapshot: RunSnapshot, title: string) => (
    <div style={{ minWidth: 0 }}>
      <div style={{ marginBottom: 8, color: "#166534", fontSize: 11.5, fontWeight: 700 }}>{title} · {new Date(snapshot.completedAt).toLocaleString("de-DE")}</div>
      <div style={{ display: "grid", gap: 5 }}>
        {snapshot.result.rows.map((row) => (
          <div key={row.label} style={{ display: "flex", justifyContent: "space-between", gap: 8, color: "#334155", fontSize: 11.5 }}>
            <span>{row.label}</span>
            <strong style={{ textAlign: "right", color: "#14532d" }}>{row.value}</strong>
          </div>
        ))}
      </div>
      {snapshot.result.formula && <div style={{ marginTop: 8, color: "#475569", fontSize: 10.5 }}>Rechenweg: {snapshot.result.formula}</div>}
    </div>
  );

  return (
    <div style={{ height: "100%", minHeight: 0, display: "flex", flexDirection: "column", background: "#f8fafc" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, padding: "12px 18px", borderBottom: "1px solid #e2e8f0", background: "#fff" }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 700, color: "#0f172a" }}>Testwerte eingeben und berechnen</div>
          <div style={{ marginTop: 3, fontSize: 11.5, color: "#64748b" }}>Eingaben, Quelle und Rechenweg werden mit dem Ergebnis festgehalten.</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 5, color: "#334155", fontSize: 11, whiteSpace: "nowrap" }}>
            <input type="checkbox" checked={compareEnabled} onChange={(event) => toggleComparison(event.target.checked)} />
            A/B vergleichen
          </label>
          <button
            type="button"
            onClick={() => void runAll()}
            disabled={running !== null}
            style={{ display: "inline-flex", alignItems: "center", gap: 7, padding: "7px 11px", borderRadius: 6, border: "1px solid #2563eb", background: running === "all" ? "#eff6ff" : "#2563eb", color: running === "all" ? "#1d4ed8" : "#fff", fontSize: 12, fontWeight: 700, cursor: running ? "wait" : "pointer", opacity: running && running !== "all" ? 0.6 : 1 }}
          >
            <Icon icon={running === "all" ? "refresh" : "play"} size={13} />
            {running === "all" ? "Berechnungen laufen …" : "Alle berechnen"}
          </button>
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 14 }}>
        <div style={{ display: "grid", gap: 12 }}>
          {calculators.map((calculator) => {
            const state = states[calculator.id];
            const isRunning = running === calculator.id || running === "all" && !state;
            const expected = expectedValues[calculator.id] ?? "";
            const primaryA = state?.a?.result.primary;
            const primaryB = state?.b?.result.primary;
            const expectedNumber = expected.trim() ? Number(expected.replace(",", ".")) : Number.NaN;
            const expectedInvalid = Boolean(expected.trim()) && !Number.isFinite(expectedNumber);
            const expectedDiff = primaryA && Number.isFinite(expectedNumber) ? primaryA.value - expectedNumber : undefined;
            const comparisonDiff = primaryA && primaryB ? primaryB.value - primaryA.value : undefined;
            return (
              <section key={calculator.id} style={{ border: "1px solid #cbd5e1", borderRadius: 9, background: "#fff", overflow: "hidden" }}>
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, padding: "12px 14px 9px" }}>
                  <div>
                    <h3 style={{ margin: 0, color: "#0f172a", fontSize: 13 }}>{calculator.title}</h3>
                    <p style={{ margin: "5px 0 0", color: "#64748b", fontSize: 11.5, lineHeight: 1.45 }}>{calculator.description}</p>
                    {calculator.note && <p style={{ margin: "5px 0 0", color: "#475569", fontSize: 10.5, lineHeight: 1.45 }}>{calculator.note}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={() => void runOne(calculator)}
                    disabled={running !== null}
                    style={{ flexShrink: 0, display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 9px", borderRadius: 6, border: "1px solid #2563eb", background: "#eff6ff", color: "#1d4ed8", fontSize: 11.5, fontWeight: 700, cursor: running ? "wait" : "pointer", opacity: running ? 0.6 : 1 }}
                  >
                    <Icon icon={isRunning ? "refresh" : "play"} size={12} />
                    {isRunning ? "Berechnet …" : "Berechnen"}
                  </button>
                </div>

                <div style={{ padding: "0 14px 12px" }}>
                  {compareEnabled ? (
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
                      <div><div style={{ marginBottom: 6, color: "#1d4ed8", fontSize: 11, fontWeight: 700 }}>Testsatz A</div>{renderFields(calculator, valuesA[calculator.id] ?? makeDefaultValues(calculator), setValuesA, "Testsatz A")}</div>
                      <div><div style={{ marginBottom: 6, color: "#7c3aed", fontSize: 11, fontWeight: 700 }}>Testsatz B</div>{renderFields(calculator, valuesB[calculator.id] ?? makeDefaultValues(calculator), setValuesB, "Testsatz B")}</div>
                    </div>
                  ) : renderFields(calculator, valuesA[calculator.id] ?? makeDefaultValues(calculator), setValuesA, "Testwerte")}
                  {calculator.resultLabel && (
                    <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, color: "#475569", fontSize: 10.5 }}>
                      <span>Sollwert für {calculator.resultLabel} ({calculator.resultUnit})</span>
                      <input
                        type="number"
                        step="any"
                        value={expected}
                        placeholder="optional"
                        aria-invalid={expectedInvalid}
                        onChange={(event) => setExpectedValues((current) => ({ ...current, [calculator.id]: event.target.value }))}
                        style={{ width: 140, padding: "6px 8px", borderRadius: 6, border: `1px solid ${expectedInvalid ? "#dc2626" : "#cbd5e1"}`, color: "#0f172a", fontSize: 11.5 }}
                      />
                      {expectedInvalid && <span role="alert" style={{ color: "#b91c1c" }}>Sollwert muss eine Zahl sein.</span>}
                    </label>
                  )}
                </div>

                {state?.a && (
                  <div role="status" style={{ borderTop: "1px solid #bbf7d0", background: "#f0fdf4", padding: "10px 14px 11px" }}>
                    <div style={{ display: "grid", gridTemplateColumns: compareEnabled && state.b ? "repeat(2, minmax(0, 1fr))" : "minmax(0, 1fr)", gap: 14 }}>
                      {renderSnapshot(state.a, "Ergebnis A")}
                      {compareEnabled && state.b && renderSnapshot(state.b, "Ergebnis B")}
                    </div>
                    {expectedDiff !== undefined && primaryA && (
                      <div style={{ marginTop: 9, paddingTop: 8, borderTop: "1px solid #bbf7d0", color: Math.abs(expectedDiff) < 1e-10 ? "#166534" : "#92400e", fontSize: 11.5 }}>
                        Sollwertvergleich A: Ist {primaryA.value.toLocaleString("de-DE", { maximumFractionDigits: 8 })} {primaryA.unit}, Soll {expectedNumber.toLocaleString("de-DE")} {primaryA.unit}, Abweichung {expectedDiff.toLocaleString("de-DE", { maximumFractionDigits: 8 })} {primaryA.unit}
                        {expectedNumber !== 0 ? ` (${(expectedDiff / Math.abs(expectedNumber) * 100).toLocaleString("de-DE", { maximumFractionDigits: 2 })} %)` : " (Prozentabweichung bei Sollwert 0 nicht definiert)"}
                      </div>
                    )}
                    {expectedDiff !== undefined && primaryB && (
                      <div style={{ marginTop: 5, color: Math.abs(primaryB.value - expectedNumber) < 1e-10 ? "#166534" : "#92400e", fontSize: 11.5 }}>
                        Sollwertvergleich B: Ist {primaryB.value.toLocaleString("de-DE", { maximumFractionDigits: 8 })} {primaryB.unit}, Abweichung {(primaryB.value - expectedNumber).toLocaleString("de-DE", { maximumFractionDigits: 8 })} {primaryB.unit}
                        {expectedNumber !== 0 ? ` (${((primaryB.value - expectedNumber) / Math.abs(expectedNumber) * 100).toLocaleString("de-DE", { maximumFractionDigits: 2 })} %)` : " (Prozentabweichung bei Sollwert 0 nicht definiert)"}
                      </div>
                    )}
                    {comparisonDiff !== undefined && primaryA && primaryB && (
                      <div style={{ marginTop: 5, color: "#334155", fontSize: 11.5 }}>
                        A/B: {primaryA.label} änderte sich um {comparisonDiff.toLocaleString("de-DE", { maximumFractionDigits: 8 })} {primaryA.unit}
                        {primaryA.value !== 0 ? ` (${(comparisonDiff / Math.abs(primaryA.value) * 100).toLocaleString("de-DE", { maximumFractionDigits: 2 })} %)` : ""}
                      </div>
                    )}
                    <div style={{ marginTop: 8, color: "#64748b", fontSize: 10.5 }}>
                      Quelle: {calculator.source}<br />Rundung: {calculator.rounding}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginTop: 8 }}>
                      <button type="button" onClick={() => void exportReport(calculator)} style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", color: "#334155", fontSize: 10.5, fontWeight: 650, cursor: "pointer" }}>
                        <Icon icon="download" size={12} /> Rechenbericht exportieren
                      </button>
                      {state.exportMessage && <span role="status" style={{ color: "#475569", fontSize: 10.5 }}>{state.exportMessage}</span>}
                    </div>
                  </div>
                )}
                {state?.error && (
                  <div role="alert" style={{ borderTop: "1px solid #fecaca", background: "#fef2f2", padding: "9px 14px", color: "#b91c1c", fontSize: 11.5 }}>
                    <strong>Berechnung fehlgeschlagen:</strong> {state.error}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "8px 14px", borderTop: "1px solid #e2e8f0", background: "#fff", color: "#64748b", fontSize: 10.5 }}>
        <span>Testwerte bleiben lokal im Fenster und werden nicht als Szenario gespeichert.</span>
        <button type="button" onClick={() => onOpenLineage(moduleId)} style={{ border: 0, background: "transparent", color: "#1d4ed8", fontSize: 10.5, fontWeight: 650, cursor: "pointer" }}>
          Datenherkunft öffnen
        </button>
      </div>
    </div>
  );
}
