import prisma from "@/lib/prisma";
import { asOwned, ownedPrintingsFor } from "@/lib/owned-printings";
import { resolveNamed } from "@/lib/scryfall";

// Pure format rules live in lib/format (client-safe); re-exported here so the
// API routes keep a single import for all commander logic.
export { copyLimit, copyLimitError, isBasicLand, singletonCapped } from "@/lib/format";

type DeckLike = { id: number; format: string; commander: string | null; userId?: number | null };

// True when a card is the deck's commander (commander format only).
export function isCommanderCard(deck: DeckLike | null | undefined, cardName: string): boolean {
  if (!deck || deck.format.toLowerCase() !== "commander") return false;
  const c = deck.commander?.trim().toLowerCase();
  return Boolean(c) && cardName.trim().toLowerCase() === c;
}


// Ensure a commander-format deck has its commander on the deck board. Idempotent
// and best-effort: a name that doesn't resolve on Scryfall is simply skipped, and
// the Scryfall lookup only runs when the card isn't already present.
export async function ensureCommanderCard(deck: DeckLike): Promise<void> {
  if (deck.format.toLowerCase() !== "commander" || !deck.commander?.trim()) return;
  const want = deck.commander.trim().toLowerCase();
  const onDeck = await prisma.poolCard.findMany({
    where: { deckId: deck.id, board: "deck" },
    select: { name: true },
  });
  if (onDeck.some((c) => c.name.toLowerCase() === want)) return;

  const found = await resolveNamed(deck.commander.trim());
  if (!found) return;
  // The owner's own printing of their commander, when they have one.
  const own = deck.userId
    ? asOwned({ name: found.name, scryfallId: found.id, imageUri: found.imageUri }, await ownedPrintingsFor(deck.userId, [found.name]))
    : null;
  const card = own ? { ...found, id: own.scryfallId, imageUri: own.imageUri } : found;
  // Upsert so a commander already sitting in the pool is promoted to the deck
  // rather than duplicated.
  await prisma.poolCard.upsert({
    where: { deckId_scryfallId: { deckId: deck.id, scryfallId: card.id } },
    update: { board: "deck" },
    create: {
      deckId: deck.id,
      scryfallId: card.id,
      name: card.name,
      imageUri: card.imageUri,
      manaCost: card.manaCost,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      colorIdentity: card.colorIdentity,
      legalities: card.legalities ? JSON.stringify(card.legalities).slice(0, 4000) : null,
      board: "deck",
      quantity: 1,
    },
  });
}
