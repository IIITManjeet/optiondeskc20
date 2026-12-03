import { count } from "../lib/format";
import { argmax, bits, strengthLabel, type Research } from "../lib/research";
import { Panel } from "./Panel";

/**
 * How much the engine should trust the prior: the forecast (prior × m + recent
 * activity) / (m + 7.2), scored on the next minute's trades for each
 * prior_strength_min m.
 */
export function PriorStrength({ r }: { r: Research }) {
  const s = r.strength;
  const rows = [
    { label: "bits/trade vs flat", t: s.level },
    { label: "shape only", t: s.shape },
  ];
  return (
    <Panel
      title="prior_strength_min"
      className="r-strength"
      right={<span className="muted">{count(s.level.total.trades)} test trades, next-minute forecast</span>}
    >
      <table className="grid">
        <thead>
          <tr>
            <th>m (minutes)</th>
            {s.strengths.map((m) => (
              <th key={String(m)} className="r">
                {strengthLabel(m)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ label, t }) => {
            const best = argmax(t.total.bits);
            return (
              <tr key={label}>
                <td>{label}</td>
                {t.total.bits.map((v, i) => (
                  <td key={i} className={`num r ${i === best ? "best" : ""}`}>
                    {bits(v)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="note muted">
        m = 0 trusts only what is trading now; “prior only” ignores it. Blending the two beats either.
      </p>
    </Panel>
  );
}
