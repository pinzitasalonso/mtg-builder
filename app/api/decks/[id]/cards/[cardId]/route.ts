import { NextResponse } from "next/server";
import { ownedPrintingsFor } from "@/lib/owned-printings";
import prisma from "@/lib/prisma";
import { CARD_TEXT_MAX, isCardImage, jsonBody, parseId } from "@/lib/api";
import { accessibleDeckByPublicId, currentUser } from "@/lib/auth";
import { copyLimitError, isCommanderCard } from "@/lib/commander";

const MAX_QTY = 999;

// Update a card in the pool: move it between boards ("pool" ↔ "deck"), set the
// exact copy count, and/or swap its printing (scryfallId + imageUri). Every
// field is optional, but at least one is required.
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string; cardId: string }> }
) {
  const user = await currentUser();
  const { id, cardId } = await params;
  const cid = parseId(cardId);
  if (!cid) return NextResponse.json({ error: "invalid id" }, { status: 400 });
  const deck = await accessibleDeckByPublicId(id, user?.id ?? null);
  if (!deck) return NextResponse.json({ error: "deck not found" }, { status: 404 });
  const deckId = deck.id;
  const body = await jsonBody(req);

  const data: { board?: string; quantity?: number; scryfallId?: string; imageUri?: string; printingPinned?: boolean } = {};
  if (body.board !== undefined) {
    if (body.board !== "pool" && body.board !== "deck") {
      return NextResponse.json({ error: "board must be 'pool' or 'deck'" }, { status: 400 });
    }
    data.board = body.board;
  }
  if (body.quantity !== undefined) {
    // Set the exact count (not an increment). Clamp to 1..MAX_QTY — removing the
    // last copy is the DELETE endpoint's job, not a quantity of 0.
    if (!Number.isFinite(body.quantity) || body.quantity < 1) {
      return NextResponse.json({ error: "quantity must be a positive number" }, { status: 400 });
    }
    data.quantity = Math.min(MAX_QTY, Math.floor(body.quantity));
  }
  if (body.scryfallId !== undefined) {
    // Swap the printing in place (used when the player picks a specific
    // version). The card's identity — name, types, oracle text — is unchanged,
    // so only the Scryfall id and its image move; the DELETE-then-add path
    // can't do this for a commander, which the server refuses to delete.
    if (typeof body.scryfallId !== "string" || !body.scryfallId.trim() || body.scryfallId.length > CARD_TEXT_MAX.id) {
      return NextResponse.json({ error: "scryfallId must be a non-empty string" }, { status: 400 });
    }
    data.scryfallId = body.scryfallId;
    if (body.imageUri !== undefined) {
      // A card image (Scryfall's): it's shown to everyone who sees the deck.
      if (!isCardImage(body.imageUri)) {
        return NextResponse.json({ error: "imageUri must be a card image" }, { status: 400 });
      }
      data.imageUri = body.imageUri;
    }
  }
  if (data.board === undefined && data.quantity === undefined && data.scryfallId === undefined) {
    return NextResponse.json({ error: "board, quantity, or scryfallId required" }, { status: 400 });
  }

  // Commander-format rules: the commander stays on the deck board, and a
  // non-basic can't be set to more than one copy, or to more than its own
  // text allows (nine Nazgûl, any number of Relentless Rats).
  if (data.board === "pool" || (data.quantity !== undefined && data.quantity > 1)) {
    const card = await prisma.poolCard.findFirst({ where: { id: cid, deckId }, select: { name: true, typeLine: true, oracleText: true, legalities: true, quantity: true } });
    if (card) {
      if (data.board === "pool" && isCommanderCard(deck, card.name)) {
        return NextResponse.json({ error: "The commander can't leave the deck." }, { status: 409 });
      }
      // Only a count that goes up is checked: a deck that holds more than the
      // limit (from before there was one) can still come down a copy at a time.
      if (data.quantity !== undefined && data.quantity > card.quantity) {
        // Its other printings in this deck count towards the limit too.
        const elsewhere = (await prisma.poolCard.aggregate({ where: { deckId, name: card.name, id: { not: cid } }, _sum: { quantity: true } }))._sum.quantity ?? 0;
        const tooMany = copyLimitError(deck.format, card, data.quantity + elsewhere);
        if (tooMany) return NextResponse.json({ error: tooMany }, { status: 409 });
      }
    }
  }

  // A printing picked by hand sticks: the automatic switch to the owner's
  // collection leaves it alone. Picking the printing they own is the same as
  // not overriding, so the card follows the collection again.
  if (data.scryfallId !== undefined) {
    const row = await prisma.poolCard.findFirst({ where: { id: cid, deckId }, select: { name: true } });
    const own = row && user && deck.userId === user.id ? (await ownedPrintingsFor(user.id, [row.name])).get(row.name.trim().replace(/\s+/g, " ").toLowerCase()) : undefined;
    data.printingPinned = own ? own.scryfallId !== data.scryfallId : true;
  }

  try {
    const { count } = await prisma.poolCard.updateMany({ where: { id: cid, deckId }, data });
    if (count === 0) return NextResponse.json({ error: "card not found in deck" }, { status: 404 });
  } catch (e) {
    // @@unique([deckId, scryfallId]) — the target printing is already in the deck.
    if ((e as { code?: string })?.code === "P2002") {
      return NextResponse.json({ error: "That printing is already in the deck." }, { status: 409 });
    }
    throw e;
  }
  const card = await prisma.poolCard.findUnique({ where: { id: cid } });
  return NextResponse.json(card);
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string; cardId: string }> }
) {
  const user = await currentUser();
  const { id, cardId } = await params;
  const cid = parseId(cardId);
  if (!cid) return NextResponse.json({ error: "invalid id" }, { status: 400 });
  const deck = await accessibleDeckByPublicId(id, user?.id ?? null);
  if (!deck) return NextResponse.json({ error: "deck not found" }, { status: 404 });
  const deckId = deck.id;
  // The commander can't be removed from a commander deck — but a *duplicate*
  // printing of it can. Only the last copy carrying the commander's name is
  // protected, so a deck can never lose its commander while redundant printings
  // (e.g. left behind by an older printing-swap bug) can still be cleaned up.
  const target = await prisma.poolCard.findFirst({ where: { id: cid, deckId }, select: { name: true } });
  if (target && isCommanderCard(deck, target.name)) {
    const siblings = await prisma.poolCard.count({
      where: { deckId, name: target.name, id: { not: cid } },
    });
    if (siblings === 0) {
      return NextResponse.json({ error: "The commander can't be removed." }, { status: 409 });
    }
  }
  // Scoped to the deck so a card id from another deck can't be deleted through
  // this URL; deleteMany also makes a missing row a 404 instead of a 500.
  const { count } = await prisma.poolCard.deleteMany({ where: { id: cid, deckId } });
  if (count === 0) return NextResponse.json({ error: "card not found in deck" }, { status: 404 });
  return new NextResponse(null, { status: 204 });
}
