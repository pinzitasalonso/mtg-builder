"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, Crown, Dices, Ellipsis, Flag, Layers, RefreshCw, Smartphone, Swords, X, ZoomIn } from "lucide-react";
import { CardArt, ColorPips } from "@/components/mtg";
import { backImageOf, useVerifiedBack } from "@/components/useCardFlip";
import type { PlayCard, Zone } from "@/lib/playtest";
import type { HandRead } from "@/lib/practice/hand";
import { TABLE_GROUND } from "@/lib/table-ground";

/* The pieces of a playtest table, shared by the solo table (PlaytestModal)
   and the practice game against the AI (PracticeTable): a card, a pile, a
   life counter, a card's ⋯ menu, the big preview, and a side panel. */

export interface MenuState {
  card: PlayCard;
  zone: Zone;
  anchor: DOMRect;
}
export interface Zoom {
  card: PlayCard;
  /** Where the card was when it was hovered. The preview only lives while the
      card is still there: a card that was just played or cast leaves its zone,
      and an unmounted element never fires pointerleave to clear the hover. */
  zone: Zone;
  anchor: DOMRect;
  /** Opened by a mouse resting on the card (it closes when the mouse
      leaves), not by 🔍 (it closes with a tap anywhere, on a backdrop). */
  hover?: boolean;
}

/* Only a device that can really hover gets previews on hover. A phone fires
   "mouse" pointer events of its own after a tap, at the spot tapped: when the
   next card in hand slid under that spot its preview opened, its backdrop
   came up under the "mouse", the card lost it, the preview closed, and round
   again until you tapped somewhere else. */
const canHover = () => typeof window !== "undefined" && window.matchMedia("(any-hover: hover) and (any-pointer: fine)").matches;

/* One card on the table. The primary click is the zone's natural move; ⋯
   opens the full menu; hover (mouse) or 🔍 (touch) shows it large. */
export function PtCard({
  card,
  zone,
  onPrimary,
  onMenu,
  onZoom,
  onTurn,
  selected,
  playable,
  targeted,
  badge,
  stat,
  stack,
}: {
  card: PlayCard;
  zone: Zone;
  onPrimary: (card: PlayCard, zone: Zone, anchor: DOMRect) => void;
  onMenu: (anchor: DOMRect, card: PlayCard, zone: Zone) => void;
  /** Open the preview; null closes it. hover: the mouse arrived (or left:
      then only a preview it opened closes). */
  onZoom: (card: PlayCard | null, zone?: Zone, anchor?: DOMRect, hover?: boolean) => void;
  onTurn: (card: PlayCard) => void;
  /** Practice games: picked (as an attacker, or a blocker being placed). */
  selected?: boolean;
  /** Practice games: something you can do now (a card you can afford, a
      creature that can attack): it glows, as in Arena. */
  playable?: boolean;
  /** Practice games: the target of the opponent's spell. */
  targeted?: boolean;
  /** Practice games: a word on the card ("Attacking", "Blocks X"). */
  badge?: string;
  /** Practice games: power/toughness now, when it isn't the printed one. */
  stat?: string | null;
  /** Practice games, lands: on the pile, on top of the card before. "same":
      the same land (a thin strip of the one below shows); "other": a
      different land (a little more shows, to tell them apart). */
  stack?: "same" | "other";
}) {
  // A double-faced card shows the face the game says. The new face swaps in
  // halfway through a quick turn, on a layer of its own so the turn doesn't
  // fight the tapped card's rotation.
  const back = useVerifiedBack(card.name, card.imageUri);
  const flipped = !!card.flipped;
  const [shown, setShown] = useState(flipped);
  const [turning, setTurning] = useState(false);
  const was = useRef(flipped);
  useEffect(() => {
    if (flipped === was.current) return;
    was.current = flipped;
    setTurning(true);
    const swap = setTimeout(() => setShown(flipped), 140);
    const done = setTimeout(() => setTurning(false), 300);
    return () => {
      clearTimeout(swap);
      clearTimeout(done);
    };
  }, [flipped]);
  // A card that's already turned over (a modal land the AI played land side
  // up) shows its back at once: waiting for the check would flash the front
  // first. Its back exists, or it couldn't have been turned.
  const backSrc = back ?? (card.flipped ? backImageOf(card.name, card.imageUri) : null);
  const src = shown && backSrc ? backSrc : card.imageUri || undefined;

  return (
    <div
      className="pt-card"
      data-tapped={card.tapped ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-playable={playable ? "true" : undefined}
      data-targeted={targeted ? "true" : undefined}
      data-stacked={stack}
      aria-label={card.name}
      onClick={(e) => {
        e.stopPropagation();
        onPrimary(card, zone, e.currentTarget.getBoundingClientRect());
      }}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse" && canHover()) onZoom(card, zone, e.currentTarget.getBoundingClientRect(), true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse" && canHover()) onZoom(null, undefined, undefined, true);
      }}
    >
      <div className="pt-card-inner">
        <div className={`pt-card-face${turning ? " card-flip" : ""}`}>
          {card.token ? (
            // A token has no scan (and no card to look up by name).
            <div className="pt-token">
              <span>{card.name}</span>
              <span className="pt-token-kind">{card.token.kind === "artifact" ? "Artifact token" : "Token"}</span>
            </div>
          ) : (
            <CardArt name={card.name} src={src} prefer="src" version="normal" loading="lazy" radius={0} style={{ position: "absolute", inset: 0 }} />
          )}
        </div>
      </div>
      {badge && <span className="pt-badge">{badge}</span>}
      {stat && <span className="pt-stat">{stat}</span>}
      {card.commander && (
        <span className="pt-cmdr" title="Commander" aria-label="Commander">
          <Crown size={12} strokeWidth={2.5} />
        </span>
      )}
      <button
        type="button"
        className="pt-card-btn pt-card-menu"
        aria-label={`${card.name}: more moves`}
        onClick={(e) => {
          e.stopPropagation();
          onMenu(e.currentTarget.getBoundingClientRect(), card, zone);
        }}
      >
        <Ellipsis size={16} strokeWidth={2.5} />
      </button>
      <button
        type="button"
        className="pt-card-btn pt-card-zoom"
        aria-label={`Preview ${card.name}`}
        onClick={(e) => {
          e.stopPropagation();
          onZoom(card, zone, e.currentTarget.getBoundingClientRect());
        }}
      >
        <ZoomIn size={15} strokeWidth={2.25} />
      </button>
      {back && zone !== "library" && (
        <button
          type="button"
          className="pt-card-btn pt-card-turn"
          aria-label={flipped ? `Show the front of ${card.name}` : `Turn ${card.name} over`}
          aria-pressed={flipped}
          title={flipped ? "Show the front" : "Turn over"}
          onClick={(e) => {
            e.stopPropagation();
            onTurn(card);
          }}
        >
          <RefreshCw size={13} strokeWidth={2.5} />
        </button>
      )}
    </div>
  );
}

/** The title of both tables. The icon is centred on the line; the name and
    whatever follows it (the deck, the opponent) share a baseline. */
export function TableTitle({ children }: { children?: React.ReactNode }) {
  return (
    <div className="pt-title">
      <Dices className="pt-title-icon" size={21} strokeWidth={2} aria-hidden />
      <span className="id-display pt-title-name">Playtest</span>
      {children}
    </div>
  );
}

/** The two ways to play, as two large choices at the top of the page where
    a match is set up: alone (try hands), or a match against an opponent.
    The one you're in is lit. It sits in the page, above "Pick an opponent",
    so it's seen before anything is picked. (It was a small switch beside
    the title: easy to miss, and it pushed the title off its line.) */
export function PlayWays({ mode, onSolo, onMatch }: { mode: "solo" | "match"; onSolo?: () => void; onMatch?: () => void }) {
  const ways = [
    { id: "solo" as const, name: "Solo", what: "Just you. Draw hands, try your lines.", icon: <Layers size={20} strokeWidth={2} />, go: onSolo },
    { id: "match" as const, name: "Match", what: "Against an opponent with a real deck.", icon: <Swords size={20} strokeWidth={2} />, go: onMatch },
  ];
  return (
    <div className="pw" role="radiogroup" aria-label="How to play">
      {ways.map((w) => (
        <button key={w.id} type="button" role="radio" aria-checked={mode === w.id} className="pw-way" onClick={mode === w.id ? undefined : w.go}>
          <span className="pw-icon" aria-hidden>
            {w.icon}
          </span>
          <span className="pw-text">
            <span className="id-display pw-name">{w.name}</span>
            <span className="pw-what">{w.what}</span>
          </span>
          {/* The one you're in is ticked; the other one takes you there. */}
          <span className="pw-mark" aria-hidden>
            {mode === w.id ? <Check size={13} strokeWidth={3} /> : <ArrowRight size={17} strokeWidth={2.25} />}
          </span>
        </button>
      ))}
    </div>
  );
}

/** A permanent with what's attached to it (an Equipment, an Aura): each
    attached card tucked behind it, its name bar showing above. `under` are
    the attached cards' elements, `children` the permanent's own. */
export function AttachGroup({ under, children }: { under: React.ReactNode[]; children: React.ReactNode }) {
  if (!under.length) return <>{children}</>;
  return (
    <div className="pt-attach" data-count={under.length}>
      {under}
      {children}
    </div>
  );
}

export function PileZone({ label, cards, top, onOpen }: { label: string; cards: PlayCard[]; top?: PlayCard; onOpen: () => void }) {
  return (
    <div className="pt-zone">
      <div className="pt-zone-label">
        {label} <span>{cards.length}</span>
      </div>
      <div
        className={`pt-pile${top ? "" : " pt-pile-empty"}`}
        role="button"
        tabIndex={0}
        title={`Open ${label.toLowerCase()}`}
        onClick={onOpen}
        onKeyDown={(e) => e.key === "Enter" && onOpen()}
      >
        {top ? (
          <CardArt name={top.name} src={top.imageUri || undefined} prefer="src" version="normal" loading="lazy" radius={0} style={{ position: "absolute", inset: 0 }} />
        ) : (
          "—"
        )}
      </div>
    </div>
  );
}

/* A life total. A change shows: the counter flashes, and the difference
   floats up from it ("−3", "+2"), so a hit is hard to miss. */
export function LifeCounter({ label, value, onDelta }: { label: string; value: number; onDelta: (d: number) => void }) {
  const was = useRef(value);
  const [pop, setPop] = useState<{ delta: number; n: number } | null>(null);
  useEffect(() => {
    const delta = value - was.current;
    was.current = value;
    if (!delta) return;
    setPop((p) => ({ delta, n: (p?.n ?? 0) + 1 }));
    const t = setTimeout(() => setPop(null), 1400);
    return () => clearTimeout(t);
  }, [value]);
  return (
    <div className="pt-life" title={`${label} life`} data-hit={pop ? (pop.delta < 0 ? "down" : "up") : undefined} key={pop ? `hit-${pop.n}` : "still"}>
      {pop && (
        <span className="pt-life-pop" aria-hidden>
          {pop.delta > 0 ? `+${pop.delta}` : `−${-pop.delta}`}
        </span>
      )}
      <span className="pt-life-label">{label}</span>
      <button type="button" className="pt-life-5" onClick={() => onDelta(-5)} aria-label={`${label} minus five`}>
        −5
      </button>
      <button type="button" onClick={() => onDelta(-1)} aria-label={`${label} minus one`}>
        −
      </button>
      <span className="pt-life-value">{value}</span>
      <button type="button" onClick={() => onDelta(1)} aria-label={`${label} plus one`}>
        +
      </button>
      <button type="button" className="pt-life-5" onClick={() => onDelta(5)} aria-label={`${label} plus five`}>
        +5
      </button>
    </div>
  );
}

/* The ⋯ menu, anchored to its card. Fixed and portalled to <body> so the
   scrolling battlefield can't clip it; opens upward from the hand row. */
export function ActionMenu<S>({
  menu,
  options,
  onPick,
  onClose,
  onReport,
}: {
  menu: MenuState;
  options: { label: string; step: S }[];
  onPick: (step: S) => void;
  onClose: () => void;
  /** In a match: "Report a problem" with this card, last in its menu. */
  onReport?: () => void;
}) {
  const W = 236;
  const a = menu.anchor;
  // Open toward the more room, and scroll if even that is short (a phone
  // held sideways is about 340px tall).
  const above = a.top - 14;
  const below = window.innerHeight - a.bottom - 14;
  const up = below < 320 && above > below;
  const left = Math.max(8, Math.min(a.left, window.innerWidth - W - 8));
  const place: React.CSSProperties =
    Math.max(above, below) < 180
      ? { top: 8, maxHeight: window.innerHeight - 16 }
      : up
        ? { bottom: window.innerHeight - a.top + 6, maxHeight: above }
        : { top: a.bottom + 6, maxHeight: below };
  return (
    <>
      <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 89 }} />
      <div className="pt-menu" style={{ position: "fixed", left, width: W, zIndex: 90, overflowY: "auto", ...place }} role="menu">
        <div className="pt-menu-title">{menu.card.name}</div>
        {options.map((o) => (
          <button key={o.label} type="button" role="menuitem" onClick={() => onPick(o.step)}>
            {o.label}
          </button>
        ))}
        {onReport && (
          <>
            <div className="pt-menu-rule" role="separator" />
            <button type="button" role="menuitem" className="pt-menu-report" onClick={onReport}>
              <Flag size={14} strokeWidth={2.25} /> Report a problem
            </button>
          </>
        )}
      </div>
    </>
  );
}

/* A large, readable copy of a card beside the one under the pointer — to the
   right when there's room, else the left, else centred (phones). Touch opens
   it with 🔍 and dismisses it with a tap anywhere. The copy itself ignores
   the pointer: if it ever overlapped the hovered card it would otherwise
   steal the hover, close, and reopen in a flicker. */
export function ZoomPreview({ zoom, onDismiss }: { zoom: Zoom; onDismiss: () => void }) {
  // As big as fits: a phone held sideways is short, not narrow.
  const W = Math.round(Math.min(300, window.innerWidth - 24, (window.innerHeight - 16) / 1.4));
  const H = Math.round(W * 1.4);
  const a = zoom.anchor;
  const left =
    a.right + 12 + W <= window.innerWidth
      ? a.right + 12
      : a.left - 12 - W >= 0
        ? a.left - 12 - W
        : Math.round((window.innerWidth - W) / 2);
  const top = Math.max(8, Math.min(a.top + a.height / 2 - H / 2, window.innerHeight - H - 8));
  // The face that's up.
  const back = useVerifiedBack(zoom.card.name, zoom.card.imageUri);
  // The face that's up, at once: the back of a turned card without waiting
  // for its check, which would show the front for a moment (a flash).
  const src = zoom.card.flipped ? (back ?? backImageOf(zoom.card.name, zoom.card.imageUri) ?? zoom.card.imageUri) || undefined : zoom.card.imageUri || undefined;
  return (
    <>
      {/* A preview opened by 🔍 closes with a tap anywhere; one opened by the
          mouse closes when it leaves the card, and needs no backdrop (which
          would take the mouse off the card and close it at once). */}
      {!zoom.hover && <div className="pt-zoom-backdrop" onClick={onDismiss} style={{ position: "fixed", inset: 0, zIndex: 91 }} />}
      <div style={{ position: "fixed", top, left, width: W, height: H, zIndex: 92, pointerEvents: "none", animation: "sp-fade .12s ease", borderRadius: "4.8%/3.5%", overflow: "hidden", boxShadow: "0 24px 60px -18px rgba(0,0,0,.9), 0 0 0 1px rgba(255,255,255,.14)", background: "#000" }}>
        <CardArt key={src} name={zoom.card.name} src={src} prefer="src" version="normal" loading="eager" radius={0} style={{ position: "absolute", inset: 0 }} />
      </div>
    </>
  );
}

export function Panel({ title, onClose, children, narrow }: { title: string; onClose: () => void; children: React.ReactNode; /** A short form, not a pile of cards. */ narrow?: boolean }) {
  return (
    <div className="pt-panel-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className={narrow ? "pt-panel pt-panel-narrow" : "pt-panel"} role="dialog" aria-label={title}>
        <div className="pt-panel-head">
          <span className="id-display" style={{ fontSize: 20, color: "#fff" }}>
            {title}
          </span>
          <button type="button" className="pt-btn" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="pt-panel-body">{children}</div>
      </div>
    </div>
  );
}

/** How the library panel lays the cards out. */
export type LibraryOrder = "draw" | "name";

/** Your library as it will be drawn (the first card is the top one), or by
    name as a search would lay it out. */
export function orderLibrary<T extends { name: string }>(library: T[], order: LibraryOrder): T[] {
  return order === "name" ? [...library].sort((a, b) => a.name.localeCompare(b.name)) : library;
}

/** The line above the library's cards: the two orders, what the one on
    means, and whatever the table adds (Shuffle). It opens in draw order. */
export function LibraryOrderBar({ order, onOrder, children }: { order: LibraryOrder; onOrder: (o: LibraryOrder) => void; children?: React.ReactNode }) {
  return (
    <div className="pt-lib-bar">
      <div className="pt-seg" role="radiogroup" aria-label="Order">
        <button type="button" role="radio" aria-checked={order === "draw"} onClick={() => onOrder("draw")}>
          Draw order
        </button>
        <button type="button" role="radio" aria-checked={order === "name"} onClick={() => onOrder("name")}>
          A to Z
        </button>
      </div>
      <span className="pt-lib-note">{order === "draw" ? "The first card is the next one you draw." : "By name, as a search would show it."}</span>
      {children}
    </div>
  );
}

/* Scry X: the top X cards of your library, each kept on top or sent to
   the bottom (tap a card to switch), in an order you set with the arrows:
   the left one ends up on top. */
export function ScryPanel({
  library,
  onDone,
  onClose,
  onZoom,
}: {
  library: PlayCard[];
  onDone: (top: number[], bottom: number[]) => void;
  onClose: () => void;
  onZoom: (card: PlayCard | null, zone?: Zone, anchor?: DOMRect, hover?: boolean) => void;
}) {
  const max = Math.min(10, library.length);
  const [n, setN] = useState(Math.min(1, max));
  const [order, setOrder] = useState<number[]>(() => library.slice(0, Math.min(1, max)).map((c) => c.iid));
  const [bottom, setBottom] = useState<number[]>([]);
  const look = (k: number) => {
    const x = Math.max(1, Math.min(max, k));
    setN(x);
    setOrder(library.slice(0, x).map((c) => c.iid));
    setBottom([]);
  };
  const byId = new Map(library.map((c) => [c.iid, c]));
  const shown = order.map((iid) => byId.get(iid)).filter((c): c is PlayCard => !!c);
  const toggle = (iid: number) => setBottom((b) => (b.includes(iid) ? b.filter((x) => x !== iid) : [...b, iid]));
  const move = (i: number, d: -1 | 1) =>
    setOrder((o) => {
      const j = i + d;
      if (j < 0 || j >= o.length) return o;
      const next = [...o];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  const kept = order.filter((iid) => !bottom.includes(iid));
  const sent = order.filter((iid) => bottom.includes(iid));
  return (
    <Panel title={`Scry ${n}`} onClose={onClose}>
      <div className="pt-scry-x" role="group" aria-label="How many to look at">
        <span>Look at the top</span>
        <button type="button" className="pt-btn" onClick={() => look(n - 1)} disabled={n <= 1} aria-label="One fewer">
          −
        </button>
        <b aria-live="polite">{n}</b>
        <button type="button" className="pt-btn" onClick={() => look(n + 1)} disabled={n >= max} aria-label="One more">
          +
        </button>
        <span>
          card{n === 1 ? "" : "s"}. Tap a card to send it to the bottom; the arrows set the order (left ends up on top).
        </span>
      </div>
      {shown.length === 0 ? (
        <div className="pt-empty">Your library is empty.</div>
      ) : (
        <div className="pt-row pt-scry-row">
          {shown.map((c, i) => (
            <div key={c.iid} className="pt-scry-card" data-bottom={bottom.includes(c.iid) ? "true" : undefined}>
              <PtCard card={c} zone="library" onPrimary={() => toggle(c.iid)} onMenu={() => toggle(c.iid)} onZoom={onZoom} onTurn={() => {}} />
              <div className="pt-scry-controls">
                <button type="button" className="pt-btn" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${c.name} left`}>
                  ‹
                </button>
                <button type="button" className={bottom.includes(c.iid) ? "pt-btn" : "pt-btn pt-btn-gold"} onClick={() => toggle(c.iid)}>
                  {bottom.includes(c.iid) ? "Bottom" : "Top"}
                </button>
                <button type="button" className="pt-btn" onClick={() => move(i, 1)} disabled={i === shown.length - 1} aria-label={`Move ${c.name} right`}>
                  ›
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="pt-panel-note">
        {kept.length} on top, {sent.length} on the bottom.
        <button type="button" className="pt-btn pt-btn-gold" style={{ marginLeft: 10 }} onClick={() => onDone(kept, sent)} disabled={!shown.length}>
          Done
        </button>
      </p>
    </Panel>
  );
}

/* Phones play the table sideways. A web page can't turn an iPhone's screen,
   so held upright the table asks for it (CSS shows this only on a phone in
   portrait); Android can, from fullscreen, which useLandscapeLock asks for. */
export function RotateHint({ onClose }: { onClose: () => void }) {
  return (
    <div className="pt-rotate" role="alert">
      <Smartphone size={44} strokeWidth={1.75} className="pt-rotate-icon" aria-hidden />
      <div className="id-display" style={{ fontSize: 24, color: "#fff" }}>
        Turn your phone sideways
      </div>
      <p>The table is laid out for landscape. If the screen doesn&apos;t turn, check that rotation lock is off.</p>
      <button type="button" className="pt-btn" onClick={onClose}>
        <X size={14} strokeWidth={2.5} /> Close
      </button>
    </div>
  );
}

/** On a phone, open the playtest fullscreen and locked to landscape where
    the browser allows it (Android Chrome; never an iPhone). It runs as the
    table opens, so it still counts as the tap that opened it. Undone on
    close. */
export function useLandscapeLock() {
  useEffect(() => {
    const phone = window.matchMedia("(pointer: coarse)").matches && Math.min(window.screen.width, window.screen.height) < 500;
    const el = document.documentElement;
    const orientation = window.screen.orientation as (ScreenOrientation & { lock?: (o: string) => Promise<void> }) | undefined;
    if (!phone || !document.fullscreenEnabled || typeof el.requestFullscreen !== "function" || typeof orientation?.lock !== "function") return;
    let live = true;
    let locked = false;
    el.requestFullscreen({ navigationUI: "hide" })
      .then(() => (live ? orientation.lock!("landscape") : undefined))
      .then(() => void (locked = live))
      .catch(() => {});
    return () => {
      live = false;
      try {
        if (locked) orientation.unlock();
      } catch {
        /* not locked after all */
      }
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, []);
}

/** While a table is open, the page behind it takes the table's colour. An
    iPhone held sideways keeps a page inside the screen's safe area and
    paints the strips beside the notch with the page's own background: on
    the light ground that was two white bars either side of a dark table.
    The browser's bar takes the colour too. Put back on close. */
export function useTableGround() {
  useEffect(() => {
    const els = [document.documentElement, document.body];
    const was = els.map((el) => el.style.backgroundColor);
    for (const el of els) el.style.backgroundColor = TABLE_GROUND;
    const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
    const tints = metas.map((m) => m.content);
    for (const m of metas) m.content = TABLE_GROUND;
    return () => {
      els.forEach((el, i) => (el.style.backgroundColor = was[i]!));
      metas.forEach((m, i) => (m.content = tints[i]!));
    };
  }, []);
}

/* On a phone held sideways the hand is a strip of card tops along the
   bottom. A tap raises it over the board (the cover takes that first tap,
   so it can't play a card you haven't seen), and it drops again after a
   play or with Hide. Both buttons are hidden everywhere else. */
/** "Report a problem" with a card, from its menu in a match: what went
    wrong, in the player's words. It's sent with the table's last moves and
    kept with the match (POST /api/practice/<id>/report). */
export function ReportProblem({ gameId, card, whose, zone, turn, log, onClose }: { gameId: string; card: PlayCard; whose: "you" | "opp"; zone: Zone; turn: number; log: string[]; onClose: () => void }) {
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [error, setError] = useState("");
  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (state === "sending") return;
    setState("sending");
    const res = await fetch(`/api/practice/${gameId}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ card: card.name, whose, zone, turn, note, log }),
    }).catch(() => null);
    if (res?.ok) return setState("sent");
    const body = res ? await res.json().catch(() => null) : null;
    setError(typeof body?.error === "string" && res?.status === 429 ? body.error : "Couldn’t send it. Try again.");
    setState("failed");
  }
  return (
    <Panel title="Report a problem" onClose={onClose} narrow>
      {state === "sent" ? (
        <div className="pt-report">
          <p>
            <b>Thanks.</b> It’s saved with this match, for us to look at.
          </p>
          <div className="pt-report-actions">
            <button type="button" className="pt-btn pt-btn-gold" onClick={onClose}>
              Back to the match
            </button>
          </div>
        </div>
      ) : (
        <form className="pt-report" onSubmit={send}>
          <p>
            What went wrong with <b>{card.name}</b>? A sentence is enough. The table’s last moves go with it.
          </p>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={3} placeholder="It should have drawn two cards, and drew one." aria-label="What went wrong" autoFocus />
          {state === "failed" && (
            <p className="pt-report-error" role="alert">
              {error}
            </p>
          )}
          <div className="pt-report-actions">
            <button type="submit" className="pt-btn pt-btn-gold" disabled={state === "sending"}>
              {state === "sending" ? "Sending…" : "Send"}
            </button>
          </div>
        </form>
      )}
    </Panel>
  );
}

/** The opening hand, read: what it holds and whether it's a keep
    (lib/practice/hand). It stands in the middle of the table while nothing
    is on it. `owed` is the cards still to go to the bottom after a
    mulligan: the call waits for them. The children are the buttons that
    go under it. */
export function OpeningRead({ read, mulligans = 0, owed = 0, children }: { read: HandRead; mulligans?: number; owed?: number; children?: React.ReactNode }) {
  const SIZE = ["seven", "six", "five", "four", "three", "two", "one"];
  return (
    <div className="pt-open" data-call={owed ? undefined : read.call} aria-live="polite">
      <div className="pt-open-label">{mulligans ? `Hand of ${SIZE[mulligans] ?? 7 - mulligans}` : "Opening hand"}</div>
      <dl className="pt-open-figs">
        <div data-warn={read.lands === 0 ? "" : undefined}>
          <dt>{read.lands === 1 ? "Land" : "Lands"}</dt>
          <dd>{read.lands}</dd>
        </div>
        <div>
          <dt>Ramp</dt>
          <dd>{read.ramp}</dd>
        </div>
        <div>
          <dt>{read.plays === 1 ? "Play" : "Plays"} by turn 3</dt>
          <dd>{read.plays}</dd>
        </div>
        <div>
          <dt>Colours</dt>
          <dd>{read.colors.length ? <ColorPips colors={read.colors} size={20} /> : "–"}</dd>
        </div>
      </dl>
      {owed > 0 ? (
        <p className="pt-open-call">
          Put {owed} card{owed === 1 ? "" : "s"} from your hand on the bottom.
        </p>
      ) : (
        <p className="pt-open-call">
          <b>{read.title}</b> {read.why}
        </p>
      )}
      {children}
    </div>
  );
}

export function HandToggle({ up, count, onToggle }: { up: boolean; count: number; onToggle: (up: boolean) => void }) {
  return up ? (
    <button type="button" className="pt-btn pt-hand-handle" onClick={() => onToggle(false)}>
      <ChevronDown size={14} strokeWidth={2.5} /> Hide hand
    </button>
  ) : (
    <button type="button" className="pt-hand-cover" aria-label={`Show your hand (${count} card${count === 1 ? "" : "s"})`} onClick={() => onToggle(true)} />
  );
}
