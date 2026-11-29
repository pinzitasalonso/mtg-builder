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

  // What the deck holds of each of these cards, over every printing: a
  // card's limit is on the card, so "1 Sol Ring" adds nothing to a commander
  // deck that has one under another printing, and the response says so.
  const names: string[] = [];
  for (const c of list) if (typeof c?.name === "string" && c.name.trim()) names.push(c.name.trim());
  const held = new Map<string, number>();
  for (const r of await prisma.poolCard.findMany({ where: { deckId, name: { in: [...new Set(names)] } }, select: { name: true, quantity: true } })) {
    held.set(r.name.toLowerCase(), (held.get(r.name.toLowerCase()) ?? 0) + r.quantity);
  }
  let copies = 0;
  const ops = [];
  for (const raw of list) {
    // Its id, name and a card image (Scryfall's), each no longer than a
    // card's; anything else is skipped, as a nameless entry always was.
    const clean = cleanCardInput(raw);
    if (!clean) continue;
    const c = { ...raw, ...clean };
    const reqQty = Math.min(MAX_QTY, Number.isFinite(c.quantity) && c.quantity > 0 ? Math.floor(c.quantity) : 1);
    // One copy in commander, unless the card's own text allows more ("9
    // Nazgûl" in a decklist came in as one); four in a sixty-card format.
    const limit = copyLimit(deck.format, c.typeLine, c.oracleText, c.legalities);
    const key = c.name.toLowerCase();
    const have = held.get(key) ?? 0;
    const qty = Math.max(0, Math.min(reqQty, limit - have));
    held.set(key, have + qty);
    copies += qty;
    if (qty === 0) {
      // Already at its limit. Imported into the deck, the copy in the pool
      // still moves up with the rest of the list.
      if (board === "deck") ops.push(prisma.poolCard.updateMany({ where: { deckId, name: c.name }, data: { board: "deck" } }));
      continue;
    }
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
        update: { quantity: { increment: qty }, ...(board === "deck" ? { board: "deck" } : {}) },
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
  // `added` is rows touched (kept for older clients); `copies` is what the
  // pool actually gained.
  return NextResponse.json({ added: ops.length, copies });
}
