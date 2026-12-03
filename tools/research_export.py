"""Export the flow-prior research for the web UI's Research page.

    python3 tools/research_export.py --out ui/public/research.json \
        --replay data/research/replay_2026-10-18_1359.json \
        /mnt/d/optionsdesk-rec/btc_session.odj /mnt/d/optionsdesk-rec/btc_oct14.odj ...

Takes the journals sorted by time (the same ones the pooled prior was built from)
and writes one JSON file with:
  sessions      per journal: start, minutes, trades, and its trades by days to expiry
  prior         the journals pooled and shrunk by --shrink (journal_stats.pooled_rate)
  walk_forward  prior_walk_forward.walk_forward at each --wf-shrink, level and shape
  strength      prior_strength.strength_scores at --shrink, level and shape
  replays       od_replay --json outputs, copied as they are
Everything comes from the cached journal summaries, so a re-export takes seconds
once the journals have been summarised. The UI rounds for display; values are
rounded here only enough to keep the file small.
"""

import argparse
import json
import os

from journal_stats import DAYS_EDGES, MONEYNESS_EDGES, bucket_counts, cached_summary, pooled_rate
from prior_strength import STRENGTHS, strength_scores
from prior_walk_forward import walk_forward

FORMAT = 1


def r(x, digits=4):
    return round(x, digits)


def sessions(journals, stats):
    out = []
    for path, s in zip(journals, stats):
        minutes, first_ms = s[0], s[1]
        exposure, counts = bucket_counts(*s)
        out.append({
            "journal": os.path.basename(path),
            "start_ms": first_ms,
            "minutes": r(minutes, 1),
            "trades": len(s[-1]),
            "option_minutes": r(sum(map(sum, exposure)), 1),
            "trades_by_days": [sum(row) for row in counts],
        })
    return out


def wf_table(names, rows, total):
    return {
        "names": names,
        "rows": [{"journal": os.path.basename(p), "minutes": r(m, 1), "trades": t,
                  "bits": None if c is None else [r(x) for x in c]} for p, m, t, c in rows],
        "total": {"trades": total[0], "bits": [r(x) for x in total[1]]},
    }


def strength_table(rows, total):
    return {
        "rows": [{"journal": os.path.basename(p), "trades": t, "bits": [r(x) for x in c]} for p, t, c in rows],
        "total": {"trades": total[0], "bits": [r(x) for x in total[1]]},
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("journal", nargs="+", help="journals, sorted by time")
    ap.add_argument("--out", required=True)
    ap.add_argument("--currency", default="BTC")
    ap.add_argument("--shrink", type=float, default=1000.0, help="shrink for the pooled prior and strength")
    ap.add_argument("--wf-shrink", type=float, nargs="+", default=[0.0, 300.0, 1000.0, 3000.0])
    ap.add_argument("--replay", action="append", default=[], help="od_replay --json output")
    args = ap.parse_args()
    if len(args.journal) < 2:
        raise SystemExit("need at least two journals")

    stats = [cached_summary(p) for p in args.journal]
    rate, exposure, counts = pooled_rate(stats, args.shrink)
    level = walk_forward(args.journal, args.wf_shrink)
    shape = walk_forward(args.journal, args.wf_shrink, shape=True)
    out = {
        "format": FORMAT,
        "currency": args.currency,
        "days_edges": DAYS_EDGES[:-1] + [None],
        "moneyness_edges": MONEYNESS_EDGES[:-1] + [None],
        "sessions": sessions(args.journal, stats),
        "prior": {
            "shrink_option_minutes": args.shrink,
            "rate_per_min": [[r(x, 6) for x in row] for row in rate],
            "option_minutes": [[r(x, 1) for x in row] for row in exposure],
            "trades_by_bucket": counts,
        },
        "walk_forward": {
            "shrinks": args.wf_shrink,
            "level": wf_table(*level),
            "shape": wf_table(*shape),
        },
        "strength": {
            "shrink_option_minutes": args.shrink,
            "strengths": [None if m >= 1e8 else m for m in STRENGTHS],  # None = prior only
            "level": strength_table(*strength_scores(args.journal, args.shrink)),
            "shape": strength_table(*strength_scores(args.journal, args.shrink, shape=True)),
        },
        "replays": [json.load(open(p)) for p in args.replay],
    }
    with open(args.out, "w") as f:
        json.dump(out, f, separators=(",", ":"))
        f.write("\n")
    print(f"{args.out}: {len(args.journal)} sessions, {os.path.getsize(args.out)} bytes")


if __name__ == "__main__":
    main()
