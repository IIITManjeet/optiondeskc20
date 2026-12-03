import { useMemo } from "react";
import { EChart, theme, type EChartsOption } from "../charts/EChart";
import { count } from "../lib/format";
import { argmax, bits, sessionLabel, wfColumn, type Research } from "../lib/research";
import { Panel } from "./Panel";

const ROWS: { kind: "last" | "pooled"; shape: boolean; label: string }[] = [
  { kind: "last", shape: false, label: "last session" },
  { kind: "pooled", shape: false, label: "all earlier sessions pooled" },
  { kind: "last", shape: true, label: "last session, shape only" },
  { kind: "pooled", shape: true, label: "pooled, shape only" },
];

/**
 * Walk-forward scores of the flow prior: each session is scored with a prior built
 * only from the sessions before it. Trade-weighted totals by shrink, then the
 * shape-only score per session for the chosen shrink.
 */
export function WalkForward({ r, shrink = 1000 }: { r: Research; shrink?: number }) {
  const wf = r.walk_forward;
  const option = useMemo(() => perSession(r, shrink), [r, shrink]);
  return (
    <Panel
      title="Prior, walk-forward"
      className="r-wf"
      right={<span className="muted">bits/trade vs flat · {count(wf.level.total.trades)} test trades</span>}
    >
      <table className="grid">
        <thead>
          <tr>
            <th>prior</th>
            {wf.shrinks.map((a) => (
              <th key={a} className="r">
                {a === 0 ? "raw" : `shrink ${count(a)}`}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROWS.map((row) => {
            const t = row.shape ? wf.shape : wf.level;
            const vals = wf.shrinks.map((a) => t.total.bits[wfColumn(t.names, row.kind, a)]);
            const best = argmax(vals);
            return (
              <tr key={row.label}>
                <td>{row.label}</td>
                {vals.map((v, i) => (
                  <td key={i} className={`num r ${i === best ? "best" : ""}`}>
                    {bits(v)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {option && <EChart option={option} />}
    </Panel>
  );
}

function perSession(r: Research, shrink: number): EChartsOption | null {
  const t = theme();
  const s = r.walk_forward.shape;
  const last = wfColumn(s.names, "last", shrink);
  const pooled = wfColumn(s.names, "pooled", shrink);
  const rows = s.rows.filter((x) => x.bits);
  if (last < 0 || pooled < 0 || !rows.length) return null;
  // Journal names are in the recorder's local time; label by the UTC start instead.
  const byJournal = new Map(r.sessions.map((x) => [x.journal, x]));
  const labels = rows.map((x) => {
    const session = byJournal.get(x.journal);
    return session ? sessionLabel(session) : x.journal;
  });
  const line = (name: string, color: string, col: number, dashed: boolean) => ({
    name,
    type: "line",
    data: rows.map((x) => x.bits![col]),
    symbolSize: 4,
    lineStyle: { color, width: 1.5, type: dashed ? "dashed" : "solid" },
    itemStyle: { color },
  });
  return {
    animation: false,
    textStyle: { fontFamily: t.font, color: t.text },
    grid: { left: 44, right: 12, top: 30, bottom: 28 },
    legend: { top: 2, left: "center", textStyle: { color: t.muted }, itemWidth: 12, itemHeight: 8 },
    tooltip: {
      trigger: "axis",
      backgroundColor: "#11161c",
      borderColor: t.grid,
      textStyle: { color: t.text, fontFamily: t.font, fontSize: 12 },
      valueFormatter: (v: number) => bits(v),
    },
    xAxis: {
      type: "category",
      data: labels,
      axisLine: { lineStyle: { color: t.grid } },
      axisLabel: { color: t.muted, fontSize: 10 },
    },
    yAxis: {
      type: "value",
      name: "bits/trade",
      nameTextStyle: { color: t.muted },
      axisLabel: { color: t.muted },
      splitLine: { lineStyle: { color: t.grid, opacity: 0.4 } },
    },
    series: [
      line(`pooled, shape, shrink ${shrink}`, t.accent, pooled, false),
      line(`last session, shape, shrink ${shrink}`, t.muted, last, true),
    ],
  };
}
