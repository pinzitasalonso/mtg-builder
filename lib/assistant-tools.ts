import type Anthropic from "@anthropic-ai/sdk";
import { asOwned, ownedPrintingsFor } from "@/lib/owned-printings";
import prisma from "@/lib/prisma";
import { newPublicId } from "@/lib/deck-id";
import { copyLimit } from "@/lib/commander";
import { canBeCommander, fitsIdentity, isBackground, pairProblem } from "@/lib/format";
import { type TierFields } from "@/lib/limits";
import { snapshotDeck } from "@/lib/deck-versions";
import { lookupCollection, NAMED_GAP_MS, normalizeCardKey, resolveNamedDetailed, SCRYFALL_HEADERS, type OutCard } from "@/lib/scryfall";
import { scryfallFetch } from "@/lib/scryfall-limit";
import { MTGTOP8_FORMATS, bestFinishes, deckUrl, fetchArchetypeDecks, fetchDecklist, fetchMetagame, findArchetype } from "@/lib/mtgtop8";

// The home assistant's tools: look cards up on Scryfall, read tournament
// results on MTGTop8, and act on the player's decks — create one, change
// one, save a version of one. Every
// change to an existing deck saves a version first, so anything the
// assistant does can be undone from the deck's Versions.

type Board = "deck" | "pool";
export interface ToolOutcome {
  /** What the model reads back. */
  result: string;
  /** A line shown to the player in the reply, for actions. */
  note?: string;
  /** The tool changed a deck (the client refreshes its list). */
  changed?: boolean;
  isError?: boolean;
}

const MAX_LOOKUP = 40;
const MAX_CARDS = 150;
const MAX_FUZZY = 15;

const board = (v: unknown): Board => (v === "pool" ? "pool" : "deck");
const qty = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(99, Math.floor(v)) : 1);
const str = (v: unknown, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export const ASSISTANT_TOOLS: Anthropic.Tool[] = [
  {
    name: "tournament_meta",
    description:
      "Competitive tournament results from MTGTop8 (mtgtop8.com). With just a format: its metagame over the " +
      "last two months — each archetype's share of the top-finishing decks (for cEDH, the most played " +
      "commanders). With an archetype (or, for cEDH, a commander): its best recent finishes, each with the " +
      "player, event, placing, date and the full decklist. Use it for competitive questions: what's in the " +
      "metagame, what to expect at a tournament, how a tuned list of an archetype looks, or how a deck " +
      "compares with what's winning. Not for casual Commander — that's EDHREC's ground.",
    input_schema: {
      type: "object",
      properties: {
        format: { type: "string", enum: Object.keys(MTGTOP8_FORMATS) },
        archetype: { type: "string", description: "An archetype name as the metagame lists it (e.g. 'Rakdos Aggro'), or a cEDH commander. Omit for the metagame." },
      },
      required: ["format"],
    },
  },
  {
    name: "card_details",
    description:
      "Look up cards on Scryfall: exact rules text, mana cost and value, type, power/toughness, color identity, " +
      "rarity, legality in the main formats, whether it is on the Commander Game Changers list, its EDHREC " +
      "popularity rank (lower is more played), and current prices. Use it before judging a card's power or cost " +
      "when you are not certain, and for any card you don't know. Up to 40 names per call.",
    input_schema: {
      type: "object",
      properties: { names: { type: "array", items: { type: "string" }, description: "Exact card names." } },
      required: ["names"],
    },
  },
  {
    name: "create_deck",
    description:
      "Create a new deck for the player, with cards. Use when they ask you to build, copy, or branch a deck " +
      "(a 'new version' as its own deck). Put the decklist on board 'deck' and extra candidates on 'pool'. " +
      "For Commander, the commander must be a legendary creature or Vehicle (or a card whose text says it can be your commander); " +
      "two commanders (\"A + B\") only when their abilities pair them (Partner on both, Choose a Background with a Background, a Doctor with a Doctor's companion), " +
      "and every card must be inside its colour identity: the tool refuses an invalid commander and leaves out " +
      "off-colour cards. Include the commander in the cards. Returns the new deck's link.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        format: { type: "string", description: "commander, standard, modern, pioneer, pauper, legacy, vintage…" },
        commander: { type: "string", description: "Commander name, for commander decks." },
        cards: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              quantity: { type: "integer" },
              board: { type: "string", enum: ["deck", "pool"] },
            },
            required: ["name"],
          },
        },
      },
      required: ["name", "format", "cards"],
    },
  },
  {
    name: "edit_deck",
    description:
      "Change one of the player's existing decks: add cards, remove cards, or move cards between the deck and " +
      "its pool. A version of the deck is saved automatically first, so the player can go back. Only do this " +
      "when the player asked for the change (or clearly agreed to it).",
    input_schema: {
      type: "object",
      properties: {
        deck_id: { type: "string", description: "The deck's id from its heading." },
        add: {
          type: "array",
          items: {
            type: "object",
            properties: { name: { type: "string" }, quantity: { type: "integer" }, board: { type: "string", enum: ["deck", "pool"] } },
            required: ["name"],
          },
        },
        remove: {
          type: "array",
          items: {
            type: "object",
            properties: { name: { type: "string" }, quantity: { type: "integer", description: "Omit to remove every copy." } },
            required: ["name"],
          },
        },
        move: {
          type: "array",
          items: {
            type: "object",
            properties: { name: { type: "string" }, to: { type: "string", enum: ["deck", "pool"] } },
            required: ["name", "to"],
          },
        },
        summary: { type: "string", description: "A few words on the change, for the saved version's label." },
      },
      required: ["deck_id"],
    },
  },
  {
    name: "save_version",
    description: "Save the current state of one of the player's decks as a named version they can compare with or restore later.",
    input_schema: {
      type: "object",
      properties: { deck_id: { type: "string" }, label: { type: "string" } },
      required: ["deck_id", "label"],
    },
  },
  {
    name: "set_commander",
    description:
      "Change the commander of one of the player's Commander decks. The new commander must be a legendary creature or Vehicle, " +
      "or a card whose text says it can be your commander; for a pair the rules allow (partners, a Background) pass \"A + B\". A version is saved first. " +
      "The new commander goes into the deck, the old one moves to the pool, and the result lists any deck cards " +
      "that fall outside the new colour identity so you can offer to swap them. Only when the player asked.",
    input_schema: {
      type: "object",
      properties: { deck_id: { type: "string" }, commander: { type: "string", description: "Exact name, or \"A + B\" for partners." } },
      required: ["deck_id", "commander"],
    },
  },
];

// ── card_details

interface RawCard {
  id: string;
  name: string;
  mana_cost?: string;
  cmc?: number;
  type_line?: string;
  oracle_text?: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  color_identity?: string[];
  rarity?: string;
  legalities?: Record<string, string>;
  game_changer?: boolean;
  edhrec_rank?: number;
  prices?: { usd?: string | null; usd_foil?: string | null; eur?: string | null };
  card_faces?: { name?: string; mana_cost?: string; type_line?: string; oracle_text?: string; power?: string; toughness?: string }[];
  // Filled in when the default printing has no USD price (a promo, say).
  cheapest?: string;
}

// Cards per lookup that get a cheapest-printing search: one request each.
const MAX_PRICE_SEARCHES = 10;

/** The cheapest USD price across a card's paper printings. */
async function cheapestUsd(name: string): Promise<string | null> {
  const q = `!"${name.split(" // ")[0].replace(/"/g, "")}" usd>0 game:paper`;
  try {
    const res = await scryfallFetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=prints&order=usd&dir=asc`, { headers: SCRYFALL_HEADERS });
    if (!res.ok) return null;
    const data = (await res.json()) as { data?: RawCard[] };
    return data.data?.[0]?.prices?.usd ?? null;
  } catch {
    return null;
  }
}

async function fetchRaw(names: string[]): Promise<{ cards: RawCard[]; missing: string[] }> {
  const cards: RawCard[] = [];
  const missing: string[] = [];
  for (let i = 0; i < names.length; i += 75) {
    const chunk = names.slice(i, i + 75);
    let data: { data?: RawCard[]; not_found?: { name?: string }[] } | null = null;
    for (let attempt = 0; attempt < 2 && !data; attempt++) {
      try {
        const res = await scryfallFetch("https://api.scryfall.com/cards/collection", {
          method: "POST",
          headers: { ...SCRYFALL_HEADERS, "Content-Type": "application/json" },
          body: JSON.stringify({ identifiers: chunk.map((name) => ({ name })) }),
        });
        if (res.ok) data = await res.json();
      } catch {
        /* retry once */
      }
      if (!data && attempt === 0) await new Promise((r) => setTimeout(r, 1000));
    }
    if (!data) throw new Error("Scryfall didn't answer.");
    cards.push(...(data.data ?? []));
    missing.push(...(data.not_found ?? []).map((n) => n.name ?? "").filter(Boolean));
  }
  return { cards, missing };
}

function describe(c: RawCard): string {
  const legal = ["commander", "standard", "pioneer", "modern", "legacy", "pauper"]
    .map((f) => `${f}: ${c.legalities?.[f] === "legal" ? "legal" : c.legalities?.[f] === "banned" ? "BANNED" : "no"}`)
    .join(", ");
  const text = c.card_faces?.length
    ? c.card_faces.map((f) => `[${f.name}] ${f.mana_cost ?? ""} ${f.type_line ?? ""} — ${f.oracle_text ?? ""}${f.power ? ` (${f.power}/${f.toughness})` : ""}`).join(" // ")
    : `${c.oracle_text ?? ""}${c.power ? ` (${c.power}/${c.toughness})` : ""}${c.loyalty ? ` (loyalty ${c.loyalty})` : ""}`;
  return [
    `${c.name} — ${c.mana_cost ? `${c.mana_cost} ` : ""}(mv ${c.cmc ?? "?"}) — ${c.type_line ?? ""} — ${c.rarity ?? ""}`,
    `Text: ${text.trim() || "(none)"}`,
    `Color identity: ${(c.color_identity ?? []).join("") || "colorless"} · Game Changer: ${c.game_changer ? "yes" : "no"} · EDHREC rank: ${c.edhrec_rank ?? "unranked"}`,
    `Legal — ${legal}`,
    `Price: ${c.prices?.usd ? `$${c.prices.usd}` : "no USD price"}${c.prices?.usd_foil ? `, foil $${c.prices.usd_foil}` : ""}${c.prices?.eur ? `, €${c.prices.eur}` : ""}` +
      (c.cheapest ? ` · cheapest printing $${c.cheapest}` : ""),
  ].join("\n");
}

// What MTGTop8 says about a format, or one archetype of it. Read-only.
async function tournamentMeta(input: Record<string, unknown>): Promise<ToolOutcome> {
  const format = str(input.format, 20).toLowerCase();
  const f = MTGTOP8_FORMATS[format];
  if (!f) return { result: `MTGTop8 covers ${Object.keys(MTGTOP8_FORMATS).join(", ")}.`, isError: true };
  const got = await fetchMetagame(format);
  if (!got || !got.meta.archetypes.length) return { result: "MTGTop8 didn't answer just now.", isError: true };
  const { period, meta, url } = got;
  const pct = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
  const asked = str(input.archetype, 80);

  if (!asked) {
    const lines = [
      `MTGTop8 — ${f.label} metagame, ${period.label.toLowerCase()}` + (meta.decks ? `, from ${meta.decks} top-finishing decks.` : "."),
      meta.groups.length ? `By style: ${meta.groups.map((g) => `${g.label.toLowerCase()} ${pct(g.share)}`).join(", ")}.` : "",
      `${f.code === "cEDH" ? "Commanders" : "Archetypes"} by share:`,
      ...meta.archetypes.slice(0, 25).map((a) => `- ${a.name} ${pct(a.share)}${a.group ? ` (${a.group})` : ""}`),
      `Source: ${url}`,
    ];
    return { result: lines.filter(Boolean).join("\n") };
  }

  const arch = findArchetype(meta.archetypes, asked);
  if (!arch) return { result: `No ${f.label} archetype on MTGTop8 matches "${asked}". Ask without one for the list.`, isError: true };
  const rows = await fetchArchetypeDecks(format, arch.id, period.id);
  if (!rows?.length) return { result: `MTGTop8 has no recent ${arch.name} decks in ${f.label}.` };
  const parts = [`MTGTop8 — ${arch.name} in ${f.label} (${pct(arch.share)} of the metagame, ${period.label.toLowerCase()}). Best recent finishes:`];
  for (const r of bestFinishes(rows, 2)) {
    const list = await fetchDecklist(r.deckId);
    const placing = /^\d+$/.test(r.rank) ? (r.rank === "1" ? "won" : `finished #${r.rank} at`) : `top ${r.rank.split("-")[1] ?? r.rank} at`;
    parts.push(
      `\n"${r.name}" — ${r.player} ${placing} ${r.event} (${r.date}) · ${deckUrl(format, r)}` + (list ? `\n${list}` : "\n(decklist unavailable)")
    );
  }
  return { result: parts.join("\n") };
}

async function cardDetails(input: Record<string, unknown>): Promise<ToolOutcome> {
  const names = (Array.isArray(input.names) ? input.names : []).map((n) => str(n)).filter(Boolean).slice(0, MAX_LOOKUP);
  if (names.length === 0) return { result: "No names given.", isError: true };
  const { cards, missing } = await fetchRaw([...new Set(names)]);
  // Scryfall's default printing can be an unpriced promo (Sol Ring's is): price
  // those by their cheapest printing, which is what "what does it cost" means.
  const unpriced = cards.filter((c) => !c.prices?.usd).slice(0, MAX_PRICE_SEARCHES);
  for (const [i, c] of unpriced.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, NAMED_GAP_MS));
    c.cheapest = (await cheapestUsd(c.name)) ?? undefined;
  }
  return {
    result:
      cards.map(describe).join("\n\n") +
      (missing.length ? `\n\nNot found on Scryfall (check the spelling): ${missing.join(", ")}` : ""),
  };
}

// ── resolving names for deck changes

async function resolve(names: string[]): Promise<{ found: Map<string, OutCard>; missing: string[] }> {
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  const { found, notFound, failed } = await lookupCollection(unique);
  if (failed.length) throw new Error("Scryfall didn't answer, so no cards were changed. Try again in a moment.");
  const missing: string[] = [];
  for (const [i, name] of notFound.slice(0, MAX_FUZZY).entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, NAMED_GAP_MS));
    const r = await resolveNamedDetailed(name);
    if (r.status === "ok") found.set(normalizeCardKey(name), r.card);
    else missing.push(name);
  }
  missing.push(...notFound.slice(MAX_FUZZY));
  return { found, missing };
}

/** Add resolved cards to a deck. A card already there (by name) gains copies
 *  and moves to the requested board; singleton formats cap at one, or at
 *  what the card's own text allows. */
async function addCards(deck: { id: number; format: string; userId?: number | null }, items: { card: OutCard; quantity: number; board: Board }[]) {
  const rows = await prisma.poolCard.findMany({ where: { deckId: deck.id }, select: { id: true, name: true, quantity: true } });
  // Cards the player owns go in as the printings they own.
  const owned = deck.userId ? await ownedPrintingsFor(deck.userId, items.map((i) => i.card.name)) : new Map();
  const byName = new Map(rows.map((r) => [r.name.toLowerCase(), r]));
  // What the deck holds of each card, over all its printings: the limit is
  // on the card.
  const held = new Map<string, number>();
  for (const r of rows) held.set(r.name.toLowerCase(), (held.get(r.name.toLowerCase()) ?? 0) + r.quantity);
  let copies = 0;
  for (const { card, quantity, board } of items) {
    // One copy in commander, unless the card's text allows more (Nazgûl);
    // four in a sixty-card format. A count is never lowered here.
    const limit = copyLimit(deck.format, card.typeLine, card.oracleText, card.legalities);
    const key = card.name.toLowerCase();
    const n = Math.max(0, Math.min(quantity, limit - (held.get(key) ?? 0)));
    held.set(key, (held.get(key) ?? 0) + n);
    const existing = byName.get(key);
    if (existing) {
      copies += n;
      await prisma.poolCard.update({ where: { id: existing.id }, data: { quantity: existing.quantity + n, board } });
      existing.quantity += n;
      continue;
    }
    const mine = asOwned({ name: card.name, scryfallId: card.id, imageUri: card.imageUri }, owned);
    const created = await prisma.poolCard.upsert({
      where: { deckId_scryfallId: { deckId: deck.id, scryfallId: mine.scryfallId } },
      update: { quantity: { increment: n }, board },
      create: {
        deckId: deck.id,
        scryfallId: mine.scryfallId,
        name: card.name,
        imageUri: mine.imageUri,
        manaCost: card.manaCost,
        typeLine: card.typeLine,
        oracleText: card.oracleText,
        colorIdentity: card.colorIdentity,
        legalities: card.legalities ? JSON.stringify(card.legalities).slice(0, 4000) : null,
        board,
        quantity: n,
      },
      select: { id: true, name: true, quantity: true },
    });
    byName.set(card.name.toLowerCase(), created);
    copies += n;
  }
  return copies;
}

type CardInput = { name: string; quantity: number; board: Board };
function cardInputs(v: unknown): CardInput[] {
  return (Array.isArray(v) ? v : [])
    .slice(0, MAX_CARDS)
    .map((c) => ({ name: str(c?.name), quantity: qty(c?.quantity), board: board(c?.board) }))
    .filter((c) => c.name);
}

async function ownDeck(userId: number, publicId: string) {
  if (!publicId) return null;
  return prisma.deck.findFirst({ where: { publicId, userId }, select: { id: true, publicId: true, name: true, format: true, commander: true, userId: true } });
}

// ── create_deck

async function createDeck(user: { id: number } & TierFields, input: Record<string, unknown>): Promise<ToolOutcome> {
  const name = str(input.name, 80);
  if (!name) return { result: "A deck needs a name.", isError: true };
  const format = str(input.format, 30).toLowerCase() || "commander";
  const commander = str(input.commander, 120) || null;
  const cards = cardInputs(input.cards);
  // The commander goes in the deck; a partner pair ("A + B") as two cards.
  for (const head of (commander ?? "").split(/\s+\+\s+/).map((n) => n.trim()).filter(Boolean).reverse()) {
    if (!cards.some((c) => c.name.toLowerCase() === head.toLowerCase())) cards.unshift({ name: head, quantity: 1, board: "deck" });
  }
  const { found, missing } = await resolve(cards.map((c) => c.name));

  // A Commander deck needs a real commander: a legendary creature, or a card
  // that says it can be your commander (a partner pair is "A + B"). Checked
  // before anything is created, and the model is told why, so it picks again.
  let identity: string | null = null;
  if (format === "commander") {
    if (!commander) return { result: "A Commander deck needs a commander. Name one (a legendary creature) and try again.", isError: true };
    const heads = commander.split(/\s+\+\s+/).map((n) => n.trim()).filter(Boolean);
    const headCards = heads.map((n) => found.get(normalizeCardKey(n)) ?? null);
    const unknown = heads.filter((_, i) => !headCards[i]);
    if (unknown.length) return { result: `Couldn't find ${unknown.join(" and ")} on Scryfall, so no deck was created. Check the commander's name.`, isError: true };
    const bad = headCards.filter((c) => !canBeCommander(c!.typeLine, c!.oracleText) && !(heads.length === 2 && isBackground(c!.typeLine)));
    if (bad.length) {
      return {
        result:
          `No deck was created: ${bad.map((c) => `${c!.name} is a "${c!.typeLine}"`).join("; ")}, so it can't be a commander. ` +
          "A commander must be a legendary creature, a legendary Vehicle, or a card whose text says it can be your commander. Pick another and call create_deck again.",
        isError: true,
      };
    }
    // Two commanders have to be a pair the rules allow.
    if (heads.length > 2) return { result: "No deck was created: a deck has one commander, or two that pair (\"A + B\").", isError: true };
    const pair = heads.length === 2 ? pairProblem(headCards[0]!, headCards[1]!) : null;
    if (pair) return { result: `No deck was created. ${pair} Pick a legal pair, or one commander, and call create_deck again.`, isError: true };
    identity = headCards.map((c) => c!.colorIdentity ?? "").join("");
  }

  const deck = await prisma.deck.create({
    data: { name, format, commander, userId: user.id, publicId: newPublicId() },
    select: { id: true, publicId: true, name: true, format: true },
  });
  const resolved = cards
    .map((c) => ({ card: found.get(normalizeCardKey(c.name)), quantity: c.quantity, board: c.board }))
    .filter((x): x is { card: OutCard; quantity: number; board: Board } => Boolean(x.card));
  // Outside the commander's colour identity: illegal in the deck, so left out.
  const offColor = identity === null ? [] : resolved.filter((x) => !fitsIdentity(x.card.colorIdentity, identity!)).map((x) => x.card.name);
  const items = identity === null ? resolved : resolved.filter((x) => fitsIdentity(x.card.colorIdentity, identity!));
  const copies = await addCards(deck, items);
  const link = `[${deck.name}](/deck/${deck.publicId})`;
  return {
    result:
      `Created ${link} (id ${deck.publicId}) with ${copies} cards.` +
      (missing.length ? ` Not found, so not added: ${missing.join(", ")}.` : "") +
      (offColor.length ? ` Outside the commander's colour identity, so not added: ${offColor.join(", ")}.` : ""),
    note:
      `✓ Created ${link} · ${copies} cards` +
      (missing.length ? ` · ${missing.length} not found` : "") +
      (offColor.length ? ` · ${offColor.length} off-colour left out` : ""),
    changed: true,
  };
}

// ── edit_deck

async function editDeck(userId: number, input: Record<string, unknown>): Promise<ToolOutcome> {
  const deck = await ownDeck(userId, str(input.deck_id, 40));
  if (!deck?.publicId) return { result: "No deck of the player's has that id.", isError: true };
  const add = cardInputs(input.add);
  const remove = (Array.isArray(input.remove) ? input.remove : [])
    .slice(0, MAX_CARDS)
    .map((c) => ({ name: str(c?.name), quantity: typeof c?.quantity === "number" && c.quantity > 0 ? Math.floor(c.quantity) : null }))
    .filter((c) => c.name);
  const move = (Array.isArray(input.move) ? input.move : [])
    .slice(0, MAX_CARDS)
    .map((c) => ({ name: str(c?.name), to: board(c?.to) }))
    .filter((c) => c.name);
  if (!add.length && !remove.length && !move.length) return { result: "Nothing to change.", isError: true };

  // Resolve before touching anything, so a Scryfall failure changes nothing.
  const { found, missing } = add.length ? await resolve(add.map((c) => c.name)) : { found: new Map<string, OutCard>(), missing: [] };

  const summary = str(input.summary, 60);
  const snap = await snapshotDeck(deck.id, `Before assistant: ${summary || "edit"}`);
  if (!snap.ok) {
    return { result: `Didn't change the deck: couldn't save a version first (${snap.error})`, isError: true };
  }

  const rows = await prisma.poolCard.findMany({ where: { deckId: deck.id }, select: { id: true, name: true, quantity: true } });
  const byName = new Map(rows.map((r) => [r.name.toLowerCase(), r]));
  const notInDeck: string[] = [];
  let removed = 0;
  for (const r of remove) {
    const row = byName.get(r.name.toLowerCase());
    if (!row) { notInDeck.push(r.name); continue; }
    if (r.quantity === null || r.quantity >= row.quantity) {
      await prisma.poolCard.delete({ where: { id: row.id } });
      removed += row.quantity;
      byName.delete(r.name.toLowerCase());
    } else {
      await prisma.poolCard.update({ where: { id: row.id }, data: { quantity: row.quantity - r.quantity } });
      removed += r.quantity;
    }
  }
  let moved = 0;
  for (const m of move) {
    const row = byName.get(m.name.toLowerCase());
    if (!row) { notInDeck.push(m.name); continue; }
    await prisma.poolCard.update({ where: { id: row.id }, data: { board: m.to } });
    moved++;
  }
  const resolvedAdds = add
    .map((c) => ({ card: found.get(normalizeCardKey(c.name)), quantity: c.quantity, board: c.board }))
    .filter((x): x is { card: OutCard; quantity: number; board: Board } => Boolean(x.card));
  // A Commander deck only takes cards inside its commander's colour identity,
  // read off the commander's own card(s) in the deck.
  let identity: string | null = null;
  if (deck.format.toLowerCase() === "commander" && deck.commander) {
    const heads = deck.commander.split(/\s+\+\s+/).map((n) => n.trim().toLowerCase());
    const rows = await prisma.poolCard.findMany({ where: { deckId: deck.id }, select: { name: true, colorIdentity: true } });
    const own = rows.filter((r) => heads.includes(r.name.toLowerCase()) && r.colorIdentity !== null);
    if (own.length) identity = own.map((r) => r.colorIdentity).join("");
  }
  const offColor = identity === null ? [] : resolvedAdds.filter((x) => !fitsIdentity(x.card.colorIdentity, identity!)).map((x) => x.card.name);
  const items = identity === null ? resolvedAdds : resolvedAdds.filter((x) => fitsIdentity(x.card.colorIdentity, identity!));
  const added = await addCards(deck, items);

  const link = `[${deck.name}](/deck/${deck.publicId})`;
  const parts = [added && `+${added} added`, removed && `−${removed} removed`, moved && `${moved} moved`].filter(Boolean).join(" · ");
  return {
    result:
      `Changed ${link}: ${parts || "no changes"}. A version was saved first ("${snap.version.label}").` +
      (missing.length ? ` Not found on Scryfall: ${missing.join(", ")}.` : "") +
      (notInDeck.length ? ` Not in the deck, so skipped: ${notInDeck.join(", ")}.` : "") +
      (offColor.length ? ` Outside the commander's colour identity, so not added: ${offColor.join(", ")}.` : ""),
    note: `✓ Edited ${link} · ${parts || "no changes"} · version saved first`,
    changed: true,
  };
}

// ── save_version

// ── set_commander

async function setCommander(userId: number, input: Record<string, unknown>): Promise<ToolOutcome> {
  const deck = await ownDeck(userId, str(input.deck_id, 40));
  if (!deck?.publicId) return { result: "No deck of the player's has that id.", isError: true };
  if (deck.format.toLowerCase() !== "commander") return { result: `${deck.name} is a ${deck.format} deck; only Commander decks have a commander.`, isError: true };
  const wanted = str(input.commander, 160);
  const heads = wanted.split(/\s+\+\s+/).map((n) => n.trim()).filter(Boolean);
  if (heads.length === 0 || heads.length > 2) return { result: "Name one commander, or two partners as \"A + B\".", isError: true };

  // Check before touching anything.
  const { found } = await resolve(heads);
  const cards = heads.map((h) => found.get(normalizeCardKey(h)) ?? null);
  const unknown = heads.filter((_, i) => !cards[i]);
  if (unknown.length) return { result: `Couldn't find ${unknown.join(" and ")} on Scryfall, so the commander wasn't changed.`, isError: true };
  const bad = cards.filter((c) => !canBeCommander(c!.typeLine, c!.oracleText) && !(heads.length === 2 && isBackground(c!.typeLine)));
  if (bad.length) {
    return {
      result:
        `The commander wasn't changed: ${bad.map((c) => `${c!.name} is a "${c!.typeLine}"`).join("; ")}, so it can't be a commander. ` +
        "A commander must be a legendary creature, a legendary Vehicle, or a card whose text says it can be your commander.",
      isError: true,
    };
  }
  const pair = heads.length === 2 ? pairProblem(cards[0]!, cards[1]!) : null;
  if (pair) return { result: `The commander wasn't changed. ${pair}`, isError: true };

  const snap = await snapshotDeck(deck.id, `Before commander: ${wanted}`.slice(0, 80));
  if (!snap.ok) return { result: `Didn't change the commander: couldn't save a version first (${snap.error})`, isError: true };

  const newName = cards.map((c) => c!.name).join(" + ");
  const oldHeads = (deck.commander ?? "").split(/\s+\+\s+/).map((n) => n.trim().toLowerCase()).filter(Boolean);
  const newKeys = new Set(cards.map((c) => c!.name.toLowerCase()));
  await prisma.deck.update({ where: { id: deck.id }, data: { commander: newName } });
  // The old commander steps down to the pool (still there to keep or cut).
  const rows = await prisma.poolCard.findMany({ where: { deckId: deck.id }, select: { id: true, name: true } });
  for (const r of rows) {
    if (oldHeads.includes(r.name.toLowerCase()) && !newKeys.has(r.name.toLowerCase())) {
      await prisma.poolCard.update({ where: { id: r.id }, data: { board: "pool" } });
    }
  }
  await addCards(deck, cards.map((c) => ({ card: c!, quantity: 1, board: "deck" as Board })));

  // What no longer fits: deck cards outside the new colour identity.
  const identity = cards.map((c) => c!.colorIdentity ?? "").join("");
  const deckRows = await prisma.poolCard.findMany({ where: { deckId: deck.id, board: "deck" }, select: { name: true, colorIdentity: true } });
  const offColor = deckRows.filter((r) => !fitsIdentity(r.colorIdentity, identity)).map((r) => r.name);

  const link = `[${deck.name}](/deck/${deck.publicId})`;
  return {
    result:
      `Changed ${link}'s commander to ${newName}. A version was saved first ("${snap.version.label}").` +
      (oldHeads.length ? " The old commander moved to the pool." : "") +
      (offColor.length ? ` ${offColor.length} deck card(s) are now outside the colour identity: ${offColor.join(", ")}.` : " Every deck card fits the new colour identity."),
    note: `✓ ${link} is now led by ${newName} · version saved first` + (offColor.length ? ` · ${offColor.length} off-colour` : ""),
    changed: true,
  };
}

async function saveVersion(userId: number, input: Record<string, unknown>): Promise<ToolOutcome> {
  const deck = await ownDeck(userId, str(input.deck_id, 40));
  if (!deck?.publicId) return { result: "No deck of the player's has that id.", isError: true };
  const r = await snapshotDeck(deck.id, str(input.label, 80) || null);
  if (!r.ok) return { result: r.error, isError: true };
  const link = `[${deck.name}](/deck/${deck.publicId})`;
  return {
    result: `Saved a version of ${link}: "${r.version.label ?? "untitled"}" (${r.version.deckCount} cards in the deck).`,
    note: `✓ Saved version “${r.version.label ?? "untitled"}” of ${link}`,
    changed: true,
  };
}

export async function runAssistantTool(
  user: { id: number } & TierFields,
  name: string,
  input: unknown
): Promise<ToolOutcome> {
  const args = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  try {
    switch (name) {
      case "tournament_meta":
        return await tournamentMeta(args);
      case "card_details":
        return await cardDetails(args);
      case "create_deck":
        return await createDeck(user, args);
      case "edit_deck":
        return await editDeck(user.id, args);
      case "save_version":
        return await saveVersion(user.id, args);
      case "set_commander":
        return await setCommander(user.id, args);
      default:
        return { result: `Unknown tool ${name}.`, isError: true };
    }
  } catch (e) {
    return { result: e instanceof Error ? e.message : "The tool failed.", isError: true };
  }
}
