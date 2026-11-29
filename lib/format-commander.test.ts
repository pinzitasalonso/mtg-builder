import { describe, expect, it } from "vitest";
import { canBeCommander, canPair, commanderNames, copiesByText, copyLimit, copyLimitError, deckSizeOf, fitsIdentity, isBackground, isCommanderName, pairProblem, pairings, singletonCapped } from "./format";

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

// Scryfall's type lines and text.
const CARDS = {
  grist: { name: "Grist, the Hunger Tide", typeLine: "Legendary Planeswalker — Grist", oracleText: "As long as Grist isn't on the battlefield, it's a 1/1 Insect creature in addition to its other types.\n+1: Create a 1/1 black and green Insect creature token, then mill a card." },
  parhelion: { name: "Parhelion II", typeLine: "Legendary Artifact — Vehicle", oracleText: "Flying, first strike, vigilance\nWhenever Parhelion II attacks, create two 4/4 white Angel creature tokens with flying and vigilance that are attacking.\nCrew 4 (Tap any number of creatures you control with total power 4 or more: This Vehicle becomes an artifact creature until end of turn.)" },
  seriema: { name: "The Seriema", typeLine: "Legendary Artifact — Spacecraft", oracleText: "When The Seriema enters, search your library for a legendary creature card, reveal it, put it into your hand, then shuffle.\nStation (Tap another creature you control: Put charge counters equal to its power on this Spacecraft. Station only as a sorcery. It's an artifact creature at 7+.)\n7+ | Flying\nOther tapped legendary creatures you control have indestructible." },
  elevator: { name: "The Eternity Elevator", typeLine: "Legendary Artifact — Spacecraft", oracleText: "{T}: Add {C}{C}{C}.\nStation (Tap another creature you control: Put charge counters equal to its power on this Spacecraft. Station only as a sorcery.)\n20+ | {T}: Add X mana of any one color, where X is the number of charge counters on The Eternity Elevator." },
  tymna: { name: "Tymna the Weaver", typeLine: "Legendary Creature — Human Cleric", oracleText: "Lifelink\nAt the beginning of each of your postcombat main phases, you may pay X life, where X is the number of opponents that were dealt combat damage this turn. If you do, draw X cards.\nPartner (You can have two commanders if both have partner.)" },
  rograkh: { name: "Rograkh, Son of Rohgahh", typeLine: "Legendary Creature — Kobold Warrior", oracleText: "First strike, menace, trample\nPartner (You can have two commanders if both have partner.)" },
  jeska: { name: "Jeska, Thrice Reborn", typeLine: "Legendary Planeswalker — Jeska", oracleText: "Jeska enters with a loyalty counter on her for each time you've cast a commander from the command zone this game.\n0: Choose target creature.\nJeska, Thrice Reborn can be your commander.\nPartner" },
  pir: { name: "Pir, Imaginative Rascal", typeLine: "Legendary Creature — Human", oracleText: "Partner with Toothy, Imaginary Friend (When this creature enters, target player may put Toothy into their hand from their library, then shuffle.)\nIf one or more counters would be put on a permanent your team controls, that many plus one of each of those kinds of counters are put on that permanent instead." },
  toothy: { name: "Toothy, Imaginary Friend", typeLine: "Legendary Creature — Illusion", oracleText: "Partner with Pir, Imaginative Rascal (When this creature enters, target player may put Pir into their hand from their library, then shuffle.)\nWhenever you draw a card, put a +1/+1 counter on Toothy." },
  wilson: { name: "Wilson, Refined Grizzly", typeLine: "Legendary Creature — Bear Warrior", oracleText: "This spell can't be countered.\nReach, vigilance, trample\nWard {2}\nChoose a Background (You can have a Background as a second commander.)" },
  giants: { name: "Raised by Giants", typeLine: "Legendary Enchantment — Background", oracleText: "Commander creatures you own have base power and toughness 10/10 and are Giants in addition to their other types." },
  doctor: { name: "The Tenth Doctor", typeLine: "Legendary Creature — Time Lord Doctor", oracleText: "Allons-y! — Whenever you attack, exile cards from the top of your library until you exile a nonland card." },
  rose: { name: "Rose Tyler", typeLine: "Legendary Creature — Human", oracleText: "Rose Tyler gets +1/+1 for each time counter on it.\nDoctor's companion (You can have two commanders if the other is the Doctor.)" },
  atreus: { name: "Atreus, Impulsive Son", typeLine: "Legendary Creature — God Archer", oracleText: "Reach\n{3}, {T}: Draw a card for each experience counter you have, then discard a card.\nPartner—Father & son (You can have two commanders if both have this ability.)" },
  father: { name: "Kratos, Stoic Father", typeLine: "Legendary Creature — God Warrior", oracleText: "Vigilance\nPartner—Father & son (You can have two commanders if both have this ability.)" },
  ellie: { name: "Ellie, Brick Master", typeLine: "Legendary Creature — Human Survivor", oracleText: "Distract the Horde — Whenever a player attacks one of your opponents, that attacking player creates a tapped 1/1 black Fungus Zombie creature token.\nPartner—Survivors (You can have two commanders if both have this ability.)" },
  krenko: { name: "Krenko, Mob Boss", typeLine: "Legendary Creature — Goblin Warrior", oracleText: "{T}: Create X 1/1 red Goblin creature tokens, where X is the number of Goblins you control." },
};

describe("who can lead a deck", () => {
  it("a legendary Vehicle, and a legendary Spacecraft that has power and toughness", () => {
    // The rule since Edge of Eternities (2025). They were refused as "a Legendary Artifact — Vehicle".
    expect(canBeCommander(CARDS.parhelion.typeLine, CARDS.parhelion.oracleText)).toBe(true);
    expect(canBeCommander(CARDS.seriema.typeLine, CARDS.seriema.oracleText)).toBe(true);
    // No power and toughness: its Station never makes it a creature.
    expect(canBeCommander(CARDS.elevator.typeLine, CARDS.elevator.oracleText)).toBe(false);
    // Not a legend.
    expect(canBeCommander("Artifact — Vehicle", "Crew 1")).toBe(false);
  });

  it("a planeswalker that is a creature off the battlefield (Grist), or that says so", () => {
    expect(canBeCommander(CARDS.grist.typeLine, CARDS.grist.oracleText)).toBe(true);
    expect(canBeCommander(CARDS.jeska.typeLine, CARDS.jeska.oracleText)).toBe(true);
    expect(canBeCommander("Legendary Planeswalker — Jace", "+2: Look at the top card of target player's library.")).toBe(false);
  });
});

describe("two commanders", () => {
  it("the field holds one name, or two as \"A + B\"", () => {
    expect(commanderNames("Krenko, Mob Boss")).toEqual(["Krenko, Mob Boss"]);
    expect(commanderNames("Tymna the Weaver + Kraum, Ludevic's Opus")).toEqual(["Tymna the Weaver", "Kraum, Ludevic's Opus"]);
    expect(commanderNames("  ")).toEqual([]);
    expect(commanderNames(null)).toEqual([]);
  });

  it("each of the two is the commander", () => {
    const pair = "Tymna the Weaver + Kraum, Ludevic's Opus";
    expect(isCommanderName(pair, "Tymna the Weaver")).toBe(true);
    expect(isCommanderName(pair, "kraum, ludevic's opus")).toBe(true);
    expect(isCommanderName(pair, "Sol Ring")).toBe(false);
    expect(isCommanderName("Krenko, Mob Boss", "Krenko, Mob Boss")).toBe(true);
    expect(isCommanderName(null, "Krenko, Mob Boss")).toBe(false);
    // A double-faced commander, named by its front face on either side.
    expect(isCommanderName("Ral, Monsoon Mage", "Ral, Monsoon Mage // Ral, Leyline Prodigy")).toBe(true);
    expect(isCommanderName("Ral, Monsoon Mage // Ral, Leyline Prodigy", "Ral, Monsoon Mage")).toBe(true);
  });

  it("reads how a card pairs", () => {
    expect(pairings(CARDS.tymna)).toEqual([{ kind: "partner" }]);
    expect(pairings(CARDS.jeska)).toEqual([{ kind: "partner" }]);
    expect(pairings(CARDS.pir)).toEqual([{ kind: "with", name: "toothy, imaginary friend" }]);
    expect(pairings(CARDS.atreus)).toEqual([{ kind: "group", group: "father & son" }]);
    expect(pairings(CARDS.wilson)).toEqual([{ kind: "chooser" }]);
    expect(pairings(CARDS.giants)).toEqual([{ kind: "background" }]);
    expect(pairings(CARDS.doctor)).toEqual([{ kind: "doctor" }]);
    expect(pairings(CARDS.rose)).toEqual([{ kind: "companion" }]);
    expect(pairings(CARDS.krenko)).toEqual([]);
  });

  it("the pairs the rules allow", () => {
    expect(canPair(CARDS.tymna, CARDS.rograkh)).toBe(true);
    expect(canPair(CARDS.jeska, CARDS.tymna)).toBe(true);
    expect(canPair(CARDS.pir, CARDS.toothy)).toBe(true);
    expect(canPair(CARDS.toothy, CARDS.pir)).toBe(true);
    expect(canPair(CARDS.wilson, CARDS.giants)).toBe(true);
    expect(canPair(CARDS.giants, CARDS.wilson)).toBe(true);
    expect(canPair(CARDS.rose, CARDS.doctor)).toBe(true);
    expect(canPair(CARDS.atreus, CARDS.father)).toBe(true);
  });

  it("and the ones they don't", () => {
    // Two legends with nothing that pairs them.
    expect(canPair(CARDS.krenko, CARDS.tymna)).toBe(false);
    expect(pairProblem(CARDS.krenko, CARDS.tymna)).toMatch(/Krenko, Mob Boss and Tymna the Weaver can’t be commanders together/);
    // "Partner with" pairs with the card it names, not with any partner.
    expect(canPair(CARDS.pir, CARDS.tymna)).toBe(false);
    // Different groups.
    expect(canPair(CARDS.atreus, CARDS.ellie)).toBe(false);
    // A Background needs a commander that chooses one.
    expect(canPair(CARDS.tymna, CARDS.giants)).toBe(false);
    expect(canPair(CARDS.giants, CARDS.giants)).toBe(false);
    // The companion needs the Doctor.
    expect(canPair(CARDS.rose, CARDS.tymna)).toBe(false);
    expect(pairProblem(CARDS.tymna, CARDS.rograkh)).toBeNull();
  });
});

describe("how big a deck is", () => {
  it("a hundred for Commander, forty for a draft deck, sixty for the rest", () => {
    expect(deckSizeOf("commander")).toBe(100);
    expect(deckSizeOf("Draft")).toBe(40);
    expect(deckSizeOf("modern")).toBe(60);
    expect(deckSizeOf(null)).toBe(60);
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

  it("a sixty-card format takes four, and a card keeps its own limit", () => {
    expect(copyLimit("modern", "Instant", "Lightning Bolt deals 3 damage to any target.")).toBe(4);
    expect(copyLimit("Pauper", "Instant", "Counter target spell.")).toBe(4);
    expect(singletonCapped("modern", "Artifact")).toBe(false);
    expect(copyLimit("modern", "Creature — Wraith Knight", NAZGUL)).toBe(9);
    expect(copyLimit("standard", "Creature — Rat", RATS)).toBe(Infinity);
    expect(copyLimit("legacy", "Basic Land — Island", "({T}: Add {U}.)")).toBe(Infinity);
  });

  it("one of a card restricted in Vintage, from its legalities or their stored JSON", () => {
    expect(copyLimit("vintage", "Artifact", "{T}, Sacrifice Black Lotus: Add three mana of any one color.", { vintage: "restricted" })).toBe(1);
    expect(copyLimit("vintage", "Artifact", "", JSON.stringify({ vintage: "restricted", legacy: "banned" }))).toBe(1);
    expect(copyLimit("vintage", "Artifact", "", { vintage: "legal" })).toBe(4);
    expect(copyLimit("vintage", "Artifact", "")).toBe(4);
    expect(copyLimit("vintage", "Artifact", "", "not json")).toBe(4);
  });

  it("a draft deck, and a format this doesn't know, have no limit", () => {
    expect(copyLimit("draft", "Instant", "")).toBe(Infinity);
    expect(copyLimit("kitchen table", "Instant", "")).toBe(Infinity);
  });

  it("the other singleton formats are one of each too", () => {
    for (const f of ["brawl", "oathbreaker", "paupercommander", "gladiator"]) expect(copyLimit(f, "Artifact", "")).toBe(1);
  });

  it("says why a count is too many", () => {
    const nazgul = { name: "Nazgûl", typeLine: "Creature — Wraith Knight", oracleText: NAZGUL };
    expect(copyLimitError("commander", nazgul, 9)).toBeNull();
    expect(copyLimitError("commander", nazgul, 10)).toBe("A deck can have up to 9 cards named Nazgûl.");
    expect(copyLimitError("commander", { name: "Sol Ring", typeLine: "Artifact", oracleText: "{T}: Add {C}{C}." }, 2)).toBe("Commander decks allow only one copy of a non-basic card.");
    expect(copyLimitError("commander", { name: "Relentless Rats", typeLine: "Creature — Rat", oracleText: RATS }, 40)).toBeNull();
    expect(copyLimitError("commander", { name: "Mountain", typeLine: "Basic Land — Mountain" }, 30)).toBeNull();
    expect(copyLimitError("modern", { name: "Lightning Bolt", typeLine: "Instant", oracleText: "" }, 4)).toBeNull();
    expect(copyLimitError("modern", { name: "Lightning Bolt", typeLine: "Instant", oracleText: "" }, 5)).toBe("A modern deck can have up to 4 copies of a card.");
    expect(copyLimitError("vintage", { name: "Black Lotus", typeLine: "Artifact", oracleText: "", legalities: { vintage: "restricted" } }, 2)).toBe("Black Lotus is restricted in vintage: one copy.");
    expect(copyLimitError("draft", { name: "Opt", typeLine: "Instant", oracleText: "" }, 12)).toBeNull();
  });
});
