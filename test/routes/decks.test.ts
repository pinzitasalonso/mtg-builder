import { describe, expect, it } from "vitest";
import { jsonRequest, makeUser, params, prisma, signIn, signOut } from "@/test/db";
import { GET as listDecks, POST as createDeck } from "@/app/api/decks/route";
import { PATCH as patchDeck } from "@/app/api/decks/[id]/route";
import { GET as cardInDecks } from "@/app/api/cards/decks/route";
import { GET as listCards, POST as addCard } from "@/app/api/decks/[id]/cards/route";
import { DELETE as removeCard, PATCH as setCard } from "@/app/api/decks/[id]/cards/[cardId]/route";
import { POST as importCards } from "@/app/api/decks/[id]/cards/bulk/route";
import { CARD_TEXT_MAX } from "@/lib/api";
import { primeGameChangerCache, resetGameChangerCache } from "@/lib/gamechangers";

const IMAGE = "https://cards.scryfall.io/normal/front/a/b/sol-ring.jpg";

describe("POST /api/decks", () => {
  it("needs an account", async () => {
    signOut();
    const res = await createDeck(jsonRequest("/api/decks", { name: "Mine" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "sign_in" });
    expect(await prisma.deck.count()).toBe(0);
  });

  it("has no deck limit on the free plan", async () => {
    const user = await makeUser();
    await signIn(user);
    const asked = 15;
    const statuses = await Promise.all(Array.from({ length: asked }, async (_, i) => (await createDeck(jsonRequest("/api/decks", { name: `Deck ${i}` }))).status));
    expect(statuses.every((s) => s === 201)).toBe(true);
    expect(await prisma.deck.count({ where: { userId: user.id } })).toBe(asked);
  });

  it("cuts a deck's name to size and refuses an empty one", async () => {
    await signIn(await makeUser());
    expect((await createDeck(jsonRequest("/api/decks", { name: "   " }))).status).toBe(400);
    expect((await createDeck(jsonRequest("/api/decks", ["not", "an", "object"]))).status).toBe(400);
    const deck = await (await createDeck(jsonRequest("/api/decks", { name: "x".repeat(5000), format: "modern" }))).json();
    expect(deck.name).toHaveLength(120);
  });
});

describe("POST /api/decks/<id>/cards", () => {
  async function deckOf(userId: number) {
    return prisma.deck.create({ data: { name: "Mine", userId, format: "modern", publicId: `d-${userId}-${Math.random().toString(36).slice(2)}` } });
  }
  const sol = { scryfallId: "sol-ring", name: "Sol Ring", imageUri: IMAGE, typeLine: "Artifact", manaCost: "{1}", oracleText: "{T}: Add {C}{C}." };

  it("adds a card, and a second add raises its count", async () => {
    const user = await makeUser();
    await signIn(user);
    const deck = await deckOf(user.id);
    const p = params({ id: deck.publicId! });
    expect((await addCard(jsonRequest("/x", sol), p)).status).toBe(201);
    await addCard(jsonRequest("/x", { ...sol, quantity: 2 }), p);
    const rows = await prisma.poolCard.findMany({ where: { deckId: deck.id } });
    expect(rows.map((r) => [r.name, r.quantity, r.imageUri])).toEqual([["Sol Ring", 3, IMAGE]]);
  });

  it("refuses a card whose image isn't Scryfall's", async () => {
    const user = await makeUser();
    await signIn(user);
    const deck = await deckOf(user.id);
    const p = params({ id: deck.publicId! });
    for (const imageUri of ["https://evil.example/track.gif", "http://cards.scryfall.io/x.jpg", "javascript:alert(1)", "https://cards.scryfall.io.evil.example/x.jpg", undefined]) {
      expect((await addCard(jsonRequest("/x", { ...sol, imageUri }), p)).status).toBe(400);
    }
    expect(await prisma.poolCard.count({ where: { deckId: deck.id } })).toBe(0);
  });

  it("cuts a card's text to a card's size", async () => {
    const user = await makeUser();
    await signIn(user);
    const deck = await deckOf(user.id);
    await addCard(jsonRequest("/x", { ...sol, oracleText: "x".repeat(50_000), typeLine: "y".repeat(5000) }), params({ id: deck.publicId! }));
    const row = await prisma.poolCard.findFirstOrThrow({ where: { deckId: deck.id } });
    expect(row.oracleText).toHaveLength(CARD_TEXT_MAX.oracleText);
    expect(row.typeLine).toHaveLength(CARD_TEXT_MAX.typeLine);
  });

  it("is a 404 on someone else's deck", async () => {
    const owner = await makeUser();
    const deck = await deckOf(owner.id);
    const p = params({ id: deck.publicId! });
    signOut();
    expect((await addCard(jsonRequest("/x", sol), p)).status).toBe(404);
    await signIn(await makeUser());
    expect((await addCard(jsonRequest("/x", sol), p)).status).toBe(404);
    expect(await prisma.poolCard.count({ where: { deckId: deck.id } })).toBe(0);
  });

  it("adds the printing the player owns", async () => {
    const user = await makeUser();
    await signIn(user);
    const deck = await deckOf(user.id);
    const mine = "https://cards.scryfall.io/normal/front/1/2/12345678-1234-1234-1234-123456789abc.jpg";
    await prisma.collectionCard.create({ data: { userId: user.id, name: "Sol Ring", nameKey: "sol ring", quantity: 1, imageUri: mine } });
    await addCard(jsonRequest("/x", sol), params({ id: deck.publicId! }));
    const row = await prisma.poolCard.findFirstOrThrow({ where: { deckId: deck.id } });
    expect([row.scryfallId, row.imageUri]).toEqual(["12345678-1234-1234-1234-123456789abc", mine]);
  });
});

describe("copies of a card in a commander deck", () => {
  const img = (n: string) => `https://cards.scryfall.io/normal/front/a/b/${n}.jpg`;
  const sol = { scryfallId: "sol-ring", name: "Sol Ring", imageUri: img("sol-ring"), typeLine: "Artifact", manaCost: "{1}", oracleText: "{T}: Add {C}{C}." };
  const nazgul = {
    scryfallId: "nazgul",
    name: "Nazgûl",
    imageUri: img("nazgul"),
    typeLine: "Creature — Wraith Knight",
    manaCost: "{2}{B}",
    oracleText: "Deathtouch\nWhen Nazgûl enters, the Ring tempts you.\nWhenever the Ring tempts you, put a +1/+1 counter on each Wraith you control.\nA deck can have up to nine cards named Nazgûl.",
  };
  const rats = {
    scryfallId: "rats",
    name: "Relentless Rats",
    imageUri: img("rats"),
    typeLine: "Creature — Rat",
    manaCost: "{1}{B}{B}",
    oracleText: "Relentless Rats gets +1/+1 for each other creature on the battlefield named Relentless Rats.\nA deck can have any number of cards named Relentless Rats.",
  };
  const mountain = { scryfallId: "mountain", name: "Mountain", imageUri: img("mountain"), typeLine: "Basic Land — Mountain", manaCost: "", oracleText: "({T}: Add {R}.)" };
  async function commanderDeck() {
    const user = await makeUser();
    await signIn(user);
    const deck = await prisma.deck.create({ data: { name: "Nine riders", userId: user.id, format: "commander", publicId: `c-${user.id}-${Math.random().toString(36).slice(2)}` } });
    return { deck, p: params({ id: deck.publicId! }) };
  }
  const counts = async (deckId: number) => Object.fromEntries((await prisma.poolCard.findMany({ where: { deckId } })).map((r) => [r.name, r.quantity]));

  it("adding one by one: Sol Ring stays at one, Nazgûl goes to nine and no further", async () => {
    const { deck, p } = await commanderDeck();
    for (let i = 0; i < 2; i++) await addCard(jsonRequest("/x", sol), p);
    for (let i = 0; i < 11; i++) expect((await addCard(jsonRequest("/x", nazgul), p)).status).toBe(201);
    for (let i = 0; i < 12; i++) await addCard(jsonRequest("/x", rats), p);
    await addCard(jsonRequest("/x", { ...mountain, quantity: 30 }), p);
    expect(await counts(deck.id)).toEqual({ "Sol Ring": 1, "Nazgûl": 9, "Relentless Rats": 12, Mountain: 30 });
  });

  it("adding several at once is held to the card's limit too", async () => {
    const { deck, p } = await commanderDeck();
    await addCard(jsonRequest("/x", { ...nazgul, quantity: 20 }), p);
    await addCard(jsonRequest("/x", { ...sol, quantity: 4 }), p);
    expect(await counts(deck.id)).toEqual({ "Nazgûl": 9, "Sol Ring": 1 });
  });

  it("setting the count: nine Nazgûl, not ten; one Sol Ring, not two", async () => {
    const { deck, p } = await commanderDeck();
    await addCard(jsonRequest("/x", nazgul), p);
    await addCard(jsonRequest("/x", sol), p);
    await addCard(jsonRequest("/x", rats), p);
    const row = async (name: string) => (await prisma.poolCard.findFirstOrThrow({ where: { deckId: deck.id, name } })).id;
    const set = async (name: string, quantity: number) => setCard(jsonRequest("/x", { quantity }, "PATCH"), params({ id: deck.publicId!, cardId: String(await row(name)) }));
    expect((await set("Nazgûl", 9)).status).toBe(200);
    const ten = await set("Nazgûl", 10);
    expect(ten.status).toBe(409);
    expect(await ten.json()).toEqual({ error: "A deck can have up to 9 cards named Nazgûl." });
    const two = await set("Sol Ring", 2);
    expect(two.status).toBe(409);
    expect(await two.json()).toEqual({ error: "Commander decks allow only one copy of a non-basic card." });
    expect((await set("Relentless Rats", 35)).status).toBe(200);
    expect(await counts(deck.id)).toEqual({ "Nazgûl": 9, "Sol Ring": 1, "Relentless Rats": 35 });
    void p;
  });

  it("a decklist's \"9 Nazgûl\" comes in as nine, and a second import doesn't make eighteen", async () => {
    const { deck, p } = await commanderDeck();
    const list = { board: "deck", cards: [{ ...nazgul, quantity: 9 }, { ...sol, quantity: 4 }, { ...rats, quantity: 25 }, { ...mountain, quantity: 10 }] };
    const first = await importCards(jsonRequest("/x", list), p);
    expect(await first.json()).toMatchObject({ copies: 9 + 1 + 25 + 10 });
    expect(await counts(deck.id)).toEqual({ "Nazgûl": 9, "Sol Ring": 1, "Relentless Rats": 25, Mountain: 10 });
    await importCards(jsonRequest("/x", list), p);
    expect(await counts(deck.id)).toEqual({ "Nazgûl": 9, "Sol Ring": 1, "Relentless Rats": 50, Mountain: 20 });
  });
});

describe("a card's copies are counted over all its printings", () => {
  const img = (n: string) => `https://cards.scryfall.io/normal/front/a/b/${n}.jpg`;
  const sol = (id: string) => ({ scryfallId: id, name: "Sol Ring", imageUri: img(id), typeLine: "Artifact", manaCost: "{1}", oracleText: "{T}: Add {C}{C}." });
  const nazgul = (id: string) => ({ scryfallId: id, name: "Nazgûl", imageUri: img(id), typeLine: "Creature — Wraith Knight", manaCost: "{2}{B}", oracleText: "Deathtouch\nA deck can have up to nine cards named Nazgûl." });
  async function deckOf(format: string) {
    const user = await makeUser();
    await signIn(user);
    const deck = await prisma.deck.create({ data: { name: "Mine", userId: user.id, format, publicId: `p-${user.id}-${Math.random().toString(36).slice(2)}` } });
    return { deck, p: params({ id: deck.publicId! }) };
  }
  const rows = async (deckId: number) => (await prisma.poolCard.findMany({ where: { deckId }, orderBy: { id: "asc" } })).map((r) => [r.name, r.scryfallId, r.quantity, r.board]);

  it("another printing of a one-copy card isn't a second copy", async () => {
    const { deck, p } = await deckOf("commander");
    expect((await addCard(jsonRequest("/x", sol("sol-a")), p)).status).toBe(201);
    // It went in as a second Sol Ring: the rows are one for each printing.
    const again = await addCard(jsonRequest("/x", sol("sol-b")), p);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ scryfallId: "sol-a", quantity: 1 });
    expect(await rows(deck.id)).toEqual([["Sol Ring", "sol-a", 1, "pool"]]);
  });

  it("nine Nazgûl over all their art, not nine of each", async () => {
    const { deck, p } = await deckOf("commander");
    await addCard(jsonRequest("/x", { ...nazgul("art-1"), quantity: 5 }), p);
    await addCard(jsonRequest("/x", { ...nazgul("art-2"), quantity: 3 }), p);
    // One more fits, of the three asked for.
    await addCard(jsonRequest("/x", { ...nazgul("art-3"), quantity: 3 }), p);
    expect(await rows(deck.id)).toEqual([
      ["Nazgûl", "art-1", 5, "pool"],
      ["Nazgûl", "art-2", 3, "pool"],
      ["Nazgûl", "art-3", 1, "pool"],
    ]);
    // A tenth, of any art, has no room.
    expect((await addCard(jsonRequest("/x", nazgul("art-4")), p)).status).toBe(200);
    expect((await addCard(jsonRequest("/x", nazgul("art-1")), p)).status).toBe(201);
    expect((await rows(deck.id)).map((r) => r[2])).toEqual([5, 3, 1]);
    // Setting one row's count answers for the others too.
    const first = await prisma.poolCard.findFirstOrThrow({ where: { deckId: deck.id, scryfallId: "art-1" } });
    const set = (quantity: number) => setCard(jsonRequest("/x", { quantity }, "PATCH"), params({ id: deck.publicId!, cardId: String(first.id) }));
    expect((await set(6)).status).toBe(409);
    expect((await set(4)).status).toBe(200);
  });

  it("a pasted list doesn't add a printing of a card the deck has", async () => {
    const { deck, p } = await deckOf("commander");
    await addCard(jsonRequest("/x", sol("sol-a")), p);
    const res = await importCards(jsonRequest("/x", { board: "deck", cards: [{ ...sol("sol-b"), quantity: 1 }, { ...nazgul("art-1"), quantity: 6 }, { ...nazgul("art-2"), quantity: 6 }] }), p);
    expect(await res.json()).toMatchObject({ copies: 9 });
    // Sol Ring was in the pool: imported into the deck, it moves up, and stays one.
    expect(await rows(deck.id)).toEqual([
      ["Sol Ring", "sol-a", 1, "deck"],
      ["Nazgûl", "art-1", 6, "deck"],
      ["Nazgûl", "art-2", 3, "deck"],
    ]);
  });
});

describe("four copies in a sixty-card format", () => {
  const img = (n: string) => `https://cards.scryfall.io/normal/front/a/b/${n}.jpg`;
  const bolt = { scryfallId: "bolt", name: "Lightning Bolt", imageUri: img("bolt"), typeLine: "Instant", manaCost: "{R}", oracleText: "Lightning Bolt deals 3 damage to any target." };
  const lotus = { scryfallId: "lotus", name: "Black Lotus", imageUri: img("lotus"), typeLine: "Artifact", manaCost: "{0}", oracleText: "{T}, Sacrifice Black Lotus: Add three mana of any one color.", legalities: { vintage: "restricted", legacy: "banned" } };
  const island = { scryfallId: "island", name: "Island", imageUri: img("island"), typeLine: "Basic Land — Island", manaCost: "", oracleText: "({T}: Add {U}.)" };
  async function deckOf(format: string) {
    const user = await makeUser();
    await signIn(user);
    const deck = await prisma.deck.create({ data: { name: "Sixty", userId: user.id, format, publicId: `s-${user.id}-${Math.random().toString(36).slice(2)}` } });
    return { deck, p: params({ id: deck.publicId! }) };
  }
  const counts = async (deckId: number) => Object.fromEntries((await prisma.poolCard.findMany({ where: { deckId } })).map((r) => [r.name, r.quantity]));

  it("the fifth Lightning Bolt doesn't go in, by adding, by setting the count or by a list", async () => {
    const { deck, p } = await deckOf("modern");
    for (let i = 0; i < 6; i++) await addCard(jsonRequest("/x", bolt), p);
    await addCard(jsonRequest("/x", { ...island, quantity: 24 }), p);
    expect(await counts(deck.id)).toEqual({ "Lightning Bolt": 4, Island: 24 });
    const row = await prisma.poolCard.findFirstOrThrow({ where: { deckId: deck.id, name: "Lightning Bolt" } });
    const five = await setCard(jsonRequest("/x", { quantity: 5 }, "PATCH"), params({ id: deck.publicId!, cardId: String(row.id) }));
    expect(five.status).toBe(409);
    expect(await five.json()).toEqual({ error: "A modern deck can have up to 4 copies of a card." });
    await importCards(jsonRequest("/x", { cards: [{ ...bolt, quantity: 4 }] }), p);
    expect(await counts(deck.id)).toEqual({ "Lightning Bolt": 4, Island: 24 });
  });

  it("a deck that held more than four can come down, and an add doesn't cut it", async () => {
    const { deck, p } = await deckOf("modern");
    // From before there was a limit.
    const row = await prisma.poolCard.create({ data: { deckId: deck.id, scryfallId: "bolt", name: "Lightning Bolt", imageUri: img("bolt"), typeLine: "Instant", quantity: 6 } });
    const at = params({ id: deck.publicId!, cardId: String(row.id) });
    await addCard(jsonRequest("/x", bolt), p);
    expect(await counts(deck.id)).toEqual({ "Lightning Bolt": 6 });
    expect((await setCard(jsonRequest("/x", { quantity: 7 }, "PATCH"), at)).status).toBe(409);
    expect((await setCard(jsonRequest("/x", { quantity: 5 }, "PATCH"), at)).status).toBe(200);
    expect(await counts(deck.id)).toEqual({ "Lightning Bolt": 5 });
  });

  it("one of a card restricted in Vintage", async () => {
    const { deck, p } = await deckOf("vintage");
    await addCard(jsonRequest("/x", { ...lotus, quantity: 4 }), p);
    await addCard(jsonRequest("/x", lotus), p);
    expect(await counts(deck.id)).toEqual({ "Black Lotus": 1 });
    const row = await prisma.poolCard.findFirstOrThrow({ where: { deckId: deck.id } });
    const two = await setCard(jsonRequest("/x", { quantity: 2 }, "PATCH"), params({ id: deck.publicId!, cardId: String(row.id) }));
    expect(await two.json()).toEqual({ error: "Black Lotus is restricted in vintage: one copy." });
  });

  it("a draft deck takes as many as were opened", async () => {
    const { deck, p } = await deckOf("draft");
    await addCard(jsonRequest("/x", { ...bolt, quantity: 7 }), p);
    expect(await counts(deck.id)).toEqual({ "Lightning Bolt": 7 });
  });
});

describe("two commanders", () => {
  const img = (n: string) => `https://cards.scryfall.io/normal/front/a/b/${n}.jpg`;
  const card = (id: string, name: string) => ({ scryfallId: id, name, imageUri: img(id), typeLine: "Legendary Creature — Human", manaCost: "{1}{W}{B}", oracleText: "Partner (You can have two commanders if both have partner.)" });
  async function pairDeck() {
    const user = await makeUser();
    await signIn(user);
    const deck = await prisma.deck.create({ data: { name: "Blue Farm", userId: user.id, format: "commander", commander: "Tymna the Weaver + Kraum, Ludevic's Opus", publicId: `t-${user.id}-${Math.random().toString(36).slice(2)}` } });
    const p = params({ id: deck.publicId! });
    await addCard(jsonRequest("/x", card("tymna", "Tymna the Weaver")), p);
    await addCard(jsonRequest("/x", card("kraum", "Kraum, Ludevic's Opus")), p);
    await addCard(jsonRequest("/x", { ...card("sol", "Sol Ring"), typeLine: "Artifact", oracleText: "{T}: Add {C}{C}." }), p);
    return { deck, p };
  }
  const boards = async (deckId: number) => Object.fromEntries((await prisma.poolCard.findMany({ where: { deckId } })).map((r) => [r.name, r.board]));
  const idOf = async (deckId: number, name: string) => String((await prisma.poolCard.findFirstOrThrow({ where: { deckId, name } })).id);

  it("opening the deck puts both in it", async () => {
    const { deck, p } = await pairDeck();
    // Each was just another card in the pool: the pair's name isn't a card's.
    expect(await boards(deck.id)).toEqual({ "Tymna the Weaver": "pool", "Kraum, Ludevic's Opus": "pool", "Sol Ring": "pool" });
    await listCards(jsonRequest("/x"), p);
    expect(await boards(deck.id)).toEqual({ "Tymna the Weaver": "deck", "Kraum, Ludevic's Opus": "deck", "Sol Ring": "pool" });
  });

  it("neither can be removed, or moved to the pool", async () => {
    const { deck, p } = await pairDeck();
    await listCards(jsonRequest("/x"), p);
    for (const name of ["Tymna the Weaver", "Kraum, Ludevic's Opus"]) {
      const at = params({ id: deck.publicId!, cardId: await idOf(deck.id, name) });
      const moved = await setCard(jsonRequest("/x", { board: "pool" }, "PATCH"), at);
      expect(moved.status, name).toBe(409);
      expect((await removeCard(jsonRequest("/x", undefined, "DELETE"), at)).status, name).toBe(409);
    }
    // Any other card still can.
    const sol = params({ id: deck.publicId!, cardId: await idOf(deck.id, "Sol Ring") });
    expect((await removeCard(jsonRequest("/x", undefined, "DELETE"), sol)).status).toBe(204);
    expect(Object.keys(await boards(deck.id)).sort()).toEqual(["Kraum, Ludevic's Opus", "Tymna the Weaver"]);
  });
});

describe("a deck's bracket in the list, before any scan", () => {
  async function deckWith(format: string, deck: string[], pool: string[] = []) {
    const user = await makeUser();
    await signIn(user);
    const d = await prisma.deck.create({ data: { name: "Mine", userId: user.id, format, publicId: `b-${user.id}-${Math.random().toString(36).slice(2)}` } });
    const row = (name: string, board: string, i: number) => ({ deckId: d.id, scryfallId: `${d.id}-${board}-${i}`, name, imageUri: IMAGE, board });
    await prisma.poolCard.createMany({ data: [...deck.map((n, i) => row(n, "deck", i)), ...pool.map((n, i) => row(n, "pool", i))] });
    const mine = (await (await listDecks(jsonRequest("/api/decks"))).json()) as { name: string; bracket: number | null; scan: unknown }[];
    return mine[0]!;
  }
  const CHANGERS = ["Rhystic Study", "Cyclonic Rift", "Demonic Tutor", "Smothering Tithe", "The One Ring"];

  it("comes from the Game Changers on the decklist", async () => {
    primeGameChangerCache(CHANGERS);
    // None: Core. One to three: Upgraded. Four or more: Optimized.
    expect(await deckWith("commander", ["Sol Ring", "Island"])).toMatchObject({ bracket: 2, scan: null });
    expect(await deckWith("commander", ["Sol Ring", "Rhystic Study"])).toMatchObject({ bracket: 3 });
    expect(await deckWith("commander", ["Rhystic Study", "Cyclonic Rift", "Demonic Tutor", "The One Ring"])).toMatchObject({ bracket: 4 });
    // One only being considered isn't one the deck plays.
    expect(await deckWith("commander", ["Sol Ring"], ["Rhystic Study", "Cyclonic Rift"])).toMatchObject({ bracket: 2 });
    resetGameChangerCache();
  });

  it("is Commander's alone, and needs a list", async () => {
    primeGameChangerCache(CHANGERS);
    expect(await deckWith("modern", ["Rhystic Study"])).toMatchObject({ bracket: null });
    expect(await deckWith("commander", [])).toMatchObject({ bracket: null });
    resetGameChangerCache();
  });

  it("is left out while the Game Changer list isn't known", async () => {
    // A cold process (the lookup fails here: there's no network).
    resetGameChangerCache();
    expect(await deckWith("commander", ["Rhystic Study"])).toMatchObject({ bracket: null });
  });
});

describe("GET /api/decks?public=1", () => {
  // An ownerless deck (made before decks needed an account) with `count`
  // cards in its decklist, the commander first.
  async function ownerless(name: string, commander: string | null, count: number) {
    const deck = await prisma.deck.create({ data: { name, commander, publicId: `p-${Math.random().toString(36).slice(2)}` } });
    const names = [commander ?? "Forest", ...Array.from({ length: Math.max(0, count - 1) }, (_, i) => `Card ${i}`)];
    await prisma.poolCard.createMany({
      data: names.slice(0, count).map((n, i) => ({ deckId: deck.id, scryfallId: `${deck.id}-${i}`, name: n, imageUri: IMAGE, board: "deck", colorIdentity: "G" })),
    });
    return deck;
  }

  it("lists only the finished public brews", async () => {
    signOut();
    await ownerless("Toph Oppression", "Toph, the First Metalbender", 100);
    await ownerless("Kwia", "Kwia Vigorbloom", 1);
    await ownerless("Test Doran", "Doran, Besieged by Time", 100);
    await ownerless("aloy", null, 100);
    const res = await listDecks(jsonRequest("/api/decks?public=1"));
    const names = (await res.json()).map((d: { name: string }) => d.name);
    expect(names).toContain("Toph Oppression");
    expect(names).not.toContain("Kwia");
    expect(names).not.toContain("Test Doran");
    expect(names).not.toContain("aloy");
  });

  // The tile's picture: the commander's card, or with no commander the
  // first non-land card of the decklist (never a pool card, never a land).
  it("faces a deck with its commander, or its first non-land card", async () => {
    const user = await makeUser();
    await signIn(user);
    const img = (n: string) => `https://cards.scryfall.io/normal/front/a/b/${n}.jpg`;
    const led = await prisma.deck.create({ data: { name: "Led", commander: "Krenko, Mob Boss", userId: user.id, publicId: `l-${user.id}` } });
    const free = await prisma.deck.create({ data: { name: "Burn", format: "modern", userId: user.id, publicId: `b-${user.id}` } });
    await prisma.deck.create({ data: { name: "Empty", userId: user.id, publicId: `e-${user.id}` } });
    const card = (deckId: number, name: string, typeLine: string, board = "deck") => ({ deckId, scryfallId: `${deckId}-${name}`, name, imageUri: img(name), typeLine, board });
    await prisma.poolCard.createMany({
      data: [
        card(led.id, "Sol", "Artifact"),
        card(led.id, "Krenko, Mob Boss", "Legendary Creature — Goblin Warrior"),
        card(free.id, "Pooled", "Instant", "pool"),
        card(free.id, "Mountain", "Basic Land — Mountain"),
        card(free.id, "Bolt", "Instant"),
      ],
    });
    const decks: { name: string; cover: string | null }[] = await (await listDecks(jsonRequest("/api/decks"))).json();
    const cover = (name: string) => decks.find((d) => d.name === name)?.cover;
    expect(cover("Led")).toBe(img("Krenko, Mob Boss"));
    expect(cover("Burn")).toBe(img("Bolt"));
    expect(cover("Empty")).toBeNull();
  });

  it("still lists a signed-in player's own decks in full", async () => {
    const user = await makeUser();
    await signIn(user);
    await prisma.deck.create({ data: { name: "Just started", userId: user.id, publicId: `m-${user.id}` } });
    const res = await listDecks(jsonRequest("/api/decks"));
    expect((await res.json()).map((d: { name: string }) => d.name)).toEqual(["Just started"]);
  });
});

describe("archiving a deck", () => {
  const patch = (id: string, body: unknown) => patchDeck(jsonRequest(`/api/decks/${id}`, body, "PATCH"), params({ id }));

  it("puts it away and brings it back, and the list still sends it", async () => {
    const user = await makeUser();
    await signIn(user);
    const deck = await prisma.deck.create({ data: { name: "Shelved", userId: user.id, publicId: `a-${user.id}` } });
    await prisma.deck.create({ data: { name: "In use", userId: user.id, publicId: `u-${user.id}` } });

    const res = await patch(deck.publicId!, { archived: true });
    expect(res.status).toBe(200);
    const first = (await prisma.deck.findUnique({ where: { id: deck.id } }))!.archivedAt;
    expect(first).toBeInstanceOf(Date);
    // Asked again, it keeps the date it was first put away.
    await patch(deck.publicId!, { archived: true });
    expect((await prisma.deck.findUnique({ where: { id: deck.id } }))!.archivedAt).toEqual(first);

    // The iOS app deletes its copy of a deck that's missing from this list,
    // so an archived deck is still in it, marked.
    const listed: { name: string; archivedAt: string | null }[] = await (await listDecks(jsonRequest("/api/decks"))).json();
    expect(listed.map((d) => [d.name, Boolean(d.archivedAt)]).sort()).toEqual([["In use", false], ["Shelved", true]]);

    await patch(deck.publicId!, { archived: false });
    expect((await prisma.deck.findUnique({ where: { id: deck.id } }))!.archivedAt).toBeNull();
  });

  it("is its owner's to do: not a stranger's, and not for an ownerless deck", async () => {
    const owner = await makeUser();
    const mine = await prisma.deck.create({ data: { name: "Mine", userId: owner.id, publicId: `o-${owner.id}` } });
    const open = await prisma.deck.create({ data: { name: "Anyone's", userId: null, publicId: `p-${owner.id}` } });
    await signIn(await makeUser());
    expect((await patch(mine.publicId!, { archived: true })).status).toBe(404);
    // An ownerless public deck is in nobody's lists: nothing to change.
    expect((await patch(open.publicId!, { archived: true })).status).toBe(400);
    expect((await prisma.deck.findUnique({ where: { id: open.id } }))!.archivedAt).toBeNull();
    expect((await prisma.deck.findUnique({ where: { id: mine.id } }))!.archivedAt).toBeNull();
  });

  it("takes the deck out of where a card is", async () => {
    const user = await makeUser();
    await signIn(user);
    const card = (deckId: number, board = "deck") => ({ deckId, scryfallId: `sol-${deckId}`, name: "Sol Ring", imageUri: IMAGE, board });
    const used = await prisma.deck.create({ data: { name: "In use", userId: user.id, publicId: `cu-${user.id}` } });
    const shelved = await prisma.deck.create({ data: { name: "Shelved", userId: user.id, publicId: `cs-${user.id}`, archivedAt: new Date() } });
    await prisma.poolCard.createMany({ data: [card(used.id), card(shelved.id)] });

    const ask = async () => ((await (await cardInDecks(jsonRequest("/api/cards/decks?name=Sol%20Ring"))).json()).decks as { name: string }[]).map((d) => d.name);
    expect(await ask()).toEqual(["In use"]);
    await patch(shelved.publicId!, { archived: false });
    expect(await ask()).toEqual(["In use", "Shelved"]);
  });
});
