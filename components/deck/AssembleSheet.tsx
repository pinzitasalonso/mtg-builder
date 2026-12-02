"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, ExternalLink, Heart, LayoutGrid, List, PackageCheck, Search, SlidersHorizontal, Sparkles, X } from "lucide-react";
import type { CardElsewhere } from "@/app/api/decks/[id]/assemble/route";
import type { OwnedCopy } from "@/components/deck/DeckCardSheet";
import { CardArt, CAT_COLOR, categoryOf, colorsOf, Pip, scanVersionURL, TYPE_ORDER } from "@/components/mtg";
import { isBasicLand } from "@/lib/format";
import type { PoolEntry } from "@/lib/pool-client";
import { addToWishlist } from "@/lib/wishlist-client";
import ReplaceMissing, { type Replaced } from "./ReplaceMissing";
import { ModalShell, ghostBtn, goldBtn } from "./ui";

/* "Assemble deck": building the deck in cardboard. Tick each card as it goes
   into the pile; what's left is what you still have to find. For those, the
   screen says what it knows: the copies in your collection, and which of your
   other decks hold the card (ticked there too: that's where it probably is).
   The ticks are saved on the deck, so the list is the same on your phone.

   It takes the whole screen. The list reads like the deck view: the
   commander first, then the cards by type, A to Z. It can be narrowed to
   what's still to find, what you don't own, or what one of your other decks
   holds: pick a deck, pull those cards out of its box, tick them all. Or
   to what none of your other decks plays: cards that aren't in a box. A
   box at the top finds a card by name: the one in your hand, to tick it.
   The filters are folded away behind a button until they're wanted, so the
   list starts near the top of the screen; a filter that is on shows beside
   the button while they're folded. One of them is by colour, for going
   through a collection that is sorted that way.

   Two ways to look at it. The list has each card's name, and where to look
   for it. The pictures show the cards themselves, which is how you spot one
   in a pile of cardboard: a tap ticks it.

   What never turns up can be swapped for cards you do have ("Replace what
   you haven't found", ReplaceMissing.tsx).

   Each row has the card's picture small. On a wide screen the card the mouse
   is on shows large in a column at the side; on a phone a tap on the picture
   shows it over the list. */

interface State {
  assembled: Set<number>;
  elsewhere: Record<string, CardElsewhere[]>;
  /** The deck is yours: your collection can stand in for what's missing. */
  owner: boolean;
}

/** What the list shows: everything, what's left, what you'd have to buy,
    what's left that one of your other decks holds ("deck:<publicId>"), or
    what's left that none of them plays ("free"). */
type Filter = "all" | "missing" | "owned" | "unowned" | "free" | `deck:${string}`;

/** The colours a card can be filtered by: the five, and "C" for none. */
const COLOURS = ["W", "U", "B", "R", "G", "C"] as const;
const COLOUR_NAME: Record<string, string> = { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green", C: "Colourless" };

/** A card's colours, as a box of cards is sorted: the colours of its cost.
    A card with no cost (a land) goes by the colours it belongs to. None is "C". */
function coloursOf(c: PoolEntry): string[] {
  const found = c.manaCost ? colorsOf(c.manaCost) : [...(c.colorIdentity ?? "")].filter((l) => "WUBRG".includes(l));
  return found.length ? found : ["C"];
}

/** Names in a list, or the cards' pictures. Remembered on this device. */
type View = "list" | "pictures";
const VIEW_KEY = "sp-assemble-view";

/** One of your other decks, as a filter: how many of the cards still to find it holds. */
interface DeckHolding {
  publicId: string;
  name: string;
  missing: number;
  /** Some of them are ticked there: the cardboard is probably in that box. */
  ticked: boolean;
}

const WIDE = "(min-width: 960px)";

export default function AssembleSheet({
  deckId,
  cards,
  owned,
  isCommander,
  onChanged,
  onClose,
}: {
  deckId: string;
  /** The decklist (the deck board). */
  cards: PoolEntry[];
  /** The deck's commander goes first, as in the deck view. */
  isCommander?: (card: PoolEntry) => boolean;
  /** Copies in your collection, by lowercase name. */
  owned: Map<string, OwnedCopy>;
  /** The deck's cards changed here (missing ones were replaced): load them again. */
  onChanged?: () => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const [replacing, setReplacing] = useState(false);
  const [state, setState] = useState<State | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  // The filters are folded away until asked for.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [colours, setColours] = useState<Set<string>>(new Set());
  const toggleColour = (c: string) =>
    setColours((had) => {
      const next = new Set(had);
      if (next.has(c)) next.delete(c);
      else next.add(c);
      return next;
    });
  const [view, setView] = useState<View>("list");
  useEffect(() => {
    try {
      if (localStorage.getItem(VIEW_KEY) === "pictures") setView("pictures");
    } catch {}
  }, []);
  const pickView = (v: View) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {}
  };
  // The card shown large: in the side column on a wide screen, over the list otherwise.
  const [focus, setFocus] = useState<PoolEntry | null>(null);
  const [overlay, setOverlay] = useState<PoolEntry | null>(null);
  const [wide, setWide] = useState(() => typeof window !== "undefined" && window.matchMedia(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const load = useCallback(
    (live: () => boolean = () => true) =>
      fetch(`/api/decks/${deckId}/assemble`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { assembled?: number[]; elsewhere?: Record<string, CardElsewhere[]>; owner?: boolean } | null) => {
          if (!live()) return;
          if (d) setState({ assembled: new Set(d.assembled ?? []), elsewhere: d.elsewhere ?? {}, owner: d.owner === true });
          else setFailed(true);
        })
        .catch(() => live() && setFailed(true)),
    [deckId]
  );
  useEffect(() => {
    let live = true;
    void load(() => live);
    return () => {
      live = false;
    };
  }, [load]);

  const post = (body: unknown) =>
    fetch(`/api/decks/${deckId}/assemble`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then((r) => r.ok)
      .catch(() => false);

  // Tick at once; put it back if the save fails.
  async function tick(list: PoolEntry[], on: boolean) {
    if (!state || !list.length) return;
    const ids = list.map((c) => c.dbId);
    const flip = (to: boolean) =>
      setState((s) => {
        if (!s) return s;
        const assembled = new Set(s.assembled);
        for (const id of ids) {
          if (to) assembled.add(id);
          else assembled.delete(id);
        }
        return { ...s, assembled };
      });
    flip(on);
    setNote("");
    if (!(await post({ cardIds: ids, assembled: on }))) {
      flip(!on);
      setNote("Couldn’t save that. Try again.");
    }
  }

  async function reset() {
    if (!state || busy || !confirm("Untick every card in this deck?")) return;
    setBusy(true);
    if (await post({ reset: true })) setState({ ...state, assembled: new Set() });
    else setNote("Couldn’t reset. Try again.");
    setBusy(false);
  }

  const key = (c: PoolEntry) => c.name.toLowerCase();
  const have = (c: PoolEntry) => owned.get(key(c))?.quantity ?? 0;
  const total = cards.reduce((n, c) => n + c.quantity, 0);
  const done = state ? cards.filter((c) => state.assembled.has(c.dbId)).reduce((n, c) => n + c.quantity, 0) : 0;
  const missing = state ? cards.filter((c) => !state.assembled.has(c.dbId)) : [];
  // Still to find, and not in your collection: what you'd have to get.
  const toBuy = missing.filter((c) => have(c) < c.quantity);
  // Still to find, and yours: somewhere in your collection (or in another deck's box).
  const toPull = missing.filter((c) => have(c) >= c.quantity);
  // Still to find, and in none of your other decklists: not in another deck's
  // box. (A deck that only has it in its pool doesn't hold the cardboard.)
  const free = state ? missing.filter((c) => !(state.elsewhere[key(c)] ?? []).some((d) => d.deck > 0)) : [];
  // Still to find, and a card another could stand in for: not the commander, not a basic land.
  const swappable = missing.filter((c) => !isCommander?.(c) && !isBasicLand(c.typeLine));

  // The swaps were made. In this deck: its cards are loaded again, and so is
  // where they are. In a new deck: go there.
  function replaced(r: Replaced) {
    setReplacing(false);
    if (r.copy) {
      router.push(`/deck/${r.deck}`);
      return;
    }
    onChanged?.();
    void load();
    setFilter("missing");
    setNote(
      `Replaced ${r.replaced} ${r.replaced === 1 ? "card" : "cards"} with ${r.replaced === 1 ? "one" : "ones"} from your collection. The list as it was is in Versions.` +
        (r.skipped.length ? ` Not allowed in this format, so left out: ${r.skipped.join(", ")}.` : "")
    );
  }

  // Your other decks that hold cards still to find, the most first. A deck
  // stays in the row while it's the one picked, even once it's emptied.
  const holdings = useMemo(() => {
    if (!state) return [];
    const by = new Map<string, DeckHolding>();
    for (const c of cards) {
      const left = !state.assembled.has(c.dbId);
      for (const d of state.elsewhere[key(c)] ?? []) {
        const h = by.get(d.publicId) ?? { publicId: d.publicId, name: d.name, missing: 0, ticked: false };
        if (left) {
          h.missing += 1;
          h.ticked ||= d.assembled;
        }
        by.set(d.publicId, h);
      }
    }
    return [...by.values()].filter((h) => h.missing > 0 || filter === `deck:${h.publicId}`).sort((a, b) => b.missing - a.missing || a.name.localeCompare(b.name));
  }, [cards, state, filter]);
  const pickedDeck = filter.startsWith("deck:") ? (holdings.find((h) => `deck:${h.publicId}` === filter) ?? null) : null;
  // How many filters are on: what the button says while they're folded away.
  const filtering = (filter === "all" ? 0 : 1) + colours.size;

  // What the status filter leaves: everything, what's left, or a part of it.
  const byStatus = useMemo(() => {
    if (!state) return [];
    if (filter === "missing") return missing;
    if (filter === "owned") return toPull;
    if (filter === "unowned") return toBuy;
    if (filter === "free") return free;
    if (filter.startsWith("deck:")) {
      const id = filter.slice(5);
      return missing.filter((c) => (state.elsewhere[key(c)] ?? []).some((d) => d.publicId === id));
    }
    return cards;
    // missing, toPull, toBuy and free are worked out from cards, state and owned on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cards, state, owned, filter]);
  // How many of those are of each colour: the numbers on the colour filter.
  const colourCount = useMemo(() => {
    const n: Record<string, number> = {};
    for (const c of byStatus) for (const col of coloursOf(c)) n[col] = (n[col] ?? 0) + 1;
    return n;
  }, [byStatus]);

  const shown = useMemo(() => {
    let list = byStatus;
    if (colours.size) list = list.filter((c) => coloursOf(c).some((col) => colours.has(col)));
    // The box at the top: the card whose name has these letters.
    const q = query.trim().toLowerCase();
    return q ? list.filter((c) => c.name.toLowerCase().includes(q)) : list;
  }, [byStatus, colours, query]);

  // The deck view's order: the commander, then each type, A to Z within it.
  const groups = useMemo(() => {
    const commander = shown.filter((c) => isCommander?.(c));
    const by = new Map<string, PoolEntry[]>();
    for (const c of shown) {
      if (isCommander?.(c)) continue;
      const k = categoryOf(c.typeLine);
      by.set(k, [...(by.get(k) ?? []), c]);
    }
    return [
      ...(commander.length ? [{ type: "Commander", cards: commander }] : []),
      ...TYPE_ORDER.filter((t) => by.has(t)).map((t) => ({ type: t, cards: by.get(t)!.sort((a, b) => a.name.localeCompare(b.name)) })),
    ];
    // isCommander is the page's own function, new on every render: the deck's cards are what it reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  async function wishMissing() {
    if (busy || !toBuy.length) return;
    setBusy(true);
    const r = await addToWishlist(
      toBuy.map((c) => ({ name: c.name, quantity: Math.max(1, c.quantity - have(c)), imageUri: c.imageUri, typeLine: c.typeLine, manaCost: c.manaCost, colorIdentity: c.colorIdentity }))
    );
    setBusy(false);
    setNote(r.ok ? `${(r.added ?? 0) + (r.raised ?? 0)} added to your wishlist${r.already ? `, ${r.already} already there` : ""}.` : (r.error ?? "Couldn’t add them."));
  }

  const pickDeck = (publicId: string) => {
    setFilter(`deck:${publicId}`);
    setNote("");
  };
  const showLarge = (c: PoolEntry) => (wide ? setFocus(c) : setOverlay(c));
  // The side column shows the card the mouse was last on, else the first in the list.
  const large = (focus && shown.some((c) => c.dbId === focus.dbId) ? focus : null) ?? groups[0]?.cards[0] ?? null;
  const pad = wide ? "0 32px" : "0 16px";

  return (
    <ModalShell onDismiss={onClose} maxWidth={0} fullScreen labelledBy="assemble-title">
      {/* The head: the title, the progress, Close. It stays while the list scrolls. */}
      <header style={{ flex: "none", borderBottom: "1px solid var(--line)", background: "var(--bg)" }}>
        <div style={{ maxWidth: 1180, margin: "0 auto", padding: wide ? "18px 32px 14px" : "14px 16px 12px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <h2 id="assemble-title" style={{ margin: 0, display: "flex", alignItems: "center", gap: 9, fontFamily: "var(--font-display)", fontSize: wide ? 26 : 22, fontWeight: 700, color: "var(--frame-ink)" }}>
              <PackageCheck size={wide ? 24 : 21} strokeWidth={2} /> Assemble deck
            </h2>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {state && state.assembled.size > 0 && total - done === 0 && (
                <button onClick={onClose} style={{ ...goldBtn, padding: "7px 16px" }}>
                  Done
                </button>
              )}
              <button onClick={onClose} style={{ ...ghostBtn, padding: "7px 14px" }}>
                Close
              </button>
            </div>
          </div>
          {state && (
            <>
              <div aria-live="polite" style={{ display: "flex", alignItems: "baseline", gap: 10, marginTop: 10 }}>
                <span data-testid="assemble-progress" style={{ fontSize: 14, color: "var(--t2)", fontWeight: 500 }}>
                  <b style={{ fontFamily: "var(--font-display)", fontSize: wide ? 26 : 22, fontWeight: 700, color: "var(--frame-ink)", marginRight: 2 }}>
                    {done} of {total}
                  </b>{" "}
                  cards in the deck
                </span>
                <span style={{ marginLeft: "auto", fontSize: 14, color: total - done === 0 ? "#0d8a5f" : "var(--t2)", fontWeight: 600 }}>{total - done === 0 ? "All there" : `${total - done} to find`}</span>
                {done > 0 && (
                  <button onClick={reset} disabled={busy} style={{ border: "none", background: "none", padding: 0, fontFamily: "var(--font-ui)", fontSize: 13, color: "var(--t3)", textDecoration: "underline", cursor: "pointer" }}>
                    Untick all
                  </button>
                )}
              </div>
              <div style={{ height: 8, borderRadius: 999, background: "var(--bg3)", overflow: "hidden", marginTop: 8 }}>
                <div style={{ width: `${total ? (done / total) * 100 : 0}%`, height: "100%", borderRadius: 999, background: total - done === 0 ? "#0d8a5f" : "var(--gold)", transition: "width .2s ease" }} />
              </div>
            </>
          )}
        </div>
      </header>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", overscrollBehavior: "contain" }}>
        <div style={{ maxWidth: 1180, margin: "0 auto", padding: pad, display: "flex", gap: 32, alignItems: "flex-start" }}>
          <div style={{ flex: 1, minWidth: 0, padding: "16px 0 40px" }}>
            {failed ? (
              <p role="alert" style={{ margin: 0, fontSize: 14, color: "#ff9c86" }}>Couldn’t load this deck’s list. Close this and try again.</p>
            ) : !state ? (
              <p style={{ margin: 0, fontSize: 14, color: "var(--t2)" }}>Loading…</p>
            ) : (
              <>
                {/* Find a card by name, the filters' button, and how to look at them. */}
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <label style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 8, padding: "0 12px", height: 38, borderRadius: 999, background: "var(--bg2)", boxShadow: "inset 0 0 0 1px var(--line)" }}>
                    <Search size={15} strokeWidth={2.25} style={{ flex: "none", color: "var(--t3)" }} />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Find a card"
                      aria-label="Find a card by name"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      style={{ flex: 1, minWidth: 0, border: "none", outline: "none", background: "none", fontFamily: "var(--font-ui)", fontSize: 15, color: "var(--t1)" }}
                    />
                    {query && (
                      <button type="button" onClick={() => setQuery("")} aria-label="Clear" style={{ flex: "none", display: "flex", border: "none", background: "none", padding: 2, color: "var(--t3)", cursor: "pointer" }}>
                        <X size={15} strokeWidth={2.5} />
                      </button>
                    )}
                  </label>
                  <button
                    type="button"
                    aria-expanded={filtersOpen}
                    aria-controls="assemble-filters"
                    onClick={() => setFiltersOpen((o) => !o)}
                    style={{ ...ghostBtn, flex: "none", height: 38, padding: "0 11px", gap: 6, fontSize: 13.5, ...(filtersOpen ? { background: "var(--bg2)" } : {}), ...(filtering ? { borderColor: "var(--t1)", color: "var(--t1)" } : {}) }}
                  >
                    <SlidersHorizontal size={15} strokeWidth={2.25} />
                    Filters
                    {filtering > 0 && (
                      <span className="id-mono" style={{ minWidth: 18, padding: "0 5px", borderRadius: 999, background: "var(--t1)", color: "var(--bg)", fontSize: 11.5, fontWeight: 700, lineHeight: "18px", textAlign: "center" }}>
                        {filtering}
                      </span>
                    )}
                    <ChevronDown size={14} strokeWidth={2.5} style={{ transform: filtersOpen ? "rotate(180deg)" : "none", transition: "transform .15s ease" }} />
                  </button>
                  <div role="group" aria-label="View" style={{ flex: "none", display: "flex", padding: 3, borderRadius: 999, background: "var(--bg2)", boxShadow: "inset 0 0 0 1px var(--line)" }}>
                    {([["list", List, "List"], ["pictures", LayoutGrid, "Pictures"]] as const).map(([v, Icon, label]) => (
                      <button
                        key={v}
                        type="button"
                        aria-pressed={view === v}
                        aria-label={label}
                        title={label}
                        onClick={() => pickView(v)}
                        style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 38, height: 32, border: "none", borderRadius: 999, cursor: "pointer", background: view === v ? "var(--t1)" : "transparent", color: view === v ? "var(--bg)" : "var(--t2)" }}
                      >
                        <Icon size={16} strokeWidth={2.25} />
                      </button>
                    ))}
                  </div>
                </div>


                {/* Folded, a filter that is on still shows: a tap takes it off. */}
                {!filtersOpen && filtering > 0 && (
                  <div data-testid="assemble-active-filters" style={{ ...chipRow(wide), marginTop: 8 }}>
                    {filter !== "all" && (
                      <ActiveFilter label={filter === "missing" ? "To find" : filter === "owned" ? "You own" : filter === "unowned" ? "Not owned" : filter === "free" ? "In no other deck" : (pickedDeck?.name ?? "Another deck")} onClear={() => setFilter("all")} />
                    )}
                    {COLOURS.filter((c) => colours.has(c)).map((c) => (
                      <ActiveFilter key={c} label={COLOUR_NAME[c]} pip={c} onClear={() => toggleColour(c)} />
                    ))}
                  </div>
                )}

                {filtersOpen && (
                  <div id="assemble-filters" style={{ marginTop: 10, padding: wide ? 14 : 10, borderRadius: 14, boxShadow: "inset 0 0 0 1px var(--line)" }}>
                    {/* What to show: everything, or what's left, split by whether it's yours. */}
                <div role="group" aria-label="Show" style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: wide ? 8 : 6 }}>
                  <Tile on={filter === "all"} onClick={() => setFilter("all")} compact={!wide} label="All" count={cards.length} />
                  <Tile on={filter === "missing"} onClick={() => setFilter("missing")} compact={!wide} label="To find" count={missing.length} />
                  <Tile on={filter === "owned"} onClick={() => setFilter("owned")} compact={!wide} label="You own" count={toPull.length} tone="#0d8a5f" title="Still to find, and in your collection" />
                  <Tile on={filter === "unowned"} onClick={() => setFilter("unowned")} compact={!wide} label="Not owned" count={toBuy.length} tone="#c2402a" title="Still to find, and not in your collection" />
                </div>


                    {/* By colour: any of the ones picked. */}
                    <div style={{ marginTop: 12 }}>
                      <div className="id-label" style={{ color: "var(--t3)", fontSize: 11, marginBottom: 6 }}>
                        Colour
                      </div>
                      {/* On a phone the six share one line. */}
                      <div role="group" aria-label="Colour" style={wide ? wrapRow : { display: "grid", gridTemplateColumns: "repeat(6, minmax(0, 1fr))", gap: 5 }}>
                        {COLOURS.map((c) => {
                          const on = colours.has(c);
                          const n = colourCount[c] ?? 0;
                          return (
                            <button
                              key={c}
                              type="button"
                              aria-pressed={on}
                              aria-label={COLOUR_NAME[c]}
                              title={COLOUR_NAME[c]}
                              onClick={() => toggleColour(c)}
                              style={{ ...ghostBtn, flex: "none", minWidth: 0, padding: wide ? "5px 11px 5px 6px" : "5px 2px", gap: wide ? 7 : 5, fontSize: 13, opacity: n || on ? 1 : 0.45, ...(on ? { background: "var(--t1)", borderColor: "var(--t1)", color: "var(--bg)" } : {}) }}
                            >
                              <Pip sym={c} size={20} />
                              <span className="id-mono" style={{ opacity: 0.8 }}>{n}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                {/* Where the missing cards are: one of your other decks, or
                    none of them. With no other deck holding any, "none" would
                    be every card still to find, so the row isn't shown. */}
                {(holdings.length > 0 || filter === "free") && (
                  <div style={{ marginTop: 12 }}>
                    <div className="id-label" style={{ color: "var(--t3)", fontSize: 11, marginBottom: 6 }}>
                      Your other decks
                    </div>
                    <div role="group" aria-label="In your other decks" style={wrapRow}>
                      <Chip
                        on={filter === "free"}
                        onClick={() => {
                          setFilter("free");
                          setNote("");
                        }}
                        label="In no other deck"
                        count={free.length}
                        title="Still to find, and in none of your other decklists"
                      />
                      {holdings.map((h) => (
                        <Chip
                          key={h.publicId}
                          on={filter === `deck:${h.publicId}`}
                          onClick={() => pickDeck(h.publicId)}
                          label={h.name}
                          count={h.missing}
                          ticked={h.ticked}
                          title={h.ticked ? `Some are ticked as assembled in ${h.name}: they’re probably in that box` : undefined}
                        />
                      ))}
                    </div>
                  </div>
                )}


                    {filtering > 0 && (
                      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}>
                        <button
                          type="button"
                          onClick={() => {
                            setFilter("all");
                            setColours(new Set());
                          }}
                          style={{ border: "none", background: "none", padding: 0, fontFamily: "var(--font-ui)", fontSize: 13, color: "var(--t3)", textDecoration: "underline", cursor: "pointer" }}
                        >
                          Clear the filters
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* A deck picked: pull its cards, tick them all. */}
                {pickedDeck && (
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 14, padding: "10px 12px", borderRadius: 12, background: "var(--bg2)", boxShadow: "inset 0 0 0 1px var(--line)" }}>
                    <span style={{ flex: "1 1 200px", fontSize: 14, color: "var(--t1)", fontWeight: 600 }}>
                      {shown.length ? `${shown.length} to pull from ${pickedDeck.name}` : `Nothing left to pull from ${pickedDeck.name}.`}
                    </span>
                    <Link href={`/deck/${pickedDeck.publicId}`} style={{ ...ghostBtn, padding: "6px 12px", fontSize: 13, textDecoration: "none" }}>
                      <ExternalLink size={13} strokeWidth={2.25} /> Open deck
                    </Link>
                    {shown.length > 0 && (
                      <button onClick={() => void tick(shown, true)} style={{ ...goldBtn, padding: "6px 14px", fontSize: 13 }}>
                        <Check size={14} strokeWidth={3} /> Tick all {shown.length}
                      </button>
                    )}
                  </div>
                )}

                {/* What can't be found: swap it for a card you have, or put it on the wishlist. */}
                {((state.owner && swappable.length > 0) || toBuy.length > 0) && (
                  <div style={{ marginTop: 10 }}>
                    <div className="id-label" style={{ color: "var(--t3)", fontSize: 11, marginBottom: 6 }}>
                      Can’t find some?
                    </div>
                    <div style={chipRow(wide)}>
                      {state.owner && swappable.length > 0 && (
                        <button onClick={() => setReplacing(true)} disabled={busy} style={{ ...ghostBtn, flex: "none", padding: "6px 12px", fontSize: 13 }} title="Swap the unticked cards for cards you own that do the same job">
                          <Sparkles size={14} strokeWidth={2.25} /> Replace the {swappable.length} I haven’t found
                        </button>
                      )}
                      {toBuy.length > 0 && (
                        <button onClick={wishMissing} disabled={busy} style={{ ...ghostBtn, flex: "none", padding: "6px 12px", fontSize: 13 }} title="The unticked cards that aren’t in your collection">
                          <Heart size={14} strokeWidth={2.25} /> Wishlist the {toBuy.length} I don’t own
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {/* The dots on the pictures. */}
                {view === "pictures" && missing.length > 0 && (
                  <div aria-hidden style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px", marginTop: 12, fontSize: 12.5, color: "var(--t3)" }}>
                    {([["#0d8a5f", "In your collection"], ["var(--gold)", "In another of your decks"], ["#c2402a", "Not owned"]] as const).map(([color, label]) => (
                      <span key={label} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <span style={{ width: 9, height: 9, borderRadius: 999, background: color }} /> {label}
                      </span>
                    ))}
                  </div>
                )}
                {note && <p role="status" style={{ margin: "12px 0 0", fontSize: 13, color: "var(--t2)" }}>{note}</p>}
                <div style={{ height: 14 }} />

                {/* Every card is in: say so. */}
                {cards.length > 0 && missing.length === 0 && (
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14, padding: "12px 14px", borderRadius: 12, background: "rgba(13,138,95,.12)", color: "#0d8a5f", fontSize: 14.5, fontWeight: 600 }}>
                    <Check size={18} strokeWidth={3} style={{ flex: "none" }} /> Every card is in the deck. Sleeve it up.
                  </div>
                )}

                {groups.length === 0 && !pickedDeck && (
                  <p style={{ margin: 0, fontSize: 14, color: "var(--t2)" }}>
                    {!cards.length
                      ? "This deck has no cards yet."
                      : query.trim()
                        ? `No card here has “${query.trim()}” in its name.`
                        : colours.size
                          ? "No card of that colour here."
                        : filter === "unowned"
                          ? "You own every card that’s still to find."
                          : filter === "free"
                            ? "Every card still to find is in another of your decks."
                          : filter === "owned"
                            ? "Nothing left to pull from your collection."
                            : filter === "missing"
                              ? "Nothing left to find."
                              : ""}
                  </p>
                )}
                {groups.map((g) => (
                  <section key={g.type} style={{ marginBottom: 16 }}>
                    {/* The deck view's section head: the type's colour, its name, its count. */}
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                      <span style={{ width: 9, height: 9, borderRadius: 3, background: CAT_COLOR[g.type] || "#ccc", flex: "none" }} />
                      <span className="id-label" style={{ color: "var(--t2)", fontSize: 11.5 }}>{g.type}</span>
                      <span className="id-mono" style={{ fontSize: 11.5, color: "var(--t3)" }}>
                        {filter === "all" && !query.trim() ? `${g.cards.filter((c) => state.assembled.has(c.dbId)).reduce((n, c) => n + c.quantity, 0)}/` : ""}
                        {g.cards.reduce((n, c) => n + c.quantity, 0)}
                      </span>
                      <span style={{ flex: 1, height: 1, background: "var(--line)" }} />
                    </div>
                    {view === "pictures" && (
                      <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${wide ? 118 : 96}px, 1fr))`, gap: wide ? 10 : 8 }}>
                        {g.cards.map((c) => (
                          <PictureTile
                            key={c.dbId}
                            card={c}
                            on={state.assembled.has(c.dbId)}
                            own={have(c)}
                            elsewhere={(state.elsewhere[key(c)] ?? []).some((d) => d.deck > 0)}
                            onToggle={() => void tick([c], !state.assembled.has(c.dbId))}
                            onHover={() => wide && setFocus(c)}
                          />
                        ))}
                      </ul>
                    )}
                    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: view === "list" ? "block" : "none" }}>
                      {g.cards.map((c) => {
                        const on = state.assembled.has(c.dbId);
                        const own = have(c);
                        // The picked deck first among the places to look.
                        const other = [...(state.elsewhere[key(c)] ?? [])].sort((a, b) => Number(`deck:${b.publicId}` === filter) - Number(`deck:${a.publicId}` === filter));
                        return (
                          <li
                            key={c.dbId}
                            onPointerEnter={(e) => wide && e.pointerType === "mouse" && setFocus(c)}
                            style={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 10, padding: "5px 6px", margin: "0 -6px", borderBottom: "1px solid var(--line)", borderRadius: 6, background: wide && large?.dbId === c.dbId ? "var(--bg2)" : "transparent" }}
                          >
                            {/* The card, small. A tap shows it large (on a phone there's no hover). */}
                            <button
                              type="button"
                              onClick={() => showLarge(c)}
                              aria-label={`Show ${c.name}`}
                              title="Show the card"
                              style={{ flex: "none", width: 34, height: 47, padding: 0, border: "none", borderRadius: 4, overflow: "hidden", background: "var(--bg3)", cursor: "zoom-in", opacity: on ? 0.55 : 1 }}
                            >
                              {/* The small scan from the image CDN: a hundred rows of full-size ones is a lot to load. */}
                              <CardArt name={c.name} src={scanVersionURL(c.imageUri || undefined, "small") ?? (c.imageUri || undefined)} prefer="src" version="small" loading="lazy" radius={0} style={{ width: "100%", height: "100%" }} />
                            </button>
                            <button
                              type="button"
                              role="checkbox"
                              aria-checked={on}
                              aria-label={`${c.name}: in the deck`}
                              onClick={() => void tick([c], !on)}
                              style={{ display: "flex", alignItems: "center", gap: 10, flex: "1 1 150px", minWidth: 0, padding: "5px 0", border: "none", background: "none", cursor: "pointer", textAlign: "left", color: on ? "var(--t3)" : "var(--t1)", fontFamily: "var(--font-ui)", fontSize: 15 }}
                            >
                              <span style={{ flex: "none", width: 22, height: 22, borderRadius: 7, display: "flex", alignItems: "center", justifyContent: "center", background: on ? "var(--gold)" : "transparent", boxShadow: on ? "none" : "inset 0 0 0 1.5px var(--t3)", color: "var(--accent-ink)" }}>
                                {on && <Check size={15} strokeWidth={3.25} />}
                              </span>
                              <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textDecoration: on ? "line-through" : "none" }}>
                                {c.quantity > 1 ? `${c.quantity} ` : ""}
                                {c.name}
                              </span>
                            </button>
                            {/* Where to look for it, while it's still missing. A deck's chip shows what else to pull from it. */}
                            {!on && (
                              <span style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 5, flex: "0 1 auto", maxWidth: "100%", marginLeft: "auto", padding: "5px 0", fontSize: 12.5 }}>
                                {own > 0 ? (
                                  <span style={{ ...hint, background: "rgba(13,138,95,.16)", color: "#0d8a5f" }} title="In your collection">
                                    Own {own}
                                  </span>
                                ) : (
                                  <span style={{ ...hint, color: "var(--t3)" }}>Not owned</span>
                                )}
                                {other.slice(0, 3).map((d) => (
                                  <button
                                    key={d.publicId}
                                    type="button"
                                    onClick={() => pickDeck(d.publicId)}
                                    title={`${d.assembled ? `Ticked as assembled in ${d.name}: it’s probably there` : d.deck ? `In ${d.name}’s list` : `In ${d.name}’s pool`}. Show what else to pull from it.`}
                                    style={{ ...hint, maxWidth: 170, border: "none", cursor: "pointer", fontFamily: "var(--font-ui)", fontSize: 12.5, color: "var(--t1)", boxShadow: d.assembled ? "inset 0 0 0 1.5px var(--gold)" : "none" }}
                                  >
                                    {d.assembled && <Check size={11} strokeWidth={3.25} style={{ flex: "none", color: "var(--gold)" }} />}
                                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                      {d.deck ? "In " : "Pool of "}
                                      {d.name}
                                    </span>
                                  </button>
                                ))}
                                {other.length > 3 && <span style={{ ...hint, color: "var(--t3)" }}>+{other.length - 3}</span>}
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </>
            )}
          </div>

          {/* The card the mouse is on, large, with where to find it. */}
          {wide && state && large && (
            <aside aria-label="The card" style={{ flex: "none", width: 280, position: "sticky", top: 16, padding: "16px 0" }}>
              <div style={{ width: 280, aspectRatio: "5 / 7", borderRadius: "4.8%/3.5%", overflow: "hidden", background: "#000", boxShadow: "0 18px 40px -12px rgba(0,0,0,.6)" }}>
                <CardArt key={large.dbId} name={large.name} src={large.imageUri || undefined} prefer="src" version="normal" loading="eager" radius={0} style={{ width: "100%", height: "100%" }} />
              </div>
              <Where card={large} have={have(large)} elsewhere={state.elsewhere[key(large)] ?? []} ticked={state.assembled.has(large.dbId)} onDeck={pickDeck} />
            </aside>
          )}
        </div>
      </div>
      {replacing && <ReplaceMissing deckId={deckId} count={swappable.length} onClose={() => setReplacing(false)} onDone={replaced} />}
      {overlay && typeof document !== "undefined" && createPortal(<CardOverlay card={overlay} onClose={() => setOverlay(null)} />, document.body)}
    </ModalShell>
  );
}

/** Under the large card: in the deck or not, the copies owned, every deck that holds it. */
function Where({ card, have, elsewhere, ticked, onDeck }: { card: PoolEntry; have: number; elsewhere: CardElsewhere[]; ticked: boolean; onDeck: (publicId: string) => void }) {
  return (
    <div style={{ marginTop: 12, fontSize: 13, color: "var(--t2)", lineHeight: 1.5 }}>
      <div style={{ fontSize: 15, fontWeight: 700, color: "var(--t1)" }}>
        {card.quantity > 1 ? `${card.quantity} ` : ""}
        {card.name}
      </div>
      <div>{ticked ? "In the deck." : have > 0 ? `${have} in your collection.` : "Not in your collection."}</div>
      {!ticked && elsewhere.length > 0 && (
        <ul style={{ listStyle: "none", margin: "6px 0 0", padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          {elsewhere.map((d) => (
            <li key={d.publicId}>
              <button type="button" onClick={() => onDeck(d.publicId)} style={{ ...hint, border: "none", cursor: "pointer", fontFamily: "var(--font-ui)", fontSize: 12.5, color: "var(--t1)", maxWidth: "100%", boxShadow: d.assembled ? "inset 0 0 0 1.5px var(--gold)" : "none" }}>
                {d.assembled && <Check size={11} strokeWidth={3.25} style={{ flex: "none", color: "var(--gold)" }} />}
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {d.deck ? `${d.deck} in ` : "Pool of "}
                  {d.name}
                  {d.assembled ? ", ticked there" : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A filter that is on, shown while the filters are folded: a tap takes it off. */
function ActiveFilter({ label, pip, onClear }: { label: string; pip?: string; onClear: () => void }) {
  return (
    <button
      type="button"
      onClick={onClear}
      aria-label={`${label}: remove this filter`}
      style={{ ...ghostBtn, flex: "none", maxWidth: 220, padding: pip ? "4px 9px 4px 5px" : "4px 9px 4px 11px", gap: 6, fontSize: 12.5, background: "var(--bg2)" }}
    >
      {pip && <Pip sym={pip} size={18} />}
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
      <X size={13} strokeWidth={2.5} style={{ flex: "none", opacity: 0.7 }} />
    </button>
  );
}

/** One of the four numbers at the top, which is also what the list shows. */
function Tile({ on, onClick, label, count, tone, title, compact }: { on: boolean; onClick: () => void; label: string; count: number; tone?: string; title?: string; /** A phone: four of them share its width. */ compact?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      title={title}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        gap: 1,
        minWidth: 0,
        padding: compact ? "8px 8px" : "8px 10px",
        border: "none",
        borderRadius: 12,
        cursor: "pointer",
        textAlign: "left",
        fontFamily: "var(--font-ui)",
        background: on ? "var(--t1)" : "var(--bg2)",
        boxShadow: on ? "none" : "inset 0 0 0 1px var(--line)",
        color: on ? "var(--bg)" : "var(--t1)",
      }}
    >
      <span className="id-mono" style={{ fontSize: 20, fontWeight: 700, lineHeight: 1.1, color: on || !count ? "inherit" : (tone ?? "inherit"), opacity: count ? 1 : 0.45 }}>{count}</span>
      <span style={{ maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: compact ? 11 : 11.5, fontWeight: 600, opacity: 0.75 }}>{label}</span>
    </button>
  );
}

/** A card as its picture: a tap ticks it. Ticked, it fades behind a check.
    A dot says where it is while it's still to find: yours (green), in
    another of your decks (gold), or not owned (red). */
function PictureTile({ card, on, own, elsewhere, onToggle, onHover }: { card: PoolEntry; on: boolean; own: number; elsewhere: boolean; onToggle: () => void; onHover: () => void }) {
  const where = own >= card.quantity ? (elsewhere ? "In another of your decks" : "In your collection") : "Not owned";
  return (
    <li>
      <button
        type="button"
        role="checkbox"
        aria-checked={on}
        aria-label={`${card.name}: in the deck`}
        title={on ? card.name : `${card.name}. ${where}.`}
        onClick={onToggle}
        onPointerEnter={(e) => e.pointerType === "mouse" && onHover()}
        style={{ position: "relative", display: "block", width: "100%", aspectRatio: "5 / 7", padding: 0, border: "none", borderRadius: "4.8%/3.5%", overflow: "hidden", background: "var(--bg3)", cursor: "pointer", boxShadow: on ? "none" : "0 4px 12px -6px rgba(0,0,0,.45)" }}
      >
        <CardArt name={card.name} src={scanVersionURL(card.imageUri || undefined, "normal") ?? (card.imageUri || undefined)} prefer="src" version="normal" loading="lazy" radius={0} style={{ width: "100%", height: "100%", opacity: on ? 0.32 : 1, filter: on ? "grayscale(.6)" : "none", transition: "opacity .15s ease" }} />
        {on ? (
          <span style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <span style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 40, height: 40, borderRadius: 999, background: "var(--gold)", color: "var(--bg)", boxShadow: "0 6px 14px -6px rgba(0,0,0,.6)" }}>
              <Check size={24} strokeWidth={3.25} />
            </span>
          </span>
        ) : (
          <span aria-hidden style={{ position: "absolute", right: 6, bottom: 6, width: 12, height: 12, borderRadius: 999, background: own >= card.quantity ? (elsewhere ? "var(--gold)" : "#0d8a5f") : "#c2402a", boxShadow: "0 0 0 2px rgba(255,255,255,.9)" }} />
        )}
        {card.quantity > 1 && (
          <span className="id-mono" style={{ position: "absolute", left: 6, top: 6, padding: "1px 7px", borderRadius: 999, background: "rgba(8,6,11,.78)", color: "#fff", fontSize: 12, fontWeight: 700 }}>
            {card.quantity}
          </span>
        )}
      </button>
    </li>
  );
}

/** A filter: its name and how many cards it shows. */
function Chip({ on, onClick, label, count, ticked, title }: { on: boolean; onClick: () => void; label: string; count: number; ticked?: boolean; title?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      title={title}
      style={{
        ...ghostBtn,
        flex: "none",
        maxWidth: 260,
        padding: "6px 12px",
        fontSize: 13,
        gap: 7,
        ...(on ? { background: "var(--t1)", borderColor: "var(--t1)", color: "var(--bg)" } : {}),
      }}
    >
      {ticked && <Check size={12} strokeWidth={3.25} style={{ flex: "none", color: on ? "var(--bg)" : "var(--gold)" }} />}
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
      <span className="id-mono" style={{ opacity: 0.7 }}>{count}</span>
    </button>
  );
}

/* A row of filters inside the folded-out box: it wraps, on any screen. */
const wrapRow: React.CSSProperties = { display: "flex", flexWrap: "wrap", gap: 6 };

/* A row of filters: wrapped on a wide screen, one line that scrolls sideways on a phone. */
const chipRow = (wide: boolean): React.CSSProperties =>
  wide
    ? { display: "flex", flexWrap: "wrap", gap: 6 }
    : { display: "flex", gap: 6, overflowX: "auto", margin: "0 -16px", padding: "0 16px 2px", scrollbarWidth: "none" };

/* The card, large, over the list (a phone, where the side column isn't). A tap closes it. */
function CardOverlay({ card, onClose }: { card: PoolEntry; onClose: () => void }) {
  const W = Math.min(300, window.innerWidth - 40);
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 95, background: "rgba(8,6,11,.6)", display: "flex", alignItems: "center", justifyContent: "center", animation: "sp-fade .12s ease" }}>
      <div role="img" aria-label={card.name} style={{ width: W, aspectRatio: "5 / 7", borderRadius: "4.8%/3.5%", overflow: "hidden", background: "#000", boxShadow: "0 18px 40px -12px rgba(0,0,0,.7)" }}>
        <CardArt key={card.dbId} name={card.name} src={card.imageUri || undefined} prefer="src" version="normal" loading="eager" radius={0} style={{ width: "100%", height: "100%" }} />
      </div>
    </div>
  );
}

const hint: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  padding: "2px 9px",
  borderRadius: 999,
  background: "var(--bg3)",
  fontWeight: 600,
  whiteSpace: "nowrap",
};
