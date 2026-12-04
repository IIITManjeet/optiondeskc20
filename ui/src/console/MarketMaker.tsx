// The market maker console page (/mm). Console build only: App.tsx loads it lazily
// behind a MODE check, so the demo bundle never contains it or its commands.

import { useEffect, useState } from "react";
import { startMm, useMm } from "./mmStore";
import { MmFills } from "./panels/MmFills";
import { MmHeader, type MmView } from "./panels/MmHeader";
import { MmPnl } from "./panels/MmPnl";
import { MmPositions } from "./panels/MmPositions";
import { MmQuality } from "./panels/MmQuality";
import { MmQuotes } from "./panels/MmQuotes";
import { MmRisk } from "./panels/MmRisk";
import { MmRunBar } from "./panels/MmRunBar";
import { MmTuning } from "./panels/MmTuning";

const STALE_MS = 3000; // ui/CLAUDE.md: older than this is never shown as live

function useNow(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

export default function MarketMaker() {
  useEffect(startMm, []);
  const { socketOpen, link, status, receivedAt, history, mock } = useMm();
  const now = useNow(500);
  const ageMs = receivedAt ? Math.max(0, now - receivedAt) : 0;

  const view: MmView = !socketOpen
    ? "disconnected"
    : link && !link.up
    ? "mm-down"
    : !status
    ? "waiting"
    : ageMs > STALE_MS
    ? "stale"
    : "live";
  const dim = view !== "live";
  const commands = mock
    ? { ok: false, why: "mock mode: read-only" }
    : !socketOpen
    ? { ok: false, why: "not connected to od_web" }
    : !link?.up
    ? { ok: false, why: "od_mm is not running" }
    : !link.commands
    ? { ok: false, why: "od_web refuses commands from this page (not loopback, or another origin)" }
    : { ok: true, why: "" };
  // Starting needs od_web's permission but not a running od_mm.
  const control = mock
    ? { ok: false, why: "mock mode: read-only" }
    : !socketOpen || !link
    ? { ok: false, why: "not connected to od_web" }
    : !link.commands
    ? { ok: false, why: "od_web refuses commands from this page (not loopback, or another origin)" }
    : { ok: true, why: "" };

  return (
    <div className="desk">
      <MmHeader status={status} view={view} ageMs={ageMs} mock={mock} commands={commands} now={now} />
      <MmRunBar running={link?.up === true} commands={control} mock={mock} />
      {!status ? (
        <div className="desk-wait">
          {view === "disconnected"
            ? "Connecting to od_web… (WSL: ~/build/optionsdesk/od_web)"
            : view === "mm-down"
            ? `od_mm is not running (od_web is watching ${link?.socket}). Start it above with a preset, or from a terminal: ~/build/optionsdesk/od_mm --config examples/mm_btc.json`
            : "Waiting for od_mm's first status…"}
        </div>
      ) : (
        <div className="mm-grid">
          <MmPnl status={status} history={history} dim={dim} />
          <MmRisk status={status} dim={dim} />
          <MmQuality status={status} dim={dim} />
          <MmQuotes quotes={status.quotes} dim={dim} />
          <MmTuning params={status.params} limits={status.limits} commands={commands} available={view === "live" && !status.killed} dim={dim} />
          <MmPositions positions={status.positions} currency={status.currency} dim={dim} />
          <MmFills fills={status.fills} horizons={status.mark_horizons_s} dim={dim} />
        </div>
      )}
    </div>
  );
}
