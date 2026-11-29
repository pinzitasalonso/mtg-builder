import { describe, expect, it } from "vitest";
import { jsonRequest, makeUser, params, prisma, signIn, signOut } from "@/test/db";
import { GET as listDecks, POST as createDeck } from "@/app/api/decks/route";
import { POST as addCard } from "@/app/api/decks/[id]/cards/route";
import { PATCH as setCard } from "@/app/api/decks/[id]/cards/[cardId]/route";
import { POST as importCards } from "@/app/api/decks/[id]/cards/bulk/route";
import { CARD_TEXT_MAX } from "@/lib/api";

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
