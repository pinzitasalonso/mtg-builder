// Pure format rules, safe to import from client components. lib/commander.ts
// re-exports these for the API routes (it pulls in Prisma, so client code
// imports from here instead).

// Basic lands are the only cards that may stack in a singleton deck.
export function isBasicLand(typeLine: string | null | undefined): boolean {
  return !!typeLine && /\bbasic\b/i.test(typeLine) && /\bland\b/i.test(typeLine);
}

const COUNT_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, twenty: 20,
};

/**
 * How many copies a card's own text lets a deck hold, whatever the format
 * says: "A deck can have any number of cards named Relentless Rats" is no
 * limit (Infinity), and "A deck can have up to nine cards named Nazgûl" is
 * nine (Seven Dwarves: seven). Null when the card says nothing about it.
 */
export function copiesByText(oracleText: string | null | undefined): number | null {
  const m = /\ba deck can have (any number of|up to ([a-z]+|\d+)) cards named\b/i.exec(oracleText ?? "");
  if (!m) return null;
  if (!m[2]) return Infinity;
  const n = COUNT_WORDS[m[2].toLowerCase()] ?? Number(m[2]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// One of each: Commander and the formats built like it.
const SINGLETON_FORMATS = new Set(["commander", "brawl", "standardbrawl", "historicbrawl", "oathbreaker", "duel", "predh", "paupercommander", "gladiator"]);
// Sixty cards and up to four of each.
const PLAYSET_FORMATS = new Set(["standard", "pioneer", "modern", "legacy", "vintage", "pauper", "historic", "explorer", "timeless", "alchemy", "premodern", "oldschool", "penny", "future"]);

type Legalities = Record<string, string> | string | null | undefined;
/** Scryfall's word for a card in a format ("legal", "restricted"…), from
    the map or from its stored JSON. */
function legalityIn(legalities: Legalities, format: string): string | null {
  if (!legalities) return null;
  if (typeof legalities !== "string") return legalities[format] ?? null;
  try {
    const map: unknown = JSON.parse(legalities);
    const v = map && typeof map === "object" ? (map as Record<string, unknown>)[format] : null;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

/**
 * The most copies of a card a deck of this format may hold. Infinity is "no
 * limit".
 * - Any number of a basic land, in every format.
 * - What the card's own text says (copiesByText), in every format.
 * - Commander and the other singleton formats: one of each.
 * - Standard, Modern and the other sixty-card formats: four, or one for a
 *   card restricted there (Vintage), when its legalities are given.
 * - Anything else (a draft deck, a format this doesn't know): no limit.
 */
export function copyLimit(format: string, typeLine: string | null | undefined, oracleText?: string | null, legalities?: Legalities): number {
  if (isBasicLand(typeLine)) return Infinity;
  const own = copiesByText(oracleText);
  if (own !== null) return own;
  const f = format.toLowerCase();
  if (SINGLETON_FORMATS.has(f)) return 1;
  if (PLAYSET_FORMATS.has(f)) return legalityIn(legalities, f) === "restricted" ? 1 : 4;
  return Infinity;
}

// Whether this card must be capped at a single copy: in commander, any card
// but a basic land and the ones whose text allows more (pass its text: with
// only the type line, Nazgûl and Relentless Rats were capped at one).
export function singletonCapped(format: string, typeLine: string | null | undefined, oracleText?: string | null, legalities?: Legalities): boolean {
  return copyLimit(format, typeLine, oracleText, legalities) === 1;
}

/** Why a card can't have this many copies, in words; null when it can.
    `quantity` is every copy the deck would hold, over all its printings. */
export function copyLimitError(
  format: string,
  card: { name: string; typeLine: string | null | undefined; oracleText?: string | null; legalities?: Legalities },
  quantity: number
): string | null {
  const limit = copyLimit(format, card.typeLine, card.oracleText, card.legalities);
  if (quantity <= limit) return null;
  if (copiesByText(card.oracleText) !== null) return `A deck can have up to ${limit} cards named ${card.name}.`;
  const f = format.toLowerCase();
  if (limit === 1 && SINGLETON_FORMATS.has(f)) return f === "commander" ? "Commander decks allow only one copy of a non-basic card." : `A ${f} deck allows only one copy of a non-basic card.`;
  if (limit === 1) return `${card.name} is restricted in ${f}: one copy.`;
  return `A ${f} deck can have up to ${limit} copies of a card.`;
}

/** How many cards a deck of this format is built to: 100 for Commander, 40
    for a draft (or sealed) deck, 60 for the rest. */
export function deckSizeOf(format: string | null | undefined): number {
  const f = (format ?? "").toLowerCase();
  if (f === "commander") return 100;
  return f === "draft" || f === "limited" || f === "sealed" ? 40 : 60;
}

/**
 * Whether a card may lead a Commander deck on its own (the front face, for a
 * double-faced card):
 * - a legendary creature;
 * - a legendary Vehicle, or a legendary Spacecraft with power and toughness
 *   (the rule since Edge of Eternities, 2025; a Spacecraft has them when its
 *   Station says "It's an artifact creature at N+");
 * - a card whose text says it "can be your commander" (some planeswalkers);
 * - a planeswalker that is a creature everywhere but the battlefield (Grist).
 */
export function canBeCommander(typeLine: string | null | undefined, oracleText?: string | null): boolean {
  const text = oracleText ?? "";
  if (/can be your commander/i.test(text)) return true;
  const front = (typeLine ?? "").split(" // ")[0];
  if (!/\blegendary\b/i.test(front)) return false;
  if (/\bcreature\b/i.test(front) || /\bvehicle\b/i.test(front)) return true;
  if (/\bspacecraft\b/i.test(front) && /it's an artifact creature at \d+\+/i.test(text)) return true;
  return /isn't on the battlefield, it's an? [^.]*\bcreature in addition to its other types/i.test(text);
}

/** The names in a deck's commander field: one, or two for a pair, which is
    stored as "A + B". */
export function commanderNames(commander: string | null | undefined): string[] {
  return (commander ?? "")
    .split(/\s+\+\s+/)
    .map((n) => n.trim())
    .filter(Boolean);
}

/** Whether a card is the deck's commander, or one of its two. A double-faced
    card matches by its front face too. (Compared with the whole field, each
    half of "Tymna the Weaver + Kraum, Ludevic's Opus" was just another card:
    it could be removed, and wasn't put in the deck.) */
export function isCommanderName(commander: string | null | undefined, cardName: string): boolean {
  const name = cardName.trim().toLowerCase();
  if (!name) return false;
  const front = (n: string) => n.split(" // ")[0]!.trim();
  return commanderNames(commander).some((n) => {
    const want = n.toLowerCase();
    return want === name || want === front(name) || front(want) === name;
  });
}

type Pairing =
  | { kind: "partner" }
  | { kind: "with"; name: string }
  | { kind: "group"; group: string }
  | { kind: "friends" }
  | { kind: "chooser" }
  | { kind: "background" }
  | { kind: "companion" }
  | { kind: "doctor" };

/** The ways a card can share the command zone, read from its text and type:
    Partner, "Partner with [name]", "Partner—[group]" (Father & son,
    Survivors), Friends forever, Choose a Background and a Background,
    Doctor's companion and the Doctor. */
export function pairings(card: { typeLine: string | null | undefined; oracleText?: string | null }): Pairing[] {
  const out: Pairing[] = [];
  const front = (card.typeLine ?? "").split(" // ")[0]!;
  if (isBackground(front)) out.push({ kind: "background" });
  if (/\bTime Lord Doctor\b/i.test(front)) out.push({ kind: "doctor" });
  for (const raw of (card.oracleText ?? "").split("\n")) {
    // The keyword, without its reminder text.
    const line = raw.replace(/\s*\(.*$/, "").trim();
    let m: RegExpExecArray | null;
    if ((m = /^partner with (.+)$/i.exec(line))) out.push({ kind: "with", name: m[1]!.trim().toLowerCase() });
    else if ((m = /^partner\s*[—–-]\s*(.+)$/i.exec(line))) out.push({ kind: "group", group: m[1]!.trim().toLowerCase() });
    else {
      // Alone on its line, or in a list of keywords ("Flying, partner").
      const words = line.toLowerCase().split(/\s*,\s*/);
      if (words.includes("partner")) out.push({ kind: "partner" });
      if (words.includes("friends forever")) out.push({ kind: "friends" });
      if (words.includes("choose a background")) out.push({ kind: "chooser" });
      if (words.includes("doctor's companion")) out.push({ kind: "companion" });
    }
  }
  return out;
}

type Head = { name: string; typeLine: string | null | undefined; oracleText?: string | null };
/** Whether two cards may be commanders together. */
export function canPair(a: Head, b: Head): boolean {
  const pa = pairings(a);
  const pb = pairings(b);
  const has = (p: Pairing[], kind: Pairing["kind"]) => p.some((x) => x.kind === kind);
  const both = (kind: Pairing["kind"]) => has(pa, kind) && has(pb, kind);
  const each = (x: Pairing["kind"], y: Pairing["kind"]) => (has(pa, x) && has(pb, y)) || (has(pa, y) && has(pb, x));
  const same = (n: string, card: Head) => n === card.name.trim().toLowerCase() || n === card.name.split(" // ")[0]!.trim().toLowerCase();
  if (both("partner") || both("friends")) return true;
  if (each("chooser", "background") || each("companion", "doctor")) return true;
  // "Partner with": each names the other.
  if (pa.some((x) => x.kind === "with" && same(x.name, b)) && pb.some((x) => x.kind === "with" && same(x.name, a))) return true;
  // "Partner—Father & son": the same words on both.
  return pa.some((x) => x.kind === "group" && pb.some((y) => y.kind === "group" && y.group === x.group));
}

/** Why two cards can't be commanders together, in whole sentences; null
    when they can. */
export function pairProblem(a: Head, b: Head): string | null {
  if (canPair(a, b)) return null;
  return `${a.name} and ${b.name} can’t be commanders together. Two commanders need abilities that pair them: Partner on both, a Background for one that chooses it, or the Doctor and a companion.`;
}

/** A legendary Background: a commander only beside one that says "Choose a Background". */
export function isBackground(typeLine: string | null | undefined): boolean {
  return /\blegendary\b/i.test(typeLine ?? "") && /\bbackground\b/i.test(typeLine ?? "");
}

/** Whether a card's colour identity fits inside the commander's (WUBRG letters). */
export function fitsIdentity(cardIdentity: string | null | undefined, commanderIdentity: string): boolean {
  if (!cardIdentity) return true; // colourless, or unknown: not ours to reject
  return [...cardIdentity.toUpperCase()].every((c) => commanderIdentity.toUpperCase().includes(c));
}
