import { useState } from "react";
import { age, usd, utcTime } from "../../lib/format";
import { postMm } from "../mmStore";
import type { MmStatus } from "../mmTypes";

export type MmView = "live" | "stale" | "mm-down" | "waiting" | "disconnected";

const LABEL: Record<MmView, string> = {
  live: "LIVE",
  stale: "STALE",
  "mm-down": "OD_MM DOWN",
  waiting: "WAITING",
  disconnected: "DISCONNECTED",
};
const BADGE: Record<MmView, string> = {
  live: "state-live",
  stale: "state-stale",
  "mm-down": "state-disconnected",
  waiting: "state-waiting",
  disconnected: "state-disconnected",
};

export function MmHeader({
  status,
  view,
  ageMs,
  mock,
  commands,
  now,
}: {
  status: MmStatus | null;
  view: MmView;
  ageMs: number;
  mock: boolean;
  commands: { ok: boolean; why: string };
  now: number;
}) {
  return (
    <header className="headerbar">
      <span className="ccy">{status?.currency ?? "—"}</span>
      {status && (
        <span className={`badge ${status.mode === "testnet" ? "mode-testnet" : "mode-sim"}`}>
          {status.mode === "testnet" ? "TESTNET" : "SIM"}
        </span>
      )}
      <span className={`badge ${BADGE[view]}`}>
        <span className="dot" />
        {LABEL[view]}
      </span>
      {mock && <span className="badge mock">MOCK</span>}
      {status?.killed && <span className="badge killed">KILLED</span>}
      {status && (
        <>
          <span className="kv">
            <label>index</label>
            <b className="num">{usd(status.index, 0)}</b>
          </span>
          <span className="kv">
            <label>exch</label>
            <b className="num">{utcTime(status.exch_ms)}</b>
          </span>
          <span className="kv">
            <label>up</label>
            <b className="num">{mock ? "–" : age(now - status.started_ms)}</b>
          </span>
          <span className="kv" title={status.config}>
            <label>config</label>
            <b className="mono-path">{status.config.split("/").pop()}</b>
          </span>
        </>
      )}
      <span className="kv">
        <label>age</label>
        <b className={`num ${view === "stale" ? "warn" : ""}`}>{status ? age(ageMs) : "–"}</b>
      </span>
      <span className="spacer" />
      <KillSwitch killed={status?.killed ?? false} commands={commands} available={view === "live"} />
    </header>
  );
}

/** Two steps, no browser dialog: the first click asks, the second sends. */
function KillSwitch({
  killed,
  commands,
  available,
}: {
  killed: boolean;
  commands: { ok: boolean; why: string };
  available: boolean;
}) {
  const [step, setStep] = useState<"idle" | "confirm" | "sending">("idle");
  const [error, setError] = useState<string | null>(null);

  if (killed) return <span className="muted">kill switch tripped: restart od_mm to quote again</span>;
  const disabled = !commands.ok || !available;
  const title = !commands.ok ? commands.why : !available ? "od_mm isn't live" : "cancel every order and block new ones";

  const send = async () => {
    setStep("sending");
    const r = await postMm({ cmd: "kill" });
    setStep("idle");
    setError(r.ok ? null : (r.error ?? "refused"));
  };

  return (
    <span className="killswitch">
      {error && <span className="ask">{error}</span>}
      {step === "idle" ? (
        <button className="btn danger" disabled={disabled} title={title} onClick={() => setStep("confirm")}>
          Kill switch
        </button>
      ) : (
        <>
          <span>Cancel all orders and stop quoting until od_mm restarts?</span>
          <button className="btn danger" disabled={step === "sending"} onClick={() => void send()}>
            {step === "sending" ? "Sending…" : "Confirm kill"}
          </button>
          <button className="btn" disabled={step === "sending"} onClick={() => setStep("idle")}>
            Back
          </button>
        </>
      )}
    </span>
  );
}
