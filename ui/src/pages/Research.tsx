import { useEffect, useState } from "react";
import { loadResearch, type Research as Data } from "../lib/research";
import { Backtests } from "../panels/Backtests";
import { Empty } from "../panels/Panel";
import { PriorHeatmap } from "../panels/PriorHeatmap";
import { PriorStrength } from "../panels/PriorStrength";
import { SessionFlow } from "../panels/SessionFlow";
import { WalkForward } from "../panels/WalkForward";

const URL = `${import.meta.env.BASE_URL}research.json`;

/**
 * Read-only research results, exported by tools/research_export.py: the flow prior,
 * how well it forecasts trades out of sample, and od_replay backtests. The console's
 * replay runner and saved runs come later (docs/UI.md, phase 5).
 */
export function Research() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadResearch(URL).then(
      (r) => live && setData(r),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, []);

  if (error) return <Empty>Research results unavailable: {error}</Empty>;
  if (!data) return <Empty>Loading research results…</Empty>;
  return (
    <div className="research">
      <p className="research-intro muted">
        Where do {data.currency} options trade, and can the market maker predict it? A flow prior (trades per minute
        per option, by expiry and moneyness) steers the quote budget. Scores are bits per trade against a flat rate
        taken from the test session itself: positive means the forecast knew where trades would land.
      </p>
      <PriorHeatmap r={data} />
      <SessionFlow r={data} />
      <WalkForward r={data} />
      <PriorStrength r={data} />
      <Backtests replays={data.replays} />
    </div>
  );
}
