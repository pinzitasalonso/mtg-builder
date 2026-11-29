import { NextResponse } from "next/server";
import { cleanCardInput, jsonBody } from "@/lib/api";
import { applyOwnedPrintings, asOwned, ownedPrintingsFor } from "@/lib/owned-printings";
import { jsonWithEtag } from "@/lib/http-cache";
import prisma from "@/lib/prisma";
import { accessibleDeckByPublicId, currentUser, viewableDeckByPublicId } from "@/lib/auth";
import { copyLimit, ensureCommanderCard } from "@/lib/commander";

const MAX_QTY = 999;

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await currentUser();
  const deck = await viewableDeckByPublicId((await params).id, user?.id ?? null);
  if (!deck) return NextResponse.json({ error: "deck not found" }, { status: 404 });
  // Commander decks always carry their commander on the deck board.
  await ensureCommanderCard(deck);
  // The owner sees the printings they own, unless they picked one themselves.
  if (user && deck.userId === user.id) await applyOwnedPrintings(deck.id, user.id).catch(() => 0);
  const cards = await prisma.poolCard.findMany({
    where: { deckId: deck.id },
    orderBy: { addedAt: "asc" },
  });
  return jsonWithEtag(req, cards);
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await currentUser();
  const deck = await accessibleDeckByPublicId((await params).id, user?.id ?? null);
  if (!deck) return NextResponse.json({ error: "deck not found" }, { status: 404 });
  const deckId = deck.id;
  const body = await jsonBody(req);
  // Its id, name and a card image (Scryfall's), each no longer than a card's.
  const clean = cleanCardInput(body);
  if (!clean) return NextResponse.json({ error: "scryfallId, name, imageUri required" }, { status: 400 });
  const { name, manaCost, typeLine, oracleText } = clean;
  let { scryfallId, imageUri } = clean;
  // A card the player owns goes in as the printing they own.
  if (user) {
    const owned = asOwned({ name, scryfallId, imageUri }, await ownedPrintingsFor(user.id, [name]));
    scryfallId = owned.scryfallId;
    imageUri = owned.imageUri;
  }

  // quantity is how many copies to add; defaults to 1, clamped so a bad client
  // can't create absurd stacks. Adding a card already in the pool increments
  // its count rather than erroring (basics & decklist merges).
  const qty = Math.min(
    MAX_QTY,
    Number.isFinite(body.quantity) && body.quantity > 0 ? Math.floor(body.quantity) : 1
  );
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  // legalities arrives as an object; stored JSON-encoded. colorIdentity is
  // WUBRG letters ("" = colorless is meaningful, so keep empty strings).
  const colorIdentity =
    typeof body.colorIdentity === "string" ? body.colorIdentity.toUpperCase().slice(0, 5) : null;
  const legalities =
    body.legalities && typeof body.legalities === "object" && !Array.isArray(body.legalities)
      ? JSON.stringify(body.legalities).slice(0, 4000)
      : null;
  // Commander is singleton: a non-basic never goes past one copy, unless its
  // own text allows more ("A deck can have up to nine cards named Nazgûl").
  // A sixty-card format takes four.
  const limit = copyLimit(deck.format, typeLine, oracleText, legalities);
  // The limit is on the card, whatever its printing: copies held under other
  // printings count. (A second printing of Sol Ring went in as a second Sol
  // Ring: the rows are one for each printing.)
  const others = Number.isFinite(limit) ? await prisma.poolCard.findMany({ where: { deckId, name, scryfallId: { not: scryfallId } }, orderBy: { addedAt: "asc" } }) : [];
  const room = limit - others.reduce((n, r) => n + r.quantity, 0);
  // No room for another: the card that's there is the answer, unchanged.
  if (room <= 0) return NextResponse.json(others[0], { status: 200 });
  // An add never lowers a count: a row that holds more than the limit (from
  // before there was one) stays as it is.
  const have = (await prisma.poolCard.findUnique({ where: { deckId_scryfallId: { deckId, scryfallId } }, select: { quantity: true } }))?.quantity ?? 0;
  const most = Math.max(room, have);
  let card = await prisma.poolCard.upsert({
    where: { deckId_scryfallId: { deckId, scryfallId } },
    update: { quantity: { increment: Math.max(0, Math.min(qty, room - have)) } },
    create: {
      deckId,
      scryfallId,
      name,
      imageUri,
      manaCost: str(manaCost),
      typeLine: str(typeLine),
      oracleText: str(oracleText),
      colorIdentity,
      legalities,
      quantity: Math.min(qty, room),
    },
  });
  // Never past the limit, two adds at once included: the tenth Nazgûl stays
  // at nine.
  if (card.quantity > most) card = await prisma.poolCard.update({ where: { id: card.id }, data: { quantity: most } });
  return NextResponse.json(card, { status: 201 });
}
