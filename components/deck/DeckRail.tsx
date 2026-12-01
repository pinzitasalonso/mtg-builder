"use client";

// The numbers in the deck page's rail, on a wide screen: what you watch
// while you build. They follow the list as it changes: the Score's four
// axes (as of its last scan), the mana curve, the build's counts, colours
// against the lands that make them, the list by kind, and what you own.
// Each is a small version of what the Stats pane shows in full, and most
// are a way in: to the Stats pane, to a section of the list, to Assemble.

import { ChevronRight } from "lucide-react";
import { CAT_COLOR, ColorPips, MANA, ManaCurve } from "@/components/mtg";
import type { AxisReport } from "@/lib/deck-score-report";

const trim = (n: number) => String(Number(n.toFixed(2)));
// Black's own colour is the track's: its bar is drawn in a grey that shows.
const BAR: Record<string, string> = { B: "#a79db3" };

export default function DeckRailNumbers({
  score,
  axes,
  canScan,
  onOpenStats,
  curve,
  avg,
  onHoverBar,
  onClickBar,
  build,
  colours,
  kinds,
  onKind,
  owned,
}: {
  /** The last scan's Score as it's shown ("5.5"), and its four axes. */
  score: string | null;
  axes: AxisReport[] | null;
  /** The owner, who can run a scan: a deck with none says so. */
  canScan: boolean;
  onOpenStats: () => void;
  /** Cards at each mana value (0 to 6, then 7+), lands left out. */
  curve: number[];
  avg: number;
  /** Pointing at a bar shows only those cards in the list beside it. */
  onHoverBar?: (i: number | null) => void;
  onClickBar?: (i: number) => void;
  /** Lands, and the roles the app has tagged (ramp, draw, removal). */
  build: { label: string; n: number }[];
  /** Spells that need each colour against the lands that make it. */
  colours: { order: string[]; spell: Record<string, number>; land: Record<string, number>; max: number };
  /** The decklist by kind: a jump to each section. */
  kinds: { t: string; n: number }[];
  onKind: (t: string) => void;
  /** Copies of the decklist in the player's collection. */
  owned: { have: number; of: number; onOpen: () => void } | null;
}) {
  const spells = curve.reduce((n, x) => n + x, 0);
  return (
    <div className="deck-rail-numbers">
      {axes?.length ? (
        <section>
          <button type="button" className="deck-rail-head" onClick={onOpenStats} title="See how it was counted">
            <span>Score</span>
            <b>{score}</b>
            <ChevronRight size={13} strokeWidth={2.5} aria-hidden />
          </button>
          {axes.map((a) => (
            <div key={a.key} className="deck-rail-axis" title={`${a.label}: ${a.descriptor}`}>
              <span>{a.label}</span>
              <i>
                <em style={{ width: `${Math.max(0, Math.min(10, a.score)) * 10}%` }} />
              </i>
              <b>{trim(a.score)}</b>
            </div>
          ))}
        </section>
      ) : canScan && spells > 0 ? (
        <section>
          <button type="button" className="deck-rail-head" onClick={onOpenStats}>
            <span>Score</span>
            <b data-quiet>Not scanned yet</b>
            <ChevronRight size={13} strokeWidth={2.5} aria-hidden />
          </button>
        </section>
      ) : null}

      {spells > 0 && (
        <section>
          <div className="deck-rail-head">
            <span>Mana curve</span>
            {Number.isFinite(avg) && <b>{avg.toFixed(2)} average</b>}
          </div>
          <ManaCurve curve={curve} accent="var(--gold)" onHoverBar={onHoverBar} onClickBar={onClickBar} />
        </section>
      )}

      {build.length > 0 && (
        <section>
          <div className="deck-rail-head">
            <span>The build</span>
          </div>
          <dl className="deck-rail-build">
            {build.map((b) => (
              <div key={b.label}>
                <dt>{b.label}</dt>
                <dd>{b.n}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {colours.order.length > 1 && (
        <section>
          <div className="deck-rail-head">
            <span>Colours</span>
            <b data-quiet>spells / lands</b>
          </div>
          {colours.order.map((c) => (
            <div key={c} className="deck-rail-colour" title={`${colours.spell[c]} spells need it, ${colours.land[c]} lands make it`}>
              <ColorPips colors={[c]} size={14} />
              <i>
                <em style={{ width: `${(colours.spell[c]! / colours.max) * 100}%`, background: BAR[c] ?? MANA[c]?.bg ?? "#9aa0a8" }} />
                {/* Where the lands that make it reach. */}
                <u style={{ left: `calc(${Math.min(100, (colours.land[c]! / colours.max) * 100)}% - 1px)` }} />
              </i>
              <b>
                {colours.spell[c]}
                <span> / {colours.land[c]}</span>
              </b>
            </div>
          ))}
        </section>
      )}

      {kinds.length > 0 && (
        <section>
          <div className="deck-rail-head">
            <span>By kind</span>
          </div>
          <nav className="deck-rail-kinds" aria-label="The deck by kind">
            {kinds.map((k) => (
              <button key={k.t} type="button" onClick={() => onKind(k.t)}>
                <i style={{ background: CAT_COLOR[k.t] || "#ccc" }} aria-hidden />
                <span>{k.t}</span>
                <b>{k.n}</b>
              </button>
            ))}
          </nav>
        </section>
      )}

      {owned && owned.of > 0 && (
        <section>
          <button type="button" className="deck-rail-head" onClick={owned.onOpen} title="Tick the cards off as you build it">
            <span>You own</span>
            <b>
              {owned.have} of {owned.of}
            </b>
            <ChevronRight size={13} strokeWidth={2.5} aria-hidden />
          </button>
          <i className="deck-rail-bar">
            <em style={{ width: `${(owned.have / owned.of) * 100}%` }} />
          </i>
        </section>
      )}
    </div>
  );
}
