// The Configs page (/configs): the presets od_web can start od_mm with. Built-ins
// are read-only; any preset can be copied, edited and saved under a new name.
// Console build only, like the Market maker page.

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { usePref } from "../lib/prefs";
import {
  FIELDS,
  GROUPS,
  applyEdits,
  fieldKey,
  getAt,
  shownDefault,
  shownValue,
  unknownKeys,
  validPresetName,
  type Config,
  type Edits,
} from "../lib/presets";
import { Empty, Panel } from "../panels/Panel";
import { getPresets, savePreset } from "./api";
import type { PresetInfo } from "./mmTypes";

export default function Configs() {
  const [presets, setPresets] = useState<PresetInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = usePref("configs.selected", null);
  const [, setRunPreset] = usePref("mm.preset", null);
  const navigate = useNavigate();

  const load = () =>
    getPresets().then(
      (p) => {
        setPresets(p);
        setLoadError(null);
      },
      (e) => setLoadError(String(e)),
    );
  useEffect(() => {
    void load();
  }, []);

  const current = presets?.find((p) => p.id === selected) ?? presets?.[0];

  return (
    <div className="desk">
      <header className="headerbar">
        <span className="ccy">Configs</span>
        <span className="muted">
          presets od_web can start od_mm with: built-ins from examples/ (read-only) and yours in ~/.config/optionsdesk/presets
        </span>
      </header>
      {loadError ? (
        <div className="desk-wait">Can't load presets from od_web ({loadError}). Is od_web running?</div>
      ) : !presets ? (
        <div className="desk-wait">Loading presets…</div>
      ) : (
        <div className="configs-grid">
          <Panel title="Presets" className="cfg-list">
            {presets.length === 0 ? (
              <Empty>No presets</Empty>
            ) : (
              <table className="grid clickable">
                <tbody>
                  {presets.map((p) => (
                    <tr key={p.id} className={p.id === current?.id ? "sel" : undefined} onClick={() => setSelected(p.id)}>
                      <td>{p.name}</td>
                      <td className="muted">{p.builtin ? "built-in" : "yours"}</td>
                      <td>{p.ok ? <span className="bid">ok</span> : <span className="flag" title={p.error}>refused</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
          {current && (
            <PresetEditor
              key={current.id}
              preset={current}
              presets={presets}
              onSaved={async (id) => {
                await load();
                setSelected(id);
              }}
              onRun={() => {
                setRunPreset(current.id);
                navigate("/mm");
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

function PresetEditor({
  preset,
  presets,
  onSaved,
  onRun,
}: {
  preset: PresetInfo;
  presets: PresetInfo[];
  onSaved: (id: string) => Promise<void>;
  onRun: () => void;
}) {
  const base: Config = useMemo(() => (preset.config ?? {}) as Config, [preset]);
  const [edits, setEdits] = useState<Edits>({});
  const [name, setName] = useState(preset.builtin ? `${preset.name}_copy` : preset.name);
  const [overwrite, setOverwrite] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const { config, changes } = applyEdits(base, edits);
  const errors = changes.filter((c) => c.error);
  const extra = unknownKeys(base);
  const nameOk = validPresetName(name);
  const exists = presets.some((p) => !p.builtin && p.name === name);
  const canSave = !saving && nameOk && errors.length === 0 && (!exists || overwrite) && (changes.length > 0 || name !== preset.name || preset.builtin);

  const save = async () => {
    setSaving(true);
    const r = await savePreset(name, preset.id, config, overwrite);
    setSaving(false);
    if (r.ok && r.preset) {
      setResult({ ok: true, text: `saved as ${r.preset.name}` });
      await onSaved(r.preset.id);
    } else setResult({ ok: false, text: r.error ?? "refused" });
  };
  const edit = (key: string, v: string) => {
    setResult(null);
    setEdits({ ...edits, [key]: v });
  };

  return (
    <Panel
      title={
        <>
          {preset.name} <span className="muted">{preset.builtin ? "built-in, read-only: save a copy" : "yours"}</span>
        </>
      }
      right={
        <button className="btn" disabled={!preset.ok} title={preset.ok ? "pick it on the Market maker page" : preset.error} onClick={onRun}>
          Run this preset…
        </button>
      }
      className="cfg-edit"
    >
      {!preset.ok && <div className="cfg-error ask">The engine refuses this preset: {preset.error}</div>}
      <div className="cfg-groups">
        {GROUPS.map((g) => (
          <fieldset key={g} className="cfg-group">
            <legend>{g}</legend>
            {FIELDS.filter((f) => f.group === g).map((f) => {
              const key = fieldKey(f);
              const value = edits[key] ?? shownValue(f, getAt(base, f.path));
              const change = changes.find((c) => c.key === key);
              return (
                <label key={key} className={`tune ${change ? (change.error ? "bad" : "changed") : ""}`} title={change?.error ?? f.help}>
                  <span>{f.label}</span>
                  {f.kind === "bool" ? (
                    <span className="seg">
                      {["true", "false", ""].map((v) => (
                        <button
                          key={v}
                          className={value === v ? "on" : ""}
                          onClick={(e) => {
                            e.preventDefault();
                            edit(key, v);
                          }}
                        >
                          {v === "" ? `default (${shownDefault(f)})` : v === "true" ? "yes" : "no"}
                        </button>
                      ))}
                    </span>
                  ) : (
                    <input
                      className={f.kind === "text" || f.kind === "list" ? "" : "num"}
                      value={value}
                      placeholder={`default ${shownDefault(f)}`}
                      onChange={(e) => edit(key, e.target.value)}
                    />
                  )}
                  <em>{f.unit ?? ""}</em>
                </label>
              );
            })}
          </fieldset>
        ))}
      </div>
      {extra.length > 0 && <div className="muted pad">Kept as they are (not editable here): {extra.join(", ")}</div>}
      <div className="tuning-foot">
        {changes.length > 0 && (
          <ul className="changes">
            {changes.map((c) => (
              <li key={c.key} className={c.error ? "ask" : undefined}>
                {c.label}: {c.from || "default"} → {c.error ? <b>{c.error}</b> : c.to || "default"}
              </li>
            ))}
          </ul>
        )}
        <div className="tuning-actions">
          <span className="muted">save as</span>
          <input className={`name ${nameOk ? "" : "bad"}`} value={name} onChange={(e) => { setResult(null); setName(e.target.value); }} />
          {exists && (
            <label className="muted">
              <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} /> replace yours
            </label>
          )}
          {!nameOk && <span className="ask">1–40 letters, digits, _ or -</span>}
          {result && <span className={result.ok ? "bid" : "ask"}>{result.text}</span>}
          <span className="spacer" />
          <button className="btn" disabled={changes.length === 0 || saving} onClick={() => setEdits({})}>
            Reset
          </button>
          <button className="btn primary" disabled={!canSave} onClick={() => void save()}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </Panel>
  );
}
