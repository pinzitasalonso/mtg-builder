"use client";

import { BRACKET_TINT, readStoredScan, type ScanSummary } from "@/lib/deck-analysis";
import { deckFace } from "@/lib/deck-face";
import { LimitBar, LimitNotice, PlanPill } from "@/components/Upgrade";
import { isLimitMessage } from "@/lib/limits";
import { refreshPlan, usePlan } from "@/lib/plan-client";
import { use, useEffect, useMemo, useState, useCallback, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Image from "next/image";
import {
  Archive, ArchiveRestore, ArrowLeft, BookOpen, Check, ChevronDown, Copy, Crown, Dices, Download, Eye, Share2, History,
  LayoutGrid, List, ListChecks, Mountain, Plus, RefreshCw, ScanSearch, Sparkles, Ticket, CircleDot, Trash2, TriangleAlert, Upload, X,
  type LucideIcon, PackageCheck, Swords,
} from "lucide-react";
import Logo from "@/components/Logo";
import CommanderInput from "@/components/CommanderInput";
import SwipeModal from "@/components/SwipeModal";
import ToolSheet, { Tool } from "@/components/deck/ToolSheet";
import PlaytestModal from "@/components/deck/PlaytestModal";
import GameCodeModal from "@/components/deck/GameCodeModal";
import DeckChat, { useDeckChat } from "@/components/deck/DeckChat";
import DeckCardSheet, { type OwnedCopy } from "@/components/deck/DeckCardSheet";
import { useCardFlip } from "@/components/useCardFlip";
import { rememberAfterSignIn } from "@/lib/after-sign-in";
import AssistantScreen from "@/components/assistant/AssistantScreen";
import { useAssistant, useAssistantFocus, type AssistantFocus } from "@/components/assistant/AssistantProvider";
import DeckPrimer from "@/components/deck/DeckPrimer";
import DeckStatsPane from "@/components/deck/DeckStatsPane";
import AssembleSheet from "@/components/deck/AssembleSheet";
import TokensModal from "@/components/deck/TokensModal";
import { Shapes } from "lucide-react";
import VersionsModal from "@/components/deck/VersionsModal";
import { ModalShell, Field, ErrorNote, paperInput, ghostBtn, goldBtn, toolBtn, dangerBtn } from "@/components/deck/ui";
import { OutCard, resolveNamedDetailed } from "@/lib/scryfall";
import { PoolEntry, Board, copiesHeld, poolByName, resolveAndAdd, moveCard, deleteCard, setQuantity } from "@/lib/pool-client";
import { canBeCommander, copiesByText, copyLimit, isBackground, isCommanderName, pairProblem, singletonCapped } from "@/lib/format";
import { applyPending, flushQueue, pendingFor } from "@/lib/offline-queue";
import { cardWarnings } from "@/lib/legality";
import { BRACKET_LABEL, BRACKET_NUMBER, bracketByGameChangers, cubeBuckets, nameKey, type Bracket } from "@/lib/deck-insight";
import DeckRailNumbers from "@/components/deck/DeckRail";
import { useGameChangers } from "@/lib/gamechangers-client";
import { getIdentityTheme } from "@/lib/identity-theme";
import { tryFetchCollection } from "@/lib/collection-client";
import { peek, remember } from "@/lib/client-cache";
import { track } from "@/lib/track";
import {
  CardArt,
  commanderArtName,
  ManaCost,
  ColorPips,
  ClassicCard,
  ManaCurve,
  deckStats,
  CAT_COLOR,
  categoryOf,
  colourDemand,
  colorsOf,
  landProducedColors,
  manaValue,
  deckTarget,
  TYPE_ORDER,
  COLOR_NAME,
  MANA,
} from "@/components/mtg";


type SearchCard = OutCard;
type PoolCard = PoolEntry;

interface Deck {
  id: number;
  name: string;
  format: string;
  commander: string | null;
  /** The play primer — written or AI-drafted in the iOS app, read here. */
  primer: string | null;
  shared?: boolean;
  /** When its owner archived it: put away, out of the lists of their decks. */
  archivedAt?: string | null;
  isPublic?: boolean;
  canEdit?: boolean;
  /** Game-night record — play-code results and the owner's tracker. */
  gamesPlayed?: number;
  gamesWon?: number;
  /** The last scan's Score and bracket, or null when never scanned. */
  scan?: ScanSummary | null;
  /** The last scan as it's stored (JSON): the rail reads its four axes. */
  analysis?: string | null;
}

const COLORS = [
  { code: "w", label: "W" },
  { code: "u", label: "U" },
  { code: "b", label: "B" },
  { code: "r", label: "R" },
  { code: "g", label: "G" },
];

const TYPES = [
  "Creature", "Instant", "Sorcery", "Enchantment",
  "Artifact", "Planeswalker", "Land", "Legendary",
];

const MANA_VALUES = [0, 1, 2, 3, 4, 5, 6, 7];

const RARITIES = [
  { code: "common", label: "Common" },
  { code: "uncommon", label: "Uncommon" },
  { code: "rare", label: "Rare" },
  { code: "mythic", label: "Mythic" },
];

const FORMATS = [
  { code: "standard", label: "Standard" },
  { code: "pioneer", label: "Pioneer" },
  { code: "modern", label: "Modern" },
  { code: "legacy", label: "Legacy" },
  { code: "vintage", label: "Vintage" },
  { code: "commander", label: "Commander" },
  { code: "pauper", label: "Pauper" },
];

const EDIT_FORMATS = ["commander", "standard", "modern", "pioneer", "legacy", "vintage", "pauper", "draft"];

type SearchMode = "scryfall" | "name";

/** The deck page's three panes, in the order the switcher shows them.
    Deck leads: it is what the page opens on and what you came to look at. */
type Pane = "deck" | "pool" | "stats";
const PANES: Pane[] = ["deck", "pool", "stats"];

/* The query text is the single source of truth. Chips toggle Scryfall tokens
   directly in and out of the input, and their selected state is derived from
   whatever is currently typed there. */
const ID_RE = /^id:([wubrg]+)$/i;
const queryTokens = (q: string) => q.split(/\s+/).filter(Boolean);

function toggleToken(query: string, token: string): string {
  const tokens = queryTokens(query);
  const i = tokens.indexOf(token);
  if (i >= 0) tokens.splice(i, 1);
  else tokens.push(token);
  return tokens.join(" ");
}
const hasToken = (q: string, token: string) => queryTokens(q).includes(token);

function toggleColor(query: string, letter: string): string {
  const tokens = queryTokens(query);
  const i = tokens.findIndex((t) => ID_RE.test(t));
  if (i >= 0) {
    const cur = tokens[i].slice(3).toLowerCase();
    const next = cur.includes(letter) ? cur.replace(letter, "") : cur + letter;
    const ordered = "wubrg".split("").filter((c) => next.includes(c)).join("");
    if (ordered) tokens[i] = `id:${ordered}`;
    else tokens.splice(i, 1);
  } else {
    tokens.push(`id:${letter}`);
  }
  return tokens.join(" ");
}
function colorActive(query: string, letter: string): boolean {
  const t = queryTokens(query).find((t) => ID_RE.test(t));
  return t ? t.slice(3).toLowerCase().includes(letter) : false;
}

/* parchment-on-dark pill toggle */
function Chip({ active, onClick, children, title }: { active: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      style={{
        padding: "6px 13px",
        borderRadius: 16,
        border: "none",
        cursor: "pointer",
        fontFamily: "var(--font-body)",
        fontSize: 14,
        fontWeight: active ? 600 : 500,
        whiteSpace: "nowrap",
        background: active ? "var(--gold)" : "var(--bg3)",
        color: active ? "#ffffff" : "var(--text-muted)",
        boxShadow: active ? "none" : "inset 0 0 0 1px var(--line)",
        transition: "all .12s",
      }}
    >
      {children}
    </button>
  );
}

function FGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="label-sc" style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 8, letterSpacing: ".12em" }}>
        {label}
      </div>
      {children}
    </div>
  );
}

const plateBtn: React.CSSProperties = {
  borderRadius: 9,
  border: "none",
  cursor: "pointer",
  color: "var(--t1)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  flexShrink: 0,
  textDecoration: "none",
};

export default function DeckPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  // The URL segment is the deck's unguessable public id; it's what every
  // /api/decks/<id>/… call resolves against.
  const deckId = id;
  const router = useRouter();

  // Coming back to a deck seen this visit shows its last copy at once; the
  // loads below then re-check it (see lib/client-cache).
  const [deck, setDeck] = useState<Deck | null>(() => peek<Deck>(`deck:${deckId}`) ?? null);
  const [deckMissing, setDeckMissing] = useState(false);
  // The last load of the deck failed (offline, or the server's in trouble).
  // With a deck on screen nothing changes; with none, the page says so.
  const [deckFailed, setDeckFailed] = useState(false);
  const [pool, setPool] = useState<PoolCard[]>(() => peek<PoolCard[]>(`cards:${deckId}`) ?? []);
  const [searchResults, setSearchResults] = useState<SearchCard[]>([]);
  const [swipeOpen, setSwipeOpen] = useState(false);
  const [swipeQuery, setSwipeQuery] = useState("");
  const [truncated, setTruncated] = useState(false);
  const [sources, setSources] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [generatedQuery, setGeneratedQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [preview, setPreview] = useState<SearchCard | null>(null);
  const [searchMode, setSearchMode] = useState<SearchMode>("name");
  const [nameInput, setNameInput] = useState("");
  const [nameError, setNameError] = useState("");
  const [nameAdding, setNameAdding] = useState(false);

  // header tools dropdown + play-guide popover
  const [toolsOpen, setToolsOpen] = useState(false);
  useEffect(() => {
    if (!toolsOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setToolsOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toolsOpen]);
  // Fixed viewport coords for the tools menu, measured from the button so it
  // opens right under it and never runs off-screen on mobile.
  const [toolsPos, setToolsPos] = useState<{ top: number; left: number } | null>(null);
  const [primerOpen, setPrimerOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  // Count of offline review decisions waiting to sync (drives the banner).
  const [pendingSync, setPendingSync] = useState(0);
  const [copied, setCopied] = useState<"" | "link">("");
  // deck-panel sort: by type (grouped), by cost (mv), or A–Z
  const [deckSort, setDeckSort] = useState<"type" | "cost" | "name">("type");
  // Card images, or a compact one-line-per-card list. Remembered on this
  // device; read after mount so the server render and the first client
  // render agree.
  const [deckView, setDeckView] = useState<"grid" | "list">("grid");
  useEffect(() => {
    try {
      if (localStorage.getItem("sp-deck-view") === "list") setDeckView("list");
    } catch {
      /* storage off: grid */
    }
  }, []);
  const chooseDeckView = (v: "grid" | "list") => {
    setDeckView(v);
    try {
      localStorage.setItem("sp-deck-view", v);
    } catch {
      /* not remembered */
    }
  };

  // settings modal
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [edit, setEdit] = useState({ name: "", format: "commander", commander: "" });
  // Two-step delete inside settings: the first click arms the confirm.
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  // One message line for the Edit deck modal: a failed save, share or delete.
  const [settingsError, setSettingsError] = useState("");

  // A list pasted into the Add cards box, handed to the import sheet.
  const [importSeed, setImportSeed] = useState("");
  const openImport = (text: string) => {
    setImportSeed(text);
    setTool("import");
  };
  // tool sheet (export / import / lands) — its state lives in <ToolSheet>
  const [tool, setTool] = useState<Tool | null>(null);

  // review-with-swipe mode (snapshot of the pool so live reloads don't disturb it)
  const [reviewCards, setReviewCards] = useState<PoolCard[] | null>(null);
  // Index the review opens on — tapping a pool card starts review from that card.
  const [reviewStart, setReviewStart] = useState(0);

  // deck review — same swipe UI over the deck board: keep (→) or discard (←,
  // removes from the deck entirely; not returned to the pool).
  const [deckReviewCards, setDeckReviewCards] = useState<PoolCard[] | null>(null);
  const [deckReviewStart, setDeckReviewStart] = useState(0);

  /// Which pane the deck page shows — Pool, Deck or Stats, the same three the
  /// iOS deck page has, and one at a time at every width.
  ///
  /// This started as a mobile-only Pool/Deck toggle that CSS-hid one column of
  /// a two-column desktop workspace. That made Pool and Deck a fake pair up
  /// there: "Deck" showed the pool as well, so the button did nothing and the
  /// Pool button had to be hidden to cover for it. They are real panes now.
  /// The cost is that a desktop brewer no longer sees the search and the
  /// decklist at once, which is the trade iOS already makes.
  ///
  /// Opens on the deck, like iOS — you open a deck to look at the deck.
  const [pane, setPane] = useState<Pane>("deck");
  // The last scan in full, for the rail's four axes.
  const fullScan = useMemo(() => readStoredScan(deck?.analysis), [deck?.analysis]);
  // The rail (a wide screen) stays in view as the list scrolls. Taller than
  // the window, it holds its bottom at the window's instead of its top under
  // the bar, so its numbers ride along and nothing is out of reach. That
  // needs its height, which the stylesheet can't know.
  const railRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = railRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const tell = () => el.style.setProperty("--rail-h", `${el.offsetHeight}px`);
    tell();
    const seen = new ResizeObserver(tell);
    seen.observe(el);
    return () => seen.disconnect();
  }, [deck?.id]);
  // The Game Changers, for a Commander deck: its bracket before any scan,
  // and the mark on each one in the list.
  const gameChangers = useGameChangers(!!deck && deck.format.toLowerCase() === "commander");

  /// The assistant lives in a sheet now, the way the iOS deck page opens it.
  /// It used to be a panel wedged between the hero and the panes, which cost
  /// every pane a screenful of height whether or not you were talking to it.
  const [chatOpen, setChatOpen] = useState(false);
  const [warningsOpen, setWarningsOpen] = useState(false);

  /// "Add cards" jumps to the pool and puts the cursor in its search box.
  /// Bumped rather than called directly: the pool pane mounts on the same
  /// state change, so the focus has to wait for the commit that creates it.
  const poolSearchRef = useRef<HTMLInputElement>(null);
  const [focusSearchTick, setFocusSearchTick] = useState(0);
  const goAddCards = useCallback(() => {
    setPane("pool");
    setFocusSearchTick((t) => t + 1);
  }, []);
  useEffect(() => {
    if (focusSearchTick > 0) poolSearchRef.current?.focus();
  }, [focusSearchTick]);

  // Hovering a mana-curve bar or a type dot filters the decklist below to that
  // selection. null = no filter (show the whole deck).
  const [deckFilter, setDeckFilter] = useState<
    { kind: "mv"; value: number } | { kind: "type"; value: string } | null
  >(null);

  // playtest table
  // The playtest table: alone, or straight into a game against the AI.
  const [playtestOpen, setPlaytestOpen] = useState<false | "solo" | "ai">(false);
  // Home's "Your free plan" block leads here with ?open=match or
  // ?open=score (components/FirstSteps). The ask is taken off the address
  // at once, so a reload doesn't open it again, and carried out below once
  // the deck's cards are here.
  const [openAsk, setOpenAsk] = useState<"match" | "score" | null>(null);
  useEffect(() => {
    const ask = new URLSearchParams(window.location.search).get("open");
    if (ask !== "match" && ask !== "score") return;
    setOpenAsk(ask);
    // A Score is asked for on the Stats pane (nothing is spent by the link).
    if (ask === "score") setPane("stats");
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);
  const [gameCodeOpen, setGameCodeOpen] = useState(false);
  // saved versions of the deck — runs in <VersionsModal> while open
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [tokensOpen, setTokensOpen] = useState(false);

  // "Assemble deck": ticking the cards off as the deck is built in cardboard.
  const [assembleOpen, setAssembleOpen] = useState(false);
  // "Send to dial" is offered to a player who has a Spellpool Dial paired.
  const [hasDial, setHasDial] = useState(false);
  useEffect(() => {
    let live = true;
    fetch("/api/dials")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => live && setHasDial(Array.isArray(d?.dials) && d.dials.length > 0))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  // commander's color identity (resolved from Scryfall) for legality checks
  const [cmdrIdentity, setCmdrIdentity] = useState<string | null>(null);
  // What's wrong with the commander, if anything: a name Scryfall doesn't know,
  // or a card that can't lead a deck. Null while checking, when it's fine, or
  // when Scryfall didn't answer (a failed lookup is not an invalid commander).
  const [cmdrProblem, setCmdrProblem] = useState<{ title: string; text: string } | null>(null);

  // The signed-in user's owned-card collection (lowercased names). Drives the
  // "owned" badges on pool/deck cards and grounds the AI in what they have.
  const [ownedNames, setOwnedNames] = useState<string[]>(() => peek<string[]>("owned-names") ?? []);
  // Copies and the printing owned, by lowercase name, for the card sheet.
  const [ownedCopies, setOwnedCopies] = useState<Map<string, OwnedCopy>>(new Map());
  // The card open in the sheet (its dbId).
  const [sheetId, setSheetId] = useState<number | null>(null);
  // Every change, loaded or local, becomes the copy shown next time.
  useEffect(() => {
    if (deck) remember(`deck:${deckId}`, deck);
  }, [deck, deckId]);
  useEffect(() => {
    remember(`cards:${deckId}`, pool);
  }, [pool, deckId]);
  useEffect(() => {
    remember("owned-names", ownedNames);
  }, [ownedNames]);
  // Rebuilt only when the collection changes: this page re-renders on every
  // keystroke, and a collection can be 20,000 names.
  const ownedSet = useMemo(() => new Set(ownedNames.map((n) => n.toLowerCase())), [ownedNames]);

  // Every change reloads the pool, and two changes in quick succession (two
  // cards removed, a swipe session) overlap: the reload begun first can
  // answer last, and its older list put a removed card back on screen until
  // the next reload. Only the newest reload's answer is used.
  const poolSeq = useRef(0);
  const loadPool = useCallback(async () => {
    const seq = ++poolSeq.current;
    let res: Response;
    try {
      res = await fetch(`/api/decks/${deckId}/cards`);
    } catch {
      return; // offline with no cached response — keep current state
    }
    if (!res.ok || seq !== poolSeq.current) return;
    const data = await res.json();
    if (seq !== poolSeq.current) return;
    const mapped: PoolCard[] = data.map((c: { id: number; scryfallId: string; name: string; imageUri: string; manaCost: string | null; typeLine: string | null; oracleText: string | null; quantity?: number; board?: string; role?: string | null; colorIdentity?: string | null; legalities?: string | null; printingPinned?: boolean }) => {
      let legalities: Record<string, string> | null = null;
      if (c.legalities) {
        try {
          legalities = JSON.parse(c.legalities);
        } catch {
          legalities = null;
        }
      }
      return {
        dbId: c.id,
        id: c.scryfallId,
        name: c.name,
        imageUri: c.imageUri,
        manaCost: c.manaCost,
        typeLine: c.typeLine,
        oracleText: c.oracleText,
        quantity: c.quantity ?? 1,
        board: c.board === "deck" ? "deck" : "pool",
        role: c.role ?? null,
        colorIdentity: c.colorIdentity ?? null,
        legalities,
        printingPinned: c.printingPinned === true,
      };
    });
    // Overlay any not-yet-synced offline review decisions for this deck.
    setPool(applyPending(deckId, mapped));
    setPendingSync(pendingFor(deckId).length);
  }, [deckId]);

  useEffect(() => {
    track("visit");
    track("deck_viewed");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Replay any offline review decisions when the connection returns.
  useEffect(() => {
    const sync = async () => {
      await flushQueue();
      await loadPool();
    };
    window.addEventListener("online", sync);
    if (typeof navigator !== "undefined" && navigator.onLine && pendingFor(deckId).length) sync();
    return () => window.removeEventListener("online", sync);
  }, [deckId, loadPool]);

  // The deck itself: name, format, commander, primer.
  const loadDeck = useCallback(async () => {
    const r = await fetch(`/api/decks/${deckId}`).catch(() => null);
    setDeckFailed(!r || (!r.ok && r.status !== 401 && r.status !== 404 && r.status !== 403));
    if (!r) return; // offline: keep what's on screen
    if (r.ok) setDeck((await r.json()) as Deck);
    else if (r.status === 401) router.replace("/login");
    // Gone, or not yours to see. Anything else (a 502 while a deploy
    // restarts the server, a 500) is the server's trouble, not a missing
    // deck: what's on screen stays, and the next reload tries again.
    else if (r.status === 404 || r.status === 403) setDeckMissing(true);
  }, [deckId, router]);

  // Something else may have changed the deck: an AI reply (which can also
  // set the commander), another device, the iOS app. Both answer 304 when
  // nothing did.
  const reloadDeck = useCallback(() => {
    void loadDeck();
    void loadPool();
  }, [loadDeck, loadPool]);

  // Back on the tab (a phone woken, another app left): whatever changed
  // meanwhile shows without a reload.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") reloadDeck();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reloadDeck]);

  useEffect(() => {
    void loadDeck();
    loadPool();
    // Null when it couldn't be fetched (offline): keep the names we have.
    tryFetchCollection({ prices: false }).then((c) => {
      if (!c) return;
      setOwnedNames(c.cards.map((card) => card.name));
      setOwnedCopies(new Map(c.cards.map((card) => [card.name.toLowerCase(), { quantity: card.quantity, imageUri: card.imageUri ?? null }])));
    });
  }, [deckId, loadDeck, loadPool]);

  // Backfill legality data and AI role tags for rows that still lack them.
  // One attempt each per page load — both routes are idempotent.
  const enrichTried = useRef(false);
  const rolesTried = useRef(false);
  useEffect(() => {
    if (pool.length === 0) return;
    if (!enrichTried.current && pool.some((c) => c.colorIdentity === null)) {
      enrichTried.current = true;
      fetch(`/api/decks/${deckId}/enrich`, { method: "POST" })
        .then((r) => {
          if (r.ok) loadPool();
        })
        .catch(() => {});
    }
    if (!rolesTried.current && pool.some((c) => c.role === null)) {
      rolesTried.current = true;
      fetch(`/api/decks/${deckId}/roles`, { method: "POST" })
        .then((r) => {
          if (r.ok) loadPool();
        })
        .catch(() => {});
    }
  }, [pool, deckId, loadPool]);

  // Check the commander once per commander change: resolve each card (a
  // partner pair is "A + B"), take their combined colour identity for the
  // legality checks, and say so when a name isn't a card or can't lead a deck.
  useEffect(() => {
    const name = deck?.commander?.trim();
    setCmdrProblem(null);
    if (!name || (deck?.format ?? "").toLowerCase() !== "commander") {
      setCmdrIdentity(null);
      return;
    }
    let cancelled = false;
    const heads = name.split(/\s+\+\s+/).map((n) => n.trim()).filter(Boolean);
    Promise.all(heads.map((h) => resolveNamedDetailed(h))).then((rs) => {
      if (cancelled) return;
      const problems: string[] = [];
      rs.forEach((r, i) => {
        if (r.status === "notfound") problems.push(`“${heads[i]}” isn’t a card Scryfall knows`);
        else if (r.status === "ok" && !canBeCommander(r.card.typeLine, r.card.oracleText) && !(heads.length === 2 && isBackground(r.card.typeLine))) {
          problems.push(`${r.card.name} can’t be a commander: it’s ${/^[aeiou]/i.test(r.card.typeLine ?? "") ? "an" : "a"} ${r.card.typeLine ?? "card that can’t lead a deck"}`);
        }
      });
      // Two commanders have to be a pair the rules allow.
      const [a, b] = rs;
      const pair = heads.length === 2 && a?.status === "ok" && b?.status === "ok" ? pairProblem(a.card, b.card) : null;
      setCmdrProblem(
        problems.length
          ? { title: "Not a legal commander.", text: `${problems.join(" · ")}. A commander is a legendary creature, a legendary Vehicle, or a card that says it can be your commander.` }
          : heads.length > 2
            ? { title: "Too many commanders.", text: "A deck has one commander, or two that pair." }
            : pair
              ? { title: "Not a legal pair.", text: pair }
              : null
      );
      const found = rs.filter((r) => r.status === "ok").map((r) => r.card!.colorIdentity ?? "");
      setCmdrIdentity(found.length === heads.length ? found.join("") : null);
    });
    return () => {
      cancelled = true;
    };
  }, [deck?.commander, deck?.format]);

  function clearAllFilters() {
    setQuery((q) =>
      queryTokens(q)
        .filter((t) => !ID_RE.test(t) && !/^t:/i.test(t) && !/^mv(=|>=)/i.test(t) && !/^r:/i.test(t) && !/^f:/i.test(t))
        .join(" ")
    );
  }

  const activeFilterCount =
    COLORS.filter((c) => colorActive(query, c.code)).length +
    TYPES.filter((t) => hasToken(query, `t:${t.toLowerCase()}`)).length +
    MANA_VALUES.filter((v) => hasToken(query, v >= 7 ? "mv>=7" : `mv=${v}`)).length +
    RARITIES.filter((r) => hasToken(query, `r:${r.code}`)).length +
    FORMATS.filter((f) => hasToken(query, `f:${f.code}`)).length;

  /* Core search — opens the swipe modal with the results on success. */
  const runSearch = useCallback(
    async (text: string) => {
      if (!text.trim()) return;
      track("card_search");
      setSearching(true);
      setSearchError("");
      setSearchResults([]);
      setGeneratedQuery("");
      setSources([]);
      setSwipeQuery(text);
      try {
        const res = await fetch("/api/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: text,
            mode: "scryfall",
            currentDeck: {
              commander: deck?.commander ?? null,
              cards: pool.map((c) => ({ name: c.name, manaCost: c.manaCost, typeLine: c.typeLine, quantity: c.quantity })),
            },
          }),
        });
        const data = await res.json();
        refreshPlan();
        if (!res.ok) {
          setSearchError(data.details?.details ?? data.error ?? "Search failed");
        } else {
          // In singleton decks, hide cards already in the deck — by id and by
          // name — so the swipe never offers a duplicate. Other formats allow
          // playsets, so every match stays offerable (swiping right adds
          // another copy).
          const all = data.cards as SearchCard[];
          let filtered = all;
          let hidden = 0;
          if ((deck?.format ?? "").toLowerCase() === "commander") {
            const poolIds = new Set(pool.map((c) => c.id));
            const held = copiesHeld(pool);
            filtered = all.filter((c) => {
              // A card whose own text allows more copies (Nazgûl, Relentless
              // Rats) stays offerable until the deck holds that many.
              const own = copiesByText(c.oracleText);
              const have = held.get(c.name.toLowerCase()) ?? 0;
              return own !== null ? have < own : !poolIds.has(c.id) && have === 0;
            });
            hidden = all.length - filtered.length;
          }
          setSearchResults(filtered);
          setGeneratedQuery(data.query);
          setTruncated(Boolean(data.truncated));
          setSources(Array.isArray(data.sources) ? data.sources : []);
          if (filtered.length > 0) setSwipeOpen(true);
          else if (hidden > 0) setSearchError(`Every match is already in your deck.`);
          else setSearchError("No cards matched — try a different search.");
        }
      } catch {
        setSearchError("Network error");
      }
      setSearching(false);
    },
    [pool, deck?.format]
  );

  function onSubmitSearch(e: React.FormEvent) {
    e.preventDefault();
    runSearch(query);
  }

  // Switching modes clears the inputs and any errors/results — the two modes
  // speak different languages (Scryfall syntax vs. exact names), so carrying
  // text across them mostly produces errors (e.g. a name run as Scryfall
  // syntax 404s).
  function switchMode(mode: SearchMode) {
    if (mode === searchMode) return;
    setSearchMode(mode);
    setQuery("");
    setNameInput("");
    setSearchError("");
    setNameError("");
    setSearchResults([]);
    setGeneratedQuery("");
    setSources([]);
  }

  const addCard = useCallback(
    async (card: SearchCard) => {
      // Singleton decks ignore a re-add; elsewhere the server increments the
      // existing row's quantity (another copy for the playset).
      // (By name too: another printing of a one-copy card is the same card.)
      if (singletonCapped(deck?.format ?? "commander", card.typeLine, card.oracleText, card.legalities) && pool.some((c) => c.id === card.id || c.name.toLowerCase() === card.name.toLowerCase())) return;
      // A card that didn't go in says so (offline, or the server refused):
      // it used to fail without a word, as an unhandled rejection.
      const res = await fetch(`/api/decks/${deckId}/cards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scryfallId: card.id,
          name: card.name,
          imageUri: card.imageUri,
          manaCost: card.manaCost,
          typeLine: card.typeLine,
          oracleText: card.oracleText,
          colorIdentity: card.colorIdentity,
          legalities: card.legalities,
        }),
      }).catch(() => null);
      if (!res?.ok) setSearchError(res ? `Couldn’t add ${card.name}. Try again.` : `Couldn’t add ${card.name}: you seem to be offline.`);
      loadPool();
    },
    [pool, deckId, loadPool, deck?.format]
  );

  async function addByName(e: React.FormEvent) {
    e.preventDefault();
    const name = nameInput.trim();
    if (!name) return;
    setNameAdding(true);
    setNameError("");
    // Refuse a duplicate only where the format caps copies: commander and
    // non-basic. Re-adding elsewhere (or a basic in commander) puts another
    // copy on the existing row.
    // A card whose own text allows more copies (nine Nazgûl, any number of
    // Relentless Rats) is added again, up to that many.
    const known = poolByName(pool);
    const format = deck?.format ?? "";
    const held = copiesHeld(pool);
    const most = (c: { typeLine: string | null; oracleText: string | null; legalities: Record<string, string> | null }) => copyLimit(format, c.typeLine, c.oracleText, c.legalities);
    let limit: { name: string; max: number } | null = null;
    const r = await resolveAndAdd(deckId, name, 1, known, {
      skipIfExists: (c) => {
        if ((held.get(c.name.toLowerCase()) ?? 0) < most(c)) return false;
        limit = { name: c.name, max: most(c) };
        return true;
      },
    });
    const at = limit as { name: string; max: number } | null;
    if (r === "added") {
      setNameInput("");
      await loadPool();
    } else if (r === "exists") {
      setNameError(at && at.max > 1 ? `A deck can have up to ${at.max} cards named ${at.name}, and yours has them.` : `"${name}" is already in your deck.`);
    } else {
      setNameError(r === "notfound" ? "Card not found — check the spelling." : "Couldn't add that card.");
    }
    setNameAdding(false);
  }

  // Set the exact copy count of a deck row (the tiles' − / + stepper, shown in
  // formats that allow playsets). The last copy is removed via the ✕, not here.
  async function setCopies(c: PoolCard, next: number) {
    // (Down is always allowed: a deck may hold more than the limit from
    // before there was one.)
    if (next < 1 || next === c.quantity || (next > c.quantity && next > roomFor(c))) return;
    if (await setQuantity(deckId, c.dbId, next)) loadPool();
  }

  async function removeCard(dbId: number) {
    await deleteCard(deckId, dbId);
    loadPool();
  }

  function openSettings() {
    if (!deck) return;
    setEdit({ name: deck.name, format: deck.format, commander: deck.commander || "" });
    setConfirmDelete(false);
    setSettingsError("");
    setSettingsOpen(true);
  }

  function flash(which: "link") {
    setCopied(which);
    setTimeout(() => setCopied(""), 1600);
  }
  function copyLink() {
    navigator.clipboard?.writeText(window.location.href).then(() => flash("link")).catch(() => {});
  }

  // Toggle read-only public sharing for an owned deck. Turning it on makes the
  // current URL resolve for anyone (view-only); off makes it private again.
  const [sharing, setSharing] = useState(false);
  async function setShared(next: boolean) {
    if (!deck) return;
    setSharing(true);
    setSettingsError("");
    try {
      const res = await fetch(`/api/decks/${deckId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shared: next }),
      });
      if (!res.ok) throw new Error();
      setDeck((d) => (d ? { ...d, shared: next } : d));
    } catch {
      setSettingsError("Couldn’t change sharing. Try again.");
    } finally {
      setSharing(false);
    }
  }

  // Archive: its owner puts the deck away. It leaves home's list, Assemble's
  // "where it is" and the card views' decks; it still opens by its link.
  // The line at the top of the page says so, with the way back.
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  async function setArchived(next: boolean) {
    if (!deck || archiving) return;
    setArchiving(true);
    setArchiveError("");
    const res = await fetch(`/api/decks/${deckId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archived: next }),
    }).catch(() => null);
    setArchiving(false);
    if (!res?.ok) {
      setArchiveError(`Couldn’t ${next ? "archive" : "unarchive"} the deck. Try again.`);
      return;
    }
    const updated = (await res.json().catch(() => null)) as { archivedAt?: string | null } | null;
    setDeck((d) => (d ? { ...d, archivedAt: next ? updated?.archivedAt ?? new Date().toISOString() : null } : d));
  }

  // Header "Share": ensure an owned deck is view-shareable, then copy its link.
  // Ownerless public decks and already-shared decks just copy.
  async function shareDeck() {
    if (canEdit && deck && !deck.isPublic && !deck.shared) await setShared(true);
    copyLink();
  }

  // Fork the deck into an editable copy of one's own (the read-only viewer's
  // main action) and open it.
  const [forking, setForking] = useState(false);
  async function duplicateThisDeck() {
    setForking(true);
    const res = await fetch(`/api/decks/${deckId}/duplicate`, { method: "POST" });
    // A copy is a new deck, and decks need an account: sign in, then back
    // here to copy it.
    if (res.status === 401) {
      rememberAfterSignIn(`/deck/${deckId}`);
      router.push("/login");
      return;
    }
    if (res.ok) {
      const copy = await res.json();
      if (copy?.publicId) { router.push(`/deck/${copy.publicId}`); return; }
    }
    setForking(false);
  }

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!edit.name.trim()) return;
    setSaving(true);
    setSettingsError("");
    try {
      const res = await fetch(`/api/decks/${deckId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // The commander field hides outside Commander, so it must not keep
        // the old value: an empty string clears it.
        body: JSON.stringify({
          name: edit.name.trim(),
          format: edit.format,
          commander: edit.format === "commander" ? edit.commander.trim() : "",
        }),
      });
      if (!res.ok) throw new Error();
      const updated = await res.json();
      setDeck((d) => (d ? { ...d, name: updated.name, format: updated.format, commander: updated.commander } : d));
      setSettingsOpen(false);
      // Pick up the (possibly new) auto-included commander card.
      loadPool();
    } catch {
      setSettingsError("Couldn’t save your changes. Try again.");
    } finally {
      setSaving(false);
    }
  }

  // Delete the whole deck (a two-step confirm guards the destructive click),
  // then return to the deck list.
  async function deleteDeck() {
    if (!deck) return;
    setDeleting(true);
    setSettingsError("");
    try {
      const res = await fetch(`/api/decks/${deckId}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      router.push("/");
    } catch {
      setDeleting(false);
      setSettingsError("Couldn’t delete the deck. Try again.");
    }
  }

  async function moveTo(dbId: number, board: Board) {
    await moveCard(deckId, dbId, board);
    loadPool();
  }

  // Everything in the pool onto the deck board, in one request. Confirmed
  // first: undoing it is one card at a time.
  async function addAllToDeck() {
    const n = poolCards.reduce((s, c) => s + c.quantity, 0);
    if (n === 0 || !confirm(`Move all ${n} pool card${n === 1 ? "" : "s"} into the deck?`)) return;
    await fetch(`/api/decks/${deckId}/cards/promote`, { method: "POST" });
    loadPool();
  }

  const inPool = (cardId: string) => pool.some((c) => c.id === cardId);

  // ── Boards: "deck" = the actual decklist, "pool" = candidates.
  const deckCards = pool.filter((c) => c.board === "deck");
  const poolCards = pool.filter((c) => c.board !== "deck");
  const deckCount = deckCards.reduce((s, c) => s + c.quantity, 0);

  // Read-only viewing: someone opened a shared link to a deck they don't own.
  // The API says so via canEdit; treat an unloaded deck as editable so the
  // owner never sees a flash of the view-only layout.
  const canEdit = deck?.canEdit !== false;
  // The deck is the signed-in player's own (not an ownerless public one).
  const isOwner = !!deck && deck.canEdit === true && !deck.isPublic;
  // Tapping a deck card opens its sheet: what it does, whether you own it,
  // and (for the owner) its printing and moves. The swipe review is still the
  // Review button.
  const openCard = (c: PoolCard) => setSheetId(c.dbId);

  // List view: a mouse resting on a row sees that card beside it. Scrolling
  // moves the row away from the picture, so it closes.
  const [rowPreview, setRowPreview] = useState<{ card: PoolCard; rect: DOMRect } | null>(null);
  useEffect(() => {
    if (!rowPreview) return;
    const close = () => setRowPreview(null);
    window.addEventListener("scroll", close, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", close, { capture: true });
  }, [rowPreview]);
  useEffect(() => {
    if (deckView !== "list" || pane !== "deck") setRowPreview(null);
  }, [deckView, pane]);
  const sheetCard = sheetId === null ? null : pool.find((c) => c.dbId === sheetId) ?? null;

  // The auto-included commander (commander decks) can't be removed or reviewed out.
  // The commander, or either of a pair ("A + B").
  const isCommander = (c: PoolCard) => (deck?.format ?? "").toLowerCase() === "commander" && isCommanderName(deck?.commander, c.name);
  // How many copies this row may hold: the card's limit in this format, less
  // the copies the deck holds under its other printings.
  const held = copiesHeld(pool);
  const limitFor = (c: PoolCard) => copyLimit(deck?.format ?? "commander", c.typeLine, c.oracleText, c.legalities);
  const roomFor = (c: PoolCard) => limitFor(c) - ((held.get(c.name.toLowerCase()) ?? 0) - c.quantity);

  // Review — triage the pool board: swipe right to promote into the deck, left
  // to drop from the pool. Opens on `startCard` when a pool tile is tapped.
  function startReview(startCard?: PoolCard) {
    if (poolCards.length === 0) return;
    setSettingsOpen(false);
    const idx = startCard ? poolCards.findIndex((c) => c.dbId === startCard.dbId) : 0;
    setReviewStart(idx < 0 ? 0 : idx);
    setReviewCards([...poolCards]);
  }

  // Deck review — triage the decklist: keep a card or discard it from the deck.
  // Opens on `startCard` when a deck row is tapped. Cards are ordered the same
  // way the rail groups them so the swipe order matches what's on screen.
  function startDeckReview(startCard?: PoolCard) {
    if (deckCards.length === 0) return;
    setSettingsOpen(false);
    // The commander can't be discarded, so it's never part of the review.
    const ordered = groupedFor(deckCards).flatMap((g) => g.cards).filter((c) => !isCommander(c));
    if (ordered.length === 0) return;
    const idx = startCard ? ordered.findIndex((c) => c.dbId === startCard.dbId) : 0;
    setDeckReviewStart(idx < 0 ? 0 : idx);
    setDeckReviewCards(ordered);
  }

  // Filtered deck review — launched by clicking a mana-curve bar or a type dot.
  // Orders matching cards the same way the rail does so swiping and reading feel consistent.
  function startDeckReviewOf(subset: PoolCard[]) {
    if (subset.length === 0) return;
    setSettingsOpen(false);
    const orderedAll = groupedFor(deckCards).flatMap((g) => g.cards);
    const ids = new Set(subset.map((c) => c.dbId));
    const ordered = orderedAll.filter((c) => ids.has(c.dbId) && !isCommander(c));
    if (ordered.length === 0) return;
    setDeckReviewStart(0);
    setDeckReviewCards(ordered);
  }

  // Sidebar stats describe the deck once it has cards; before that, the pool.
  const statsOnDeck = deckCards.length > 0;
  const statsSource = statsOnDeck ? deckCards : pool;
  const stats = deckStats(statsSource);
  const poolColors = ["W", "U", "B", "R", "G"].filter((c) => stats.colors[c] > 0);
  const target = deckTarget(deck?.format);

  // Deck-view theme driven by the deck's colour identity (commander identity
  // when known, else the colours actually present).
  const identityStr = cmdrIdentity != null && cmdrIdentity !== "" ? cmdrIdentity : poolColors.join("");
  const theme = getIdentityTheme(identityStr);
  const identityPips = (identityStr.toUpperCase().replace(/[^WUBRG]/g, "").split("").filter(Boolean));

  // Legality warnings (format + commander color identity).
  const warningOf = (c: PoolCard): string | undefined => {
    const ws = cardWarnings(c, deck?.format, cmdrIdentity);
    return ws.length ? ws.map((w) => w.message).join(" · ") : undefined;
  };
  // Counted over the DECK board, not the whole pool. The banner this feeds
  // sits on the deck pane and says "hover the warning on a card" — counting
  // pool candidates too sent you looking for cards that aren't on that pane.
  // A card you are only considering is not a legality problem yet.
  const deckWarningCount = deckCards.reduce((n, c) => n + (warningOf(c) ? 1 : 0), 0);

  // A run of deck cards, as image tiles or as list rows. `flat` is the
  // unsectioned by-cost / A–Z list, which flows into columns on its own.
  const deckCardsBlock = (cards: PoolCard[], flat = false) =>
    deckView === "list" ? (
      <div className={flat ? "deck-list deck-list-flat" : "deck-list"}>
        {cards.map((c) => (
          <DeckCardRow
            key={c.dbId}
            card={c}
            owned={ownedSet.has(c.name.toLowerCase())}
            warning={warningOf(c)}
            removable={canEdit && !isCommander(c)}
            gameChanger={isGameChanger(c)}
            onOpen={() => { setRowPreview(null); openCard(c); }}
            onRemove={() => { setRowPreview(null); removeCard(c.dbId); }}
            onPreview={(rect) => setRowPreview(rect ? { card: c, rect } : null)}
          />
        ))}
      </div>
    ) : (
      <div style={deckTileGrid}>
        {cards.map((c) => (
          <DeckCardTile key={c.dbId} card={c} owned={ownedSet.has(c.name.toLowerCase())} warning={warningOf(c)} removable={canEdit && !isCommander(c)} gameChanger={isGameChanger(c)} onOpen={() => openCard(c)} onRemove={() => removeCard(c.dbId)} onQty={!canEdit || isCommander(c) || singletonCapped(deck?.format ?? "commander", c.typeLine, c.oracleText, c.legalities) ? undefined : (n) => setCopies(c, n)} maxQty={roomFor(c)} limitQty={limitFor(c)} />
        ))}
      </div>
    );


  // Cards by type, A–Z within each type. The deck pane and both reviews read
  // this, so the swipe order matches what's on screen.
  const groupedFor = (cards: PoolCard[]) =>
    TYPE_ORDER.map((t) => ({
      t,
      cards: cards.filter((c) => categoryOf(c.typeLine) === t).sort((a, b) => a.name.localeCompare(b.name)),
    })).filter((g) => g.cards.length);

  // The decklist by kind, each with its count, for the rail beside the cards
  // on a wide screen. A kind is a jump to its section.
  const railKinds = groupedFor(deckCards.filter((c) => !isCommander(c))).map((g) => ({ t: g.t, n: g.cards.reduce((n, c) => n + c.quantity, 0) }));
  // The card whose art faces the rail: the commander when the deck holds it,
  // else the card its list is most about.
  const railFace = deckCards.find((c) => isCommander(c)) ?? (deck?.commander ? null : (deckFace(null, deckCards) ?? null));
  const jumpToKind = (t: string) => {
    setPane("deck");
    setDeckSort("type");
    // Once its section is drawn (the pane or the sort may have just changed).
    let tries = 0;
    const go = () => {
      const el = document.querySelector(`[data-kind="${t}"]`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      else if (tries++ < 12) setTimeout(go, 50);
    };
    setTimeout(go, 30);
  };

  // Does a card match the active hover filter? Mana-value buckets mirror the
  // curve (lands excluded, anything ≥7 lands in the "7+" bucket).
  const matchesDeckFilter = (c: PoolCard): boolean => {
    if (!deckFilter) return true;
    if (deckFilter.kind === "type") return categoryOf(c.typeLine) === deckFilter.value;
    if (categoryOf(c.typeLine) === "Lands") return false;
    return Math.min(manaValue(c.manaCost), 7) === deckFilter.value;
  };

  // The AI. Signed in and on your own deck, it's the app's one assistant
  // (components/assistant): the conversation that follows you from deck to
  // deck, told this is the deck on screen. Otherwise (signed out, someone
  // else's shared deck, an ownerless public one) it's this page's own chat.
  const assistant = useAssistant();
  // The rest of the ask waits for the deck's cards. A match opens on its
  // opponent picker (nothing is spent until a match starts). For a Score
  // the Stats pane is brought up, as the Score pill does: before the cards
  // are drawn the page is too short to scroll that far.
  useEffect(() => {
    if (!openAsk || deckCards.length === 0) return;
    if (openAsk === "match") {
      if (assistant.available !== true) return;
      setPlaytestOpen("ai");
    } else {
      setTimeout(() => document.querySelector(".deck-panes")?.scrollIntoView({ behavior: "smooth", block: "start" }), 250);
    }
    setOpenAsk(null);
  }, [openAsk, deckCards.length, assistant.available]);
  const plan = usePlan();
  const isCommanderFormat = (deck?.format ?? "commander").toLowerCase() === "commander";
  const isGameChanger = (c: { name: string }) => isCommanderFormat && !!gameChangers?.has(nameKey(c.name));
  // The bracket the list's Game Changers put it in. A scan's bracket is of
  // the list as it was scanned: Game Changers added since can only raise it.
  const byChangers = isCommanderFormat && deckCards.length > 0 ? bracketByGameChangers(pool, gameChangers) : null;
  const bracketNow = Math.max(deck?.scan?.bracket ?? 0, byChangers?.bracket ?? 0) || null;
  const bracketName = (n: number) => BRACKET_LABEL[(Object.keys(BRACKET_NUMBER) as Bracket[]).find((b) => BRACKET_NUMBER[b] === n) ?? "core"];
  const openStats = () => {
    setPane("stats");
    requestAnimationFrame(() => document.querySelector(".deck-panes")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  // The rail's numbers (a wide screen): what you watch while you build. All
  // of it is worked out from the list on the page, so it follows every add
  // and cut; only the Score's axes are as of the last scan.
  const railBuild = (() => {
    const buckets = cubeBuckets(pool.map((c) => ({ name: c.name, typeLine: c.typeLine ?? null, role: c.role ?? null, quantity: c.quantity, board: c.board })));
    const of = (id: string) => buckets.find((b) => b.id === id)?.count ?? 0;
    // The roles are tagged card by card: an untagged list has none to count.
    const tagged = deckCards.some((c) => c.role === "ramp" || c.role === "draw" || c.role === "removal");
    if (!deckCards.length) return [];
    return [
      { label: "Lands", n: of("lands") },
      ...(tagged ? [{ label: "Ramp", n: of("ramp") }, { label: "Draw", n: of("draw") }, { label: "Removal", n: of("removal") }] : [{ label: "Spells", n: of("spells") }]),
    ];
  })();
  const railCurve = deckStats(deckCards);
  const railColours = colourDemand(deckCards, identityPips);
  const railOwned =
    canEdit && ownedCopies.size > 0 && deckCount > 0
      ? { have: deckCards.reduce((n, c) => n + Math.min(c.quantity, ownedCopies.get(c.name.toLowerCase())?.quantity ?? 0), 0), of: deckCount, onOpen: () => setAssembleOpen(true) }
      : null;
  // What stands in for the commander's card when there is no commander.
  // The same card the home tile and the link preview show (lib/deck-face.ts).
  const faceCard = deck?.commander ? null : deckFace(null, deckCards);
  const sharedChat = assistant.available === true && !!deck?.canEdit && !deck?.isPublic;
  const assistantFocus = useMemo<AssistantFocus | null>(
    () => (sharedChat && deck ? { publicId: deckId, name: deck.name, pool, ownedNames, onPoolChanged: reloadDeck } : null),
    [sharedChat, deck, deckId, pool, ownedNames, reloadDeck]
  );
  useAssistantFocus(assistantFocus);
  const chat = useDeckChat({
    deckId,
    pool,
    commander: deck?.commander,
    ownedNames,
    onPoolChanged: loadPool,
  });

  if (deckMissing) {
    return (
      <main style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 40, marginBottom: 8 }}>🃏</div>
          <h1 style={{ margin: 0, fontFamily: "var(--font-display)", fontSize: 28, fontWeight: 700, color: "var(--text)" }}>
            Deck not found
          </h1>
          <p style={{ fontStyle: "normal", color: "var(--text-muted)", marginTop: 8 }}>
            It may have been deleted, or the link is wrong.
          </p>
          <Link href="/" className="cc-plate" style={{ ...plateBtn, display: "inline-flex", marginTop: 18, padding: "11px 24px", fontFamily: "var(--font-display)", fontWeight: 600, fontSize: 16 }}>
            ‹ Back to decks
          </Link>
        </div>
      </main>
    );
  }

  // Nothing to show and the load failed: say so, with a way to try again,
  // instead of an endless skeleton.
  if (!deck && deckFailed) {
    return (
      <main style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ textAlign: "center" }}>
          <h1 style={{ margin: 0, fontFamily: "var(--font-display)", fontSize: 26, fontWeight: 700, color: "var(--text)" }}>Couldn’t load this deck</h1>
          <p style={{ fontStyle: "normal", color: "var(--text-muted)", marginTop: 8 }}>Spellpool didn’t answer. Your deck is safe; try again in a moment.</p>
          <button onClick={() => void loadDeck()} className="cc-plate" style={{ ...plateBtn, display: "inline-flex", marginTop: 18, padding: "11px 24px", fontFamily: "var(--font-display)", fontWeight: 600, fontSize: 16, cursor: "pointer" }}>
            Try again
          </button>
        </div>
      </main>
    );
  }

  return (
    <main style={{ flex: 1 }}>
      <div className="deck-theme" style={{ ...theme.vars, background: theme.bg, color: theme.text, minHeight: "100vh" }}>
        {/* top nav — logo + tools / share / edit deck */}
        <header
          className="deck-header"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            rowGap: 8,
            padding: "14px clamp(16px,4vw,52px)",
            position: "sticky",
            top: 0,
            zIndex: 30,
            background: "rgba(14,11,24,.72)",
            backdropFilter: "blur(14px)",
            borderBottom: "1px solid var(--w-line)",
            gap: 12,
          }}
        >
          <Link href="/" aria-label="Spellpool home" style={{ textDecoration: "none", flex: "none" }}>
            <Logo size={18} />
          </Link>
          {/* On a phone this row must stay one line: the wordmark, the button
              labels for Playtest and Share, and the Tools chevron drop out
              (see .deck-header in globals.css), and each keeps an aria-label. */}
          <div className="deck-header-actions" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", justifyContent: "flex-end", minWidth: 0 }}>
            {/* A free account sees the way to Pro here too (wide screens:
                on a phone this row is full, and the bar below says it once
                today's allowance is gone). */}
            {plan?.signedIn && !plan.pro && <PlanPill />}
            {/* Shown to a non-owner too. Copy decklist was a hero button,
                ungated; folding it in here behind `canEdit` would have
                quietly taken it away from anyone reading a shared deck. */}
            <div>
              <button
                className="id-ghost"
                aria-haspopup="menu"
                aria-expanded={toolsOpen}
                style={{ padding: "9px 15px" }}
                onClick={(e) => {
                  if (toolsOpen) { setToolsOpen(false); return; }
                  const r = e.currentTarget.getBoundingClientRect();
                  const width = 210;
                  const left = Math.min(Math.max(8, r.right - width), window.innerWidth - width - 8);
                  setToolsPos({ top: r.bottom + 8, left });
                  setToolsOpen(true);
                }}
              >
                Tools <ChevronDown className="hdr-hide" size={15} strokeWidth={2.25} />
              </button>
            </div>
            {/* Playtest was the hero's headline action. It is a thing you do
                WITH a finished deck, not a thing you do to build one, so it
                sits up here with Share and Tools — and the hero goes to the two
                actions that actually build the deck. */}
            <button className="id-ghost hdr-icon-btn" style={{ padding: "9px 15px" }} onClick={() => setPlaytestOpen("solo")} disabled={deckCards.length === 0} aria-label="Playtest">
              <Dices size={16} strokeWidth={2} /> <span className="hdr-hide">Playtest</span>
            </button>
            {/* Its own button: a game against the AI used to be a button inside
                the playtest, which a phone held upright never got to (the
                solo table asks to be turned sideways first). */}
            {assistant.available === true && (
              <button className="id-ghost hdr-icon-btn" style={{ padding: "9px 15px" }} onClick={() => setPlaytestOpen("ai")} disabled={deckCards.length === 0} aria-label="Play a practice match">
                <Swords size={16} strokeWidth={2} /> <span className="hdr-hide">Match</span>
              </button>
            )}
            <button className="id-ghost hdr-icon-btn" style={{ padding: "9px 15px" }} onClick={shareDeck} disabled={sharing} aria-label={copied === "link" ? "Link copied" : "Share"}>
              {copied === "link" ? <Check size={16} strokeWidth={2.25} /> : <Share2 size={16} strokeWidth={2} />}{" "}
              <span className="hdr-hide">{copied === "link" ? "Copied!" : sharing ? "Sharing…" : "Share"}</span>
            </button>
            {canEdit ? (
              <button className="id-btn" style={{ padding: "10px 18px" }} onClick={openSettings}>
                Edit deck
              </button>
            ) : (
              <button className="id-btn" style={{ padding: "10px 18px" }} onClick={duplicateThisDeck} disabled={forking}>
                {forking ? "Duplicating…" : <><Copy size={15} strokeWidth={2.25} /> Duplicate</>}
              </button>
            )}
          </div>
        </header>
        <LimitBar />
        {/* The Tools menu lives outside the header: the header's backdrop-filter
            makes it the containing block for fixed children, which shrank the
            click-away layer to the header's own height — so a click on the
            page didn't close the menu, and the stray layer blocked the header
            buttons. */}
              {toolsOpen && (
                <>
                  <div onClick={() => setToolsOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
                  <div
                    className="id-card"
                    style={{ position: "fixed", top: toolsPos?.top ?? 0, left: toolsPos?.left ?? 0, zIndex: 41, width: 210, maxWidth: "calc(100vw - 16px)", padding: 6, display: "flex", flexDirection: "column", gap: 2 }}
                  >
                    {/* Grouped, because this menu now carries everything that
                        used to compete with Ask AI for the hero: the list
                        actions came off the hero and out of the top bar, and an
                        ungrouped list of eight reads as a junk drawer. */}
                    {([
                      { group: "The list" },
                      // Holds the menu open so the copy is confirmed. As a
                      // hero button this said "Copied!"; closing on click
                      // would have made copying silent.
                      // One place each to take a list out and to bring one in.
                      // Export copies the list (with the pool, or without the
                      // cards you own, if you like); it replaced a separate
                      // "Copy decklist" that did the same with no settings.
                      { label: "Export decklist", icon: Download, on: () => setTool("export"), disabled: pool.length === 0 },
                      ...(canEdit ? [{ label: "Import decklist", icon: Upload, on: () => openImport("") }] : []),
                      { label: "Versions", icon: History, on: () => setVersionsOpen(true) },
                      // What the deck makes that isn't in it: for anyone who can see the list.
                      { label: "Tokens", icon: Shapes, on: () => setTokensOpen(true), disabled: deckCards.length === 0 },
                      ...(canEdit ? [
                        { label: "Add lands & staples", icon: Mountain, on: () => setTool("lands") },
                        { group: "At the table" },
                        { label: "Assemble deck", icon: PackageCheck, on: () => setAssembleOpen(true), disabled: deckCards.length === 0 },
                        ...(assistant.available === true ? [{ label: "Practice match", icon: Swords, on: () => setPlaytestOpen("ai"), disabled: deckCards.length === 0 }] : []),
                        { label: "Game code", icon: Ticket, on: () => setGameCodeOpen(true) },
                        // A Spellpool Dial carries the deck to the table: the dials page
                        // sends it. Only for a player who has one.
                        ...(hasDial ? [{ label: "Send to dial", icon: CircleDot, on: () => router.push(`/dial?send=${encodeURIComponent(deckId)}`) }] : []),
                        { group: "Write-ups" },
                        { label: "Primer", icon: BookOpen, on: () => { setPrimerOpen(true); setPane("stats"); } },
                        { label: "Scan deck", icon: ScanSearch, on: () => { setScanOpen(true); setPane("stats"); }, disabled: deckCards.length < 40 },
                      ] : []),
                      // Its owner's alone: an ownerless public deck is in nobody's lists.
                      ...(isOwner ? [
                        { group: "This deck" },
                        deck?.archivedAt
                          ? { label: "Unarchive deck", icon: ArchiveRestore, on: () => setArchived(false) }
                          : { label: "Archive deck", icon: Archive, on: () => setArchived(true) },
                      ] : []),
                    ] as { group?: string; label?: string; icon?: LucideIcon; on?: () => void; disabled?: boolean; keepOpen?: boolean }[]).map((it) =>
                      it.group ? (
                        <div key={it.group} className="id-label" style={{ color: "var(--w-3)", fontSize: 10, padding: "9px 11px 4px" }}>
                          {it.group}
                        </div>
                      ) : (
                        <button
                          key={it.label}
                          onClick={() => { if (!it.disabled) { it.on!(); if (!it.keepOpen) setToolsOpen(false); } }}
                          disabled={it.disabled}
                          className="tools-item"
                          style={{ display: "flex", alignItems: "center", gap: 10, textAlign: "left", padding: "9px 11px", borderRadius: 9, border: "none", background: "transparent", color: "var(--w-1)", fontFamily: "var(--font-ui)", fontSize: 13.5, fontWeight: 600, cursor: it.disabled ? "default" : "pointer", opacity: it.disabled ? 0.45 : 1 }}
                        >
                          {it.icon && <it.icon size={16} strokeWidth={2} style={{ flex: "none", opacity: 0.85 }} />}
                          {it.label}
                        </button>
                      )
                    )}
                  </div>
                </>
              )}

        <div className="deck-page">
          {/* breadcrumb */}
          <Link href="/" style={{ display: "inline-flex", alignItems: "center", gap: 5, color: "var(--w-3)", fontSize: 13, textDecoration: "none", marginBottom: 6, padding: "4px 0", minHeight: 24 }}>
            <ArrowLeft size={14} strokeWidth={2.25} /> All decks
          </Link>

          {isOwner && (deck?.archivedAt || archiveError) && (
            <div className="deck-archived" role="status">
              <Archive size={15} strokeWidth={2.25} aria-hidden style={{ flex: "none" }} />
              <span>
                {archiveError || (
                  <>
                    <b>Archived.</b> It no longer shows with your other decks.
                  </>
                )}
              </span>
              {deck?.archivedAt && (
                <button type="button" onClick={() => setArchived(false)} disabled={archiving}>
                  Unarchive
                </button>
              )}
            </div>
          )}

          {pendingSync > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                margin: "8px 0 0",
                padding: "8px 14px",
                borderRadius: 999,
                background: "var(--w-fill)",
                border: "1px solid var(--w-line-2)",
                fontSize: 13,
                color: "var(--w-1)",
                width: "fit-content",
              }}
            >
              <span style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--gold)", flex: "none" }} />
              {pendingSync} review change{pendingSync === 1 ? "" : "s"} will sync when you&apos;re back online
            </div>
          )}

          {/* On a wide screen the deck's facts stand in a rail and the cards
              are the page beside it (the .deck-shell styles). Narrower, the
              rail is the hero it always was, above the panes. */}
          <div className="deck-shell">
          <aside className="deck-rail" ref={railRef}>
          {/* HERO — copy + commander card with progress badge */}
          <div className="id-hero-grid deck-hero">
            <div className="deck-hero-copy">
              <div className="deck-hero-meta">
                {identityPips.length > 0 && <ColorPips colors={identityPips} size={22} />}
                <span className="id-mono" style={{ fontSize: 12.5, color: "var(--w-2)", textTransform: "capitalize" }}>
                  {deck?.format}
                  {/* The colours' names repeat the pips. With three or more
                      they don't fit a phone's line, so there the pips say it
                      alone (.deck-hero-colours). */}
                  {identityPips.length > 0 && (
                    <span className="deck-hero-colours" data-many={identityPips.length >= 3 ? "true" : undefined}>
                      {` · ${identityPips.map((c) => COLOR_NAME[c]).join(" / ")}`}
                    </span>
                  )}
                </span>
                {/* The last scan, as the home tile shows it: the bracket in its
                    tint, joined to the Score. It opens the Stats pane, where
                    the Score is explained. */}
                {deck?.scan ? (
                  <button
                    type="button"
                    className="deck-score-pill"
                    title={`${isCommanderFormat && bracketNow ? `Bracket ${bracketNow}, ` : ""}Score ${deck.scan.label}. See how it was counted.`}
                    onClick={openStats}
                  >
                    {isCommanderFormat && bracketNow && <span style={{ background: BRACKET_TINT[bracketNow] }}>B{bracketNow}</span>}
                    <span>Score {deck.scan.label}</span>
                  </button>
                ) : (
                  // No scan yet: a Commander deck still has a bracket, from
                  // the Game Changers on its list. The pill says what was
                  // counted, because a combo or a scan can raise it.
                  byChangers && (
                    <button
                      type="button"
                      className="deck-score-pill"
                      title={`Bracket ${byChangers.bracket} (${bracketName(byChangers.bracket)}), by the Game Changers on the list. A two-card combo or a scan can raise it.`}
                      onClick={openStats}
                    >
                      <span style={{ background: BRACKET_TINT[byChangers.bracket] }}>B{byChangers.bracket}</span>
                      <span>{byChangers.gameChangers === 0 ? "No Game Changers" : `${byChangers.gameChangers} Game Changer${byChangers.gameChangers === 1 ? "" : "s"}`}</span>
                    </button>
                  )
                )}
                {(deck?.gamesPlayed ?? 0) > 0 && (
                  <span className="id-mono" title="Game-night record — wins–losses" style={{ fontSize: 12.5, color: "var(--gold)", padding: "3px 10px", borderRadius: 999, background: "var(--w-fill)", border: "1px solid var(--w-line)" }}>
                    {deck!.gamesWon ?? 0}–{(deck!.gamesPlayed ?? 0) - (deck!.gamesWon ?? 0)} record
                  </span>
                )}
              </div>
              <h1 className="id-display deck-hero-title">
                {deck?.name || "…"}
              </h1>
              {deck?.commander && (
                <div className="deck-hero-helm">
                  Helmed by <b style={{ color: "var(--w-1)" }}>{deck.commander}</b>
                </div>
              )}
              {cmdrProblem && (
                <div role="alert" className="deck-hero-alert" style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, margin: "-12px 0 22px", padding: "10px 14px", borderRadius: 12, background: "rgba(194,64,42,.18)", boxShadow: "inset 0 0 0 1px rgba(255,156,134,.45)", fontSize: 13.5, color: "var(--w-1)", maxWidth: 620 }}>
                  <TriangleAlert size={16} strokeWidth={2.25} color="#ff9c86" style={{ flex: "none" }} />
                  <span style={{ flex: 1, minWidth: 200 }}>
                    <b>{cmdrProblem.title}</b> {cmdrProblem.text}
                  </span>
                  {canEdit && (
                    <button type="button" onClick={openSettings} className="id-ghost" style={{ padding: "6px 12px", fontSize: 13 }}>
                      Fix in Edit deck
                    </button>
                  )}
                </div>
              )}
              {/* The two actions that BUILD the deck, the pair the iOS deck
                  page leads with. Playtest and Copy decklist used to sit here;
                  neither builds anything, and both outranked the assistant by
                  being the only buttons on the page. They are in the header
                  now. Owner-only: a viewer can build nothing. */}
              {canEdit && (
                <div className="deck-actions">
                  <button className="deck-action deck-action-add" onClick={goAddCards} title="Add cards to the pool">
                    <span className="deck-action-icon" aria-hidden><Plus size={20} strokeWidth={2.25} /></span>
                    <span className="deck-action-text">
                      <b>Add cards</b>
                      <i>Search, or paste a list.</i>
                    </span>
                  </button>
                  <button className="deck-action deck-action-ai" onClick={() => (sharedChat ? assistant.open() : assistant.available === false ? router.push("/login") : setChatOpen(true))}>
                    <span className="deck-action-icon" aria-hidden><Sparkles size={19} strokeWidth={2} /></span>
                    <span className="deck-action-text">
                      <b>
                        <span className="deck-action-long">Ask the coach about this deck</span>
                        <span className="deck-action-short">Ask the coach</span>
                      </b>
                      <i>Lines, cuts and combos.</i>
                    </span>
                    <span className="deck-action-chev" aria-hidden>›</span>
                  </button>
                </div>
              )}
            </div>

            {/* commander showcase + progress badge */}
            <div className="deck-hero-face">
              <div className="deck-hero-card">
                {/* The deck's face: its commander. With none, its first
                    non-land card; with no cards either, an outline that says
                    what goes here (it used to be a dark card spelling the
                    first two letters of the deck's name). */}
                {deck?.commander || faceCard ? (
                  <>
                  <div className="deck-hero-full" style={{ aspectRatio: "5 / 7", borderRadius: 16, overflow: "hidden", boxShadow: "0 30px 60px -24px rgba(0,0,0,.7), 0 0 0 1px rgba(255,255,255,.1)" }}>
                    <CardArt
                      key={deck?.commander || faceCard?.name}
                      name={deck?.commander ? commanderArtName(deck.commander) : faceCard?.name}
                      src={deck?.commander ? undefined : faceCard?.imageUri || undefined}
                      prefer={deck?.commander ? "art" : "src"}
                      label={deck?.name}
                      colors={identityPips.length ? identityPips : ["C"]}
                      version="normal"
                      radius={16}
                      loading="lazy"
                      style={{ width: "100%", height: "100%" }}
                    />
                  </div>
                  {/* In the rail (a wide screen) the face is its art alone,
                      cut from the stored scan: the card itself leads the
                      list beside it. A click opens the card. */}
                  <button
                    type="button"
                    className="deck-hero-banner"
                    onClick={() => (railFace ? openCard(railFace) : undefined)}
                    disabled={!railFace}
                    aria-label={railFace ? `Open ${railFace.name}` : undefined}
                  >
                    <CardArt
                      key={`banner:${railFace?.name ?? deck?.commander ?? ""}`}
                      name={deck?.commander ? commanderArtName(deck.commander) : faceCard?.name}
                      src={railFace?.imageUri || undefined}
                      prefer="art"
                      label={deck?.name}
                      colors={identityPips.length ? identityPips : ["C"]}
                      version="art_crop"
                      radius={0}
                      loading="lazy"
                      style={{ width: "100%", height: "100%" }}
                    />
                  </button>
                  </>
                ) : canEdit && deck?.format?.toLowerCase() === "commander" ? (
                  <button type="button" className="deck-face-empty" onClick={openSettings}>
                    <span className="deck-face-plus" aria-hidden><Plus size={22} strokeWidth={2.25} /></span>
                    <b>Choose a commander</b>
                    <i>It sets the deck&apos;s colours.</i>
                  </button>
                ) : (
                  <div className="deck-face-empty" data-quiet>
                    <b>No cards yet</b>
                  </div>
                )}
                <div className="id-card" style={{ position: "absolute", bottom: -18, left: "50%", transform: "translateX(-50%)", display: "flex", alignItems: "center", gap: 11, padding: "10px 16px", whiteSpace: "nowrap" }}>
                  <span className="id-display" style={{ fontSize: 26, color: "var(--w-1)" }}>
                    {deckCount}<span style={{ color: "var(--w-3)", fontSize: 18 }}>/{target}</span>
                  </span>
                  <div style={{ width: 64, height: 6, borderRadius: 4, background: "rgba(255,255,255,.14)", overflow: "hidden" }}>
                    <div style={{ width: `${Math.min(1, deckCount / Math.max(1, target)) * 100}%`, height: "100%", background: "var(--gold)", borderRadius: 4 }} />
                  </div>
                </div>
              </div>
            </div>
          </div>
          {/* The deck's numbers, live: the Score's axes, the curve, the
              build, colours against lands, the list by kind, what you own. */}
          <DeckRailNumbers
            score={deck?.scan?.label ?? null}
            axes={fullScan?.score.axes ?? null}
            canScan={canEdit}
            onOpenStats={openStats}
            curve={railCurve.curve}
            avg={railCurve.avgMv}
            onHoverBar={(i) => setDeckFilter(i === null ? null : { kind: "mv", value: i })}
            onClickBar={canEdit ? (i) => { setPane("deck"); startDeckReviewOf(deckCards.filter((c) => categoryOf(c.typeLine) !== "Lands" && Math.min(manaValue(c.manaCost), 7) === i)); } : undefined}
            build={railBuild}
            colours={railColours}
            kinds={railKinds}
            onKind={jumpToKind}
            owned={railOwned}
          />
          </aside>
          <div className="deck-body">

          {/* The stats used to sit HERE, above everything, at every width. Half a
              screen of numbers before the cards you opened the deck to see.
              They are a pane of their own now — see the switcher below. */}


          {/* A read-only banner for viewers of a shared deck. */}
          {!canEdit && (
            <div className="id-panel" style={{ padding: "11px 16px", marginBottom: 16, display: "flex", alignItems: "center", gap: 9, fontSize: 13.5, color: "var(--w-2)" }}>
              <Eye size={16} strokeWidth={2} style={{ flex: "none" }} />
              You’re viewing a shared deck — read-only. Hit <b style={{ color: "var(--w-1)" }}>Duplicate</b> to make your own editable copy.
            </div>
          )}

          {/* The assistant used to sit HERE as a permanent panel. It is a sheet
              off the hero's Ask AI tile now — same single conversation, which
              still persists for as long as the page is mounted. */}

          {/* Pane switcher — Pool / Deck / Stats, the iOS deck page's three tabs,
              and one pane at a time at every width.

              It sits directly above the panes because it governs what follows
              it. It used to sit BELOW the stats, so choosing Stats put the
              content above the control that chose it.

              A non-owner gets it too. They have no pool, so they get two
              buttons — but they do have stats, and this is the only route. */}
          <div className="deck-panes">
          <div className="deck-panes-row" role="tablist" aria-label="Deck view">
            {PANES.filter((p) => p !== "pool" || canEdit).map((p) => (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={pane === p}
                className={pane === p ? "is-active" : ""}
                onClick={() => setPane(p)}
              >
                {p === "pool" ? "Pool" : p === "deck" ? "Deck" : "Stats"}
                {p === "pool" && <span>{poolCards.reduce((s, c) => s + c.quantity, 0)}</span>}
                {p === "deck" && <span>{deckCount}</span>}
              </button>
            ))}
          </div>
          </div>

          {/* ── STATS PANE ── */}
          {pane === "stats" && (
            <DeckStatsPane
              deckId={deckId}
              target={target}
              commanderFormat={isCommanderFormat}
              onScanned={(scan, full) => setDeck((d) => (d ? { ...d, scan, ...(full ? { analysis: JSON.stringify(full) } : {}) } : d))}
              deckCards={deckCards}
              // Both boards. 8x8 and the bracket read the deck board out of
              // this themselves, and a Game Changer you are only CONSIDERING
              // must not count — see lib/deck-insight.
              insightCards={pool.map((c) => ({
                name: c.name,
                typeLine: c.typeLine ?? null,
                role: c.role ?? null,
                quantity: c.quantity,
                board: c.board,
              }))}
              identity={identityPips}
              avgManaValue={stats.avgMv}
              canEdit={canEdit}
              primer={deck?.primer ?? ""}
              primerOpen={primerOpen}
              onPrimerSaved={(text) => setDeck((d) => (d ? { ...d, primer: text || null } : d))}
              scanOpen={scanOpen}
              onHoverCurveBar={(i) => setDeckFilter(i === null ? null : { kind: "mv", value: i })}
              onClickCurveBar={canEdit ? (i) => { setPane("deck"); startDeckReviewOf(deckCards.filter((c) => categoryOf(c.typeLine) !== "Lands" && Math.min(manaValue(c.manaCost), 7) === i)); } : undefined}
            />
          )}

          {/* ── POOL PANE ── (owner only) */}
          {pane === "pool" && canEdit && (
            <aside className="id-panel id-pool" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 9 }}>
                  <span className="id-display" style={{ fontSize: 24, color: "var(--w-1)" }}>Pool</span>
                  <span className="id-mono" style={{ fontSize: 12, color: "var(--w-3)" }}>{poolCards.reduce((s, c) => s + c.quantity, 0)} candidates</span>
                </div>
                <div className="id-seg">
                  {(["name", "scryfall"] as const).map((mode) => (
                    <button key={mode} type="button" data-on={searchMode === mode} onClick={() => switchMode(mode)}>
                      {mode === "scryfall" ? "Search" : "Name"}
                    </button>
                  ))}
                </div>
              </div>
              {/* search body */}
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>

            {/* scryfall filters */}
            {searchMode === "scryfall" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 15, marginBottom: 14 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span className="label-sc" style={{ fontSize: 12, color: "var(--text-dim)", letterSpacing: ".12em" }}>Colors</span>
                  {activeFilterCount > 0 && (
                    <button onClick={clearAllFilters} style={{ background: "transparent", border: "none", color: "var(--gold)", fontSize: 13, fontStyle: "normal", cursor: "pointer" }}>
                      Clear all ({activeFilterCount})
                    </button>
                  )}
                </div>
                <div style={{ display: "flex", gap: 8, marginTop: -6 }}>
                  {COLORS.map((c) => {
                    const on = colorActive(query, c.code);
                    return (
                      <button
                        key={c.code}
                        onClick={() => setQuery((q) => toggleColor(q, c.code))}
                        aria-pressed={on}
                        title={c.label}
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: "50%",
                          border: "none",
                          cursor: "pointer",
                          padding: 0,
                          background: "transparent",
                          boxShadow: on ? "0 0 0 2px var(--gold)" : "none",
                          opacity: on || !COLORS.some((cc) => colorActive(query, cc.code)) ? 1 : 0.4,
                          transition: "all .12s",
                        }}
                      >
                        <span
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            width: 32,
                            height: 32,
                            borderRadius: "50%",
                            background: { w: "#efe6c2", u: "#3a82d8", b: "#6f5f7e", r: "#e0573f", g: "#4e9e6a" }[c.code],
                            color: c.code === "w" ? "#7a6a32" : "#ffffff",
                            fontWeight: 700,
                            fontSize: 14,
                            boxShadow: "inset 0 0 0 1px rgba(0,0,0,.1)",
                          }}
                        >
                          {c.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <FGroup label="Card type">
                  <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
                    {TYPES.map((t) => {
                      const token = `t:${t.toLowerCase()}`;
                      return (
                        <Chip key={t} active={hasToken(query, token)} onClick={() => setQuery((q) => toggleToken(q, token))}>
                          {t}
                        </Chip>
                      );
                    })}
                  </div>
                </FGroup>
                <div style={{ display: "flex", gap: 26, flexWrap: "wrap" }}>
                  <FGroup label="Mana value">
                    <div style={{ display: "flex", gap: 6 }}>
                      {MANA_VALUES.map((v) => {
                        const token = v >= 7 ? "mv>=7" : `mv=${v}`;
                        const on = hasToken(query, token);
                        return (
                          <button
                            key={v}
                            onClick={() => setQuery((q) => toggleToken(q, token))}
                            style={{
                              width: 31,
                              height: 31,
                              borderRadius: "50%",
                              border: "none",
                              cursor: "pointer",
                              fontFamily: "var(--font-display)",
                              fontSize: 15,
                              fontWeight: 600,
                              background: on ? "var(--gold)" : "var(--bg3)",
                              color: on ? "#ffffff" : "var(--text-muted)",
                              boxShadow: on ? "none" : "inset 0 0 0 1px var(--line)",
                              transition: "all .12s",
                            }}
                          >
                            {v >= 7 ? "7+" : v}
                          </button>
                        );
                      })}
                    </div>
                  </FGroup>
                  <FGroup label="Rarity">
                    <div style={{ display: "flex", gap: 7 }}>
                      {RARITIES.map((r) => {
                        const token = `r:${r.code}`;
                        return (
                          <Chip key={r.code} active={hasToken(query, token)} onClick={() => setQuery((q) => toggleToken(q, token))}>
                            {r.label}
                          </Chip>
                        );
                      })}
                    </div>
                  </FGroup>
                </div>
                <FGroup label="Format legality">
                  <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
                    {FORMATS.map((f) => {
                      const token = `f:${f.code}`;
                      return (
                        <Chip key={f.code} active={hasToken(query, token)} onClick={() => setQuery((q) => toggleToken(q, token))}>
                          {f.label}
                        </Chip>
                      );
                    })}
                  </div>
                </FGroup>
              </div>
            )}

            {/* name add · scryfall search (the AI lives in the panel above) */}
            {searchMode === "name" ? (
              <form onSubmit={addByName} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", gap: 10 }}>
                  <input
                    ref={poolSearchRef}
                    className="cc-paper"
                    placeholder="Search by card name, or paste a list…"
                    value={nameInput}
                    // A whole list pasted here goes to the import sheet, ready to run.
                    onPaste={(e) => {
                      const text = e.clipboardData.getData("text");
                      if (text.split("\n").filter((l) => l.trim()).length >= 2) {
                        e.preventDefault();
                        openImport(text);
                      }
                    }}
                    onChange={(e) => {
                      setNameInput(e.target.value);
                      setNameError("");
                    }}
                    disabled={nameAdding}
                    style={paperInput}
                  />
                  <button type="submit" disabled={nameAdding || !nameInput.trim()} style={goldSearchBtn(nameAdding)}>
                    {nameAdding ? "Adding…" : "Add"}
                  </button>
                </div>
                {nameError && <ErrorNote onDeck>{nameError}</ErrorNote>}
              </form>
            ) : (
              <form onSubmit={onSubmitSearch} style={{ display: "flex", gap: 10 }}>
                <input
                  className="cc-paper"
                  placeholder="Scryfall syntax:  t:wizard id:u…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  disabled={searching}
                  style={paperInput}
                />
                <button type="submit" disabled={searching || !query.trim()} style={goldSearchBtn(searching)}>
                  {searching ? "Seeking…" : "Search"}
                </button>
              </form>
            )}

            {searchMode === "scryfall" && searchError && (
              <div style={{ marginTop: 12 }}>{isLimitMessage(searchError) ? <LimitNotice text={searchError} /> : <ErrorNote onDeck>{searchError}</ErrorNote>}</div>
            )}
            {searchMode === "scryfall" && !swipeOpen && searchResults.length > 0 && (
              <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 10, fontSize: 13.5, color: "var(--text-muted)" }}>
                <span style={{ fontStyle: "normal" }}>
                  {searchResults.length} cards found{truncated ? " (first batch)" : ""}
                  {sources.length > 0 ? ` · via ${sources.join(", ")}` : ""}.
                </span>
                <button onClick={() => setSwipeOpen(true)} style={{ ...goldSearchBtn(false), padding: "6px 14px", fontSize: 14 }}>
                  Review again
                </button>
              </div>
            )}
          </div>

          {poolCards.length > 0 && (
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: -2 }}>
              <button onClick={addAllToDeck} className="id-ghost" style={{ padding: "7px 14px", fontSize: 12.5 }} title="Move every pool card into the deck">
                <Plus size={14} strokeWidth={2.25} /> Add all to deck
              </button>
              <button onClick={() => startReview()} className="id-ghost" style={{ padding: "7px 14px", fontSize: 12.5 }}>
                <ListChecks size={14} strokeWidth={2.25} /> Review pool
              </button>
            </div>
          )}

          {/* Candidate list. A grid rather than one long column: the pool has the
              page's full width now that it is a pane of its own, and a single
              column of card lines stretched to 1180px is width spent on nothing. */}
          <div className="id-cardscroll" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(310px, 1fr))", gap: 8, paddingRight: 2 }}>
            {poolCards.length === 0 ? (
              <div style={{ gridColumn: "1 / -1", padding: "40px 16px", textAlign: "center", color: "var(--w-3)", borderRadius: 14, border: "1px dashed var(--w-line)", fontSize: 13.5 }}>
                {pool.length === 0
                  ? "Ask for cards above to fill the pool."
                  : "Pool is empty — every card has been promoted to the deck."}
              </div>
            ) : (
              poolCards.map((card) => (
                <IdCardLine
                  key={card.dbId}
                  card={card}
                  owned={ownedSet.has(card.name.toLowerCase())}
                  warning={warningOf(card)}
                  gameChanger={isGameChanger(card)}
                  onOpen={() => startReview(card)}
                  trailing={
                    <button className="id-add" title="Add to deck" aria-label={`Add ${card.name} to the deck`} onClick={(e) => { e.stopPropagation(); moveTo(card.dbId, "deck"); }}>+</button>
                  }
                />
              ))
            )}
          </div>
        </aside>
        )}

        {/* ── DECK PANE ── */}
        {pane === "deck" && (
        <section className="id-panel" style={{ padding: "18px clamp(14px,2vw,24px)" }}>
          <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 16, marginBottom: 18, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
              <span className="id-display deck-pane-title">The deck</span>
              <span className="id-mono" style={{ fontSize: 13, color: "var(--w-1)", fontWeight: 600 }}>
                {deckCount}<span style={{ color: "var(--w-3)" }}>/{target}</span>
                <span style={{ color: "var(--w-3)", marginLeft: 8 }}>· {Math.max(0, target - deckCount)} to go</span>
              </span>
            </div>
            <div className="deck-controls">
              <div className="id-seg">
                {([["type", "By type"], ["cost", "By cost"], ["name", "A–Z"]] as const).map(([k, label]) => (
                  <button key={k} type="button" data-on={deckSort === k} onClick={() => setDeckSort(k)}>{label}</button>
                ))}
              </div>
              <div className="id-seg" role="group" aria-label="View">
                <button type="button" data-on={deckView === "grid"} onClick={() => chooseDeckView("grid")} aria-label="Card images" title="Card images">
                  <LayoutGrid size={14} strokeWidth={2.25} />
                </button>
                <button type="button" data-on={deckView === "list"} onClick={() => chooseDeckView("list")} aria-label="List" title="List">
                  <List size={14} strokeWidth={2.25} />
                </button>
              </div>
              {canEdit && (
                <button onClick={() => startDeckReview()} disabled={deckCards.length === 0} className="id-ghost deck-review" aria-label="Review" title="Review the deck card by card" style={{ fontSize: 12.5 }}>
                  <ListChecks size={14} strokeWidth={2.25} /> <span className="deck-review-label">Review</span>
                </button>
              )}
            </div>
          </div>
          {deckWarningCount > 0 && (
            <div style={{ marginBottom: 12 }}>
              {/* A button, not a hover: phones have no hover, so the reasons
                  have to be one tap away. */}
              <button
                type="button"
                onClick={() => setWarningsOpen((o) => !o)}
                aria-expanded={warningsOpen}
                style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "var(--gold)", background: "none", border: "none", padding: 0, cursor: "pointer", textAlign: "left", font: "inherit", fontWeight: 600 }}
              >
                <TriangleAlert size={14} strokeWidth={2.25} style={{ flex: "none" }} />
                {deckWarningCount} card{deckWarningCount === 1 ? "" : "s"} with legality warnings
                <ChevronDown size={14} strokeWidth={2.25} style={{ flex: "none", transform: warningsOpen ? "rotate(180deg)" : "none", transition: "transform .15s ease" }} />
              </button>
              {warningsOpen && (
                <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "flex", flexDirection: "column", gap: 6 }}>
                  {deckCards.filter((c) => warningOf(c)).map((c) => (
                    <li key={c.dbId} style={{ fontSize: 13, lineHeight: 1.4, color: "var(--w-2)" }}>
                      <b style={{ color: "var(--w-1)" }}>{c.name}</b>: {warningOf(c)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {deckCards.length === 0 ? (
            <div style={{ padding: "54px 20px", textAlign: "center", color: "var(--w-3)" }}>
              <div className="id-display" style={{ fontSize: 26, color: "var(--w-2)", marginBottom: 8 }}>Empty deck</div>
              <div style={{ fontSize: 13.5 }}>
                {canEdit ? <>Search the <button type="button" onClick={() => setPane("pool")} style={{ background: "none", border: "none", padding: 0, font: "inherit", color: "var(--gold)", cursor: "pointer", textDecoration: "underline" }}>pool</button> and add cards with + to start building toward {target}.</> : "This deck has no cards yet."}
              </div>
            </div>
          ) : deckSort === "type" ? (
            <div className={deckView === "list" ? "deck-list-cols" : undefined}>
              {(() => {
                // Both of a pair lead the list.
                const commanders = deckCards.filter(isCommander);
                const rest = deckCards.filter((c) => !isCommander(c));
                const sections = [
                  ...(commanders.length ? [{ t: "Commander", cards: commanders }] : []),
                  ...groupedFor(rest).map((g) => ({ t: g.t, cards: g.cards.filter(matchesDeckFilter) })),
                ].filter((g) => g.cards.length);
                return sections.map((g) => (
                  <div key={g.t} className="deck-list-section" data-kind={g.t} style={{ marginBottom: deckView === "list" ? 18 : 24 }}>
                    <DeckSectionHead cat={g.t} n={g.cards.reduce((s, c) => s + c.quantity, 0)} />
                    {deckCardsBlock(g.cards)}
                  </div>
                ));
              })()}
            </div>
          ) : (
            deckCardsBlock(
              [...deckCards].sort((a, b) => deckSort === "cost" ? (manaValue(a.manaCost) - manaValue(b.manaCost)) || a.name.localeCompare(b.name) : a.name.localeCompare(b.name)),
              true
            )
          )}
        </section>
        )}
          </div>
          </div>
        </div>
      </div>

      {/* The assistant, off the hero tile. Wide, because its answers carry card
          links you hover to preview. */}
      {chatOpen && canEdit && !sharedChat && (
        <AssistantScreen title={`Deck coach${deck?.name ? ` · ${deck.name}` : ""}`} subtitle="Build, judge and refine this deck." onClose={() => setChatOpen(false)}>
          <DeckChat chat={chat} fill />
        </AssistantScreen>
      )}

      {/* swipe-to-add modal */}
      {swipeOpen && searchResults.length > 0 && (
        <SwipeModal
          cards={searchResults}
          query={swipeQuery}
          intent={generatedQuery || undefined}
          onAdd={addCard}
          onInfo={setPreview}
          onClose={() => {
            setSwipeOpen(false);
            loadPool();
          }}
        />
      )}

      {/* settings modal */}
      {settingsOpen && (
        <ModalShell onDismiss={() => setSettingsOpen(false)} maxWidth={420} zIndex={70} labelledBy="edit-deck-title">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, margin: "0 0 16px" }}>
            <h2 id="edit-deck-title" style={{ margin: 0, fontFamily: "var(--font-display)", fontSize: 26, fontWeight: 700, color: "var(--frame-ink)" }}>
              Edit deck
            </h2>
            <button type="button" onClick={() => setSettingsOpen(false)} aria-label="Close" style={{ width: 36, height: 36, borderRadius: 999, border: "none", background: "var(--bg3)", color: "var(--t2)", display: "grid", placeItems: "center", cursor: "pointer", flex: "none" }}>
              <X size={18} strokeWidth={2.25} />
            </button>
          </div>
          {settingsError && (
            <div role="alert" style={{ marginBottom: 12 }}>
              <ErrorNote>{settingsError}</ErrorNote>
            </div>
          )}
          <form onSubmit={saveSettings} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Field label="Name">
              <input className="cc-paper" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required autoFocus style={paperInput} />
            </Field>
            <Field label="Format">
              <select className="cc-paper" value={edit.format} onChange={(e) => setEdit({ ...edit, format: e.target.value })} style={paperInput}>
                {EDIT_FORMATS.map((f) => (
                  <option key={f} value={f}>
                    {f.charAt(0).toUpperCase() + f.slice(1)}
                  </option>
                ))}
              </select>
            </Field>
            {edit.format === "commander" && (
              <Field label="Commander">
                <CommanderInput className="cc-paper" placeholder="(optional)" value={edit.commander} onChange={(v) => setEdit({ ...edit, commander: v })} style={paperInput} />
              </Field>
            )}
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 4 }}>
              <button type="button" onClick={() => setSettingsOpen(false)} style={ghostBtn}>
                Cancel
              </button>
              <button type="submit" disabled={saving || !edit.name.trim()} style={{ ...goldBtn, opacity: saving || !edit.name.trim() ? 0.5 : 1, cursor: saving || !edit.name.trim() ? "default" : "pointer" }}>
                {saving ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>

          {/* Sharing — a read-only public link. Not shown for ownerless public
              decks, which are already open to everyone. */}
          {!deck?.isPublic && (
            <div style={{ marginTop: 18, paddingTop: 16, borderTop: "1px solid var(--line)" }}>
              <div className="label-sc" style={{ fontSize: 11.5, color: "var(--t3)", letterSpacing: ".1em", marginBottom: 10 }}>
                Sharing
              </div>
              <label style={{ display: "flex", alignItems: "flex-start", gap: 10, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={Boolean(deck?.shared)}
                  disabled={sharing}
                  onChange={(e) => setShared(e.target.checked)}
                  style={{ marginTop: 3, width: 16, height: 16, flex: "none", accentColor: "var(--gold)" }}
                />
                <span style={{ fontSize: 13.5, color: "var(--frame-ink)", lineHeight: 1.45 }}>
                  <b>Anyone with the link can view</b> — a read-only copy of this deck. They can’t edit it.
                </span>
              </label>
              {deck?.shared && (
                <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                  <input readOnly aria-label="Share link" value={typeof window !== "undefined" ? window.location.href : ""} style={{ ...paperInput, flex: 1, fontSize: 12.5 }} onFocus={(e) => e.currentTarget.select()} />
                  <button type="button" onClick={copyLink} style={toolBtn}>
                    {copied === "link" ? "Copied!" : "Copy"}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Tools — import/export live here; judge, lands & review are on the deck screen */}
          <div style={{ marginTop: 18, paddingTop: 16, borderTop: "1px solid var(--line)" }}>
            <div className="label-sc" style={{ fontSize: 11.5, color: "var(--t3)", letterSpacing: ".1em", marginBottom: 10 }}>
              Import / Export
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <button type="button" onClick={() => setTool("export")} style={toolBtn}>
                <Download size={15} strokeWidth={2.25} />
                Export list
              </button>
              <button type="button" onClick={() => setTool("import")} style={toolBtn}>
                <Upload size={15} strokeWidth={2.25} />
                Import list
              </button>
            </div>
          </div>

          {/* Danger zone — delete the deck (two-step confirm). */}
          <div style={{ marginTop: 18, paddingTop: 16, borderTop: "1px solid var(--line)" }}>
            <div className="label-sc" style={{ fontSize: 11.5, color: "var(--danger)", letterSpacing: ".1em", marginBottom: 10 }}>
              Danger zone
            </div>
            {confirmDelete ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <p style={{ margin: 0, fontSize: 13.5, color: "var(--frame-ink)", lineHeight: 1.45 }}>
                  Delete <b>{deck?.name}</b> and all its cards? This can’t be undone.
                </p>
                <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
                  <button type="button" onClick={() => setConfirmDelete(false)} disabled={deleting} style={ghostBtn}>
                    Keep deck
                  </button>
                  <button type="button" onClick={deleteDeck} disabled={deleting} style={dangerBtn}>
                    {deleting ? "Deleting…" : "Delete permanently"}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} style={{ ...toolBtn, color: "var(--danger)", width: "100%" }}>
                <Trash2 size={15} strokeWidth={2.25} />
                Delete this deck
              </button>
            )}
          </div>
        </ModalShell>
      )}

      {/* export / import / lands tool sheet */}
      {tool && (
        <ToolSheet tool={tool} deckId={deckId} pool={pool} commander={deck?.commander ?? null} initialImport={tool === "import" ? importSeed : ""} onClose={() => setTool(null)} onChanged={loadPool} />
      )}

      {/* review-pool swipe modal — triage: right promotes to the deck, left
          drops the card from the pool. Loads the pool on close so the fire-and-
          forget moves/removes are reflected once. */}
      {reviewCards && reviewCards.length > 0 && (
        <SwipeModal
          variant="review"
          cards={reviewCards}
          query="Building your deck"
          startIndex={reviewStart}
          onAdd={(card) => {
            const pc = reviewCards.find((c) => c.id === card.id);
            if (pc) moveCard(deckId, pc.dbId, "deck").then(() => setPendingSync(pendingFor(deckId).length));
          }}
          onPass={(card) => {
            const pc = reviewCards.find((c) => c.id === card.id);
            if (pc) deleteCard(deckId, pc.dbId).then(() => setPendingSync(pendingFor(deckId).length));
          }}
          onInfo={setPreview}
          onClose={() => {
            setReviewCards(null);
            loadPool();
          }}
        />
      )}

      {/* deck review swipe modal — triage the decklist: right keeps the card,
          left discards it from the deck entirely (not returned to the pool). */}
      {deckReviewCards && deckReviewCards.length > 0 && (
        <SwipeModal
          variant="deck-review"
          cards={deckReviewCards}
          query="Reviewing your deck"
          startIndex={deckReviewStart}
          onAdd={() => {
            /* keep — the card stays in the deck, nothing to do */
          }}
          onPass={(card) => {
            const dc = deckReviewCards.find((c) => c.id === card.id);
            if (dc) deleteCard(deckId, dc.dbId).then(() => setPendingSync(pendingFor(deckId).length));
          }}
          onInfo={setPreview}
          onClose={() => {
            setDeckReviewCards(null);
            loadPool();
          }}
        />
      )}

      {/* playtest table — a solo game with this deck */}
      {playtestOpen && (
        <PlaytestModal
          cards={statsOnDeck ? deckCards : pool}
          sourceLabel={statsOnDeck ? "the deck" : "the whole pool"}
          commander={deck?.commander}
          format={deck?.format}
          deckId={deckId}
          aiAvailable={assistant.available === true}
          startVsAi={playtestOpen === "ai"}
          onClose={() => setPlaytestOpen(false)}
        />
      )}

      {/* game code — seat this deck at a friend's table */}
      {gameCodeOpen && (
        <GameCodeModal
          deckId={deckId}
          commanderImageUri={deckCards.find((c) => isCommander(c))?.imageUri ?? null}
          onClose={() => setGameCodeOpen(false)}
        />
      )}

      {/* the deck in cardboard: tick the cards off, see where the rest are */}
      {assembleOpen && <AssembleSheet deckId={deckId} cards={deckCards} owned={ownedCopies} isCommander={isCommander} onChanged={() => void loadPool()} onClose={() => setAssembleOpen(false)} />}

      {/* saved versions — snapshot now, compare an earlier one with the current list */}
      {tokensOpen && <TokensModal deckId={deckId} onClose={() => setTokensOpen(false)} />}
      {versionsOpen && <VersionsModal deckId={deckId} pool={pool} canEdit={canEdit} onClose={() => setVersionsOpen(false)} onRestored={loadPool} />}

      {/* a deck card, opened */}
      {sheetCard && (
        <DeckCardSheet
          deckId={deckId}
          card={sheetCard}
          canEdit={canEdit}
          isCommander={isCommander(sheetCard)}
          gameChanger={isGameChanger(sheetCard)}
          owned={ownedCopies.get(sheetCard.name.toLowerCase()) ?? null}
          warning={warningOf(sheetCard)}
          canSetQty={!singletonCapped(deck?.format ?? "commander", sheetCard.typeLine, sheetCard.oracleText, sheetCard.legalities)}
          maxQty={roomFor(sheetCard)}
          limitQty={limitFor(sheetCard)}
          onChanged={loadPool}
          onClose={() => setSheetId(null)}
        />
      )}

      {rowPreview && <DeckRowPreview card={rowPreview.card} rect={rowPreview.rect} />}

      {/* card preview modal */}
      {preview && (
        <div
          style={{ position: "fixed", top: 0, left: 0, bottom: 0, right: "var(--assistant-w, 0px)", background: "rgba(21,21,26,.4)", backdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, zIndex: 65, animation: "sp-fade .15s ease" }}
          onClick={() => setPreview(null)}
        >
          <div
            className="cc-black"
            style={{ padding: 10, maxWidth: 340, width: "100%", animation: "sp-pop .18s ease" }}
            onClick={(e) => e.stopPropagation()}
          >
            {preview.imageUri ? (
              <Image src={preview.imageUri} alt={preview.name} width={320} height={446} style={{ borderRadius: 8, width: "100%", height: "auto", display: "block" }} unoptimized />
            ) : (
              <ClassicCard card={preview} variant="full" />
            )}
            <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
              <button onClick={() => setPreview(null)} style={{ ...ghostBtn, flex: 1 }}>
                Close
              </button>
              {!canEdit ? null : !inPool(preview.id) ? (
                <button
                  onClick={() => {
                    addCard(preview);
                    setPreview(null);
                  }}
                  style={{ ...goldBtn, flex: 1 }}
                >
                  Add to Pool
                </button>
              ) : (
                <button
                  onClick={() => {
                    const pc = pool.find((c) => c.id === preview.id);
                    if (pc) {
                      removeCard(pc.dbId);
                      setPreview(null);
                    }
                  }}
                  style={{ flex: 1, background: "var(--danger)", border: "none", borderRadius: 7, color: "#fff", fontFamily: "var(--font-display)", fontWeight: 700, fontSize: 15, padding: "9px 0", cursor: "pointer" }}
                >
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

/* Compact action button for section headers — gold variant for the primary action. */
function HeaderAction({
  onClick,
  disabled,
  gold,
  title,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  gold?: boolean;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      style={{
        padding: "8px 16px",
        borderRadius: 999,
        border: gold ? "none" : "1px solid var(--line)",
        cursor: disabled ? "default" : "pointer",
        fontFamily: "var(--font-ui)",
        fontSize: 13.5,
        fontWeight: gold ? 600 : 500,
        whiteSpace: "nowrap",
        background: gold ? "var(--accent)" : "var(--bg2)",
        color: gold ? "var(--accent-ink)" : "var(--t2)",
        opacity: disabled ? 0.45 : 1,
        transition: "all .12s",
      }}
    >
      {children}
    </button>
  );
}

function goldSearchBtn(busy: boolean): React.CSSProperties {
  return {
    padding: "0 22px",
    borderRadius: 12,
    border: "none",
    cursor: busy ? "wait" : "pointer",
    background: "var(--accent)",
    color: "var(--accent-ink)",
    fontFamily: "var(--font-ui)",
    fontWeight: 700,
    fontSize: 14.5,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    whiteSpace: "nowrap",
    opacity: busy ? 0.7 : 1,
  };
}

/* Card-type colours for the deck dot-grid — one hue per category, distinct on
   both light and dark identity backgrounds. */
const TYPE_DOT_COLORS: Record<string, string> = {
  Creatures: "#52a675",
  Instants: "#4a90c9",
  Sorceries: "#a86fc4",
  Artifacts: "#9aa6b2",
  Enchantments: "#e0b341",
  Planeswalkers: "#d9743f",
  Lands: "#b08d57",
  Other: "#c2655a",
};

/* Dot-grid deck-size meter — one dot per card coloured by its type, then empty
   slots up to the format's target so you see the deck's composition at a glance. */
function DotGrid({
  types,
  count,
  target,
  empty,
  onHoverType,
  onClickType,
}: {
  types: { name: string; n: number }[];
  count: number;
  target: number;
  empty: string;
  /** Fires with a type name on hover of a filled dot, null on leave. */
  onHoverType?: (name: string | null) => void;
  /** Fires with a type name when a filled dot is clicked. */
  onClickType?: (name: string) => void;
}) {
  // Expand the type breakdown (already in TYPE_ORDER) into one entry per card,
  // capped at the deck size so colours never outrun the filled dots.
  const colored: { color: string; name: string }[] = [];
  for (const t of types) {
    const color = TYPE_DOT_COLORS[t.name] ?? TYPE_DOT_COLORS.Other;
    for (let k = 0; k < t.n && colored.length < count; k++) colored.push({ color, name: t.name });
  }
  const dots = Math.max(target, count);
  const [hover, setHover] = useState<string | null>(null);
  const enter = (name?: string) => {
    if (!name || !onHoverType) return;
    setHover(name);
    onHoverType(name);
  };
  const leave = () => {
    if (!onHoverType) return;
    setHover(null);
    onHoverType(null);
  };
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(10, 1fr)", gap: 5, maxWidth: 150 }}>
      {Array.from({ length: dots }).map((_, i) => {
        const c = colored[i];
        return (
          <span
            key={i}
            title={c?.name}
            onMouseEnter={() => enter(c?.name)}
            onMouseLeave={leave}
            onClick={() => c && onClickType?.(c.name)}
            style={{
              width: 8,
              height: 8,
              borderRadius: "50%",
              background: c ? c.color : empty,
              cursor: c ? "pointer" : "default",
              opacity: hover === null || hover === c?.name ? 1 : 0.3,
              transition: "opacity .12s",
            }}
          />
        );
      })}
    </div>
  );
}

const poolIconBtn: React.CSSProperties = {
  width: 26,
  height: 26,
  borderRadius: 7,
  border: "none",
  cursor: "pointer",
  background: "rgba(10,8,6,.7)",
  color: "#fff",
  fontSize: 13,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  backdropFilter: "blur(4px)",
};

const tileQtyBtn: React.CSSProperties = {
  width: 26,
  height: 26,
  borderRadius: "50%",
  border: "none",
  cursor: "pointer",
  background: "rgba(255,255,255,.14)",
  color: "#fff",
  fontSize: 13,
  fontWeight: 700,
  lineHeight: 1,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 0,
};

/* Card tiles. 118px was sized for the deck sharing a page with the pool
   column; the deck has the full width to itself now, so the art can be read
   rather than squinted at. */
const deckTileGrid: React.CSSProperties = {
  display: "grid",
  // Two per row at least, so a phone shows a deck rather than a column of
  // single cards, at a size you can read; 168px wide once there's room for it.
  // (7px is half the gap.)
  gridTemplateColumns: "repeat(auto-fill, minmax(min(168px, calc(50% - 7px)), 1fr))",
  gap: 14,
};

/* Full card-image tile for the decklist: the card art with quantity / owned /
   warning badges, a hover remove (unless it's the commander), and click-to-review. */
/* A card the mouse opens with a click opens from the keyboard too: it takes
   the focus, and Enter or Space opens it. (Only when the key is pressed on
   the card itself, not on a button inside it.) These tiles and rows are the
   only way to the card's sheet: its printings, its moves, the wishlist. */
function openable(onOpen: (() => void) | undefined, name: string) {
  if (!onOpen) return {};
  return {
    role: "button" as const,
    tabIndex: 0,
    "aria-label": `Open ${name}`,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      onOpen();
    },
  };
}

function DeckCardTile({
  card,
  owned,
  warning,
  removable,
  onOpen,
  onRemove,
  onQty,
  maxQty = Infinity,
  limitQty,
  gameChanger,
}: {
  card: PoolCard;
  owned?: boolean;
  warning?: string;
  removable: boolean;
  /** One of the cards Commander's brackets count: marked beside its name. */
  gameChanger?: boolean;
  onOpen?: () => void;
  onRemove: () => void;
  /** Set the copy count — provided only where more than one copy is allowed
      (non-commander decks; in commander, basics and the cards whose text
      says so, like Nazgûl); shows a − / + stepper. */
  onQty?: (next: number) => void;
  /** The most copies this row may have: + stops there. */
  maxQty?: number;
  /** The card's limit in words (nine Nazgûl). It's more than `maxQty` when
      the deck holds the card under another printing too. */
  limitQty?: number;
}) {
  const [showWarning, setShowWarning] = useState(false);
  // A double-faced card can be turned over to its back.
  const flip = useCardFlip(card.name, card.imageUri);
  return (
    <div
      className="card-tile"
      onClick={onOpen}
      {...openable(onOpen, card.name)}
      title={card.name}
      style={{ cursor: onOpen ? "pointer" : "default", transition: "transform .16s ease" }}
    >
    <div
      className={`card-tile-face${flip.turning ? " card-flip" : ""}`}
      style={{
        position: "relative",
        borderRadius: "4.8%/3.5%",
        overflow: "hidden",
        aspectRatio: "5 / 7",
        background: "rgba(0,0,0,.25)",
        boxShadow: "0 4px 12px -4px rgba(0,0,0,.45)",
        transition: "box-shadow .16s ease",
      }}
    >
      {/* stored scan first; a stale/404 URL falls back to a fresh name-based
          fetch, then the gradient placeholder — never a broken-image icon. */}
      <CardArt
        name={card.name}
        src={flip.src || undefined}
        prefer="src"
        version="normal"
        loading="lazy"
        radius={0}
        style={{ position: "absolute", inset: 0 }}
      />
      {flip.canFlip && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); flip.toggle(); }}
          title={flip.flipped ? "Show the front" : "Turn over"}
          aria-label={flip.flipped ? `Show the front of ${card.name}` : `Turn ${card.name} over`}
          aria-pressed={flip.flipped}
          style={{ position: "absolute", top: "40%", right: 7, width: 30, height: 30, borderRadius: 999, border: "none", background: "rgba(0,0,0,.72)", color: "#fff", display: "grid", placeItems: "center", cursor: "pointer", boxShadow: "0 1px 4px rgba(0,0,0,.35)" }}
        >
          <RefreshCw size={15} strokeWidth={2.25} />
        </button>
      )}
      {onQty ? (
        <span
          onClick={(e) => e.stopPropagation()}
          style={{ position: "absolute", bottom: 7, left: 7, display: "flex", alignItems: "center", gap: 2, background: "rgba(0,0,0,.72)", borderRadius: 999, padding: "2px 3px" }}
        >
          <button
            onClick={() => onQty(card.quantity - 1)}
            disabled={card.quantity <= 1}
            title="One copy fewer"
            aria-label="One copy fewer"
            style={{ ...tileQtyBtn, opacity: card.quantity <= 1 ? 0.35 : 1, cursor: card.quantity <= 1 ? "default" : "pointer" }}
          >
            −
          </button>
          <span style={{ color: "#fff", fontSize: 11.5, fontWeight: 700, minWidth: 18, textAlign: "center" }}>×{card.quantity}</span>
          <button
            onClick={() => onQty(card.quantity + 1)}
            disabled={card.quantity >= maxQty}
            title={card.quantity >= maxQty ? `A deck can have up to ${limitQty ?? maxQty}` : "One copy more"}
            aria-label="One copy more"
            style={{ ...tileQtyBtn, opacity: card.quantity >= maxQty ? 0.35 : 1, cursor: card.quantity >= maxQty ? "default" : "pointer" }}
          >
            +
          </button>
        </span>
      ) : (
        card.quantity > 1 && (
          <span style={{ position: "absolute", bottom: 7, left: 7, background: "rgba(0,0,0,.72)", color: "#fff", fontSize: 11.5, fontWeight: 700, padding: "2px 7px", borderRadius: 999 }}>
            ×{card.quantity}
          </span>
        )
      )}
      {warning && showWarning && (
        <div
          role="note"
          onClick={(e) => { e.stopPropagation(); setShowWarning(false); }}
          style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: "10px 10px 38px", background: "rgba(0,0,0,.84)", color: "#fff", fontSize: 12, lineHeight: 1.35, cursor: "pointer" }}
        >
          {warning}
        </div>
      )}
      {warning && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); setShowWarning((v) => !v); }}
          title={warning}
          aria-label={`Legality warning: ${warning}`}
          aria-expanded={showWarning}
          style={{ position: "absolute", bottom: 7, right: 7, background: "rgba(0,0,0,.72)", color: "#ffd23f", width: 26, height: 26, border: "none", padding: 0, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}
        >
          <TriangleAlert size={14} strokeWidth={2.25} />
        </button>
      )}
      {removable && (
        <button
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
          title="Remove from deck"
          aria-label="Remove from deck"
          className="card-tile-remove"
          // Top left, over the start of the name: top right sat on the mana
          // cost, bottom right on power and toughness.
          style={{ ...poolIconBtn, position: "absolute", top: 7, left: 7, color: "#ff9b8a" }}
        >
          <X size={16} strokeWidth={2.5} />
        </button>
      )}
    </div>
      {/* The name as real text, not just the scan: the browser's find-in-page
          can then jump to a card in the deck. "In your collection" sits beside
          it (it used to be on the art's top-left corner, now the remove
          button's). */}
      <div style={{ marginTop: 6, display: "flex", alignItems: "center", justifyContent: "center", gap: 5, minWidth: 0 }}>
        {owned && (
          <span title="In your collection" aria-label="In your collection" style={{ flex: "none", display: "flex", alignItems: "center", justifyContent: "center", width: 16, height: 16, background: "rgba(13,138,95,.92)", color: "#fff", borderRadius: 999 }}>
            <Check size={11} strokeWidth={3.25} />
          </span>
        )}
        <span style={{ fontSize: 12.5, fontWeight: 600, lineHeight: 1.25, color: "var(--w-1)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{card.name}</span>
        {gameChanger && <GcTag />}
      </div>
    </div>
  );
}

/* "GC": a Game Changer, one of the cards Commander's brackets count. */
function GcTag() {
  return (
    <span className="gc-tag" title="Game Changer: Commander's brackets count these" aria-label="Game Changer">
      GC
    </span>
  );
}

/* The deck's list view: one line per card. Tighter than the pool's rows —
   no art thumbnail and no type line, just copies, name, the owned and
   legality marks, and the mana cost. Tap a row for the card sheet; a mouse
   sees the card on hover and gets an × to remove it (on a touch screen,
   Remove is in the sheet). */
function DeckCardRow({
  card,
  owned,
  warning,
  removable,
  gameChanger,
  onOpen,
  onRemove,
  onPreview,
}: {
  card: PoolCard;
  owned?: boolean;
  warning?: string;
  removable: boolean;
  gameChanger?: boolean;
  onOpen: () => void;
  onRemove: () => void;
  onPreview: (rect: DOMRect | null) => void;
}) {
  const [showWarning, setShowWarning] = useState(false);
  return (
    <div
      className="deck-row"
      onClick={onOpen}
      {...openable(onOpen, card.name)}
      onPointerEnter={(e) => { if (e.pointerType === "mouse") onPreview(e.currentTarget.getBoundingClientRect()); }}
      onPointerLeave={(e) => { if (e.pointerType === "mouse") onPreview(null); }}
    >
      <div className="deck-row-line">
        <span className="id-mono deck-row-qty">{card.quantity}</span>
        <span className="deck-row-name">{card.name}</span>
        {gameChanger && <GcTag />}
        {owned && (
          <Check size={13} strokeWidth={3} color="#4ecb8f" style={{ flex: "none" }} aria-label="In your collection">
            <title>In your collection</title>
          </Check>
        )}
        {warning && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setShowWarning((v) => !v); }}
            title={warning}
            aria-label={`Legality warning: ${warning}`}
            aria-expanded={showWarning}
            className="deck-row-warn"
          >
            <TriangleAlert size={13} strokeWidth={2.25} />
          </button>
        )}
        <span style={{ flex: 1 }} />
        <ManaCost cost={card.manaCost} size={13} />
        {removable && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onRemove(); }}
            title="Remove from deck"
            aria-label={`Remove ${card.name} from deck`}
            className="deck-row-remove"
          >
            <X size={14} strokeWidth={2.5} />
          </button>
        )}
      </div>
      {warning && showWarning && <div className="deck-row-warning">{warning}</div>}
    </div>
  );
}

/* The card beside a hovered list row: right of it when there is room, else
   left. It takes no pointer events, so it never steals the hover. */
function DeckRowPreview({ card, rect }: { card: PoolCard; rect: DOMRect }) {
  const W = 230;
  const H = Math.round((W * 7) / 5);
  const fitsRight = rect.right + W + 16 < window.innerWidth;
  const left = fitsRight ? rect.right + 12 : Math.max(8, rect.left - W - 12);
  const top = Math.max(8, Math.min(rect.top + rect.height / 2 - H / 2, window.innerHeight - H - 8));
  return (
    <div style={{ position: "fixed", top, left, width: W, height: H, zIndex: 90, pointerEvents: "none", borderRadius: "4.8%/3.5%", overflow: "hidden", boxShadow: "0 18px 40px -12px rgba(0,0,0,.7)", animation: "sp-fade .12s ease" }}>
      <CardArt key={card.dbId} name={card.name} src={card.imageUri || undefined} prefer="src" version="normal" radius={0} style={{ position: "absolute", inset: 0 }} />
    </div>
  );
}

/* Deck-rail row — white pill: thumbnail + name + type + mana pips. */
/* White card row used in both panels: art thumb + name/type + mana + a trailing
   action slot. Matches the Color Identity design's id-card rows. */
function IdCardLine({
  card,
  owned,
  warning,
  gameChanger,
  onOpen,
  trailing,
}: {
  card: PoolCard;
  owned?: boolean;
  warning?: string;
  /** A Game Changer you're considering: adding it can raise the bracket. */
  gameChanger?: boolean;
  onOpen?: () => void;
  trailing?: React.ReactNode;
}) {
  const [showWarning, setShowWarning] = useState(false);
  return (
    <div
      className="id-card id-deckrow"
      onClick={onOpen}
      {...openable(onOpen, card.name)}
      style={{ display: "flex", alignItems: "center", gap: 12, padding: 8, cursor: onOpen ? "pointer" : "default" }}
    >
      <div style={{ position: "relative", width: 44, height: 44, borderRadius: 8, overflow: "hidden", flex: "none" }}>
        <CardArt name={card.name} src={card.imageUri || undefined} colors={colorsOf(card.manaCost)} radius={0} style={{ position: "absolute", inset: 0 }} />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {card.quantity > 1 && <span style={{ fontSize: 12, fontWeight: 700, color: "var(--w-3)", flex: "none" }}>{card.quantity}×</span>}
          <span style={{ fontSize: 14, fontWeight: 700, color: "var(--w-1)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{card.name}</span>
          {gameChanger && <GcTag />}
          {owned && <Check size={14} strokeWidth={3} color="#4ecb8f" style={{ flex: "none" }} aria-label="In your collection"><title>In your collection</title></Check>}
          {warning && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setShowWarning((v) => !v); }}
              title={warning}
              aria-label={`Legality warning: ${warning}`}
              aria-expanded={showWarning}
              style={{ flex: "none", display: "grid", placeItems: "center", width: 24, height: 24, margin: -5, border: "none", background: "none", padding: 0, cursor: "pointer", color: "#ff9c86" }}
            >
              <TriangleAlert size={14} strokeWidth={2.25} />
            </button>
          )}
        </div>
        {warning && showWarning ? (
          <div style={{ fontSize: 11.5, lineHeight: 1.35, color: "#ff9c86" }}>{warning}</div>
        ) : (
          <div style={{ fontSize: 11.5, color: "var(--w-3)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{card.typeLine}</div>
        )}
      </div>
      <ManaCost cost={card.manaCost} size={14} />
      {trailing}
    </div>
  );
}

/* Section header inside the deck panel: a category dot + label + count + rule. */
function DeckSectionHead({ cat, n }: { cat: string; n: number }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 9, margin: "0 0 11px" }}>
      <span style={{ width: 10, height: 10, borderRadius: 3, background: CAT_COLOR[cat] || "#ccc", flex: "none" }} />
      <span className="id-label" style={{ color: "var(--w-1)", fontSize: 12.5 }}>{cat}</span>
      <span className="id-mono" style={{ fontSize: 12, color: "var(--w-3)" }}>{n}</span>
      <span style={{ flex: 1, height: 1, background: "var(--w-line)" }} />
    </div>
  );
}
