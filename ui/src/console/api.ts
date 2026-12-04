// od_web's preset and process endpoints (console build only). Reads are GETs;
// changes are POSTs that od_web checks and audits, like the market maker commands.

import type { Config } from "../lib/presets";
import { postMm } from "./mmStore";
import type { MmReply, PresetInfo, ProcessState } from "./mmTypes";

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export const getPresets = () => getJson<PresetInfo[]>("/api/presets");
export const getProcess = () => getJson<ProcessState>("/api/mm/process");

export interface StartReply extends MmReply {
  pid?: number;
  log?: string;
  log_tail?: string; // when od_mm exited at once
}

export const startRun = (preset: string) => postMm({ cmd: "start", preset, mode: "sim" }) as Promise<StartReply>;
export const stopRun = () => postMm({ cmd: "stop" });

export async function savePreset(
  name: string,
  base: string,
  config: Config,
  overwrite: boolean,
): Promise<MmReply & { preset?: { id: string; name: string } }> {
  try {
    const res = await fetch("/api/presets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cmd: "save", name, base, config, overwrite }),
    });
    return (await res.json()) as MmReply & { preset?: { id: string; name: string } };
  } catch (e) {
    return { ok: false, error: `could not reach od_web (${String(e)})` };
  }
}
