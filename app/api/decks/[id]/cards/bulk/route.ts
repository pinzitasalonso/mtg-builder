import { NextResponse } from "next/server";
import { cleanCardInput } from "@/lib/api";
import prisma from "@/lib/prisma";
import { accessibleDeckByPublicId, currentUser } from "@/lib/auth";
import { copyLimit } from "@/lib/commander";
import { asOwned, ownedPrintingsFor } from "@/lib/owned-printings";

const MAX_QTY = 999;
const MAX_CARDS = 500;

// Add many cards in one request (used by AI "Add all" / bulk lands), so a batch
// is one round-trip instead of one POST per card. Each card upserts: a name
// already in the pool has its quantity incremented.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await currentUser();
  const deck = await accessibleDeckByPublicId((await params).id, user?.id ?? null);
  if (!deck) return NextResponse.json({ error: "deck not found" }, { status: 404 });
  const deckId = deck.id;

  const body = await req.json().catch(() => null);
  const board = body?.board === "deck" ? "deck" : "pool";
  let list = Array.isArray(body?.cards) ? body.cards.slice(0, MAX_CARDS) : [];
  // Cards the player owns go in as the printings they own.
  if (user) {
    const owned = await ownedPrintingsFor(user.id, list.map((c: { name?: unknown }) => (typeof c?.name === "string" ? c.name : "")));
    list = list.map((c: { name?: unknown; scryfallId?: unknown; imageUri?: unknown }) =>
      typeof c?.name === "string" && typeof c.scryfallId === "string" && typeof c.imageUri === "string"
        ? asOwned(c as { name: string; scryfallId: string; imageUri: string }, owned)
        : c
    );
  }

  // Which of these are already in the pool — a capped (singleton) card that
  // is already there adds no copies, and the response says so.
  const ids: string[] = [];
  for (const c of list) if (typeof c?.scryfallId === "string" && c.scryfallId) ids.push(c.scryfallId);
  const present = new Set(
    (await prisma.poolCard.findMany({ where: { deckId, scryfallId: { in: [...new Set(ids)] } }, select: { scryfallId: true } })).map((r) => r.scryfallId)
  );
  let copies = 0;
  // Cards with a limit of their own (nine Nazgûl): held to it after the adds.
  const limited = new Map<string, number>();
  const ops = [];
  for (const raw of list) {
    // Its id, name and a card image (Scryfall's), each no longer than a
    // card's; anything else is skipped, as a nameless entry always was.
    const clean = cleanCardInput(raw);
    if (!clean) continue;
    const c = { ...raw, ...clean };
    const reqQty = Math.min(MAX_QTY, Number.isFinite(c.quantity) && c.quantity > 0 ? Math.floor(c.quantity) : 1);
    // One copy in commander, unless the card's own text allows more ("9
    // Nazgûl" in a decklist came in as one).
    const limit = copyLimit(deck.format, c.typeLine, c.oracleText);
    const capped = limit === 1;
    const qty = Math.min(reqQty, limit);
    copies += capped ? (present.has(c.scryfallId) ? 0 : 1) : qty;
    present.add(c.scryfallId);
    if (limit > 1 && Number.isFinite(limit)) limited.set(c.scryfallId, limit);
    const colorIdentity = typeof c.colorIdentity === "string" ? c.colorIdentity.toUpperCase().slice(0, 5) : null;
    const legalities =
      c.legalities && typeof c.legalities === "object" && !Array.isArray(c.legalities)
        ? JSON.stringify(c.legalities).slice(0, 4000)
        : null;
    ops.push(
      prisma.poolCard.upsert({
        where: { deckId_scryfallId: { deckId, scryfallId: c.scryfallId } },
        // Imported into the deck, a card already in the pool moves up with it;
        // imported into the pool, a card already in the deck stays there.
        update: { ...(capped ? { quantity: 1 } : { quantity: { increment: qty } }), ...(board === "deck" ? { board: "deck" } : {}) },
        create: {
          deckId,
          scryfallId: c.scryfallId,
          name: c.name,
          imageUri: c.imageUri,
          manaCost: c.manaCost,
          typeLine: c.typeLine,
          oracleText: c.oracleText,
          colorIdentity,
          legalities,
          board,
          quantity: qty,
        },
      })
    );
  }
  if (ops.length) await prisma.$transaction(ops);
  // A second import of the same list would take Nazgûl past nine.
  for (const [scryfallId, limit] of limited) {
    await prisma.poolCard.updateMany({ where: { deckId, scryfallId, quantity: { gt: limit } }, data: { quantity: limit } });
  }
  // `added` is rows touched (kept for older clients); `copies` is what the
  // pool actually gained.
  return NextResponse.json({ added: ops.length, copies });
}
