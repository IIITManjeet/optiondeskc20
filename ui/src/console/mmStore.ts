// The market maker's data (console build only): a read-only WebSocket to od_web's
// /ws/mm, which relays od_mm's status once a second. Commands are POSTs to
// /api/mm (postMm), never sent on the socket: od_web checks and audits each one.
// Mock mode replays a status captured from od_replay (src/fixtures/mm_status.json).

import { useSyncExternalStore } from "react";
import { pushHistory } from "../lib/desk";
import type { MmLink, MmReply, MmStatus } from "./mmTypes";

export interface PnlPoint {
  t: number; // client receive time, ms
  usd: number | null;
  coin: number;
}

export interface MmState {
  socketOpen: boolean; // to od_web
  link: MmLink | null; // od_web to od_mm; null until od_web says
  status: MmStatus | null;
  receivedAt: number; // client clock, ms; 0 = never
  history: PnlPoint[]; // newest last
  mock: boolean;
}

const HISTORY = 900; // 15 minutes at one status a second

let state: MmState = { socketOpen: false, link: null, status: null, receivedAt: 0, history: [], mock: false };
const listeners = new Set<() => void>();

function set(patch: Partial<MmState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function receive(status: MmStatus) {
  const now = Date.now();
  // A different od_mm process (restart) starts a new P&L line.
  const history = state.status && state.status.pid !== status.pid ? [] : state.history;
  set({
    status,
    receivedAt: now,
    history: pushHistory(history, { t: now, usd: status.pnl.usd, coin: status.pnl.coin }, HISTORY),
  });
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useMm(): MmState {
  return useSyncExternalStore(subscribe, () => state);
}

let started = false;

/** Starts the connection once (when the page first opens); later calls do nothing. */
export function startMm() {
  if (started) return;
  started = true;
  if (import.meta.env.MODE === "mock") void startMock();
  else startLive();
}

function startLive() {
  let backoff = 1000;
  const connect = () => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws/mm`);
    ws.onopen = () => {
      backoff = 1000;
      set({ socketOpen: true });
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data as string) as MmStatus | MmLink;
        if (msg.type === "mm_status") receive(msg);
        else if (msg.type === "mm_link") set({ link: msg });
      } catch {
        // ignore a malformed frame; the next status replaces it
      }
    };
    ws.onclose = () => {
      set({ socketOpen: false, link: null });
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 10_000);
    };
  };
  connect();
}

async function startMock() {
  const fixture = (await import("../fixtures/mm_status.json")).default as unknown as MmStatus;
  set({ socketOpen: true, mock: true, link: { type: "mm_link", up: true, commands: false, socket: "mock" } });
  const t0 = Date.now();
  const tick = () => {
    // Re-stamp so it reads as fresh, and wander the P&L so the chart moves.
    const s = structuredClone(fixture);
    const dt = (Date.now() - t0) / 1000;
    s.exch_ms = fixture.exch_ms + dt * 1000;
    s.pnl.coin += 0.002 * Math.sin(dt / 40) + 0.0005 * (Math.random() - 0.5);
    s.pnl.usd = s.index === null ? null : s.pnl.coin * s.index;
    receive(s);
  };
  tick();
  setInterval(tick, 1000);
}

/** One control action through od_web. Never throws: failures come back as ok: false. */
export async function postMm(body: object): Promise<MmReply> {
  if (state.mock) return { ok: false, error: "mock mode: there is no od_mm to command" };
  try {
    const res = await fetch("/api/mm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const reply = (await res.json()) as MmReply;
    return typeof reply.ok === "boolean" ? reply : { ok: false, error: `od_web: HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, error: `could not reach od_web (${String(e)})` };
  }
}
