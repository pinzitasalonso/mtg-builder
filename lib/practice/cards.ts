// What a card on the table can do: its stats now, its keywords, the mana it
// makes. Read from Scryfall's card data (CardInfo); tokens carry their own.

import { faceUpType, isLandCard, type PlayCard } from "../playtest";
import type { CardBook, CardInfo } from "./types";

export const infoOf = (book: CardBook, card: PlayCard): CardInfo | undefined => book[card.name.toLowerCase()];

const frontType = (typeLine: string | null | undefined) => (typeLine ?? "").split(" // ")[0]!;

export function isCreature(book: CardBook, card: PlayCard): boolean {
  if (card.token) return card.token.kind !== "artifact";
  return /\bCreature\b/.test(frontType(infoOf(book, card)?.typeLine ?? card.typeLine));
}

/** A land now: the face that's up is a land. A modal card with a land back
    (Shatterskull Smashing) is a spell in hand, and a land once played as one. */
export const isLand = (card: PlayCard) => /\bLand\b/.test(faceUpType(card));

/** Can be the turn's land: a land, or a modal card with a land on its back. */
export const canPlayAsLand = (card: PlayCard) => isLandCard(card.typeLine);

/** Power and toughness now: printed (or the token's), plus counters and
    pumps. Unknown stats (Scryfall's facts missing) count as 1/1, so a
    creature doesn't die the moment it lands for want of data. */
export function stats(book: CardBook, card: PlayCard): { power: number; toughness: number } {
  const info = infoOf(book, card);
  // A transformed card (Kefka, Ruler of Ruin) has its back face's stats.
  const face = card.flipped && info?.back ? info.back : info;
  const base = card.token ?? { power: face?.power ?? 1, toughness: face?.toughness ?? 1 };
  const plus = card.counters ?? 0;
  const power = base.power + plus + (card.pump?.power ?? 0) + (card.boost?.power ?? 0);
  const toughness = base.toughness + plus + (card.pump?.toughness ?? 0) + (card.boost?.toughness ?? 0);
  // A switch (Twisted Image) comes after everything else.
  return card.switched ? { power: toughness, toughness: power } : { power, toughness };
}

/** A keyword, from Scryfall's list or the card's text ("can't be blocked"). */
export function has(book: CardBook, card: PlayCard, keyword: string): boolean {
  const k = keyword.toLowerCase();
  if (keywordsOf(book, card).some((x) => x.toLowerCase() === k)) return true;
  // Given until end of turn, or by another permanent (a lord, an Aura).
  if ([...(card.eot ?? []), ...(card.boost?.keywords ?? [])].some((x) => x.toLowerCase() === k)) return true;
  if (card.token) return false;
  const text = faceText(infoOf(book, card), card).toLowerCase();
  if (k === "unblockable") return /\bcan't be blocked\b(?! except| by)/.test(text) && !/can't be blocked except/.test(text);
  if (k === "defender") return /^defender\b/m.test(text);
  return false;
}

/** The rules text of the face that's up: the back of a transformed card. */
export function faceText(info: CardInfo | undefined, card: Pick<PlayCard, "flipped">): string {
  const faces = (info?.oracleText ?? "").split("\n//\n");
  return (card.flipped && faces[1] !== undefined ? faces[1] : faces[0]) ?? "";
}

/** Its keywords now. Scryfall lists every face's keywords together, so a
    double-faced card keeps only those its face that's up has (Kefka is no
    flier until it transforms). */
export function keywordsOf(book: CardBook, card: PlayCard): string[] {
  if (card.token) return card.token.keywords;
  const info = infoOf(book, card);
  if (!info) return [];
  if (!(info.oracleText ?? "").includes("\n//\n")) return info.keywords;
  const text = faceText(info, card).toLowerCase();
  return info.keywords.filter((k) => text.includes(k.toLowerCase()));
}

/** Summoning sick: came under its controller's control this turn, and no haste. */
export const isSick = (book: CardBook, card: PlayCard, turn: number) =>
  (card.enteredTurn ?? 0) >= turn && !has(book, card, "Haste");

const COLORS = ["W", "U", "B", "R", "G", "C"];
export const BASIC_COLOR: Record<string, string> = { plains: "W", island: "U", swamp: "B", mountain: "R", forest: "G", wastes: "C" };

const frontText = (info: CardInfo | undefined) => (info?.oracleText ?? "").split("\n//\n")[0]!;

/** A card's own rules: without reminder text "(…)", and without the
    abilities it gives to something else ("…"). Smothering Tithe makes
    Treasures; it doesn't tap for mana itself. */
export const ownText = (text: string) => text.replace(/\([^)]*\)/g, "").replace(/"[^"]*"/g, '""');

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };

export interface ManaMade {
  colors: string[];
  /** What it adds, less the mana that goes in ("{1}, {T}: Add {U}{B}" is 1). */
  amount: number;
  /** Using it sacrifices it (Lotus Petal). */
  sacrifice: boolean;
  /** "Add {G} for each creature you control": one for each of those
      ("creature"), less `input`. */
  per?: string;
  input?: number;
  /** The life each use costs (Ancient Tomb: 2). */
  pain?: number;
  /** "Spend this mana only to cast your commander" (Jeweled Lotus). */
  commanderOnly?: boolean;
  /** "Tap an untapped creature you control" as well (Springleaf Drum). */
  tapCreature?: boolean;
  /** "Activate only if you control three or more artifacts" (Mox Opal). */
  metalcraft?: boolean;
  /** Its colours come from elsewhere: your legendary creatures and
      planeswalkers (Mox Amber), or the card exiled with it (Chrome Mox). */
  from?: "legends" | "imprint";
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A card that makes mana from the hand: "Exile this card from your hand:
    Add {R}" (Simian Spirit Guide, Elvish Spirit Guide). Its colours. */
export function handManaOf(info: CardInfo | undefined): string[] | null {
  const name = escapeRe((info?.name ?? "").split(" // ")[0]!);
  for (const line of (info?.oracleText ?? "").split("\n//\n")[0]!.split("\n")) {
    const m = new RegExp(`^exile (?:this card|${name}) from your hand: add ((?:\\{[WUBRGC]\\})+)\\.?$`, "i").exec(line.trim());
    if (m) return [...m[1]!.matchAll(/\{([WUBRGC])\}/gi)].map((x) => x[1]!.toUpperCase());
  }
  return null;
}

/** A way to spend mana over and over that ends the game with endless
    mana: an ability whose whole cost is mana and that draws, digs through
    the library or hurts the other player ("{5}{G}{U}: Look at the top five
    cards…", Kinnan; "{4}: Scry 1, then reveal the top card…", Thrasios).
    Its cost, or null. */
export function manaSinkOf(info: CardInfo | undefined, flipped = false): string | null {
  for (const line of ownText(faceText(info, { flipped })).split("\n")) {
    const m = /^((?:\{[^}]+\})+): (.+)$/.exec(line.trim());
    if (!m || /\{(?:T|Q|X)\}/i.test(m[1]!)) continue;
    if (/\b(?:draws? (?:a|one|two|three|\d+) cards?|look at the top|reveal the top|scry \d+|deals \d+ damage to (?:any target|target (?:player|opponent)|each opponent)|(?:each opponent|target (?:player|opponent)) loses \d+ life)\b/i.test(m[2]!)) return m[1]!;
  }
  return null;
}

/** An Equipment that gives its creature a mana ability: 'Equipped
    creature has "{T}: Add one mana of any color."' (Paradise Mantle). */
export const equipManaOf = (info: CardInfo | undefined) => /equipped creature has "\{T\}: Add one mana of any color\."/i.test(info?.oracleText ?? "");

/** A permanent that turns a creature into mana: "{T}, Sacrifice a creature:
    Add {B}{B}" (Phyrexian Tower), "Sacrifice a creature: Add {C}{C}"
    (Ashnod's Altar). The mana, and whether it taps. */
export function sacManaOf(info: CardInfo | undefined): { units: string[]; tap: boolean } | null {
  for (const line of (info?.oracleText ?? "").split("\n//\n")[0]!.split("\n")) {
    const m = /^(\{T\}, )?sacrifice a creature: add ((?:\{[WUBRGC]\})+)\.?$/i.exec(line.trim());
    if (m) return { units: [...m[2]!.matchAll(/\{([WUBRGC])\}/gi)].map((x) => x[1]!.toUpperCase()), tap: !!m[1] };
  }
  return null;
}

/** One "cost: … add …" line as a mana ability, or null when it isn't one
    a permanent can just be tapped (or sacrificed) for. */
function manaAbility(line: string, name: string): Omit<ManaMade, "colors"> | null {
  const m = /^(?:[\w' ]+ — )?([^:]*): (.*\badd\b.*)$/i.exec(line.trim());
  if (!m) return null;
  const cost = m[1]!;
  const effect = m[2]!;
  const selfSac = new RegExp(`\\bsacrifice (this \\w+|${escapeRe(name.split(" // ")[0]!)})\\b`, "i").test(cost);
  // Tapped, or sacrificed, for mana. Not "Exile this card from your hand"
  // (Simian Spirit Guide), a discard (Lion's Eye Diamond), or another
  // permanent's sacrifice (Phyrexian Tower's second ability).
  if (!/\{T\}/i.test(cost) && !selfSac) return null;
  // Its own counter is fine (Gemstone Mine's mining counters: the table
  // doesn't count them down).
  const ownCounter = new RegExp(`\\bremove an? [a-z]+ counter from (?:this \\w+|${escapeRe(name.split(" // ")[0]!)})\\b`, "i");
  if (/\b(discard|exile|remove|return)\b|\{X\}/i.test(cost.replace(ownCounter, ""))) return null;
  if (/\bsacrifice\b/i.test(cost) && !selfSac) return null;
  let input = 0;
  for (const sym of cost.matchAll(/\{([^}]+)\}/g)) {
    const x = sym[1]!.toUpperCase();
    if (x === "T" || x === "Q") continue;
    input += /^\d+$/.test(x) ? Number(x) : 1;
  }
  // "{T}: Add {C}{C}." — a run of symbols is one ability adding them all;
  // "Add {G} or {U}" or "one mana of any color" is one; "three mana of any
  // one color" is three.
  let amount = 1;
  const run = /\badd ((?:\{[^}]+\})+)/i.exec(effect);
  const word = /\badd (one|two|three|four|five|six|seven|\d+) mana\b/i.exec(effect);
  if (run) amount = (run[1]!.match(/\{/g) ?? []).length;
  else if (word) amount = NUMBER_WORDS[word[1]!.toLowerCase()] ?? Number(word[1]);
  const per = /\bfor each ([a-z]+)(?: card)? (?:you control|on the battlefield)/i.exec(effect)?.[1]?.toLowerCase();
  const pain = Number(/\bpay (\d+) life\b/i.exec(cost)?.[1] ?? /\bdeals (\d+) damage to you\b/i.exec(effect)?.[1] ?? 0);
  return {
    amount: amount - input,
    sacrifice: selfSac,
    ...(per ? { per, input } : {}),
    ...(pain ? { pain } : {}),
    ...(/spend this mana only to cast your commander/i.test(effect) ? { commanderOnly: true } : {}),
    ...(/\btap an untapped creature you control\b/i.test(cost) ? { tapCreature: true } : {}),
    ...(/activate only if you control three or more artifacts/i.test(effect) ? { metalcraft: true } : {}),
    ...(/among legendary creatures and planeswalkers you control/i.test(effect) ? { from: "legends" as const } : /exiled card's colors/i.test(effect) ? { from: "imprint" as const } : {}),
  };
}

/** The mana a permanent adds when tapped for it: which colours, how much
    ("Add {C}{C}" is two, a Signet's "{1}, {T}: Add {U}{B}" is one more than
    it takes), and whether using it sacrifices it (Lotus Petal). Read from
    its own abilities: a card that only talks about mana (Dockside
    Extortionist's Treasures, Wild Growth) makes none. Null when it makes
    none. A fetch land makes none: it cracks itself when played (fetchOf).
    `flipped`: the back face is up (a modal card played as its land). */
export function manaOutput(info: CardInfo | undefined, typeLine: string | null, flipped = false): ManaMade | null {
  const raw = faceText(info, { flipped });
  const text = ownText(raw);
  const types = (typeLine ?? "").split(" // ");
  const type = ((flipped && types[1]) || types[0] || "").toLowerCase();
  const land = /\bland\b/.test(type);
  const produced = (info?.producedMana ?? []).filter((c) => COLORS.includes(c));
  const basics = Object.entries(BASIC_COLOR).filter(([sub]) => type.includes(sub)).map(([, c]) => c);
  // Nothing known of its text: what the data says it makes, or its land type.
  if (!raw.trim()) {
    const colors = produced.length ? produced : basics;
    return colors.length ? { colors, amount: 1, sacrifice: false } : null;
  }
  const abilities = text
    .split("\n")
    .map((line) => manaAbility(line, info?.name ?? ""))
    .filter((a): a is Omit<ManaMade, "colors"> => !!a);
  // The best one it can just be tapped for: the most mana, then one that
  // keeps it, then one that doesn't hurt.
  const rank = (a: Omit<ManaMade, "colors">) => a.amount * 4 + (a.sacrifice ? 0 : 2) + (a.pain ? 0 : 1);
  const plain = abilities.filter((a) => !a.per && a.amount > 0).sort((a, b) => rank(b) - rank(a))[0];
  const best = plain ?? abilities.find((a) => a.per);
  if (best) {
    let colors = produced;
    if (!colors.length) {
      const line = text.split("\n").find((l) => /\badd\b/i.test(l)) ?? "";
      colors = /any (one )?(color|type)/i.test(line) ? ["W", "U", "B", "R", "G"] : [...new Set([...line.matchAll(/\{([WUBRGC])\}/g)].map((x) => x[1]!))];
    }
    if (!colors.length) colors = basics;
    return colors.length ? { ...best, colors } : null;
  }
  if (!land) return null;
  // A land with a basic land type taps for its colour (the ability is
  // reminder text, or not printed at all).
  if (basics.length) return { colors: produced.length ? produced : basics, amount: 1, sacrifice: false };
  // "Choose a basic land type" or "a color" as it enters (Thran Portal):
  // whichever it needs.
  if (/\bchoose a (basic land type|color)\b/i.test(text)) return { colors: ["W", "U", "B", "R", "G"], amount: 1, sacrifice: false };
  return null;
}

/** A card that may begin the game on the battlefield from an opening hand
    (rule 103.6): a Leyline, or Gemstone Caverns for a player who isn't
    first, which comes with a luck counter and costs a card exiled from the
    hand. */
export interface Opener {
  notFirst: boolean;
  luck: boolean;
  exile: boolean;
}
export function openerOf(info: CardInfo | undefined): Opener | null {
  const m = /\bin your opening hand( and you're not the starting player)?, you may begin the game with [^.]+? on the battlefield( with a luck counter on it)?\.( If you do, exile a card from your hand\.)?/i.exec(frontText(info));
  return m ? { notFirst: !!m[1], luck: !!m[2], exile: !!m[3] } : null;
}

/** "enters tapped" without an "unless" escape. A shock land ("you may pay
    2 life") doesn't: the AI pays (shockLife). */
export const entersTapped = (info: CardInfo | undefined, ownTurn?: number) => {
  const text = frontText(info).toLowerCase();
  if (shockLife(info)) return false;
  // "…enters tapped unless it's your first, second, or third turn of the
  // game" (Starting Town): tapped from its controller's fourth turn on.
  // (`ownTurn` is that player's own turn number; unknown counts as late.)
  if (/enters (the battlefield )?tapped unless it's your first, second, or third turn of the game/.test(text)) return (ownTurn ?? 99) > 3;
  return /enters (the battlefield )?tapped/.test(text) && !/enters (the battlefield )?tapped unless/.test(text);
};

/** A player's own turn number: the game counts both players' turns. */
export const ownTurnOf = (turn: number) => Math.ceil(turn / 2);

/** A shock land's price for entering untapped. */
export const shockLife = (info: CardInfo | undefined) => (/you may pay 2 life\. if you don't, it enters (the battlefield )?tapped/i.test(frontText(info)) ? 2 : 0);

/** A fetch land: what it searches for. "Island or Mountain" is ["island",
    "mountain"]; "a basic land card" is basic, ["land"]. */
export interface Fetch {
  types: string[];
  basic: boolean;
  tapped: boolean;
  life: number;
}
export function fetchOf(info: CardInfo | undefined): Fetch | null {
  const text = frontText(info);
  const m = /sacrifice [^:]*:\s*search your library for an? (basic )?([a-z ,]+?) card,? (?:and )?put it onto the battlefield( tapped)?/i.exec(text);
  if (!m) return null;
  const types = m[2]!
    .toLowerCase()
    .split(/,|\bor\b/)
    .map((t) => t.trim())
    .filter(Boolean);
  return { types, basic: !!m[1], tapped: !!m[3], life: /pay 1 life/i.test(text) ? 1 : 0 };
}

/** A hard counterspell: what it can counter, and a way to cast it without
    mana. Soft counters ("unless its controller pays") are left out: the
    app doesn't track the player's mana, so it can't tell if they'd pay. */
export interface Counter {
  hits: (spell: { typeLine: string; manaValue: number; blue: boolean }) => boolean;
  /** "commander": free while the AI controls its commander (Fierce
      Guardianship). "exile-blue": exile another blue card instead (Force of
      Will). */
  free: "commander" | "exile-blue" | null;
  freeLife: number;
  /** X is the countered spell's mana value (Disrupting Shoal). */
  xIsValue: boolean;
  /** What else it does, for the log ("Its controller creates a 2/2 blue Bird…"). */
  rider: string;
}
export function counterOf(info: CardInfo | undefined): Counter | null {
  const text = frontText(info);
  if (/unless its controller pays/i.test(text)) return null;
  const m = /counter target ([a-z ,]*?)spell( with mana value (\d+)| if it's blue)?/i.exec(text);
  if (!m) return null;
  const words = m[1]!
    .toLowerCase()
    .replace(/,|\bor\b/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const not = words.filter((w) => w.startsWith("non")).map((w) => w.slice(3));
  const only = words.filter((w) => !w.startsWith("non"));
  const value = m[3] ? Number(m[3]) : null;
  const needsBlue = /if it's blue/i.test(m[2] ?? "");
  const rest = text.slice(m.index + m[0].length).split("\n")[0]!.replace(/^[.;]\s*/, "");
  return {
    hits: ({ typeLine, manaValue, blue }) => {
      const t = typeLine.toLowerCase();
      if (not.some((w) => t.includes(w))) return false;
      if (only.length && !only.some((w) => t.includes(w))) return false;
      if (value !== null && manaValue !== value) return false;
      if (needsBlue && !blue) return false;
      return true;
    },
    free: /if you control a commander, you may cast this spell without paying its mana cost/i.test(text)
      ? "commander"
      : /exile a blue card from your hand rather than pay this spell's mana cost/i.test(text)
        ? "exile-blue"
        : null,
    freeLife: /pay 1 life and exile a blue card/i.test(text) ? 1 : 0,
    xIsValue: /mana value is x\b/i.test(text),
    rider: /^its controller\b/i.test(rest) ? rest.split(/(?<=\.)\s/)[0]! : "",
  };
}

/** "rather than pay this spell's mana cost", "without paying its mana cost":
    a card that may be cast some other way. The player's casts of these
    aren't tapped for automatically. */
export const hasAltCost = (info: CardInfo | undefined) =>
  /rather than pay (?:this spell's|its) mana cost|without paying (?:its|this spell's) mana cost/i.test(frontText(info));

/** A search of your library: how many cards, which ones, and where each goes. */
export interface Search {
  count: number;
  /** "a creature card", for the prompt. */
  what: string;
  /** Where each find goes, in order; the last repeats. */
  to: { zone: "hand" | "battlefield" | "top"; tapped?: boolean }[];
  test: (typeLine: string | null, info: CardInfo | undefined) => boolean;
}
/** An activated ability that searches (a fetch land, Evolving Wilds,
    Sakura-Tribe Elder), with its costs. */
export interface SearchAbility extends Search {
  tap: boolean;
  sacrifice: boolean;
  life: number;
  /** Its mana cost, if any ("{1}"): the player pays that by hand. */
  mana: string | null;
  /** "An opponent gains control of this artifact" (Wishclaw Talisman). */
  givesAway?: boolean;
}

const WORD_NUMBER: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const COLOR_PIP: Record<string, string> = { white: "W", blue: "U", black: "B", red: "R", green: "G" };

/** One "Search your library for …" sentence. */
export function parseSearch(line: string): Search | null {
  const m = /search your library(?: and\/or graveyard)? for (up to (\w+) |an? |any number of )?(.*?) ?cards?\b( with [^,.]+?)?(?=[,.]| and | then |$)/i.exec(line);
  if (!m) return null;
  const count = /^up to/i.test(m[1] ?? "") ? (WORD_NUMBER[(m[2] ?? "").toLowerCase()] ?? 1) : /any number/i.test(m[1] ?? "") ? 99 : 1;
  const desc = (m[3] ?? "").trim().toLowerCase();
  const alts = desc
    ? desc
        .split(/,\s*(?:or\s+)?|\s+or\s+/)
        .map((a) => a.trim().split(/\s+/).filter(Boolean))
        .filter((a) => a.length)
    : [];
  const rule = (m[4] ?? "").toLowerCase();
  const power = /power (\d+) or less/.exec(rule);
  const valueMax = /mana value (\d+) or less/.exec(rule);
  const valueMin = /mana value (\d+) or greater/.exec(rule);
  const rest = line.slice(m.index + m[0].length);
  const split = /put one onto the battlefield( tapped)? and the other into your hand/i.exec(rest);
  const dest = /\bput (?:it|that card|the card|them|those cards|one of them)\b[^.]*?(into your hand|onto the battlefield( tapped)?|on top)/i.exec(rest);
  const to: Search["to"] = split
    ? [{ zone: "battlefield", tapped: !!split[1] }, { zone: "hand" }]
    : dest
      ? [/hand/i.test(dest[1]!) ? { zone: "hand" } : /top/i.test(dest[1]!) ? { zone: "top" } : { zone: "battlefield", tapped: !!dest[2] }]
      : [{ zone: "hand" }];
  const word = (w: string, t: string, info: CardInfo | undefined) => {
    if (COLOR_PIP[w]) return new RegExp(`\\{[^}]*${COLOR_PIP[w]}[^}]*\\}`).test(info?.manaCost ?? "");
    if (w === "colorless") return !/\{[^}]*[WUBRG][^}]*\}/.test(info?.manaCost ?? "");
    if (w.startsWith("non")) return !new RegExp(`\\b${w.slice(3)}\\b`).test(t);
    return new RegExp(`\\b${w.replace(/s$/, "")}s?\\b`).test(t);
  };
  return {
    count,
    what: `${desc ? `${desc} ` : ""}card${count > 1 ? "s" : ""}`,
    to,
    test: (typeLine, info) => {
      const t = (info?.typeLine ?? typeLine ?? "").split(" // ")[0]!.toLowerCase();
      if (alts.length && !alts.some((words) => words.every((w) => word(w, t, info)))) return false;
      if (power && (info?.power ?? 99) > Number(power[1])) return false;
      if (valueMax && (info?.manaValue ?? 0) > Number(valueMax[1])) return false;
      if (valueMin && (info?.manaValue ?? 0) < Number(valueMin[1])) return false;
      return true;
    },
  };
}

/** What casting this card searches for: a tutor's spell text, or a
    permanent's "when it enters" search. Activated abilities are left to
    searchAbility. */
export function searchOnCast(info: CardInfo | undefined): Search | null {
  const spell = /\b(Instant|Sorcery)\b/.test(frontType(info?.typeLine));
  for (const line of frontText(info).split("\n")) {
    const at = line.toLowerCase().indexOf("search your library");
    if (at < 0) continue;
    const colon = line.indexOf(":");
    if (colon >= 0 && colon < at) continue;
    // A permanent's own "When ~ enters": not "Whenever an Aura you control
    // enters" (Light-Paws), which is about other cards.
    if (!spell && !/^when\b[^.]*\benters\b/i.test(line.trim())) continue;
    const s = parseSearch(line);
    if (s) return s;
  }
  return null;
}

/** A permanent's activated ability that searches, with its costs. */
export function searchAbility(info: CardInfo | undefined): SearchAbility | null {
  for (const line of frontText(info).split("\n")) {
    const at = line.toLowerCase().indexOf("search your library");
    const colon = line.indexOf(":");
    if (at < 0 || colon < 0 || colon > at) continue;
    const s = parseSearch(line.slice(colon + 1));
    if (!s) continue;
    const cost = line.slice(0, colon);
    const life = /pay (\d+) life/i.exec(cost);
    const mana = (cost.match(/\{(?!T\})[^}]+\}/g) ?? []).join("");
    const givesAway = /\ban opponent gains control of this (?:artifact|permanent)\b/i.test(line);
    return { ...s, tap: /\{T\}/.test(cost), sacrifice: /sacrifice/i.test(cost), life: life ? Number(life[1]) : 0, mana: mana || null, ...(givesAway ? { givesAway } : {}) };
  }
  return null;
}

/** Can be cast on the other player's turn: an instant, or a card with flash. */
export function isInstantSpeed(book: CardBook, card: PlayCard): boolean {
  if (card.token || isLand(card)) return false;
  const info = infoOf(book, card);
  return /\bInstant\b/.test(frontType(info?.typeLine ?? card.typeLine)) || !!info?.keywords.some((k) => k.toLowerCase() === "flash");
}

/** An instant that removes a creature: destroy, exile, return to hand, or
    damage. What it may target, and what else it does (for the log). */
export interface Removal {
  kind: "destroy" | "exile" | "bounce" | "damage";
  amount: number;
  attackingOnly: boolean;
  /** "nonblack": not this colour; "nonartifact": not this type. */
  notColor: string | null;
  notType: string | null;
  /** "Target blue permanent", "…if it's blue" (Pyroblast): only this colour. */
  onlyColor: string | null;
  /** "With mana value 4 or greater" (Despark). */
  minValue: number;
  /** "With mana value 3 or less". */
  maxValue: number | null;
  /** "With power 4 or greater" / "with power 2 or less"; toughness the same way. */
  power: { min: number; max: number | null };
  toughness: { min: number; max: number | null };
  /** "With flying": a keyword the target must have. */
  needs: string | null;
  rider: string;
}

const COLOR_WORD = "white|blue|black|red|green";

export function removalOf(info: CardInfo | undefined, speed: "instant" | "sorcery" = "instant"): Removal | null {
  // An instant, to answer on the player's turn; or a sorcery, for the AI's own.
  if (!info || !new RegExp(`\\b${speed === "instant" ? "Instant" : "Sorcery"}\\b`).test(frontType(info.typeLine))) return null;
  const text = frontText(info);
  // "Target creature", and the wider targets a creature fits: a permanent
  // (Beast Within), a nonland permanent (Anguished Unmaking), an artifact or
  // creature (Putrefy), with or without "an opponent controls". A colour
  // before it ("target blue permanent") is a condition.
  const what = `(?<attacking>attacking |tapped )?(?:(?<only>${COLOR_WORD}) )?(?:non(?<not>\\w+) )?`;
  const kill = new RegExp(
    `\\b(?<kind>destroy|exile) target ${what}(?:creature|permanent|artifact or creature|creature or artifact|creature or enchantment|creature or planeswalker|artifact, creature, or enchantment)\\b(?! card)(?: an opponent controls| you don't control)?`,
    "i"
  ).exec(text);
  const burn = new RegExp(`\\bdeals? (?<amount>\\d+) damage to (?:any target|target ${what}creature(?: or planeswalker)?)\\b`, "i").exec(text);
  const bounce = new RegExp(`\\breturn target ${what}(?:creature|nonland permanent|permanent) to its owner's hand\\b`, "i").exec(text);
  const m = kill ?? burn ?? bounce;
  if (!m) return null;
  const g = m.groups ?? {};
  // The rest of its sentence says what else the target must be: "with mana
  // value 4 or greater", "with flying", "if it's blue". A condition this
  // doesn't know means the card isn't used as removal at all: it read
  // Pyroblast as "destroy target permanent" and killed a red creature.
  let rest = text.slice(m.index + m[0].length).split(/[.\n(]/)[0]!;
  const out = {
    onlyColor: g.only ? COLOR_PIP[g.only.toLowerCase()]! : null,
    minValue: 0,
    maxValue: null as number | null,
    power: { min: 0, max: null as number | null },
    toughness: { min: 0, max: null as number | null },
    needs: null as string | null,
  };
  const take = (re: RegExp, on: (x: RegExpExecArray) => void): boolean => {
    const x = re.exec(rest);
    if (!x) return false;
    on(x);
    rest = rest.slice(x[0].length);
    return true;
  };
  for (let i = 0; i < 6; i++) {
    const took =
      take(/^(?: an opponent controls| you don't control)/i, () => {}) ||
      take(new RegExp(`^ if it's (${COLOR_WORD})\\b`, "i"), (x) => (out.onlyColor = COLOR_PIP[x[1]!.toLowerCase()]!)) ||
      take(/^ with mana value (\d+) or (greater|less)/i, (x) => (x[2]!.toLowerCase() === "greater" ? (out.minValue = Number(x[1])) : (out.maxValue = Number(x[1])))) ||
      take(/^ with (power|toughness) (\d+) or (greater|less)/i, (x) => {
        const side = out[x[1]!.toLowerCase() as "power" | "toughness"];
        if (x[3]!.toLowerCase() === "greater") side.min = Number(x[2]);
        else side.max = Number(x[2]);
      }) ||
      take(/^ with (flying|reach|trample|haste|vigilance|deathtouch|lifelink|menace|first strike|double strike)\b/i, (x) => (out.needs = x[1]![0]!.toUpperCase() + x[1]!.slice(1).toLowerCase()));
    if (!took) break;
  }
  // What may follow without changing what it can hit: the end of the
  // sentence, a wider target ("or planeswalker"), another effect ("and you
  // gain 3 life", ", then…").
  if (!/^(?:\s*$|,| and | or )/i.test(rest)) return null;
  const not = g.not?.toLowerCase() ?? null;
  const pip = not ? COLOR_PIP[not] : undefined;
  const after = text.slice(m.index + m[0].length).replace(/^[^.]*\.\s*/, "");
  return {
    kind: kill ? (g.kind!.toLowerCase() as "destroy" | "exile") : burn ? "damage" : "bounce",
    amount: burn ? Number(g.amount) : 0,
    attackingOnly: /attacking/i.test(g.attacking ?? ""),
    notColor: pip ?? null,
    notType: not && !pip ? not : null,
    ...out,
    rider: /^its controller\b/i.test(after) ? after.split(/(?<=\.)\s/)[0]! : "",
  };
}

/** Whether a removal spell may target this permanent at all: its colour,
    type, cost, size and keyword conditions. (Whether it's worth it, or the
    damage is enough, is the caller's question.) */
export function removalCanTarget(book: CardBook, r: Removal, target: PlayCard, attacking: boolean): boolean {
  const info = infoOf(book, target);
  const hasPip = (pip: string) => !target.token && new RegExp(`\\{[^}]*${pip}[^}]*\\}`).test((info?.manaCost ?? "").split(" // ")[0]!);
  if (r.attackingOnly && !attacking) return false;
  if (r.onlyColor && !hasPip(r.onlyColor)) return false;
  if (r.notColor && hasPip(r.notColor)) return false;
  if (r.notType && new RegExp(`\\b${r.notType}\\b`, "i").test(info?.typeLine ?? target.typeLine ?? "")) return false;
  const mv = target.token ? 0 : (info?.manaValue ?? 0);
  if (mv < r.minValue || (r.maxValue !== null && mv > r.maxValue)) return false;
  if (r.power.min || r.power.max !== null || r.toughness.min || r.toughness.max !== null) {
    if (!isCreature(book, target)) return false;
    const s = stats(book, target);
    if (s.power < r.power.min || (r.power.max !== null && s.power > r.power.max)) return false;
    if (s.toughness < r.toughness.min || (r.toughness.max !== null && s.toughness > r.toughness.max)) return false;
  }
  if (r.needs && !has(book, target, r.needs)) return false;
  return true;
}

/** The colour every "destroy / exile / counter target …" of a spell asks
    for, when they all ask for the same one (Pyroblast, Red Elemental
    Blast: blue; Hydroblast: red). Null when any of them has no such
    condition. For checking a plan that names its own targets. */
export function colourGateOf(info: CardInfo | undefined): string | null {
  const clauses = [...frontText(info).matchAll(/\b(?:destroy|exile|counter) target [^.\n]*/gi)].map((m) => m[0]);
  if (!clauses.length) return null;
  const gates = clauses.map((c) => new RegExp(`\\btarget (${COLOR_WORD}) |\\bif it's (${COLOR_WORD})\\b`, "i").exec(c)).map((m) => (m ? (m[1] ?? m[2])!.toLowerCase() : null));
  return gates[0] && gates.every((x) => x === gates[0]) ? COLOR_PIP[gates[0]]! : null;
}

/** Blue, by its mana cost (hybrid and phyrexian count). */
export const isBlue = (info: CardInfo | undefined) => /\{[^}]*U[^}]*\}/.test(info?.manaCost ?? "");

// ── Abilities the engine carries out (K'rrik, Kefka, Vivi…) ─────────────

const CARD_TYPES = ["artifact", "battle", "creature", "enchantment", "instant", "kindred", "land", "planeswalker", "sorcery", "tribal"];

/** A card's types ("Artifact Creature" is two), from its front face. */
export const cardTypes = (typeLine: string | null | undefined): string[] => {
  const words = frontType(typeLine).split(/\s+[—-]\s+/)[0]!.toLowerCase().split(/\s+/);
  return CARD_TYPES.filter((t) => words.includes(t));
};

/** The colours of mana a permanent lets its controller pay with 2 life
    instead ("For each {B} in a cost, you may pay 2 life rather than pay that
    mana": K'rrik). */
export function lifeForMana(book: CardBook, card: PlayCard): string[] {
  if (card.token) return [];
  const text = faceText(infoOf(book, card), card);
  return [...text.matchAll(/for each \{([WUBRG])\} in a cost, you may pay 2 life rather than pay that mana/gi)].map((m) => m[1]!.toUpperCase());
}

/** A spell, as a cast trigger sees it. */
export interface SpellSeen {
  typeLine: string;
  manaCost: string;
}

/** Does "a <words> spell" describe this spell? Words are colours ("black":
    by its mana cost, hybrid and phyrexian included), "multicolored",
    "colorless", card types and their "non-" forms. A word it doesn't know
    (historic, a spell with a target) never matches. */
function spellIs(words: string[], spell: SpellSeen): boolean {
  const t = frontType(spell.typeLine).toLowerCase();
  const colors = new Set([...(spell.manaCost.split(" // ")[0] ?? "").toUpperCase().matchAll(/\{([^}]+)\}/g)].flatMap((m) => m[1]!.match(/[WUBRG]/g) ?? []));
  return words.every((w) => {
    if (COLOR_PIP[w]) return colors.has(COLOR_PIP[w]!);
    if (w === "multicolored") return colors.size >= 2;
    if (w === "colorless") return colors.size === 0;
    if (w.startsWith("non") && CARD_TYPES.includes(w.slice(3))) return !new RegExp(`\\b${w.slice(3)}\\b`).test(t);
    if (CARD_TYPES.includes(w)) return new RegExp(`\\b${w}\\b`).test(t);
    if (w === "legendary") return /\blegendary\b/.test(t);
    return false;
  });
}

/** What a permanent does when its controller casts a spell: "Whenever you
    cast a black spell, put a +1/+1 counter on K'rrik", Vivi's counter and
    damage, prowess, a cantrip, a token. Only the parts the table can do. */
export interface CastTrigger {
  hits: (spell: SpellSeen) => boolean;
  counters: number;
  /** Damage to each opponent ("it deals 1 damage to each opponent"). */
  damage: number;
  /** "…deals X damage to each opponent, where X is the number of colors
      that spell is" (Crystal, Inhuman Princess). */
  damagePerColor?: boolean;
  /** "Each opponent loses 1 life." */
  drain: number;
  gain: number;
  draw: number;
  /** Until end of turn, on itself (prowess). */
  pump: number;
  token: { name: string; power: number; toughness: number; keywords: string[] } | null;
}

export function castTriggerOf(book: CardBook, card: PlayCard): CastTrigger | null {
  if (card.token) return null;
  const info = infoOf(book, card);
  const text = faceText(info, card);
  const self = (info?.name ?? card.name).split(" // ")[card.flipped ? 1 : 0]!.trim();
  const short = self.split(",")[0]!;
  const m = /\bwhenever you cast an? ([a-z ,]*?)\s*spell, ([^\n]*)/i.exec(text);
  if (!m) {
    if (!keywordsOf(book, card).some((k) => k.toLowerCase() === "prowess")) return null;
    return { hits: (s) => spellIs(["noncreature"], s), counters: 0, damage: 0, drain: 0, gain: 0, draw: 0, pump: 1, token: null };
  }
  const alts = m[1]!
    .toLowerCase()
    .split(/,\s*(?:or\s+)?|\s+or\s+/)
    .map((a) => a.trim().split(/\s+/).filter(Boolean));
  const rest = m[2]!.split(/(?<=\.)\s/)[0]!.toLowerCase();
  const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3 };
  const num = (w: string | undefined) => (w ? (NUM[w] ?? (Number(w) || 0)) : 0);
  const names = [self.toLowerCase(), short.toLowerCase(), "it", "this creature", "~"].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const onSelf = `(?:${names.join("|")})`;
  const counters = new RegExp(`put (a|an|one|two|three|\\d+) \\+1/\\+1 counters? on ${onSelf}\\b`).exec(rest);
  const damage = /deals? (\d+) damage to each opponent/.exec(rest);
  const perColor = /deals? x damage to each opponent, where x is the number of colou?rs that spell is/.test(rest);
  const drain = /each opponent loses (\d+) life/.exec(rest);
  const gain = /you gain (\d+) life/.exec(rest);
  const draw = /\bdraw (a|one|two) cards?\b/.exec(rest);
  const pump = new RegExp(`${onSelf} gets \\+(\\d+)/\\+\\d+ until end of turn`).exec(rest);
  const token = /create (?:a|one) (\d+)\/(\d+) ([a-z ]+?) creature token(?: with ([a-z]+))?/.exec(rest);
  const t: CastTrigger = {
    hits: (s) => alts.some((words) => words.length > 0 && spellIs(words, s)) || (alts.length === 1 && alts[0]!.length === 0),
    counters: num(counters?.[1]),
    damage: num(damage?.[1]),
    drain: num(drain?.[1]),
    gain: num(gain?.[1]),
    draw: num(draw?.[1]),
    pump: num(pump?.[1]),
    token: token
      ? {
          name: token[3]!.split(" ").filter((w) => !COLOR_PIP[w] && w !== "and" && w !== "colorless").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ") || "Token",
          power: Number(token[1]),
          toughness: Number(token[2]),
          keywords: token[4] ? [token[4][0]!.toUpperCase() + token[4].slice(1)] : [],
        }
      : null,
  };
  if (perColor) t.damagePerColor = true;
  if (!t.counters && !t.damage && !t.drain && !t.gain && !t.draw && !t.pump && !t.token && !t.damagePerColor) return null;
  return t;
}

/** "Whenever Kefka enters or attacks, each player discards a card. Then you
    draw a card for each card type among cards discarded this way." */
export function discardTriggerOf(book: CardBook, card: PlayCard): { enters: boolean; attacks: boolean } | null {
  if (card.token) return null;
  const m = /whenever [^.\n]*?\b(enters or attacks|enters|attacks), each player discards a card\. then you draw a card for each card type among cards discarded this way/i.exec(
    faceText(infoOf(book, card), card)
  );
  if (!m) return null;
  const when = m[1]!.toLowerCase();
  return { enters: when.includes("enters"), attacks: when.includes("attacks") };
}

/** "{8}: Each opponent sacrifices a permanent of their choice. Transform
    Kefka. Activate only as a sorcery." */
export interface Edict {
  mana: string;
  /** What's sacrificed: "permanent", "creature", "nonland permanent". */
  what: string;
  transform: boolean;
}
export function edictOf(book: CardBook, card: PlayCard): Edict | null {
  if (card.token) return null;
  const m = /^((?:\{[^}]+\})+): each opponent sacrifices an? ([a-z ]+?)(?: of their choice)?\.( transform [^.]+\.)?/im.exec(faceText(infoOf(book, card), card));
  if (!m || /\{T\}/.test(m[1]!)) return null;
  return { mana: m[1]!, what: m[2]!.toLowerCase(), transform: !!m[3] };
}

/** "Whenever an opponent loses life during your turn, you draw that many
    cards" (Kefka, Ruler of Ruin). */
export const drawsOnLifeLoss = (book: CardBook, card: PlayCard) =>
  !card.token && /whenever an opponent loses life during your turn, you draw that many cards/i.test(faceText(infoOf(book, card), card));

/** "During your turn, Kefka has indestructible." */
export const indestructibleOnYourTurn = (book: CardBook, card: PlayCard) =>
  !card.token && /during your turn, [^.\n]*\bhas indestructible\b/i.test(faceText(infoOf(book, card), card));

/** "Ninjutsu {U}{B}" or "Commander ninjutsu {U}{B}" (Yuriko): its cost, and
    whether it also works from the command zone. "Sneak {1}{B}" works at the
    same moment, for an unblocked attacker returned to hand, but it's a cast:
    of a creature, which enters tapped and attacking, or of an instant or
    sorcery (Splinter's Technique). */
export function ninjutsuOf(book: CardBook, card: PlayCard): { cost: string; commander: boolean; sneak?: boolean } | null {
  if (card.token) return null;
  const text = faceText(infoOf(book, card), card);
  const m = /^(commander )?ninjutsu ((?:\{[^}]+\})+)/im.exec(text);
  if (m) return { cost: m[2]!, commander: !!m[1] };
  const s = /^sneak ((?:\{[^}]+\})+)/im.exec(text);
  return s ? { cost: s[1]!, commander: false, sneak: true } : null;
}

// ── Fast mana's small print ────────────────────────────────────────────

const own = (book: CardBook, card: PlayCard) => (card.token ? "" : ownText(faceText(infoOf(book, card), card)));

/** "Skip your draw step." (Necropotence, Necrodominance) */
export const skipsDrawOf = (book: CardBook, card: PlayCard) => /^skip your draw step\.?$/im.test(own(book, card));

/** Cards for life at its controller's end step: Necropotence ("Pay 1 life:
    Exile the top card of your library face down. Put that card into your
    hand at the beginning of your next end step") and Necrodominance ("At
    the beginning of your end step, you may pay any amount of life. If you
    do, draw that many cards"). "exile" isn't a draw; "draw" is. */
export function lifeForCardsOf(book: CardBook, card: PlayCard): "exile" | "draw" | null {
  const text = own(book, card);
  if (/^pay 1 life: exile the top card of your library face down\. put that card into your hand at the beginning of your next end step\.?$/im.test(text)) return "exile";
  if (/^at the beginning of your end step, you may pay any amount of life\. if you do, draw that many cards\.?$/im.test(text)) return "draw";
  return null;
}

/** "Your maximum hand size is five." (Necrodominance) */
export function handSizeOf(book: CardBook, card: PlayCard): number | null {
  const m = /^your maximum hand size is (\w+)\.?$/im.exec(own(book, card));
  if (!m) return null;
  return NUMBER_WORDS[m[1]!.toLowerCase()] ?? (Number(m[1]) || null);
}

/** "Cumulative upkeep {1}": the generic mana each age counter asks for. */
export function cumulativeUpkeepOf(book: CardBook, card: PlayCard): number | null {
  const m = /^cumulative upkeep \{(\d+)\}/im.exec(own(book, card));
  return m ? Number(m[1]) : null;
}

/** "This artifact doesn't untap during your untap step" (Mana Vault, Grim
    Monolith, Basalt Monolith). */
export const staysTapped = (book: CardBook, card: PlayCard) => /\bdoesn't untap during your untap step\b/i.test(own(book, card));

/** "At the beginning of your draw step, if this artifact is tapped, it
    deals 1 damage to you" (Mana Vault): the damage. */
export const tappedPainOf = (book: CardBook, card: PlayCard) =>
  Number(/at the beginning of your draw step, if [^,]+ is tapped, it deals (\d+) damage to you/i.exec(own(book, card))?.[1] ?? 0);

/** "At the beginning of your upkeep, flip a coin. If you lose the flip,
    this artifact deals 3 damage to you" (Mana Crypt): the damage. */
export const coinFlipPainOf = (book: CardBook, card: PlayCard) =>
  Number(/at the beginning of your upkeep, flip a coin\. if you lose the flip, [^.]+? deals (\d+) damage to you/i.exec(own(book, card))?.[1] ?? 0);

/** "If this artifact would enter, you may discard a land card instead. If
    you do, put this artifact onto the battlefield. If you don't, put it
    into its owner's graveyard" (Mox Diamond). */
export const entersForALand = (book: CardBook, card: PlayCard) => /\bwould enter[^.]*, you may discard a land card instead\b/i.test(own(book, card));

/** "Imprint — When this artifact enters, you may exile a nonartifact,
    nonland card from your hand" (Chrome Mox). */
export const imprintsFromHand = (book: CardBook, card: PlayCard) => /\benters[^.]*, you may exile a nonartifact, nonland card from your hand\b/i.test(own(book, card));

/** "When you play another land, sacrifice this land" (City of Traitors). */
export const goesWhenALandIsPlayed = (book: CardBook, card: PlayCard) => /\bwhen you play another land, sacrifice\b/i.test(own(book, card));

/** "Whenever a Dwarf you control becomes tapped, create a Treasure token"
    (Magda, Brazen Outlaw): the creature type. */
export function tapTreasureOf(book: CardBook, card: PlayCard): string | null {
  const m = /\bwhenever an? ([a-z]+) you control becomes tapped, create a treasure token\b/i.exec(own(book, card));
  return m ? m[1]!.toLowerCase() : null;
}

/** A commander's ability that puts a card from the library onto the
    battlefield:
    - Magda: "Sacrifice five Treasures: Search your library for an artifact
      or Dragon card, put that card onto the battlefield, then shuffle."
    - Sisay: "{W}{U}{B}{R}{G}: Search your library for a legendary permanent
      card with mana value less than Sisay's power, put that card onto the
      battlefield, then shuffle." (She gets +1/+1 for each colour among her
      other legendary permanents.) */
export interface PermanentFetch {
  /** Its mana cost, if it has one. */
  cost: string | null;
  /** Treasures sacrificed. */
  treasures: number;
  /** "…with mana value less than its power". */
  underPower: boolean;
  test: (typeLine: string | null, info: CardInfo | undefined) => boolean;
}
export function permanentFetchOf(book: CardBook, card: PlayCard): PermanentFetch | null {
  for (const line of own(book, card).split("\n")) {
    const l = line.trim();
    const magda = /^sacrifice (\w+) treasures: (search your library for [^.]+ card, put that card onto the battlefield, then shuffle)\.?$/i.exec(l);
    if (magda) {
      const search = parseSearch(magda[2]!);
      if (search) return { cost: null, treasures: WORD_NUMBER[magda[1]!.toLowerCase()] ?? (Number(magda[1]) || 5), underPower: false, test: search.test };
    }
    const sisay = /^((?:\{[^}]+\})+): search your library for a legendary permanent card with mana value less than [^,]+'s power, put that card onto the battlefield, then shuffle\.?$/i.exec(l);
    if (sisay) {
      return {
        cost: sisay[1]!,
        treasures: 0,
        underPower: true,
        test: (typeLine, info) => {
          const t = (info?.typeLine ?? typeLine ?? "").split(" // ")[0]!;
          return /\bLegendary\b/.test(t) && !/\b(Instant|Sorcery)\b/.test(t);
        },
      };
    }
  }
  return null;
}

/** "~ gets +1/+1 for each color among other legendary permanents you
    control" (Sisay). */
export const growsWithLegendColoursOf = (book: CardBook, card: PlayCard) => /\bgets \+1\/\+1 for each colou?r among other legendary permanents you control\b/i.test(own(book, card));

/** Kinnan, Bonder Prodigy: "Whenever you tap a nonland permanent for mana,
    add one mana of any type that permanent produced." */
export const nonlandManaBonusOf = (info: CardInfo | undefined) => /\bwhenever you tap a nonland permanent for mana, add one mana of any type that permanent produced\b/i.test(ownText(frontText(info)));

/** "Creatures you control have "{T}: Add one mana of any color."" (Cryptolith
    Rite, Enduring Vitality) or "…Add {G}{G}." (Rok-Tahk): what each creature
    then taps for. */
export function creatureManaGrantOf(info: CardInfo | undefined): { colors: string[]; amount: number } | null {
  const m = /\bcreatures you control have "\{T\}: Add ((?:\{[WUBRGC]\})+|one mana of any color)\."/i.exec(frontText(info));
  if (!m) return null;
  if (/any color/i.test(m[1]!)) return { colors: ["W", "U", "B", "R", "G"], amount: 1 };
  const made = [...m[1]!.matchAll(/\{([WUBRGC])\}/g)].map((x) => x[1]!);
  return { colors: [...new Set(made)], amount: made.length };
}

/** A commander's ability that turns mana into cards, turn after turn:
    - Kinnan: "{5}{G}{U}: Look at the top five cards of your library. You may
      put a non-Human creature card from among them onto the battlefield.
      Put the rest on the bottom of your library in a random order."
    - Thrasios: "{4}: Scry 1, then reveal the top card of your library. If
      it's a land card, put it onto the battlefield tapped. Otherwise, draw
      a card." */
export interface Dig {
  cost: string;
  kind: "creature" | "land-or-draw";
  /** Cards looked at (Kinnan: five). */
  look: number;
}
export function digAbilityOf(book: CardBook, card: PlayCard): Dig | null {
  for (const line of own(book, card).split("\n")) {
    const m = /^((?:\{[^}]+\})+): (.+)$/.exec(line.trim());
    if (!m || /\{(?:T|Q|X)\}/i.test(m[1]!)) continue;
    const look = /^look at the top (five|four|three|\d+) cards of your library\. you may put a non-human creature card from among them onto the battlefield\. put the rest on the bottom of your library in a random order\.?$/i.exec(m[2]!);
    if (look) return { cost: m[1]!, kind: "creature", look: WORD_NUMBER[look[1]!.toLowerCase()] ?? (Number(look[1]) || 5) };
    if (/^scry 1, then reveal the top card of your library\. if it's a land card, put it onto the battlefield tapped\. otherwise, draw a card\.?$/i.test(m[2]!)) return { cost: m[1]!, kind: "land-or-draw", look: 1 };
  }
  return null;
}

/** The One Ring: "{T}: Put a burden counter on The One Ring, then draw a
    card for each burden counter on The One Ring", with a life lost for
    each counter at its controller's upkeep. */
export const burdenDrawOf = (book: CardBook, card: PlayCard) => /\{T\}: put a burden counter on [^,]+, then draw a card for each burden counter on\b/i.test(own(book, card));

/** "When The One Ring enters, if you cast it, you gain protection from
    everything until your next turn." */
export const shieldOnCastOf = (book: CardBook, card: PlayCard) => /\bwhen [^,]+ enters(?: the battlefield)?, if you cast it, you gain protection from everything until your next turn\b/i.test(own(book, card));

/** Transmute {1}{U}{U} (Drift of Phantasms, Dizzy Spell, Muddle the
    Mixture): from the hand, pay it and discard the card to find a card of
    the same mana value. */
export function transmuteOf(info: CardInfo | undefined): { cost: string; manaValue: number } | null {
  const m = /^transmute ((?:\{[^}]+\})+)/im.exec(info?.oracleText ?? "");
  return m && info ? { cost: m[1]!, manaValue: info.manaValue ?? 0 } : null;
}

/** "You may have this enchantment enter as a copy of any enchantment on
    the battlefield" (Copy Enchantment, Clone, Phantasmal Image): the type
    it copies. */
export function cloneTypeOf(book: CardBook, card: PlayCard): string | null {
  if (card.cloneOf) return null;
  const m = /\byou may have (?:this \w+|[^.\n]{1,40}?) enter (?:the battlefield )?as a copy of any (artifact|creature|enchantment|planeswalker|permanent) on the battlefield\b/i.exec(own(book, card));
  return m ? m[1]!.toLowerCase() : null;
}

/** "You have no maximum hand size" (Reliquary Tower, Thought Vessel). */
export const noMaxHandSize = (book: CardBook, card: PlayCard) => /\b(you have|each player has|players have) no maximum hand size\b/i.test(own(book, card));

/** A Ninja: by its type line, or a changeling. */
export const isNinja = (book: CardBook, card: PlayCard) =>
  /\bNinja\b/.test(card.token ? (card.typeLine ?? "") : faceUpType({ typeLine: infoOf(book, card)?.typeLine ?? card.typeLine, flipped: card.flipped })) ||
  has(book, card, "Changeling");

/** What a permanent does when a creature hits a player: "Whenever a Ninja
    you control deals combat damage to a player, reveal the top card of your
    library and put that card into your hand. Each opponent loses life equal
    to that card's mana value" (Yuriko), "…, draw a card" (Ingenious
    Infiltrator), and its own "Whenever ~ deals combat damage to a player,
    draw a card" (Ninja of the Deep Hours). */
export interface HitTrigger {
  /** Any Ninja of its controller's, or only itself. */
  ninjas: boolean;
  reveal: boolean;
  draw: number;
}
export function hitTriggersOf(book: CardBook, card: PlayCard): HitTrigger[] {
  if (card.token) return [];
  const info = infoOf(book, card);
  const text = faceText(info, card);
  const self = (info?.name ?? card.name).split(" // ")[card.flipped ? 1 : 0]!.trim();
  const out: HitTrigger[] = [];
  for (const m of text.matchAll(/whenever ([^,\n]+?) deals combat damage to a player, ([^\n]*)/gi)) {
    const who = m[1]!.toLowerCase();
    const ninjas = /^a ninja you control$/.test(who);
    if (!ninjas && who !== self.toLowerCase() && who !== self.split(",")[0]!.toLowerCase() && who !== "this creature") continue;
    const what = m[2]!.toLowerCase();
    const reveal = /reveal the top card of your library and put that card into your hand\. each opponent loses life equal to that card's mana value/.test(what);
    const draw = /^(?:you may )?draw a card\b/.test(what) ? 1 : 0;
    if (reveal || draw) out.push({ ninjas, reveal, draw });
  }
  return out;
}

/** Underworld Breach: "Each nonland card in your graveyard has escape. The
    escape cost is equal to the card's mana cost plus exile three other
    cards from your graveyard." How many other cards a cast exiles, or 0. */
export function graveyardEscapeOf(info: CardInfo | undefined): number {
  const m = /each nonland card in your graveyard has escape\. the escape cost is equal to the card's mana cost plus exile (two|three|four|five|\d+) other cards from your graveyard/i.exec(frontText(info));
  return m ? (NUMBER_WORDS[m[1]!.toLowerCase()] ?? Number(m[1])) : 0;
}

/** What a hit on an opponent brings, beyond combat-damage triggers:
    - an Aura on the creature: "Whenever enchanted creature deals damage to
      an opponent, you may draw a card" (Curiosity, Ophidian Eye), or the
      same given in quotes (Snake Umbra);
    - Tandem Lookout, for itself and the creature it's paired with;
    - "Whenever a source you control deals noncombat damage to an opponent,
      you draw that many cards" (Niv-Mizzet, Visionary);
    - "…you may exile that many cards from the top of your library. You may
      play those cards this turn" (Thor, Guardian of Midgard; Virtue of
      Courage). */
export const drawsOnDamageAura = (info: CardInfo | undefined) =>
  /\bAura\b/.test((info?.typeLine ?? "").split(" // ")[0]!) &&
  /whenever enchanted creature deals damage to an opponent, (?:you may )?draw a card|has "whenever this creature deals damage to an opponent, (?:you may )?draw a card\."/i.test(frontText(info));
export const soulbondDrawOf = (info: CardInfo | undefined) =>
  /\bsoulbond\b/i.test(frontText(info)) && /each of those creatures has "whenever this creature deals damage to an opponent, (?:you may )?draw a card\."/i.test(frontText(info));
export const noncombatDrawOf = (info: CardInfo | undefined) => /whenever a source you control deals noncombat damage to an opponent, you draw that many cards/i.test(frontText(info));
export const noncombatImpulseOf = (info: CardInfo | undefined) =>
  /whenever a source you control deals noncombat damage to an opponent, you may exile that many cards from the top of your library\. you may play those cards this turn/i.test(frontText(info));

// ── Wheels ────────────────────────────────────────────────────────────

/** A wheel: every player's hand goes (discarded, or shuffled into the
    library, with the graveyard too for a Timetwister), then each draws:
    a number, as many as the most anyone lost (Windfall), as many as they
    lost themselves (Winds of Change), or one less (Dark Deal). */
export interface Wheel {
  kind: "discard" | "shuffle" | "twister";
  draw: number | "greatest" | "same" | "less1";
}

const WHEELS: [RegExp, (m: RegExpExecArray) => Wheel][] = [
  [/^each player discards their hand, then draws (seven|\d+) cards$/i, (m) => ({ kind: "discard", draw: m[1]!.toLowerCase() === "seven" ? 7 : Number(m[1]) })],
  [/^each player discards their hand, then draws cards equal to the greatest number of cards a player discarded this way$/i, () => ({ kind: "discard", draw: "greatest" })],
  [/^each player discards all the cards in their hand, then draws that many cards minus one$/i, () => ({ kind: "discard", draw: "less1" })],
  [/^each player shuffles their hand and graveyard into their library, then draws seven cards$/i, () => ({ kind: "twister", draw: 7 })],
  [/^each player shuffles the cards from their hand into their library, then draws that many cards$/i, () => ({ kind: "shuffle", draw: "same" })],
];

/** The wheel a sentence is, if it is one, word for word. */
export function wheelIn(sentence: string): Wheel | null {
  const s = sentence.trim().replace(/\.$/, "");
  for (const [re, make] of WHEELS) {
    const m = re.exec(s);
    if (m) return make(m);
  }
  return null;
}

/** Keyword lines a wheel spell may carry that change nothing when it's
    cast from hand (Echo of Eons's flashback, Reforge the Soul's miracle,
    Whispering Madness's cipher). */
const WHEEL_KEYWORDS = /^(flashback|miracle|cipher)\b/i;

/** An instant or sorcery that is a wheel and nothing else (Wheel of
    Fortune, Windfall, Timetwister, Echo of Eons, Winds of Change). A card
    that also does something the table can't (Day's Undoing ends the turn,
    Time Spiral untaps lands, Molten Psyche's metalcraft) isn't one. */
export function wheelSpellOf(book: CardBook, card: PlayCard): Wheel | null {
  if (card.token) return null;
  if (!/\b(Instant|Sorcery)\b/.test(faceUpType({ typeLine: infoOf(book, card)?.typeLine ?? card.typeLine, flipped: card.flipped }))) return null;
  const lines = ownText(faceText(infoOf(book, card), card))
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const wheels = lines.map(wheelIn);
  if (wheels.filter(Boolean).length !== 1) return null;
  if (!lines.every((l, i) => wheels[i] || WHEEL_KEYWORDS.test(l))) return null;
  return wheels.find(Boolean)!;
}

/** A permanent's activated wheel (Magus of the Wheel: "{1}{R}, {T},
    Sacrifice this creature: …"; Jace's Archivist: "{U}, {T}: …"). */
export interface WheelAbility extends Wheel {
  mana: string;
  tap: boolean;
  sacrifice: boolean;
}
export function wheelAbilityOf(book: CardBook, card: PlayCard): WheelAbility | null {
  if (card.token) return null;
  for (const line of ownText(faceText(infoOf(book, card), card)).split("\n")) {
    const m = /^([^:]+): (.+)$/.exec(line.trim());
    if (!m) continue;
    const w = wheelIn(m[2]!);
    if (!w) continue;
    const cost = m[1]!;
    // Only a cost the table can pay: mana, tapping it, sacrificing it.
    const parts = cost.split(",").map((p) => p.trim());
    const sacrifice = parts.some((p) => /^sacrifice (this \w+|~)$/i.test(p) || p.toLowerCase() === `sacrifice ${card.name.split(" // ")[0]!.toLowerCase()}`);
    if (!parts.every((p) => /^(\{[^}]+\})+$/.test(p) || /^sacrifice /i.test(p))) return null;
    if (parts.some((p) => /^sacrifice /i.test(p)) && !sacrifice) return null;
    const mana = parts.filter((p) => /^(\{[^}]+\})+$/.test(p) && p !== "{T}").join("");
    return { ...w, mana, tap: parts.includes("{T}"), sacrifice };
  }
  return null;
}

/** "Whenever this creature deals combat damage to a player, each player
    discards their hand, then draws seven cards" (Dragon Mage). */
export function wheelOnHitOf(book: CardBook, card: PlayCard): Wheel | null {
  if (card.token) return null;
  const name = escapeRe(card.name.split(" // ")[0]!);
  const re = new RegExp(`^whenever (?:this creature|${name}) deals combat damage to a player, (.+)$`, "i");
  for (const line of ownText(faceText(infoOf(book, card), card)).split("\n")) {
    const m = re.exec(line.trim());
    const w = m ? wheelIn(m[1]!) : null;
    if (w) return w;
  }
  return null;
}

// ── What stops a wheel: draws capped or taken ─────────────────────────

/** "Each opponent can't draw more than one card each turn" (Narset,
    Parter of Veils): "opponents". "Each player can't…" (Spirit of the
    Labyrinth): "everyone". */
export function drawCapOf(book: CardBook, card: PlayCard): "opponents" | "everyone" | null {
  if (card.token) return null;
  const m = /\beach (opponent|player) can't draw more than one card each turn\b/i.exec(ownText(faceText(infoOf(book, card), card)));
  return m ? (m[1]!.toLowerCase() === "player" ? "everyone" : "opponents") : null;
}

/** "If an opponent would draw a card except the first one they draw in
    each of their draw steps, instead …": that player skips the draw and
    this card's controller draws (Notion Thief), or makes a Treasure
    (Hullbreacher, Opposition Agent's cousin). */
export function drawThiefOf(book: CardBook, card: PlayCard): "draw" | "treasure" | null {
  if (card.token) return null;
  const m = /\bif an opponent would draw a card except the first one they draw in each of their draw steps, instead (that player skips that draw and you draw a card|you create a treasure token)\b/i.exec(
    ownText(faceText(infoOf(book, card), card))
  );
  return m ? (/treasure/i.test(m[1]!) ? "treasure" : "draw") : null;
}

