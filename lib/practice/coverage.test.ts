// The spells of a deck the table can't carry out by itself, as the match
// names them before it starts.

import { describe, expect, it } from "vitest";
import { unknownSpells } from "./coverage";
import type { CardBook, CardInfo } from "./types";
import CARDS from "./fixtures/hands.json";

const BOOK: CardBook = Object.fromEntries((CARDS as CardInfo[]).map((c) => [c.name.toLowerCase(), c]));
const deck = (...names: string[]) => names.map((name) => ({ name }));

describe("unknownSpells", () => {
  it("names the instants and sorceries the table knows nothing of, once each, A to Z", () => {
    const list = unknownSpells(deck("Lightning Bolt", "Counterspell", "Grim Tutor", "Dark Ritual", "Brainstorm", "Gush", "Fierce Guardianship", "Gush", "Chaos Warp"), BOOK);
    // A tutor, a ritual, a counterspell, burn and card draw are the table's to carry out.
    for (const known of ["Lightning Bolt", "Counterspell", "Grim Tutor", "Dark Ritual", "Brainstorm", "Fierce Guardianship"]) expect(list).not.toContain(known);
    expect(list).toEqual([...new Set(list)].sort((a, b) => a.localeCompare(b)));
  });

  it("leaves permanents and lands out: they're played, not carried out", () => {
    expect(unknownSpells(deck("Sol Ring", "Island", "Rhystic Study", "Krenko, Mob Boss", "Panharmonicon"), BOOK)).toEqual([]);
  });

  it("skips a card the book doesn't have", () => {
    expect(unknownSpells(deck("Not A Card"), BOOK)).toEqual([]);
  });
});
