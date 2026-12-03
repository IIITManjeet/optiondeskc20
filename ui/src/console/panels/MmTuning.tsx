import { useState } from "react";
import { PARAMS, maxOf, paramChanges, setCommand, shown, type ParamEdits } from "../../lib/mm";
import { Panel } from "../../panels/Panel";
import { postMm } from "../mmStore";
import type { MmLimits, MmParams } from "../mmTypes";

/**
 * Live tuning. Edits stay local until applied; the pending changes are listed
 * (from -> to) before Apply sends them as one all-or-nothing set command.
 */
export function MmTuning({
  params,
  limits,
  commands,
  available,
  dim,
}: {
  params: MmParams;
  limits: MmLimits;
  commands: { ok: boolean; why: string };
  available: boolean;
  dim: boolean;
}) {
  const [edits, setEdits] = useState<ParamEdits>({});
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const changes = paramChanges(params, limits, edits);
  const cmd = setCommand(changes);
  const canSend = commands.ok && available && !sending && cmd !== null;

  const apply = async () => {
    if (!cmd) return;
    setSending(true);
    const r = await postMm(cmd);
    setSending(false);
    if (r.ok) {
      setEdits({});
      setResult({ ok: true, text: `applied ${changes.length} change${changes.length > 1 ? "s" : ""}` });
    } else {
      setResult({ ok: false, text: r.error ?? "refused" });
    }
  };

  return (
    <Panel
      title="Live tuning"
      right={<span className="muted">{commands.ok ? "changes apply at the next requote" : commands.why}</span>}
      dim={dim}
      className="mm-tuning"
    >
      <div className="tuning">
        {PARAMS.map((spec) => {
          const value = edits[spec.key] ?? shown(spec, params[spec.key]);
          const changed = changes.find((c) => c.key === spec.key);
          return (
            <label key={spec.key} className={`tune ${changed ? (changed.error ? "bad" : "changed") : ""}`} title={spec.help}>
              <span>{spec.label}</span>
              <input
                className="num"
                value={value}
                inputMode="decimal"
                onChange={(e) => {
                  setResult(null);
                  setEdits({ ...edits, [spec.key]: e.target.value });
                }}
              />
              <em>
                {spec.unit}
                {typeof spec.max === "function" && <> ≤ {shown(spec, maxOf(spec, limits))}</>}
              </em>
            </label>
          );
        })}
        <label className={`tune ${changes.some((c) => c.key === "allocate_requests") ? "changed" : ""}`}>
          <span>allocator</span>
          <span className="seg">
            {[true, false].map((on) => (
              <button
                key={String(on)}
                className={(edits.allocate_requests ?? params.allocate_requests) === on ? "on" : ""}
                onClick={(e) => {
                  e.preventDefault();
                  setResult(null);
                  setEdits({ ...edits, allocate_requests: on });
                }}
              >
                {on ? "best first" : "fixed order"}
              </button>
            ))}
          </span>
          <em />
        </label>
      </div>
      <div className="tuning-foot">
        {changes.length > 0 && (
          <ul className="changes">
            {changes.map((c) => {
              const spec = PARAMS.find((p) => p.key === c.key);
              const fmt = (v: number | boolean) => (typeof v === "boolean" ? (v ? "best first" : "fixed order") : spec ? shown(spec, v) : String(v));
              return (
                <li key={c.key} className={c.error ? "ask" : undefined}>
                  {spec?.label ?? "allocator"}: {fmt(c.from)} → {c.error ? <b>{c.error}</b> : fmt(c.to)}
                </li>
              );
            })}
          </ul>
        )}
        <div className="tuning-actions">
          {result && <span className={result.ok ? "bid" : "ask"}>{result.text}</span>}
          <span className="spacer" />
          <button className="btn" disabled={changes.length === 0 || sending} onClick={() => setEdits({})}>
            Reset
          </button>
          <button className="btn primary" disabled={!canSend} onClick={() => void apply()}>
            {sending ? "Applying…" : changes.length ? `Apply ${changes.length} change${changes.length > 1 ? "s" : ""}` : "Apply"}
          </button>
        </div>
      </div>
    </Panel>
  );
}
