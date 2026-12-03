// A category × category heatmap in the terminal style, shared by the Research panels.

import { theme, type EChartsOption } from "./EChart";

export interface HeatCell {
  x: number; // index into xLabels
  y: number; // index into yLabels
  value: number; // what the colour scale maps
  tip: string; // tooltip text (may contain <br>)
  label?: string; // text drawn in the cell
}

export function heatmapOption(opts: {
  xLabels: string[];
  yLabels: string[];
  xName: string;
  yName?: string;
  cells: HeatCell[];
  min: number;
  max: number;
  left?: number;
}): EChartsOption {
  const t = theme();
  const axis = {
    type: "category",
    axisLine: { lineStyle: { color: t.grid } },
    axisTick: { show: false },
    axisLabel: { color: t.muted },
    nameTextStyle: { color: t.muted },
    splitArea: { show: false },
  };
  return {
    animation: false,
    textStyle: { fontFamily: t.font, color: t.text },
    grid: { left: opts.left ?? 64, right: 12, top: 8, bottom: 40 },
    tooltip: {
      backgroundColor: "#11161c",
      borderColor: t.grid,
      textStyle: { color: t.text, fontFamily: t.font, fontSize: 12 },
      formatter: (p: { data: { tip: string } }) => p.data.tip,
    },
    xAxis: { ...axis, data: opts.xLabels, name: opts.xName, nameLocation: "middle", nameGap: 26 },
    yAxis: { ...axis, data: opts.yLabels, name: opts.yName, inverse: true },
    visualMap: {
      show: false,
      min: opts.min,
      max: opts.max,
      dimension: 2,
      inRange: { color: ["#141b22", "#1f4a43", t.accent] },
    },
    series: [
      {
        type: "heatmap",
        data: opts.cells.map((c) => ({ value: [c.x, c.y, c.value], tip: c.tip })),
        label: {
          show: opts.cells.some((c) => c.label !== undefined),
          color: t.text,
          fontSize: 11,
          formatter: (p: { dataIndex: number }) => opts.cells[p.dataIndex]?.label ?? "",
        },
        itemStyle: { borderColor: "#0b0e12", borderWidth: 1 },
        emphasis: { itemStyle: { borderColor: t.text } },
      },
    ],
  };
}
