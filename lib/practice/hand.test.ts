// The read of an opening hand, with Scryfall's text (fixtures/hands.json).

import { describe, expect, it } from "vitest";
import type { PlayCard } from "../playtest";
import { deckColorsOf, readHand } from "./hand";
import type { CardBook, CardInfo } from "./types";
import CARDS from "./fixtures/hands.json";

// Not in the fixture: its text as printed.
const CHALICE: CardInfo = {
  name: "Everflowing Chalice",
  imageUri: "",
  typeLine: "Artifact",
  manaCost: "{0}",
  manaValue: 0,
  oracleText: "Multikicker {2}\nThis artifact enters with a charge counter on it for each time it was kicked.\n{T}: Add {C} for each charge counter on this artifact.",
  power: null,
  toughness: null,
  keywords: ["Multikicker"],
  producedMana: ["C"],
};
const BOOK: CardBook = Object.fromEntries([...(CARDS as CardInfo[]), CHALICE].map((c) => [c.name.toLowerCase(), c]));
let iid = 1;
const hand = (...names: string[]): PlayCard[] =>
  names.map((name) => {
    const c = BOOK[name.toLowerCase()];
    if (!c) throw new Error(`no card ${name}`);
    return { iid: iid++, name, imageUri: "", typeLine: c.typeLine, tapped: false, commander: false };
  });
const read = (names: string[], colors?: string[]) => readHand(hand(...names), BOOK, colors);

describe("an opening hand", () => {
  it("with no lands casts nothing, however cheap its spells are", () => {
    // Seven cheap cards and no land: another table called this "6 plays by
    // turn 3".
    const r = read(["Thassa's Oracle", "Spectral Sailor", "Grim Tutor", "Duskmantle Guildmage", "Gush", "Dismember", "Fierce Guardianship"], ["U", "B"]);
    expect(r).toMatchObject({ cards: 7, lands: 0, ramp: 0, plays: 0, colors: [], call: "mulligan", title: "Mulligan" });
    expect(r.why).toBe("No lands in this hand.");
  });

  it("counts what its own mana casts in three turns", () => {
    // Turn 1: a land, Sol Ring, and the Signet off the Ring. Turn 2: the
    // second land, Counterspell and Rhystic Study. Turn 3: the Oracle.
    const r = read(["Island", "Underground Sea", "Sol Ring", "Arcane Signet", "Counterspell", "Rhystic Study", "Thassa's Oracle"], ["U", "B"]);
    expect(r).toMatchObject({ lands: 2, ramp: 2, plays: 5, colors: ["U", "B"], missing: null, call: "keep", title: "A keep" });
    expect(r.why).toBe("Two lands and 5 cards to cast in the first three turns.");
  });

  it("two lands under a hand of four-drops is a close call", () => {
    const r = read(["Ashnod's Altar", "Panharmonicon", "Chandra's Ignition", "Chaos Warp", "Solemn Simulacrum", "Mountain", "Mountain"], ["R"]);
    // Ashnod's Altar needs a creature: it isn't mana here. Solemn Simulacrum is ramp, at four.
    expect(r).toMatchObject({ lands: 2, ramp: 1, plays: 0, colors: ["R"], call: "close", title: "Close call" });
    expect(r.why).toBe("Two lands and little to cast early. It needs land draws.");
  });

  it("three lands and plays is a keep, and says how many", () => {
    const r = read(["Mountain", "Mountain", "Mountain", "Skirk Prospector", "Goblin Matron", "Krenko, Mob Boss", "Shivan Dragon"], ["R"]);
    // Prospector on one, Matron on three: Krenko waits for a fourth land.
    expect(r).toMatchObject({ lands: 3, plays: 2, call: "keep" });
    expect(r.why).toBe("Three lands and 2 cards to cast in the first three turns.");
  });

  it("lands with nothing to cast before turn four is a slow keep", () => {
    const r = read(["Forest", "Forest", "Forest", "Forest", "Craterhoof Behemoth", "Avenger of Zendikar", "Panharmonicon"], ["G"]);
    expect(r).toMatchObject({ lands: 4, plays: 0, call: "keep" });
    expect(r.why).toBe("Four lands, with nothing to cast before turn four. A slow start.");
  });
});

describe("one land", () => {
  it("is a mulligan", () => {
    const r = read(["Island", "Counterspell", "Rhystic Study", "Thassa's Oracle", "Brainstorm", "Gush", "Spectral Sailor"], ["U"]);
    expect(r).toMatchObject({ lands: 1, call: "mulligan" });
    expect(r.why).toBe("One land. It needs two more to arrive on time.");
  });

  it("is a close call when fast mana carries it", () => {
    // Swamp, Sol Ring, Lotus Petal: Grim Tutor and the Oracle on turn one or two.
    const r = read(["Swamp", "Sol Ring", "Lotus Petal", "Dark Ritual", "Grim Tutor", "Thassa's Oracle", "Brainstorm"], ["U", "B"]);
    expect(r).toMatchObject({ lands: 1, ramp: 3, call: "close" });
    expect(r.plays).toBeGreaterThanOrEqual(3);
    expect(r.why).toBe("One land, carried by fast mana. It needs a second land soon.");
  });

  it("at five cards is kept: four would be worse", () => {
    const r = read(["Island", "Counterspell", "Rhystic Study", "Thassa's Oracle", "Brainstorm"], ["U"]);
    expect(r).toMatchObject({ cards: 5, lands: 1, call: "close" });
    expect(r.why).toBe("One land. A hand of four would be worse.");
  });
});

describe("too many lands", () => {
  it("six and a spell is a mulligan", () => {
    const r = read(["Island", "Island", "Swamp", "Swamp", "Underground Sea", "Watery Grave", "Counterspell"], ["U", "B"]);
    expect(r).toMatchObject({ lands: 6, call: "mulligan" });
    expect(r.why).toBe("Six lands and one spell. Too little to do.");
  });

  it("five and two spells is a close call", () => {
    const r = read(["Island", "Island", "Swamp", "Swamp", "Underground Sea", "Counterspell", "Grim Tutor"], ["U", "B"]);
    expect(r).toMatchObject({ lands: 5, plays: 2, call: "close" });
    expect(r.why).toBe("Five lands and two spells. It won’t stumble, and it won’t do much.");
  });
});

describe("colours", () => {
  it("lands that make none of what the spells ask for", () => {
    const r = read(["Mountain", "Mountain", "Mountain", "Counterspell", "Rhystic Study", "Thassa's Oracle", "Lightning Bolt"], ["U", "R"]);
    expect(r).toMatchObject({ lands: 3, colors: ["R"], missing: { color: "U", cards: 3 }, plays: 1, call: "close" });
    expect(r.why).toBe("Nothing here makes blue, and 3 of these cards need it.");
  });

  it("a fetch land finds the deck's colours", () => {
    const r = read(["Polluted Delta", "Verdant Catacombs", "Duskmantle Guildmage", "Counterspell", "Grim Tutor", "Spectral Sailor", "Dismember"], ["U", "B"]);
    expect(r).toMatchObject({ lands: 2, colors: ["U", "B"], missing: null, call: "keep" });
  });

  it("a hybrid or a Phyrexian pip isn't a colour the hand is missing", () => {
    // Dismember's black pips can be paid with life; Gitaxian Probe is free.
    const r = read(["Mountain", "Mountain", "Mountain", "Dismember", "Gitaxian Probe", "Lightning Bolt", "Chaos Warp"], ["R"]);
    expect(r).toMatchObject({ missing: null, plays: 4, call: "keep" });
  });

  it("the deck's colours come from its costs", () => {
    expect(deckColorsOf(hand("Counterspell", "Grim Tutor", "Sol Ring", "Island", "Lightning Bolt"), BOOK)).toEqual(["U", "B", "R"]);
  });
});

describe("how the first turns are played", () => {
  it("a ritual is cast for a spell, and isn't a play by itself", () => {
    const alone = read(["Swamp", "Swamp", "Dark Ritual", "Craterhoof Behemoth", "Avenger of Zendikar", "Shivan Dragon", "Panharmonicon"], ["B", "G", "R"]);
    expect(alone).toMatchObject({ ramp: 1, plays: 1 });
    // Panharmonicon, on turn two off the ritual. The ritual itself isn't counted.
    const one = read(["Swamp", "Dark Ritual", "Grim Tutor", "Craterhoof Behemoth", "Avenger of Zendikar", "Shivan Dragon", "Island"], ["U", "B", "G", "R"]);
    expect(one).toMatchObject({ ramp: 1, plays: 1 });
    const none = read(["Swamp", "Dark Ritual", "Craterhoof Behemoth", "Avenger of Zendikar", "Shivan Dragon", "Island", "Forest"], ["U", "B", "G", "R"]);
    expect(none).toMatchObject({ ramp: 1, plays: 0 });
  });

  it("a Spirit Guide is mana from the hand", () => {
    // Two Mountains and the Guide: Chaos Warp on turn two.
    const r = read(["Mountain", "Mountain", "Simian Spirit Guide", "Chaos Warp", "Shivan Dragon", "Chandra's Ignition", "Panharmonicon"], ["R"]);
    expect(r).toMatchObject({ ramp: 1, plays: 1 });
  });

  it("a land fetched by a spell is a land the turn after", () => {
    // Rampant Growth on two, so three lands on turn three: Cultivate.
    const r = read(["Forest", "Forest", "Rampant Growth", "Cultivate", "Shivan Dragon", "Craterhoof Behemoth", "Avenger of Zendikar"], ["G", "R"]);
    expect(r).toMatchObject({ lands: 2, ramp: 2, plays: 2, call: "keep" });
  });

  it("a mana creature taps the turn after it's cast, a rock the same turn", () => {
    // Llanowar Elves on one; on two, two lands and the Elves: Goblin Matron's three.
    const elves = read(["Forest", "Mountain", "Llanowar Elves", "Goblin Matron", "Shivan Dragon", "Craterhoof Behemoth", "Avenger of Zendikar"], ["G", "R"]);
    expect(elves.plays).toBe(2);
    // Worn Powerstone enters tapped: cast on three, it pays for nothing that turn.
    const stone = read(["Mountain", "Mountain", "Mountain", "Worn Powerstone", "Shivan Dragon", "Chandra's Ignition", "Panharmonicon"], ["R"]);
    expect(stone.plays).toBe(1);
  });

  it("mana \"for each\" of something is nothing on an empty table", () => {
    // The Chalice is cast for nothing and makes nothing: Sol Ring stays in hand.
    const r = read(["Everflowing Chalice", "Sol Ring", "Counterspell", "Rhystic Study", "Thassa's Oracle", "Brainstorm", "Gush"], ["U"]);
    expect(r).toMatchObject({ lands: 0, ramp: 2, plays: 1, call: "mulligan" });
    expect(r.why).toBe("No lands in this hand. Fast mana alone won’t carry it.");
  });

  it("a tapped land goes down on a turn with nothing to cast", () => {
    // Temple on one (nothing to cast), Mountain on two: Bolt and the Prospector, then the Matron on three.
    const r = read(["Temple of Malice", "Mountain", "Mountain", "Lightning Bolt", "Skirk Prospector", "Goblin Matron", "Shivan Dragon"], ["R"]);
    expect(r.plays).toBe(3);
  });
});
