// Before the first turn: a card of the opening hand that may begin the game
// on the battlefield (rule 103.6). With Scryfall's text: Gemstone Caverns
// and a Leyline (fixtures/openers.json), the rest from fixtures/hands.json.

import { describe, expect, it } from "vitest";
import { openerOf } from "./cards";
import { aiOpeners, askOpener, availableMana, choiceTargets, declineChoice, newGame, openersOf, resolveChoice, startTurn, type DeckCard } from "./game";
import type { CardBook, CardInfo, PracticeGame } from "./types";
import HANDS from "./fixtures/hands.json";
import OPENERS from "./fixtures/openers.json";

const BOOK: CardBook = Object.fromEntries([...(HANDS as CardInfo[]), ...(OPENERS as CardInfo[])].map((c) => [c.name.toLowerCase(), c]));
const of = (name: string) => BOOK[name.toLowerCase()]!;
const deck = (...names: string[]): DeckCard[] => names.map((name) => ({ name, imageUri: "", typeLine: of(name).typeLine }));
const keep = <T,>(a: T[]) => [...a];

/** Both hands as given, before the first turn. */
function before(o: { you?: string[]; opp?: string[]; first?: "you" | "opp" }): PracticeGame {
  const g = newGame({
    you: { cards: deck(...(o.you ?? []), ...Array(20).fill("Island")) },
    opp: { cards: deck(...(o.opp ?? []), ...Array(20).fill("Swamp")) },
    commanderGame: false,
    first: o.first ?? "opp",
    shuffle: keep,
  });
  for (const seat of ["you", "opp"] as const) {
    const pool = [...g.sides[seat].hand, ...g.sides[seat].library];
    const hand = (o[seat] ?? []).map((n) => pool.splice(pool.findIndex((c) => c.name === n), 1)[0]!);
    g.sides[seat] = { ...g.sides[seat], hand, library: pool };
  }
  return g;
}
const hand = (g: PracticeGame, seat: "you" | "opp") => g.sides[seat].hand.map((c) => c.name);
const field = (g: PracticeGame, seat: "you" | "opp") => g.sides[seat].battlefield.map((c) => c.name);
const idOf = (g: PracticeGame, seat: "you" | "opp", name: string) => [...g.sides[seat].hand, ...g.sides[seat].battlefield].find((c) => c.name === name)!.iid;
const said = (g: PracticeGame) => g.log.map((l) => l.text);
const colours = (g: PracticeGame, name: string) => availableMana(g, "you", BOOK).find((s) => s.name === name)?.colors.slice().sort().join("") ?? null;

describe("what the cards say", () => {
  it("Gemstone Caverns: not for the starting player, a luck counter, a card exiled", () => {
    expect(openerOf(of("Gemstone Caverns"))).toEqual({ notFirst: true, luck: true, exile: true });
  });
  it("a Leyline: just that", () => {
    expect(openerOf(of("Leyline of Anticipation"))).toEqual({ notFirst: false, luck: false, exile: false });
  });
  it("any other card: no", () => {
    for (const n of ["Island", "Sol Ring", "Thassa's Oracle", "Mox Diamond"]) expect(openerOf(of(n)), n).toBeNull();
  });
});

describe("Gemstone Caverns in your opening hand", () => {
  const yours = ["Gemstone Caverns", "Island", "Sol Ring", "Counterspell", "Thassa's Oracle", "Brainstorm", "Gush"];

  it("is asked about when you aren't first: any other card of the hand pays for it", () => {
    const g = askOpener(before({ you: yours, first: "opp" }), BOOK);
    expect(g.choice).toMatchObject({ kind: "begin", source: "Gemstone Caverns", exile: true, decline: "Keep it in hand" });
    expect(choiceTargets(g, BOOK).map((i) => g.sides.you.hand.find((c) => c.iid === i)!.name)).toEqual(yours.slice(1));

    const done = resolveChoice(g, idOf(g, "you", "Gush"), BOOK);
    expect(done.choice).toBeFalsy();
    expect(field(done, "you")).toEqual(["Gemstone Caverns"]);
    expect(done.sides.you.battlefield[0]).toMatchObject({ luck: true, tapped: false });
    expect(done.sides.you.exile.map((c) => c.name)).toEqual(["Gush"]);
    expect(hand(done, "you")).toEqual(["Island", "Sol Ring", "Counterspell", "Thassa's Oracle", "Brainstorm"]);
    expect(said(done)).toContain("You begin the game with Gemstone Caverns on the battlefield, with a luck counter, and exile Gush.");
    // It wasn't played: the land for the turn is still yours.
    expect(done.landPlayed).toBe(false);
  });

  it("with its counter it makes any colour; played as a land it makes only {C}", () => {
    const g = askOpener(before({ you: yours, first: "opp" }), BOOK);
    const begun = startTurn(resolveChoice(g, idOf(g, "you", "Gush"), BOOK), BOOK);
    for (const c of "WUBRG") expect(colours(begun, "Gemstone Caverns"), c).toContain(c);
    // The same land with no counter (it came down as the turn's land).
    const plain = structuredClone(begun);
    plain.sides.you.battlefield = plain.sides.you.battlefield.map((c) => ({ ...c, luck: undefined }));
    expect(colours(plain, "Gemstone Caverns")).toBe("C");
  });

  it("isn't offered to the starting player", () => {
    const g = before({ you: yours, first: "you" });
    expect(openersOf(g, "you", BOOK)).toEqual([]);
    expect(askOpener(g, BOOK)).toBe(g);
  });

  it("can stay in your hand", () => {
    const g = askOpener(before({ you: yours, first: "opp" }), BOOK);
    const kept = declineChoice(g, BOOK);
    expect(kept.choice).toBeFalsy();
    expect(hand(kept, "you")).toEqual(yours);
    expect(field(kept, "you")).toEqual([]);
  });
});

describe("a Leyline in your opening hand", () => {
  it("begins on the battlefield for nothing, first player or not", () => {
    for (const first of ["you", "opp"] as const) {
      const g = askOpener(before({ you: ["Leyline of Anticipation", "Island", "Sol Ring"], first }), BOOK);
      expect(g.choice).toMatchObject({ kind: "begin", source: "Leyline of Anticipation", exile: false });
      // The pick is the card itself.
      expect(choiceTargets(g, BOOK)).toEqual([idOf(g, "you", "Leyline of Anticipation")]);
      const done = resolveChoice(g, idOf(g, "you", "Leyline of Anticipation"), BOOK);
      expect(field(done, "you")).toEqual(["Leyline of Anticipation"]);
      expect(hand(done, "you")).toEqual(["Island", "Sol Ring"]);
      expect(said(done)).toContain("You begin the game with Leyline of Anticipation on the battlefield.");
    }
  });

  it("each such card is asked about once, one after the other", () => {
    let g = askOpener(before({ you: ["Leyline of Anticipation", "Gemstone Caverns", "Island", "Sol Ring"], first: "opp" }), BOOK);
    expect(g.choice?.source).toBe("Leyline of Anticipation");
    g = declineChoice(g, BOOK);
    // Left in hand, and not asked about again: on to the Caverns.
    expect(g.choice).toMatchObject({ source: "Gemstone Caverns", exile: true });
    // The Leyline it kept can be the card exiled.
    g = resolveChoice(g, idOf(g, "you", "Leyline of Anticipation"), BOOK);
    expect(g.choice).toBeFalsy();
    expect(field(g, "you")).toEqual(["Gemstone Caverns"]);
    expect(hand(g, "you")).toEqual(["Island", "Sol Ring"]);
  });
});

describe("the opponent's own", () => {
  it("begins with its Leyline, and with Gemstone Caverns for the card it can best spare", () => {
    const g = aiOpeners(before({ opp: ["Gemstone Caverns", "Leyline of Anticipation", "Swamp", "Sol Ring", "Thassa's Oracle", "Grim Tutor", "Shivan Dragon"], first: "you" }), BOOK);
    expect(field(g, "opp").sort()).toEqual(["Gemstone Caverns", "Leyline of Anticipation"]);
    // Not its way to win, its tutor or its rock: the body it would cast last.
    expect(g.sides.opp.exile.map((c) => c.name)).toEqual(["Shivan Dragon"]);
    expect(g.sides.opp.battlefield.find((c) => c.name === "Gemstone Caverns")).toMatchObject({ luck: true });
    expect(said(g)).toContain("The opponent begins the game with Gemstone Caverns on the battlefield, with a luck counter, and exiles Shivan Dragon.");
    expect(g.choice).toBeFalsy();
  });

  it("keeps the Caverns in hand when it's first, or with nothing it can spare", () => {
    const first = before({ opp: ["Gemstone Caverns", "Swamp", "Shivan Dragon"], first: "opp" });
    expect(aiOpeners(first, BOOK)).toBe(first);
    const tight = aiOpeners(before({ opp: ["Gemstone Caverns", "Swamp", "Thassa's Oracle", "Grim Tutor", "Rhystic Study"], first: "you" }), BOOK);
    expect(field(tight, "opp")).toEqual([]);
    expect(hand(tight, "opp")).toContain("Gemstone Caverns");
  });
});
