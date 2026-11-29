import { describe, expect, it } from "vitest";
import { canBeCommander, copiesByText, copyLimit, copyLimitError, fitsIdentity, isBackground, singletonCapped } from "./format";

describe("canBeCommander", () => {
  it("takes legendary creatures, and cards that say so", () => {
    expect(canBeCommander("Legendary Creature — Goblin Warrior")).toBe(true);
    expect(canBeCommander("Legendary Planeswalker — Teferi", "Teferi, Temporal Archmage can be your commander.")).toBe(true);
    expect(canBeCommander("Legendary Creature — Human Wizard // Legendary Planeswalker — Jace")).toBe(true);
  });
  it("refuses a non-legendary creature, and non-creature legends", () => {
    expect(canBeCommander("Creature — Avatar")).toBe(false); // Avatar of Burgeoning Echoes
    expect(canBeCommander("Legendary Artifact")).toBe(false);
    expect(canBeCommander("Legendary Enchantment — Background")).toBe(false);
    expect(isBackground("Legendary Enchantment — Background")).toBe(true);
  });
});

describe("fitsIdentity", () => {
  it("checks every colour of the card against the commander's", () => {
    expect(fitsIdentity("UB", "UBR")).toBe(true);
    expect(fitsIdentity("G", "UB")).toBe(false);
    expect(fitsIdentity("", "R")).toBe(true);
    expect(fitsIdentity(null, "R")).toBe(true);
  });
});

// Scryfall's text.
const NAZGUL = "Deathtouch\nWhen Nazgûl enters, the Ring tempts you.\nWhenever the Ring tempts you, put a +1/+1 counter on each Wraith you control.\nA deck can have up to nine cards named Nazgûl.";
const DWARVES = "Seven Dwarves gets +1/+1 for each other creature named Seven Dwarves you control.\nA deck can have up to seven cards named Seven Dwarves.";
const RATS = "Relentless Rats gets +1/+1 for each other creature on the battlefield named Relentless Rats.\nA deck can have any number of cards named Relentless Rats.";
const APPROACH = "Dragon's Approach deals 3 damage to each opponent. You may exile Dragon's Approach and four cards named Dragon's Approach from your graveyard. If you do, search your library for a Dragon creature card, put it onto the battlefield, then shuffle.\nA deck can have any number of cards named Dragon's Approach.";

describe("how many copies a deck may hold", () => {
  it("reads the limit a card names for itself", () => {
    expect(copiesByText(NAZGUL)).toBe(9);
    expect(copiesByText(DWARVES)).toBe(7);
    expect(copiesByText(RATS)).toBe(Infinity);
    expect(copiesByText(APPROACH)).toBe(Infinity);
    expect(copiesByText("{T}: Add {C}{C}.")).toBeNull();
    expect(copiesByText(null)).toBeNull();
    // A card that only talks about cards with a name isn't one of these.
    expect(copiesByText("Search your library for any number of cards named Kindle.")).toBeNull();
  });

  it("commander is one of each, but for basics and the cards that say otherwise", () => {
    expect(copyLimit("commander", "Artifact", "{T}: Add {C}{C}.")).toBe(1);
    expect(copyLimit("commander", "Basic Land — Mountain", "({T}: Add {R}.)")).toBe(Infinity);
    expect(copyLimit("commander", "Creature — Wraith Knight", NAZGUL)).toBe(9);
    expect(copyLimit("commander", "Creature — Dwarf", DWARVES)).toBe(7);
    expect(copyLimit("Commander", "Creature — Rat", RATS)).toBe(Infinity);
    // Nazgûl was capped at one: the rule only knew the type line.
    expect(singletonCapped("commander", "Creature — Wraith Knight", NAZGUL)).toBe(false);
    expect(singletonCapped("commander", "Creature — Rat", RATS)).toBe(false);
    expect(singletonCapped("commander", "Artifact", "{T}: Add {C}{C}.")).toBe(true);
    expect(singletonCapped("commander", "Artifact")).toBe(true);
  });

  it("other formats aren't capped here, but a card keeps its own limit", () => {
    expect(copyLimit("modern", "Artifact", "{T}: Add {C}{C}.")).toBe(Infinity);
    expect(singletonCapped("modern", "Artifact")).toBe(false);
    expect(copyLimit("modern", "Creature — Wraith Knight", NAZGUL)).toBe(9);
  });

  it("says why a count is too many", () => {
    const nazgul = { name: "Nazgûl", typeLine: "Creature — Wraith Knight", oracleText: NAZGUL };
    expect(copyLimitError("commander", nazgul, 9)).toBeNull();
    expect(copyLimitError("commander", nazgul, 10)).toBe("A deck can have up to 9 cards named Nazgûl.");
    expect(copyLimitError("commander", { name: "Sol Ring", typeLine: "Artifact", oracleText: "{T}: Add {C}{C}." }, 2)).toBe("Commander decks allow only one copy of a non-basic card.");
    expect(copyLimitError("commander", { name: "Relentless Rats", typeLine: "Creature — Rat", oracleText: RATS }, 40)).toBeNull();
    expect(copyLimitError("commander", { name: "Mountain", typeLine: "Basic Land — Mountain" }, 30)).toBeNull();
  });
});
