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

/**
 * The most copies of a card a deck of this format may hold. Commander is
 * singleton: one of each, except basic lands (any number) and the cards
 * whose text allows more (copiesByText). Other formats aren't capped here
 * (they allow playsets), but a card that names its own limit keeps it.
 * Infinity is "no limit".
 */
export function copyLimit(format: string, typeLine: string | null | undefined, oracleText?: string | null): number {
  if (isBasicLand(typeLine)) return Infinity;
  const own = copiesByText(oracleText);
  if (own !== null) return own;
  return format.toLowerCase() === "commander" ? 1 : Infinity;
}

// Whether this card must be capped at a single copy: in commander, any card
// but a basic land and the ones whose text allows more (pass its text: with
// only the type line, Nazgûl and Relentless Rats were capped at one).
export function singletonCapped(format: string, typeLine: string | null | undefined, oracleText?: string | null): boolean {
  return copyLimit(format, typeLine, oracleText) === 1;
}

/** Why a card can't have this many copies, in words; null when it can. */
export function copyLimitError(format: string, card: { name: string; typeLine: string | null | undefined; oracleText?: string | null }, quantity: number): string | null {
  const limit = copyLimit(format, card.typeLine, card.oracleText);
  if (quantity <= limit) return null;
  return limit === 1 ? "Commander decks allow only one copy of a non-basic card." : `A deck can have up to ${limit} cards named ${card.name}.`;
}

/**
 * Whether a card may lead a Commander deck on its own: a legendary creature
 * (the front face, for a double-faced card), or any card whose text says it
 * "can be your commander" (some planeswalkers, vehicles, spacecraft…).
 */
export function canBeCommander(typeLine: string | null | undefined, oracleText?: string | null): boolean {
  if (oracleText && /can be your commander/i.test(oracleText)) return true;
  const front = (typeLine ?? "").split(" // ")[0];
  return /\blegendary\b/i.test(front) && /\bcreature\b/i.test(front);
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
