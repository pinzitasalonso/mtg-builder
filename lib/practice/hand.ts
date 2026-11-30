// What an opening hand can do, read from its own cards: its lands, its ramp,
// what it casts in its first three turns, and whether it's a keep. Nothing
// is drawn: the read is of the cards in hand, so a hand with no lands casts
// nothing however cheap its spells are.

import { isLandCard, type PlayCard } from "../playtest";
import { entersTapped, fetchOf, handManaOf, infoOf, manaOutput } from "./cards";
import { parseCost, payCost, type Cost, type Source } from "./mana";
import type { CardBook, CardInfo } from "./types";
import { ritualMana } from "./wincons";

const WUBRG = ["W", "U", "B", "R", "G"];
export const COLOUR_WORD: Record<string, string> = { W: "white", U: "blue", B: "black", R: "red", G: "green" };

export interface HandRead {
  /** Cards in the hand. */
  cards: number;
  lands: number;
  /** Nonland cards that make mana or fetch a land, at four mana or less:
      rocks, mana creatures, rituals, a Spirit Guide, a Rampant Growth. */
  ramp: number;
  /** Nonland cards this hand's own mana casts in its first three turns. */
  plays: number;
  /** The colours its mana makes, in WUBRG order. */
  colors: string[];
  /** A colour its spells ask for that nothing in it makes: the one that
      stops the most cards. */
  missing: { color: string; cards: number } | null;
  call: "keep" | "close" | "mulligan";
  /** The call in two words, and why in a sentence or two. */
  title: string;
  why: string;
}

interface Fact {
  card: PlayCard;
  land: boolean;
  cost: Cost;
  mv: number;
  creature: boolean;
  /** Enters tapped (a land, a rock). */
  tapped: boolean;
  /** What it adds once it's in play. `once`: a single use (Lotus Petal). */
  made: { colors: string[]; amount: number; once: boolean } | null;
  /** A ritual: the mana it adds when it's cast. */
  ritual: string[] | null;
  /** Exiled from the hand for mana (a Spirit Guide). */
  guide: string[] | null;
  /** It puts a land onto the battlefield (Rampant Growth, Solemn Simulacrum). */
  landRamp: boolean;
  /** A nonland card that's there for mana, whether or not this hand can
      count on it (a Mox Opal, an Everflowing Chalice cast for nothing). */
  ramp: boolean;
}

const LAND_RAMP =
  /search your library for (?:up to (?:two|three) |an? )?(?:basic )?(?:land|plains|island|swamp|mountain|forest)[^.]*cards?[^.]*?\bput (?:it|that card|them|one|one of them|those cards)[^.]*? onto the battlefield/i;

function factOf(card: PlayCard, book: CardBook, deckColors: string[]): Fact {
  const info: CardInfo | undefined = infoOf(book, card);
  const typeLine = card.typeLine ?? info?.typeLine ?? null;
  const front = (typeLine ?? "").split(" // ")[0]!;
  const land = isLandCard(typeLine);
  const cost = parseCost(info?.manaCost);
  const base = { card, land, cost, mv: info?.manaValue ?? 0, creature: /\bCreature\b/.test(front), ritual: null, guide: null, landRamp: false, ramp: false };
  const text = (info?.oracleText ?? "").split("\n//\n")[0]!;
  // Mana "for each" of something (Gaea's Cradle's creatures, Everflowing
  // Chalice's counters) is nothing on an empty table.
  const forEach = /\badd\b[^.\n]*\bfor each\b/i.test(text);
  if (land) {
    // A fetch land finds a land of the deck's colours.
    const fetch = fetchOf(info);
    if (fetch) return { ...base, tapped: fetch.tapped, made: { colors: deckColors, amount: 1, once: false } };
    const out = manaOutput(info, typeLine);
    return { ...base, tapped: entersTapped(info, 1), made: out && !out.per && !forEach ? { colors: out.colors, amount: Math.max(1, out.amount), once: false } : null };
  }
  const guide = handManaOf(info);
  const ritual = ritualMana(info, { graveyard: 0, ritesInGraveyards: 0, foeHand: 7 });
  const out = manaOutput(info, typeLine);
  // A mox that needs three artifacts or a legend isn't mana an opening hand
  // can count on either.
  const steady = out && !out.per && !forEach && !out.metalcraft && out.from !== "legends" && !out.commanderOnly && !out.tapCreature;
  const landRamp = !out && LAND_RAMP.test(text);
  return {
    ...base,
    tapped: entersTapped(info, 1),
    made: steady ? { colors: out.colors, amount: Math.max(1, out.amount), once: out.sacrifice } : null,
    ritual,
    guide,
    landRamp,
    ramp: !!out || !!ritual || !!guide || landRamp,
  };
}

const isRamp = (f: Fact) => f.ramp;

type InPlay = Source & { ready: number; once: boolean; gone?: boolean };

/** The nonland cards cast in the first turns, with the hand's lands played
    in this order (one a turn): ramp first, then the cheapest spell the mana
    pays for. */
function playOut(facts: Fact[], landOrder: Fact[], deckColors: string[], turns: number): Set<number> {
  let id = 1;
  const inPlay: InPlay[] = [];
  const cast = new Set<number>();
  const spells = facts.filter((f) => !f.land && !f.guide);
  for (const f of facts) if (f.guide) inPlay.push({ iid: id++, name: f.card.name, colors: [...new Set(f.guide)], amount: f.guide.length, ready: 1, once: true });
  const pays = (f: Fact, avail: Source[]) => payCost(f.cost, avail, { x: 1, life: 20 });

  for (let t = 1; t <= turns; t++) {
    const land = landOrder[t - 1];
    if (land?.made) inPlay.push({ iid: id++, name: land.card.name, colors: land.made.colors, amount: land.made.amount, ready: land.tapped ? t + 1 : t, once: false });

    let avail: Source[] = inPlay.filter((s) => !s.gone && s.ready <= t).map((s) => ({ ...s }));
    const spend = (used: Record<number, number>) => {
      for (const [iid, n] of Object.entries(used)) {
        const a = avail.find((s) => s.iid === Number(iid));
        if (a) a.amount -= n;
        const base = inPlay.find((s) => s.iid === Number(iid));
        if (base?.once) base.gone = true;
      }
      avail = avail.filter((s) => s.amount > 0);
    };
    for (;;) {
      const open = spells.filter((f) => !cast.has(f.card.iid)).sort((a, b) => Number(isRamp(b)) - Number(isRamp(a)) || a.mv - b.mv);
      const next = open.find((f) => !f.ritual && pays(f, avail));
      if (next) {
        spend(pays(next, avail)!.used);
        cast.add(next.card.iid);
        if (next.made) {
          const src: InPlay = { iid: id++, name: next.card.name, colors: next.made.colors, amount: next.made.amount, ready: next.creature || next.tapped ? t + 1 : t, once: next.made.once };
          inPlay.push(src);
          if (src.ready <= t) avail.push({ ...src });
        } else if (next.landRamp) {
          inPlay.push({ iid: id++, name: "a land", colors: deckColors, amount: 1, ready: t + 1, once: false });
        }
        continue;
      }
      // A ritual, only for a spell it pays for: alone it's mana thrown away.
      const ritual = open.find((f) => {
        if (!f.ritual) return false;
        const paid = pays(f, avail);
        if (!paid) return false;
        const left = avail.map((s) => ({ ...s, amount: s.amount - (paid.used[s.iid] ?? 0) })).filter((s) => s.amount > 0);
        const after = [...left, { iid: -2, name: f.card.name, colors: [...new Set(f.ritual)], amount: f.ritual.length }];
        return open.some((o) => o !== f && !o.ritual && pays(o, after));
      });
      if (!ritual) break;
      spend(pays(ritual, avail)!.used);
      cast.add(ritual.card.iid);
      avail.push({ iid: id++, name: ritual.card.name, colors: [...new Set(ritual.ritual!)], amount: ritual.ritual!.length });
    }
  }
  return cast;
}

/** The nonland cards the hand casts in its first `turns` turns, with its
    lands played in the order that casts the most (a tapped land on a turn
    with nothing to cast, the Swamp before the second Island). */
function firstTurns(facts: Fact[], deckColors: string[], turns = 3): Set<number> {
  const lands = facts.filter((f) => f.land);
  const count = (cast: Set<number>) => facts.filter((f) => cast.has(f.card.iid) && !f.ritual).length;
  let best: Set<number> | null = null;
  const tried = new Set<string>();
  const walk = (order: Fact[], rest: Fact[]) => {
    if (order.length === turns || !rest.length) {
      const key = order.map((f) => f.card.name).join("|");
      if (tried.has(key)) return;
      tried.add(key);
      const cast = playOut(facts, order, deckColors, turns);
      if (!best || count(cast) > count(best)) best = cast;
      return;
    }
    const seen = new Set<string>();
    for (const land of rest) {
      // Two of the same land are one choice.
      if (seen.has(land.card.name)) continue;
      seen.add(land.card.name);
      walk([...order, land], rest.filter((f) => f !== land));
    }
  };
  walk([], lands);
  return best ?? new Set();
}

/** The colours a deck's spells ask for, from their costs. */
export function deckColorsOf(cards: PlayCard[], book: CardBook): string[] {
  const seen = new Set<string>();
  for (const c of cards) for (const m of (infoOf(book, c)?.manaCost ?? "").matchAll(/[WUBRG]/g)) seen.add(m[0]);
  return WUBRG.filter((c) => seen.has(c));
}

const NUM = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven"];
const num = (n: number) => NUM[n] ?? String(n);

/**
 * Read a hand. `deckColors` are the colours the deck plays (a fetch land,
 * or a Rampant Growth, finds any of them); left out, they're taken from the
 * hand's own costs.
 */
export function readHand(hand: PlayCard[], book: CardBook, deckColors?: string[]): HandRead {
  const colorsOfDeck = deckColors?.length ? deckColors : deckColorsOf(hand, book);
  const facts = hand.map((c) => factOf(c, book, colorsOfDeck.length ? colorsOfDeck : WUBRG));
  const cards = hand.length;
  const lands = facts.filter((f) => f.land).length;
  const spells = cards - lands;
  const ramp = facts.filter((f) => isRamp(f) && f.mv <= 4).length;
  const cast = firstTurns(facts, colorsOfDeck.length ? colorsOfDeck : WUBRG);
  // A ritual is ramp, not a play: it's cast for something else.
  const plays = facts.filter((f) => cast.has(f.card.iid) && !f.ritual).length;

  const makes = new Set<string>();
  for (const f of facts) for (const c of [...(f.made?.colors ?? []), ...(f.ritual ?? []), ...(f.guide ?? [])]) makes.add(c);
  const colors = WUBRG.filter((c) => makes.has(c) && (!colorsOfDeck.length || colorsOfDeck.includes(c)));

  // The colour that stops the most cards: a pip nothing here pays.
  const stopped: Record<string, number> = {};
  for (const f of facts) {
    if (f.land || f.guide) continue;
    const dead = new Set<string>();
    for (const pip of f.cost.pips) {
      if (pip.includes("2") || pip.includes("C")) continue;
      if (!pip.some((c) => makes.has(c))) dead.add(pip[0]!);
    }
    for (const c of dead) stopped[c] = (stopped[c] ?? 0) + 1;
  }
  const worst = Object.entries(stopped).sort((a, b) => b[1] - a[1])[0];
  const missing = lands > 0 && worst ? { color: worst[0], cards: worst[1] } : null;

  // Fast mana: free, or one mana at most (Sol Ring, a Mox, a Spirit Guide).
  const fast = facts.filter((f) => !f.land && !f.creature && (f.guide || ((f.made || f.ritual) && f.mv <= 1))).length;
  const small = cards <= 5;
  const say = (call: HandRead["call"], why: string): HandRead => ({
    cards,
    lands,
    ramp,
    plays,
    colors,
    missing,
    call,
    title: call === "keep" ? "A keep" : call === "close" ? "Close call" : "Mulligan",
    why,
  });
  const cardsToCast = `${plays} card${plays === 1 ? "" : "s"} to cast in the first three turns`;

  if (lands === 0) return say("mulligan", `No lands in this hand.${fast ? " Fast mana alone won’t carry it." : ""}`);
  if (spells <= 1 && !small) return say("mulligan", `${num(lands)} lands and ${spells ? "one spell" : "no spells"}. Too little to do.`);
  if (lands === 1) {
    if (lands + fast >= 3 && plays >= 2) return say("close", "One land, carried by fast mana. It needs a second land soon.");
    if (small) return say("close", `One land. A hand of ${num(cards - 1).toLowerCase()} would be worse.`);
    return say("mulligan", "One land. It needs two more to arrive on time.");
  }
  if (missing && missing.cards >= Math.ceil(spells / 2)) {
    return say("close", `Nothing here makes ${COLOUR_WORD[missing.color] ?? missing.color}, and ${missing.cards} of these cards need${missing.cards === 1 ? "s" : ""} it.`);
  }
  if (lands === 2) {
    if (plays >= 2) return say("keep", `Two lands and ${cardsToCast}.`);
    if (ramp >= 1 && plays >= 1) return say("keep", "Two lands and ramp to get going.");
    return say("close", "Two lands and little to cast early. It needs land draws.");
  }
  if (lands >= 5) return say("close", `${num(lands)} lands and ${num(spells).toLowerCase()} spell${spells === 1 ? "" : "s"}. It won’t stumble, and it won’t do much.`);
  if (plays >= 1) return say("keep", `${num(lands)} lands and ${cardsToCast}.`);
  return say("keep", `${num(lands)} lands, with nothing to cast before turn four. A slow start.`);
}
