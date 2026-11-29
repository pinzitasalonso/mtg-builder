import prisma from "@/lib/prisma";
import { asOwned, ownedPrintingsFor } from "@/lib/owned-printings";
import { resolveNamed } from "@/lib/scryfall";

// Pure format rules live in lib/format (client-safe); re-exported here so the
// API routes keep a single import for all commander logic.
import { commanderNames, isCommanderName } from "@/lib/format";

export { commanderNames, copyLimit, copyLimitError, isBasicLand, isCommanderName, singletonCapped } from "@/lib/format";

type DeckLike = { id: number; format: string; commander: string | null; userId?: number | null };

// True when a card is the deck's commander, or one of its two (commander
// format only). A pair is stored as "A + B".
export function isCommanderCard(deck: DeckLike | null | undefined, cardName: string): boolean {
  if (!deck || deck.format.toLowerCase() !== "commander") return false;
  return isCommanderName(deck.commander, cardName);
}

// Ensure a commander-format deck has its commander on the deck board (both of
// them, for a pair). Idempotent and best-effort: a name that doesn't resolve
// on Scryfall is simply skipped, and the Scryfall lookup only runs when the
// card isn't in the deck at all.
export async function ensureCommanderCard(deck: DeckLike): Promise<void> {
  if (deck.format.toLowerCase() !== "commander") return;
  const names = commanderNames(deck.commander);
  if (!names.length) return;
  const rows = await prisma.poolCard.findMany({ where: { deckId: deck.id }, select: { id: true, name: true, board: true } });
  for (const want of names) {
    const mine = rows.filter((r) => isCommanderName(want, r.name));
    if (mine.some((r) => r.board === "deck")) continue;
    // Sitting in the pool (under any printing): it moves up, not a second copy.
    if (mine.length) {
      await prisma.poolCard.update({ where: { id: mine[0]!.id }, data: { board: "deck" } });
      continue;
    }
    const found = await resolveNamed(want);
    if (!found) continue;
    // The owner's own printing of their commander, when they have one.
    const own = deck.userId
      ? asOwned({ name: found.name, scryfallId: found.id, imageUri: found.imageUri }, await ownedPrintingsFor(deck.userId, [found.name]))
      : null;
    const card = own ? { ...found, id: own.scryfallId, imageUri: own.imageUri } : found;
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
}
