import { useEffect, useState } from "react";
import { utcTime } from "../../lib/format";
import { usePref } from "../../lib/prefs";
import { getPresets, getProcess, startRun, stopRun } from "../api";
import type { PresetInfo, ProcessState } from "../mmTypes";

/**
 * Start od_mm with a preset (sim only) or stop it, and say how the last run from
 * here ended. Stopping asks first, like the kill switch; starting doesn't, since a
 * sim run only trades on the simulated exchange.
 */
export function MmRunBar({
  running,
  commands,
  mock,
}: {
  running: boolean;
  commands: { ok: boolean; why: string };
  mock: boolean;
}) {
  const [presets, setPresets] = useState<PresetInfo[] | null>(null);
  const [proc, setProc] = useState<ProcessState | null>(null);
  const [chosen, setChosen] = usePref("mm.preset", null);
  const [busy, setBusy] = useState<"start" | "stop" | "confirm-stop" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; log?: string } | null>(null);

  useEffect(() => {
    if (mock) return;
    getPresets().then(setPresets, () => setPresets([]));
  }, [mock]);
  // How the last run ended: look again whenever od_mm comes or goes.
  useEffect(() => {
    if (mock) return;
    getProcess().then(setProc, () => setProc(null));
  }, [running, mock]);

  if (mock) return null;
  const startable = (presets ?? []).filter((p) => p.ok);
  const preset = startable.find((p) => p.id === chosen) ?? startable[0];

  const start = async () => {
    if (!preset) return;
    setBusy("start");
    setMsg(null);
    const r = await startRun(preset.id);
    setBusy(null);
    setChosen(preset.id);
    setMsg(r.ok ? { ok: true, text: `started ${preset.name} (pid ${r.pid})` } : { ok: false, text: r.error ?? "refused", log: r.log_tail });
  };
  const stop = async () => {
    setBusy("stop");
    const r = await stopRun();
    setBusy(null);
    setMsg(r.ok ? { ok: true, text: "stopping: od_mm cancels everything and writes its final report" } : { ok: false, text: r.error ?? "refused" });
  };

  const lastExit =
    !running && proc?.pid && !proc.running
      ? `last run from here (${proc.label}) ended ${proc.exit_signal ? `by signal ${proc.exit_signal}` : `with code ${proc.exit_code}`}`
      : null;

  return (
    <div className="runbar">
      {running ? (
        busy === "confirm-stop" ? (
          <>
            <span>Stop od_mm? It cancels every order and exits.</span>
            <button className="btn danger" onClick={() => void stop()}>
              Confirm stop
            </button>
            <button className="btn" onClick={() => setBusy(null)}>
              Back
            </button>
          </>
        ) : (
          <>
            <span className="muted">od_mm is running{proc?.running && proc.started_ms ? ` (started here at ${utcTime(proc.started_ms)} UTC, ${proc.label})` : ""}</span>
            <button className="btn" disabled={!commands.ok || busy !== null} title={commands.ok ? "SIGINT: a clean shutdown" : commands.why} onClick={() => setBusy("confirm-stop")}>
              {busy === "stop" ? "Stopping…" : "Stop"}
            </button>
          </>
        )
      ) : (
        <>
          <span className="muted">preset</span>
          <select className="pick" value={preset?.id ?? ""} onChange={(e) => setChosen(e.target.value)} disabled={!startable.length}>
            {startable.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.builtin ? "" : " (yours)"}
              </option>
            ))}
          </select>
          <button className="btn primary" disabled={!preset || busy !== null || !commands.ok} title={commands.ok ? "start od_mm on the simulated exchange" : commands.why} onClick={() => void start()}>
            {busy === "start" ? "Starting…" : "Start (sim)"}
          </button>
          <span className="muted">testnet runs start from a terminal</span>
          {presets && presets.length > startable.length && (
            <span className="warn" title={presets.filter((p) => !p.ok).map((p) => `${p.name}: ${p.error}`).join("\n")}>
              {presets.length - startable.length} preset(s) the engine refuses
            </span>
          )}
        </>
      )}
      <span className="spacer" />
      {msg ? <span className={msg.ok ? "bid" : "ask"}>{msg.text}</span> : lastExit && <span className="muted">{lastExit}</span>}
      {msg?.log && <pre className="runlog">{msg.log}</pre>}
    </div>
  );
}
