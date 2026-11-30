// A practice game against the AI: two sides, each the solo playtest's zones
// (lib/playtest), and the bookkeeping that makes it a game — turns, the land
// drop, summoning sickness, mana, damage, combat, commander tax and damage,
// and who has won. Pure: every move returns a new game. See
// docs/practice-vs-ai.md.
//
// Your side is played by hand, as in the solo playtest: nothing you do is
// refused. The AI's moves are checked: a spell it can't pay for, or a target
// that isn't there, is skipped and logged.

import { draw, faceUpType, moveCard, resolvesToGraveyard, scry, type PlayCard, type PlaytestState, type Shuffle, type Zone } from "../playtest";
import { shuffled } from "../probability";
import {
  canPlayAsLand,
  cardTypes,
  castTriggerOf,
  coinFlipPainOf,
  counterOf,
  discardTriggerOf,
  drawCapOf,
  drawThiefOf,
  drawsOnLifeLoss,
  edictOf,
  entersForALand,
  entersTapped,
  ownTurnOf,
  faceText,
  fetchOf,
  goesWhenALandIsPlayed,
  cloneTypeOf,
  transmuteOf,
  burdenDrawOf,
  digAbilityOf,
  growsWithLegendColoursOf,
  permanentFetchOf,
  tapTreasureOf,
  shieldOnCastOf,
  has,
  hasAltCost,
  hitTriggersOf,
  graveyardEscapeOf,
  drawsOnDamageAura,
  soulbondDrawOf,
  noncombatDrawOf,
  noncombatImpulseOf,
  imprintsFromHand,
  openerOf,
  indestructibleOnYourTurn,
  infoOf,
  isBlue,
  isCreature,
  isLand,
  isNinja,
  isSick,
  lifeForMana,
  manaOutput,
  ninjutsuOf,
  noMaxHandSize,
  removalOf,
  removalCanTarget,
  colourGateOf,
  shockLife,
  stats,
  staysTapped,
  tappedPainOf,
  wheelAbilityOf,
  wheelOnHitOf,
  wheelSpellOf,
  type Wheel,
  type Edict,
  type SearchAbility, handManaOf, sacManaOf, equipManaOf, manaSinkOf, searchAbility, skipsDrawOf, lifeForCardsOf, handSizeOf, cumulativeUpkeepOf } from "./cards";
import {
  affinityHits,
  affinityOf,
  auraBonusOf,
  auraTutorOf,
  enchantsOf,
  equipOf,
  braidsOf,
  castFromGraveyardOnHitOf,
  copyOnEnterOf,
  drawsForBiggest,
  globalKeywordsOf,
  grantedAffinityOf,
  grantedManaOf,
  greatestPowerManaOf,
  isType,
  landfallTokenOf,
  lootOnEnterOf,
  lordsOf,
  powerManaOf,
  punishesIdleOf,
  reducerHits,
  reducersOf,
  tapTribeOf,
  tribeAttackOf,
  untapLandsOf,
  upkeepTokenOf,
  winotaOf,
} from "./abilities";
import { triggersOf, type Outcome } from "./triggers";
import { scaleDamage } from "./damage";
import { drawSpellOf, lootOf, pumpSpellOf, tutorOf, tutorSearch } from "./spells";
import { adNauseamOf, burnOf, devotion, emptyDrawWinsOf, extraTurnLosesOf, impulseOf, extraTurnOf, hasStorm, landsForManaOf, libraryExilerOf, oracleWinOf, ritualMana, sacrificeCostOf } from "./wincons";
import {
  extraTreasureOf,
  oneOfEachOf,
  treasureOnAttackOf,
  treasureOnFoeDeathOf,
  treasureOnHitOf,
  treasureOnLandfallOf,
  treasureOnMagecraftOf,
  treasureOnSecondSpellOf,
  treasureSpellOf,
  treasuresOnEnterForFoes,
  winsWithTreasures,
} from "./treasure";
import { colorsOfCost, manaSources, manaTotal, parseCost, payCost, poolSources, totalOf, type Cost, type Payment, type Source } from "./mana";
import { castsWithoutEnd, comboHeadline, comboNeeds, comboOutcome, reachesLibrary, type DeckCombo } from "./combos";
import { type PendingTax, other, type CardBook, type Choice, type Combat, type Effect, type LogLine, type PlanAction, type PracticeGame, type Seat } from "./types";

export interface DeckCard {
  name: string;
  imageUri: string;
  typeLine: string | null;
  quantity?: number;
}

const ZONES: Zone[] = ["library", "hand", "battlefield", "graveyard", "exile", "command"];
export const OPP_IID_BASE = 10_000;
const TOKEN_IID_BASE = 50_000;
const LOG_CAP = 200;

/** "c123" ↔ 123: how cards are named to the AI. */
export const cardId = (iid: number) => `c${iid}`;
export const parseCardId = (ref: string | null | undefined) => {
  const m = /^c(\d+)$/.exec((ref ?? "").trim());
  return m ? Number(m[1]) : null;
};

function seatSide(cards: DeckCard[], commander: string | null | undefined, life: number, firstIid: number, shuffle: Shuffle): PlaytestState {
  let iid = firstIid;
  const all: PlayCard[] = [];
  for (const c of cards) {
    const n = Math.max(1, Math.floor(c.quantity ?? 1));
    for (let i = 0; i < n; i++) all.push({ iid: iid++, name: c.name, imageUri: c.imageUri, typeLine: c.typeLine, tapped: false, commander: false, flipped: false });
  }
  const command: PlayCard[] = [];
  for (const name of (commander ?? "").split("+").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    // "Kefka, Court Mage" finds "Kefka, Court Mage // Kefka, Ruler of Ruin".
    const at = all.findIndex((c) => c.name.trim().toLowerCase() === name || c.name.trim().toLowerCase().split(" // ")[0] === name.split(" // ")[0]);
    if (at >= 0) command.push({ ...all.splice(at, 1)[0]!, commander: true });
  }
  return draw(
    { library: shuffle(all), hand: [], battlefield: [], graveyard: [], exile: [], command, turn: 1, life, oppLife: life, mulligans: 0, toBottom: 0 },
    7
  );
}

/** Deal a game: both decks shuffled, seven cards each, commanders seated. */
export function newGame(input: {
  you: { cards: DeckCard[]; commander?: string | null };
  opp: { cards: DeckCard[]; commander?: string | null };
  commanderGame: boolean;
  first: Seat;
  shuffle?: Shuffle;
}): PracticeGame {
  const shuffle = input.shuffle ?? shuffled;
  const life = input.commanderGame ? 40 : 20;
  const g: PracticeGame = {
    sides: {
      you: seatSide(input.you.cards, input.commanderGame ? input.you.commander : null, life, 1, shuffle),
      opp: seatSide(input.opp.cards, input.commanderGame ? input.opp.commander : null, life, OPP_IID_BASE + 1, shuffle),
    },
    turn: 1,
    active: input.first,
    first: input.first,
    landPlayed: false,
    combat: null,
    log: [],
    winner: null,
    cmdDamage: { you: 0, opp: 0 },
    tax: { you: 0, opp: 0 },
    commanderGame: input.commanderGame,
    nextIid: TOKEN_IID_BASE,
  };
  say(g, null, `${input.first === "you" ? "You go" : "The opponent goes"} first.`);
  return g;
}

// ── Internals: these mutate a game that the exported move has cloned. ──

function say(g: PracticeGame, seat: Seat | null, text: string, card?: PlayCard) {
  g.log.push(card ? { seat, text, card: { iid: card.iid, name: card.name, imageUri: card.imageUri } } : { seat, text });
  // What a move had to add goes after the line that tells of the move.
  const notes = afterNext.get(g);
  if (notes) {
    afterNext.delete(g);
    for (const n of notes) g.log.push(n);
  }
  if (g.log.length > LOG_CAP) g.log.splice(0, g.log.length - LOG_CAP);
}

/** Why a move was refused. The opponent's is kept out of the player's sight
    (`LogLine.hidden`): "The opponent can't pay for Gamble yet" told you what
    it was holding. Yours is for you to read. */
function refused(g: PracticeGame, seat: Seat, text: string) {
  if (seat === "you") return say(g, seat, text);
  g.log.push({ seat, text, hidden: true });
  if (g.log.length > LOG_CAP) g.log.splice(0, g.log.length - LOG_CAP);
}

/** The log as the player reads it. */
export const shownLog = (g: PracticeGame): LogLine[] => g.log.filter((l) => !l.hidden);

/** Log lines a move adds after the line that tells of it ("X dies." then
    "X goes to the command zone"): held until the next line is written. */
const afterNext = new WeakMap<PracticeGame, { seat: Seat | null; text: string }[]>();

export function findCard(g: PracticeGame, iid: number): { seat: Seat; zone: Zone; card: PlayCard } | null {
  for (const seat of ["you", "opp"] as Seat[]) {
    for (const zone of ZONES) {
      const card = g.sides[seat][zone].find((c) => c.iid === iid);
      if (card) return { seat, zone, card };
    }
  }
  return null;
}

/** Move a card within its owner's zones; a token leaving play is gone. A
    commander that would go to a graveyard or to exile goes to the command
    zone instead (its owner may, and almost always does): it's cast again
    from there, for {2} more each time. `exact`: put it where asked (your
    own commander, moved by hand). */
function moveTo(g: PracticeGame, iid: number, to: Zone, opts: { tapped?: boolean; bottom?: boolean; exact?: boolean } = {}) {
  const at = findCard(g, iid);
  if (!at) return;
  if (at.card.commander && !at.card.copy && !opts.exact && g.commanderGame && (to === "graveyard" || to === "exile") && at.zone !== "command") {
    afterNext.set(g, [...(afterNext.get(g) ?? []), { seat: at.seat, text: `${at.card.name} goes to the command zone instead of ${to === "exile" ? "exile" : "the graveyard"}.` }]);
    to = "command";
  }
  // The Auras on a permanent that leaves go to the graveyard. Its
  // Equipment stays, attached to nothing.
  if (at.zone === "battlefield" && to !== "battlefield") {
    for (const s of ["you", "opp"] as Seat[])
      for (const a of g.sides[s].battlefield.filter((c) => c.attachedTo === iid)) {
        if (/\bEquipment\b/.test(a.typeLine ?? "")) update(g, a.iid, (c) => ({ ...c, attachedTo: undefined }));
        else moveTo(g, a.iid, "graveyard");
      }
  }
  const side = g.sides[at.seat];
  // A token, or a token that's a copy (Inalla), ceases to exist off the battlefield.
  if ((at.card.token || at.card.copy) && to !== "battlefield") {
    g.sides[at.seat] = { ...side, [at.zone]: side[at.zone].filter((c) => c.iid !== iid) };
    return;
  }
  let next = moveCard(side, iid, to, { position: opts.bottom ? "bottom" : "top" });
  if (to === "battlefield") {
    next = { ...next, battlefield: next.battlefield.map((c) => (c.iid === iid ? { ...c, enteredTurn: g.turn, tapped: !!opts.tapped } : c)) };
  }
  g.sides[at.seat] = next;
}

function update(g: PracticeGame, iid: number, fn: (c: PlayCard) => PlayCard) {
  const at = findCard(g, iid);
  if (!at) return;
  const side = g.sides[at.seat];
  g.sides[at.seat] = { ...side, [at.zone]: side[at.zone].map((c) => (c.iid === iid ? fn(c) : c)) };
}

function drawCards(g: PracticeGame, seat: Seat, n: number, book?: CardBook, opts: { step?: boolean; taken?: boolean } = {}) {
  if (n <= 0) return;
  const foe = other(seat);
  // Narset (or Spirit of the Labyrinth): at most one card a turn. Notion
  // Thief, Hullbreacher: every draw but the first of the draw step is the
  // opponent's instead. Only with the card book, which reads them.
  const capped = !!book && [...g.sides.you.battlefield, ...g.sides.opp.battlefield].some((c) => {
    const cap = drawCapOf(book, c);
    return cap === "everyone" || (cap === "opponents" && g.sides[foe].battlefield.includes(c));
  });
  // A draw a thief took isn't taken back by the other side's thief: with
  // one on each side the cards would go round for ever.
  const thiefCard = book && !opts.taken ? g.sides[foe].battlefield.find((c) => drawThiefOf(book, c)) : undefined;
  const thief = thiefCard && book ? drawThiefOf(book, thiefCard) : null;
  if (!g.drawn) g.drawn = { you: 0, opp: 0 };
  let drew = 0;
  let skipped = 0;
  let taken = 0;
  for (let i = 0; i < n; i++) {
    if (thief && !(opts.step && i === 0)) {
      taken++;
      continue;
    }
    if (capped && g.drawn[seat] >= 1) {
      skipped++;
      continue;
    }
    if (!g.sides[seat].library.length) {
      if (!g.winner) {
        // Laboratory Maniac, Jace: the empty library wins instead.
        const maniac = book ? g.sides[seat].battlefield.find((c) => emptyDrawWinsOf(book, c)) : undefined;
        g.winner = maniac ? seat : foe;
        say(g, seat, maniac ? `${who(seat)} ${verb(seat, "draw")} from an empty library with ${faceName(maniac)} out, and ${seat === "you" ? "you win" : "the opponent wins"}.` : `${seat === "you" ? "You" : "The opponent"} drew from an empty library and lost.`);
      }
      // What was drawn, skipped or taken before this still counts below.
      break;
    }
    g.sides[seat] = draw(g.sides[seat], 1);
    g.drawn[seat] += 1;
    drew++;
  }
  if (skipped) say(g, seat, `${who(seat)} can't draw more than one card a turn: ${skipped === 1 ? "a draw is" : `${skipped} draws are`} skipped.`);
  if (book && drew) opponentDrew(g, seat, drew, book);
  if (taken && thiefCard) {
    const name = faceName(thiefCard);
    if (thief === "draw") {
      say(g, foe, `${name}: ${seat === "you" ? "you skip" : "the opponent skips"} ${taken === 1 ? "a draw" : `${taken} draws`}, and ${foe === "you" ? "you draw" : "the opponent draws"} instead.`);
      if (!g.winner) drawCards(g, foe, taken, book, { taken: true });
    } else {
      say(g, foe, `${name}: ${seat === "you" ? "you skip" : "the opponent skips"} ${taken === 1 ? "a draw" : `${taken} draws`}.`);
      if (book) treasures(g, foe, taken, name, book);
    }
  }
}

/** A seat that wins from an empty library: Thassa's Oracle in hand or out,
    Laboratory Maniac or Jace out. */
const emptyLibraryWins = (g: PracticeGame, seat: Seat, book: CardBook) =>
  [...g.sides[seat].hand, ...g.sides[seat].battlefield].some((c) => oracleWinOf(book, c)) || g.sides[seat].battlefield.some((c) => emptyDrawWinsOf(book, c));

/** What the opponent's clone would enter as (Copy Enchantment, Clone): its
    own draw engine first, then the biggest thing of that kind on either
    side. Its own legends are left alone (the copy would be a second one). */
function aiCloneTarget(g: PracticeGame, seat: Seat, card: PlayCard, book: CardBook): PlayCard | null {
  const kind = cloneTypeOf(book, card);
  if (!kind) return null;
  const fits = (["you", "opp"] as Seat[]).flatMap((s) =>
    g.sides[s].battlefield
      .filter((c) => c.iid !== card.iid && !c.token && !isLand(c) && (kind === "permanent" || isType(book, c, kind) || (kind === "creature" && isCreature(book, c))))
      .filter((c) => !(s === seat && /\bLegendary\b/.test(infoOf(book, c)?.typeLine ?? c.typeLine ?? "")))
      .map((c) => ({ c, s }))
  );
  if (!fits.length) return null;
  const score = ({ c, s }: { c: PlayCard; s: Seat }) =>
    (s === seat && (lifeForCardsOf(book, c) || triggersOf(book, c).tax) ? 1000 : 0) + (infoOf(book, c)?.manaValue ?? 0) * 10 + (isCreature(book, c) ? Math.max(0, stats(book, c).power) : 0);
  return fits.reduce((a, b) => (score(b) > score(a) ? b : a)).c;
}

/** Demonic Consultation or Tainted Pact, for the AI. With a way to win
    from an empty library (Thassa's Oracle in hand or out, Laboratory
    Maniac or Jace out) it names a card that isn't there and exiles the
    whole library. Otherwise it's a tutor: Consultation names the best card
    it could cast next turn (exiling the top six first, and what's above
    it); the Pact keeps the first card that isn't a land. */
function libraryExile(g: PracticeGame, seat: Seat, source: string, kind: "consultation" | "pact", book: CardBook, want = "") {
  const side = g.sides[seat];
  const wins = emptyLibraryWins(g, seat, book);
  const lib = side.library;
  const exile = (cards: PlayCard[]) => {
    const gone = new Set(cards.map((c) => c.iid));
    g.sides[seat] = { ...g.sides[seat], library: g.sides[seat].library.filter((c) => !gone.has(c.iid)), exile: [...g.sides[seat].exile, ...cards] };
  };
  if (wins) {
    exile(lib);
    say(g, seat, `${source}: ${who(seat)} ${kind === "consultation" ? `${verb(seat, "name")} a card that isn't in ${seat === "you" ? "your" : "its"} library and ${verb(seat, "exile")}` : verb(seat, "exile")} the whole library (${lib.length} cards).`);
    return;
  }
  let found: PlayCard | undefined;
  let gone: PlayCard[];
  const named = want.trim().toLowerCase();
  const wanted = named ? lib.findIndex((c) => c.name.toLowerCase() === named || c.name.toLowerCase().split(" // ")[0] === named) : -1;
  if (named && kind === "consultation") {
    // The card it names: the top six go first, and with them the card if
    // it's among them. Then everything above it.
    found = wanted >= 6 ? lib[wanted] : undefined;
    gone = found ? lib.slice(0, wanted) : lib;
  } else if (named) {
    // The Pact, kept going until that card: two cards of one name on the
    // way stop it there.
    const seen = new Set<string>();
    let stop = -1;
    for (let i = 0; i < (wanted < 0 ? lib.length : wanted); i++) {
      if (seen.has(lib[i]!.name)) {
        stop = i;
        break;
      }
      seen.add(lib[i]!.name);
    }
    found = stop < 0 && wanted >= 0 ? lib[wanted] : undefined;
    gone = stop >= 0 ? lib.slice(0, stop + 1) : found ? lib.slice(0, wanted) : lib;
  } else if (kind === "consultation") {
    const reach = manaTotal(availableMana(g, seat, book)) + side.battlefield.filter((c) => c.tapped).length + 1;
    const mv = (c: PlayCard) => infoOf(book, c)?.manaValue ?? 0;
    const named = lib.slice(6).filter((c) => !isLand(c)).sort((a, b) => Number(mv(b) <= reach) - Number(mv(a) <= reach) || mv(b) - mv(a))[0];
    const at = named ? lib.indexOf(named) : lib.length;
    gone = lib.slice(0, at);
    found = named;
  } else {
    const at = lib.findIndex((c) => !isLand(c));
    found = at >= 0 ? lib[at] : undefined;
    gone = lib.slice(0, at >= 0 ? at : lib.length);
  }
  exile(gone);
  if (found) {
    g.sides[seat] = { ...g.sides[seat], library: g.sides[seat].library.filter((c) => c.iid !== found!.iid), hand: [...g.sides[seat].hand, found] };
  }
  say(g, seat, `${source}: ${who(seat)} ${verb(seat, "exile")} ${gone.length} card${gone.length === 1 ? "" : "s"}${found ? ` and ${verb(seat, "put")} ${found.name} into ${seat === "you" ? "your" : "its"} hand` : ""}.`);
}

/** Ad Nauseam stops once its caster is this low. */
const AD_NAUSEAM_FLOOR = 8;

/** A spell gave its caster another turn after this one. */
function extraTurn(g: PracticeGame, seat: Seat, source: string, loses = false) {
  if (!g.extraTurns) g.extraTurns = { you: 0, opp: 0 };
  g.extraTurns[seat] += 1;
  // Final Fortune: the turn is the last one.
  if (loses) g.doomTurns = { you: 0, opp: 0, ...g.doomTurns, [seat]: (g.doomTurns?.[seat] ?? 0) + 1 };
  say(g, seat, `${source}: ${who(seat)} ${verb(seat, "take")} an extra turn after this one${loses ? `, and ${seat === "you" ? "lose" : "loses"} the game at its end step` : ""}.`);
}

/** The storm count for the spell just cast: the spells cast before it
    this turn, by either player. */
const stormCount = (g: PracticeGame) => Math.max(0, (g.spells?.you ?? 0) + (g.spells?.opp ?? 0) - 1);

/** A Treasure spell's draw and Treasures, once its extra cost is paid. */
function treasureSpellEffect(g: PracticeGame, seat: Seat, source: string, then: { draw: number; treasures: number }, book: CardBook) {
  if (then.draw && !g.winner) {
    say(g, seat, `${who(seat)} ${verb(seat, "draw")} ${then.draw === 1 ? "a card" : `${then.draw} cards`} (${source}).`);
    drawCards(g, seat, Math.min(then.draw, g.sides[seat].library.length), book);
  }
  treasures(g, seat, then.treasures, source, book);
}

/** How many Treasures a Treasure spell makes now. */
const treasureCount = (g: PracticeGame, seat: Seat, n: number | "lands") => (n === "lands" ? g.sides[seat].battlefield.filter(isLand).length : n);

/** A wheel: each player's hand goes (discarded, or shuffled away with
    the graveyard for a Timetwister), then each draws, the active player
    first. `except`: the wheel itself, still in hand or already in the
    graveyard as it resolves. Draws go through drawCards, so Narset caps
    them and Smothering Tithe, Notion Thief and Nekusar see them. */
function wheel(g: PracticeGame, caster: Seat, w: Wheel, source: string, book: CardBook, except?: number) {
  const order: Seat[] = [g.active, other(g.active)];
  const lost: Record<Seat, number> = { you: 0, opp: 0 };
  for (const s of order) {
    const hand = g.sides[s].hand.filter((c) => c.iid !== except);
    lost[s] = hand.length;
    if (w.kind === "discard") for (const c of hand) moveTo(g, c.iid, "graveyard");
    else {
      const back = [...hand, ...(w.kind === "twister" ? g.sides[s].graveyard.filter((c) => c.iid !== except) : [])];
      for (const c of back) moveTo(g, c.iid, "library");
      g.sides[s] = { ...g.sides[s], library: shuffled(g.sides[s].library) };
    }
  }
  const away = w.kind === "discard" ? "discards their hand" : w.kind === "twister" ? "shuffles their hand and graveyard into their library" : "shuffles their hand into their library";
  const drawsOf = (s: Seat) =>
    w.draw === "greatest" ? Math.max(lost.you, lost.opp) : w.draw === "same" ? lost[s] : w.draw === "less1" ? Math.max(0, lost[s] - 1) : w.draw;
  say(g, caster, `${source}: each player ${away} (you ${lost.you}, the opponent ${lost.opp}), then draws (you ${drawsOf("you")}, the opponent ${drawsOf("opp")}).`);
  for (const s of order) if (!g.winner) drawCards(g, s, drawsOf(s), book);
}

/** A seat drew cards: the other side's "whenever an opponent draws a card".
    Nekusar deals its damage. Smothering Tithe makes a Treasure: the table
    asks you (payTax, declineTax) when you could pay; the AI never pays
    it, which is how it goes at most tables. */
function opponentDrew(g: PracticeGame, seat: Seat, n: number, book: CardBook) {
  const owner = other(seat);
  for (const c of [...g.sides[owner].battlefield]) {
    const t = triggersOf(book, c).oppDraws;
    if (!t || g.winner) continue;
    if (t.damage) {
      const dealt = scaleDamage(g, book, owner, c, seat, t.damage * n);
      say(g, owner, `${faceName(c)} deals ${dealt} damage to ${seat === "you" ? "you" : "the opponent"}.`);
      loseLife(g, seat, dealt, book);
    }
    if (t.treasure && seat === "you" && canPayTax(g, t.pay, book)) {
      // Yours to decide, a card at a time: pay {2}, or it makes a Treasure.
      owe(g, { source: faceName(c), cost: t.pay, count: n, gives: "treasure" });
    } else if (t.treasure) {
      treasures(g, owner, n, faceName(c), book, ` (${seat === "you" ? "you didn't" : "the opponent didn't"} pay {${t.pay}})`);
    }
  }
}

/** Could you pay this much now, from your untapped mana (no life)? */
function canPayTax(g: PracticeGame, cost: number, book: CardBook): boolean {
  const paid = youPay(g, parseCost(`{${cost}}`), availableMana(g, "you", book), book);
  return !!paid && !paid.life;
}

/** A tax waits for your answer: one line per card asking. */
function owe(g: PracticeGame, tax: PendingTax) {
  const had = (g.taxes ?? []).find((t) => t.source === tax.source && t.cost === tax.cost && t.gives === tax.gives);
  if (had) had.count += tax.count;
  else g.taxes = [...(g.taxes ?? []), tax];
}

/** A tax goes unpaid, `times` over: the opponent draws, or makes Treasures. */
function unpaid(g: PracticeGame, tax: PendingTax, times: number, book: CardBook) {
  if (tax.gives === "draw") {
    const k = Math.min(times, g.sides.opp.library.length);
    say(g, "opp", `${tax.source}: you don't pay {${tax.cost}}; the opponent draws ${k === 1 ? "a card" : `${k} cards`}.`);
    if (k) drawCards(g, "opp", k, book);
  } else {
    treasures(g, "opp", times, tax.source, book, ` (you didn't pay {${tax.cost}})`);
  }
}

/** Can the tax that's waiting be paid right now? */
export const canPayNextTax = (g: PracticeGame, book: CardBook) => !!g.taxes?.[0] && canPayTax(g, g.taxes[0].cost, book);

/** You pay the tax that's waiting, once: its mana is tapped. */
export function payTax(g0: PracticeGame, book: CardBook): PracticeGame {
  const tax = g0.taxes?.[0];
  if (!tax || g0.winner) return g0;
  const g = structuredClone(g0);
  const sources = availableMana(g, "you", book);
  const paid = youPay(g, parseCost(`{${tax.cost}}`), sources, book);
  if (!paid || paid.life) return g0;
  spend(g, "you", paid, sources, book);
  say(g, "you", `You pay {${tax.cost}} for ${tax.source}.`);
  const left = g.taxes![0]!;
  left.count -= 1;
  if (left.count <= 0) g.taxes = g.taxes!.slice(1);
  if (!g.taxes!.length) delete g.taxes;
  checkState(g, book);
  return g;
}

/** You don't pay the tax that's waiting (all it's owed): the opponent gets it. */
export function declineTax(g0: PracticeGame, book: CardBook): PracticeGame {
  const tax = g0.taxes?.[0];
  if (!tax) return g0;
  const g = structuredClone(g0);
  g.taxes = g.taxes!.slice(1);
  if (!g.taxes.length) delete g.taxes;
  if (!g.winner) unpaid(g, tax, tax.count, book);
  checkState(g, book);
  return g;
}

/** Carry out a trigger's outcome (lib/practice/triggers.ts) for its controller. */
function applyOutcome(g: PracticeGame, seat: Seat, source: PlayCard, out: Outcome, book: CardBook) {
  const name = faceName(source);
  const foe = other(seat);
  if (out.counters && findCard(g, source.iid)?.zone === "battlefield") {
    update(g, source.iid, (x) => ({ ...x, counters: (x.counters ?? 0) + out.counters }));
    say(g, seat, `${name} gets ${out.counters === 1 ? "a" : out.counters} +1/+1 counter${out.counters === 1 ? "" : "s"}.`);
  }
  for (const t of out.tokens) {
    addTokens(g, seat, { name: t.name, power: t.power, toughness: t.toughness, keywords: t.keywords, kind: "creature" }, t.count);
    say(g, seat, `${name}: ${seat === "you" ? "you create" : "the opponent creates"} ${t.count === 1 ? "a" : t.count} ${t.name} token${t.count === 1 ? "" : "s"} (${t.power}/${t.toughness}${t.keywords.length ? `, ${t.keywords.join(", ").toLowerCase()}` : ""}).`);
  }
  for (const a of out.artifacts) {
    const made = makeArtifacts(g, seat, a.name, a.count, book);
    say(g, seat, `${name}: ${seat === "you" ? "you make" : "the opponent makes"} ${made}.`);
  }
  if (out.damage) {
    const dealt = scaleDamage(g, book, seat, source, foe, out.damage);
    say(g, seat, `${name} deals ${dealt} damage to ${foe === "you" ? "you" : "the opponent"}.`);
    loseLife(g, foe, dealt, book);
  }
  if (out.drain) {
    say(g, seat, `${foe === "you" ? "You lose" : "The opponent loses"} ${out.drain} life (${name}).`);
    loseLife(g, foe, out.drain, book);
  }
  if (out.gain) {
    g.sides[seat] = { ...g.sides[seat], life: g.sides[seat].life + out.gain };
    say(g, seat, `${who(seat)} ${verb(seat, "gain")} ${out.gain} life (${name}).`);
  }
  if (out.lose) {
    say(g, seat, `${who(seat)} ${verb(seat, "lose")} ${out.lose} life (${name}).`);
    loseLife(g, seat, out.lose, book);
  }
  if (out.draw && !g.winner) {
    say(g, seat, `${who(seat)} ${verb(seat, "draw")} ${out.draw === 1 ? "a card" : `${out.draw} cards`} (${name}).`);
    // Never past the library's end: a trigger's draw doesn't lose the game.
    const k = Math.min(out.draw, g.sides[seat].library.length);
    if (k) drawCards(g, seat, k, book);
  }
}

/** A creature died: "whenever another creature dies" on either side. */
function creatureDied(g: PracticeGame, seat: Seat, dead: PlayCard, book: CardBook) {
  // Revel in Riches: a Treasure for each of the other side's creatures that dies.
  for (const c of g.sides[other(seat)].battlefield.filter((x) => treasureOnFoeDeathOf(book, x))) treasures(g, other(seat), 1, faceName(c), book, ` (${dead.name} died)`);
  for (const s of ["you", "opp"] as Seat[]) {
    // The dead creature's own "this or another creature dies" counts: it saw itself die.
    for (const c of [...g.sides[s].battlefield, ...(s === seat ? [dead] : [])]) {
      const t = triggersOf(book, c).dies;
      if (!t || g.winner) continue;
      if (t.own && s !== seat) continue;
      if (c.iid === dead.iid && t.another) continue;
      applyOutcome(g, s, c, t.out, book);
    }
  }
}

/** State-based checks: creatures with lethal damage die, then life and
    commander damage settle the game. */
function checkState(g: PracticeGame, book: CardBook) {
  // A lord that dies takes its bonus with it, which can kill more: again
  // until nothing dies.
  for (let pass = 0; pass < 5; pass++) {
    refreshStatics(g, book);
    let died = false;
    for (const seat of ["you", "opp"] as Seat[]) {
      for (const c of [...g.sides[seat].battlefield]) {
        if (!isCreature(book, c) || !findCard(g, c.iid)) continue;
        const { toughness } = stats(book, c);
        const dead = toughness <= 0 || ((c.damage ?? 0) >= toughness && !indestructible(g, seat, c, book));
        if (dead) {
          moveTo(g, c.iid, "graveyard");
          say(g, seat, `${c.name} dies.`);
          died = true;
          creatureDied(g, seat, c, book);
        }
      }
    }
    if (!died) break;
  }
  // A planeswalker with no loyalty left goes to the graveyard.
  for (const seat of ["you", "opp"] as Seat[]) {
    for (const c of [...g.sides[seat].battlefield]) {
      if (c.loyalty === undefined || c.loyalty > 0) continue;
      moveTo(g, c.iid, "graveyard");
      say(g, seat, `${c.name} has no loyalty left: it goes to the graveyard.`);
    }
  }
  if (g.winner) return;
  for (const seat of ["you", "opp"] as Seat[]) {
    if (g.sides[seat].life <= 0) {
      g.winner = other(seat);
      say(g, null, seat === "you" ? "You're out of life. The opponent wins." : "The opponent is out of life. You win!");
      return;
    }
    if (g.commanderGame && g.cmdDamage[seat] >= 21) {
      g.winner = other(seat);
      say(g, null, seat === "you" ? "21 commander damage. The opponent wins." : "21 commander damage. You win!");
      return;
    }
  }
}

const who = (seat: Seat) => (seat === "you" ? "You" : "The opponent");
/** "draw" / "draws", and so on: you, or the opponent. */
const verb = (seat: Seat, v: string) => (seat === "you" ? v : `${v}s`);
/** The name of the face that's up. */
const faceName = (c: PlayCard) => (c.flipped ? c.name.split(" // ")[1] : c.name.split(" // ")[0])?.trim() || c.name;

/** Indestructible now: by keyword, or "during your turn" on its
    controller's turn (Kefka, Dancing Mad). */
export const indestructible = (g: PracticeGame, seat: Seat, card: PlayCard, book: CardBook) =>
  has(book, card, "Indestructible") || (g.active === seat && indestructibleOnYourTurn(book, card));

/** What permanents give each other, worked out again from the board:
    lords ("Other Elves you control get +1/+1"), the Auras on a creature,
    and "All creatures have haste" (Kratos). Kept on each card as `boost`. */
function refreshStatics(g: PracticeGame, book: CardBook) {
  const field = (["you", "opp"] as Seat[]).flatMap((seat) => g.sides[seat].battlefield.map((c) => ({ c, seat })));
  const lords = field.flatMap(({ c, seat }) => lordsOf(book, c).map((l) => ({ ...l, seat, from: c.iid })));
  const everyone = [...new Set(field.flatMap(({ c }) => globalKeywordsOf(book, c)))];
  // "…gets +1/+1 for each land you control": how many of a thing the
  // Aura's or Equipment's controller has. Null: a thing the table can't count.
  const countFor = (seat: Seat, self: PlayCard) => (what: string): number | null => {
    const mine = g.sides[seat].battlefield;
    const attached = /^(.+?) attached to (?:it|enchanted creature|equipped creature)$/.exec(what);
    if (attached) return field.filter(({ c }) => c.attachedTo === self.attachedTo && attached[1]!.split(/ and(?:\/or)? | or /).some((t) => isType(book, c, t.replace(/s$/, "")))).length;
    // "…for each opponent you have" (Blazing Sunsteel): one, at this table.
    if (/^opponents? you have$|^opponent$/.test(what)) return 1;
    const yours = /^(other )?(.+?) you control$/.exec(what);
    if (!yours) return null;
    const kinds = yours[2]!.split(/ and\/or | or | and /).map((t) => t.trim().replace(/s$/, ""));
    if (kinds.some((k) => !/^[a-z-]+$/.test(k))) return null;
    const is = (c: PlayCard, k: string) => (k === "creature" ? isCreature(book, c) : k === "land" ? isLand(c) : k === "permanent" ? true : isType(book, c, k));
    return mine.filter((c) => kinds.some((k) => is(c, k)) && !(yours[1] && c.iid === self.attachedTo)).length;
  };
  const auras = field.flatMap(({ c, seat }) => (c.attachedTo !== undefined ? [{ on: c.attachedTo, bonus: auraBonusOf(book, c, countFor(seat, c)) }] : []));
  if (!lords.length && !everyone.length && !auras.length && !field.some(({ c }) => c.boost)) return;
  for (const seat of ["you", "opp"] as Seat[]) {
    const side = g.sides[seat];
    g.sides[seat] = {
      ...side,
      battlefield: side.battlefield.map((card) => {
        const { boost: _old, ...bare } = card;
        if (!isCreature(book, bare)) return bare;
        let power = 0;
        let toughness = 0;
        const keywords = [...everyone];
        for (const l of lords) {
          if (l.seat !== seat || (l.other && l.from === card.iid) || (l.type !== null && !isType(book, bare, l.type))) continue;
          power += l.power;
          toughness += l.toughness;
          keywords.push(...l.keywords);
        }
        for (const a of auras) {
          if (a.on !== card.iid || !a.bonus) continue;
          power += a.bonus.power;
          toughness += a.bonus.toughness;
          keywords.push(...a.bonus.keywords);
        }
        return power || toughness || keywords.length ? { ...bare, boost: { power, toughness, keywords: [...new Set(keywords)] } } : bare;
      }),
    };
  }
}

const frontLine = (book: CardBook, c: PlayCard) => (c.token ? (c.typeLine ?? "") : (infoOf(book, c)?.typeLine ?? c.typeLine ?? "").split(" // ")[0]!);

/** What a spell costs a seat now: its mana cost, commander tax from the
    command zone, less affinity ("for creatures": Witherbloom, and the
    instants and sorceries it gives it to) and "<kind> spells you cast cost
    {1} less" (The Ur-Dragon, from the command zone too). */
export function spellCost(g: PracticeGame, seat: Seat, card: PlayCard, book: CardBook, zone: Zone): Cost {
  const info = infoOf(book, card);
  const cost = parseCost(info?.manaCost ?? null);
  if (zone === "command") cost.generic += 2 * g.tax[seat];
  const side = g.sides[seat];
  const spell = { typeLine: info?.typeLine ?? card.typeLine ?? "" };
  let off = 0;
  const granted = side.battlefield.map((c) => grantedAffinityOf(book, c)).find((a) => a && affinityHits(a.words, spell, book, card));
  const affinity = affinityOf(book, card) ?? granted?.kind ?? null;
  if (affinity) off += side.battlefield.filter((c) => (affinity === "creature" ? isCreature(book, c) : /\bArtifact\b/.test(frontLine(book, c)))).length;
  for (const [zoneOf, cards] of [
    ["battlefield", side.battlefield],
    ["command", side.command],
  ] as const) {
    for (const c of cards) {
      if (c.iid === card.iid) continue;
      for (const r of reducersOf(book, c)) {
        if (zoneOf === "command" && !r.eminence) continue;
        if (reducerHits(r, spell, book, card)) off += r.amount;
      }
    }
  }
  cost.generic = Math.max(0, cost.generic - off);
  return cost;
}

/** A seat loses life (damage, a payment, a drain). On the other seat's
    turn, its "whenever an opponent loses life during your turn, you draw
    that many cards" permanents draw (Kefka, Ruler of Ruin). */
function loseLife(g: PracticeGame, seat: Seat, n: number, book: CardBook) {
  if (n <= 0) return;
  g.sides[seat] = { ...g.sides[seat], life: g.sides[seat].life - n };
  const turn = g.active;
  if (turn === seat) return;
  for (const c of g.sides[turn].battlefield) {
    if (!drawsOnLifeLoss(book, c)) continue;
    // Not past the library's end: the game ends on the life, not the draw.
    const k = Math.min(n, g.sides[turn].library.length);
    if (!k) continue;
    say(g, turn, `${faceName(c)}: ${turn === "you" ? "you draw" : "the opponent draws"} ${k}.`);
    drawCards(g, turn, k, book);
  }
}

// ── Mana ───────────────────────────────────────────────────────────────

/** What a seat can pay with now: its floating mana, then its untapped
    sources. */
export function availableMana(g: PracticeGame, seat: Seat, book: CardBook, exclude: number[] = [], opts: { commander?: boolean } = {}): Source[] {
  const side = g.sides[seat];
  // Vivi and Selvala make mana their own way (below), not by tapping for one.
  const special = (c: PlayCard) => !!powerManaOf(book, c) || !!greatestPowerManaOf(book, c);
  const all = manaSources(side, book, g.turn, exclude, opts).filter((s) => !special(side.battlefield.find((c) => c.iid === s.iid) ?? ({} as PlayCard)));
  const ready = (c: PlayCard) => !c.tapped && !exclude.includes(c.iid) && !(isCreature(book, c) && isSick(book, c, g.turn));
  // 'Other Elves you control have "{T}: Add {G} or {U}."' (Thranduil the Strategist)
  for (const granter of side.battlefield) {
    const gm = grantedManaOf(book, granter);
    if (!gm) continue;
    for (const c of side.battlefield) {
      if (c.iid === granter.iid || !isCreature(book, c) || !isType(book, c, gm.type) || !ready(c) || all.some((s) => s.iid === c.iid)) continue;
      all.push({ iid: c.iid, name: c.name, colors: gm.colors, amount: 1 });
    }
  }
  for (const c of side.battlefield) {
    // Vivi: {0}, X of {U} and/or {R}, X its power; once a turn, on your turn.
    const pm = powerManaOf(book, c);
    if (pm && !exclude.includes(c.iid) && !g.once?.includes(c.iid) && (!pm.yourTurn || g.active === seat)) {
      const x = stats(book, c).power;
      if (x > 0) all.push({ iid: c.iid, name: c.name, colors: pm.colors, amount: x, once: true, float: true });
    }
    // Selvala: {G}, {T}: X of any colours, X the greatest power among your
    // creatures. One of your {G} sources pays the {G}.
    const sm = greatestPowerManaOf(book, c);
    if (sm && ready(c)) {
      const x = Math.max(0, ...side.battlefield.filter((y) => isCreature(book, y)).map((y) => stats(book, y).power));
      const payer = all
        .filter((s) => s.iid !== c.iid && s.amount === 1 && !s.sacrifice && !s.once && !s.float && s.colors.includes(sm.input))
        .sort((a, b) => a.colors.length - b.colors.length)[0];
      if (payer && x >= 2) {
        all.splice(all.indexOf(payer), 1);
        all.push({ iid: c.iid, name: c.name, colors: ["W", "U", "B", "R", "G"], amount: x, also: [payer.iid], float: true });
      }
    }
  }
  // Paradise Mantle: its creature taps for one mana of any colour.
  for (const e of side.battlefield) {
    if (e.attachedTo === undefined || !equipManaOf(infoOf(book, e))) continue;
    const c = side.battlefield.find((x) => x.iid === e.attachedTo);
    if (!c || !ready(c) || all.some((s) => s.iid === c.iid || s.also?.includes(c.iid))) continue;
    all.push({ iid: c.iid, name: c.name, colors: ["W", "U", "B", "R", "G"], amount: 1 });
  }
  // A Spirit Guide in the opponent's hand: exiled for its mana, when
  // nothing else pays. (Yours is yours to exile by hand.)
  if (seat === "opp") {
    for (const c of side.hand) {
      const colors = exclude.includes(c.iid) ? null : handManaOf(infoOf(book, c));
      if (colors) all.push({ iid: c.iid, name: c.name, colors: [...new Set(colors)], amount: colors.length, exile: true });
    }
  }
  return [...poolSources(g.pool?.[seat]), ...all];
}

/** Pay: tap the sources (sacrificing the one-shot ones) and spend the
    floating mana that was used. */
function spend(g: PracticeGame, seat: Seat, paid: Payment, sources: Source[], book: CardBook) {
  const floating = new Set(paid.tap.filter((t) => t < 0).map((t) => -t - 1));
  if (floating.size && g.pool) g.pool[seat] = g.pool[seat].filter((_, i) => !floating.has(i));
  for (const t of paid.tap) {
    if (t < 0) continue;
    const src = sources.find((x) => x.iid === t);
    if (src?.exile) {
      moveTo(g, t, "exile", { exact: true });
      say(g, seat, `${who(seat)} ${verb(seat, "exile")} ${src.name} from ${seat === "you" ? "your" : "its"} hand for mana.`);
    } else if (src?.sacrifice) {
      const name = findCard(g, t)?.card.name;
      moveTo(g, t, "graveyard");
      say(g, seat, `${who(seat)} sacrifice${seat === "you" ? "" : "s"} ${name} for mana.`);
    } else if (src?.once) g.once = [...(g.once ?? []), t];
    else {
      update(g, t, (c) => ({ ...c, tapped: true }));
      becameTapped(g, seat, t, book);
    }
    for (const a of src?.also ?? []) {
      update(g, a, (c) => ({ ...c, tapped: true }));
      becameTapped(g, seat, a, book);
    }
    // Ancient Tomb: the mana hurts.
    if (src?.pain) {
      const painter = findCard(g, t)?.card ?? null;
      const dealt = scaleDamage(g, book, seat, painter, seat, src.pain);
      say(g, seat, `${src.name} deals ${dealt} damage to ${seat === "you" ? "you" : "the opponent"}.`);
      loseLife(g, seat, dealt, book);
    }
    // A source makes all its mana at once: what this payment doesn't use
    // floats, for the turn's next spell. (Mana Vault paid a {1} and its
    // other two were gone: the three-mana spell after it couldn't be cast.)
    const left = src && !src.exile ? src.amount - (paid.used[t] ?? 0) : 0;
    if (src && left > 0) {
      if (!g.pool) g.pool = { you: [], opp: [] };
      g.pool[seat] = [...g.pool[seat], ...Array.from({ length: left }, () => src.colors.join(""))];
    }
    // Vivi, Selvala: said, since the amount is theirs to work out.
    if (src?.float) say(g, seat, `${faceName(findCard(g, t)?.card ?? ({ name: src.name } as PlayCard))} adds ${src.amount} mana${left > 0 ? ` (${left} left floating)` : ""}.`);
  }
}

/** The colours a seat may pay for with 2 life a pip (K'rrik: ["B"]). */
export function lifeFor(g: PracticeGame, seat: Seat, book: CardBook): string[] {
  return [...new Set(g.sides[seat].battlefield.flatMap((c) => lifeForMana(book, c)))];
}

/** Life the AI keeps when it pays life for mana (K'rrik, phyrexian mana):
    enough to live through the other side's creatures. */
function lifeFloor(g: PracticeGame, seat: Seat, book: CardBook): number {
  const threat = g.sides[other(seat)].battlefield.filter((c) => isCreature(book, c)).reduce((n, c) => n + Math.max(0, stats(book, c).power), 0);
  return Math.max(5, threat + 1);
}

/** What the AI pays for a cost now, with life where a card lets it, and
    never below its floor. */
function aiPay(g: PracticeGame, seat: Seat, cost: Cost, sources: Source[], book: CardBook, opts: { x?: number; life?: number; keep?: string[] } = {}) {
  const paid = payCost(cost, sources, { ...opts, lifeFor: lifeFor(g, seat, book) });
  if (!paid) return null;
  // The life its lands cost (Ancient Tomb) counts too.
  const life = paid.life + paid.pain;
  if (life > (opts.life ?? 0) && g.sides[seat].life - life < lifeFloor(g, seat, book)) return null;
  return paid;
}

const emptyPool = (g: PracticeGame, seat?: Seat) => {
  if (!g.pool) g.pool = { you: [], opp: [] };
  if (seat) g.pool[seat] = [];
  else g.pool = { you: [], opp: [] };
};

/** How short a seat is of each colour: what its hand and command zone ask
    for, over what it can already make. A card it wins with or finds with
    counts three times, a cheap one twice: Thassa's Oracle's {U}{U} is two
    blue sources wanted, not "blue: yes". */
export function colourNeeds(g: PracticeGame, seat: Seat, book: CardBook, without?: number): Record<string, number> {
  const side = g.sides[seat];
  const have: Record<string, number> = {};
  for (const src of manaSources(side, book, g.turn)) for (const c of src.colors) have[c] = (have[c] ?? 0) + src.amount;
  const need: Record<string, number> = {};
  for (const c of [...side.hand.filter((x) => !isLand(x) && x.iid !== without), ...side.command]) {
    const info = infoOf(book, c);
    const weight = (handWorth(c, book) >= 4 ? 3 : 1) * ((info?.manaValue ?? 0) <= 3 ? 2 : 1);
    const pips = parseCost(info?.manaCost ?? null).pips.flat().filter((x) => /^[WUBRG]$/.test(x));
    // Two pips of one colour want two sources of it.
    const most: Record<string, number> = {};
    for (const x of pips) most[x] = (most[x] ?? 0) + 1;
    for (const [x, n] of Object.entries(most)) need[x] = Math.max(need[x] ?? 0, 0) + weight * Math.max(0.25, n - (have[x] ?? 0));
  }
  const out: Record<string, number> = {};
  for (const [x, n] of Object.entries(need)) out[x] = n / (1 + (have[x] ?? 0));
  return out;
}

/** A land the AI plays: a shock land enters untapped for 2 life while
    that's affordable; a fetch land cracks at once for the land that best
    fits the hand. */
function aiLandEnters(g: PracticeGame, seat: Seat, land: PlayCard, book: CardBook) {
  const info = infoOf(book, land);
  const shock = shockLife(info);
  const untappedShock = shock > 0 && g.sides[seat].life > 6;
  moveTo(g, land.iid, "battlefield", { tapped: shock > 0 ? !untappedShock : entersTapped(info, ownTurnOf(g.turn)) });
  landEntered(g, seat, book, land.iid);
  if (untappedShock) {
    say(g, seat, `${who(seat)} pay${seat === "you" ? "" : "s"} ${shock} life for ${land.name} to enter untapped.`);
    loseLife(g, seat, shock, book);
  }
  const fetch = fetchOf(info);
  if (!fetch) return;
  const side = g.sides[seat];
  const fits = side.library.filter((c) => {
    if (!isLand(c)) return false;
    const t = (infoOf(book, c)?.typeLine ?? c.typeLine ?? "").toLowerCase();
    if (fetch.basic && !t.includes("basic")) return false;
    return fetch.types.some((w) => w === "land" || t.includes(w));
  });
  if (!fits.length) return;
  // The land that makes what the hand is shortest of. (It counted colours
  // as had or not: with Diabolic Intent and Demonic Consultation in hand
  // it fetched Volcanic Island.)
  const short = colourNeeds(g, seat, book);
  const score = (c: PlayCard) => {
    const colors = manaOutput(infoOf(book, c), c.typeLine)?.colors ?? [];
    return colors.reduce((n, x) => n + (short[x] ?? 0), 0) * 10 + colors.length - (entersTapped(infoOf(book, c), ownTurnOf(g.turn)) ? 5 : 0);
  };
  const pick = fits.reduce((a, b) => (score(b) > score(a) ? b : a));
  if (fetch.life) loseLife(g, seat, fetch.life, book);
  moveTo(g, land.iid, "graveyard");
  say(g, seat, `${who(seat)} crack${seat === "you" ? "" : "s"} ${land.name} for ${pick.name}.`);
  const pickInfo = infoOf(book, pick);
  const pickShock = shockLife(pickInfo);
  const pickUntapped = !fetch.tapped && (pickShock ? g.sides[seat].life > 6 : !entersTapped(pickInfo, ownTurnOf(g.turn)));
  moveTo(g, pick.iid, "battlefield", { tapped: !pickUntapped });
  landEntered(g, seat, book);
  if (pickShock && pickUntapped) {
    say(g, seat, `${who(seat)} pay${seat === "you" ? "" : "s"} ${pickShock} life for ${pick.name} to enter untapped.`);
    loseLife(g, seat, pickShock, book);
  }
  g.sides[seat] = { ...g.sides[seat], library: shuffled(g.sides[seat].library) };
}

// ── Turns ──────────────────────────────────────────────────────────────

/** The active player's turn begins: untap, and draw (not the first player
    on turn one). */
export function startTurn(g0: PracticeGame, book: CardBook = {}): PracticeGame {
  const g = structuredClone(g0);
  const seat = g.active;
  const side = g.sides[seat];
  // Untap, but not what "doesn't untap during your untap step" (Mana Vault).
  g.sides[seat] = { ...side, battlefield: side.battlefield.map((c) => (c.tapped && staysTapped(book, c) ? c : { ...c, tapped: false })) };
  g.landPlayed = false;
  g.drawn = { you: 0, opp: 0 };
  g.spells = { you: 0, opp: 0 };
  g.attacked = [];
  g.once = [];
  g.mayCast = [];
  // Protection "until your next turn" ends here.
  if (g.shield?.[seat]) g.shield = { ...g.shield, [seat]: false };
  say(g, seat, `Turn ${g.turn} — ${seat === "you" ? "your turn" : "the opponent's turn"}.`);
  // A Pact from the turn before: paid now, or the game is lost.
  for (const pact of (g.pacts ?? []).filter((x) => x.seat === seat)) {
    if (g.winner) break;
    if (seat === "you") {
      say(g, "you", `${pact.name}: pay ${pact.cost} now, or you lose the game.`);
      continue;
    }
    const sources = availableMana(g, seat, book);
    const paid = aiPay(g, seat, parseCost(pact.cost), sources, book);
    if (paid) {
      spend(g, seat, paid, sources, book);
      say(g, seat, `The opponent pays ${pact.cost} for ${pact.name}.`);
    } else {
      say(g, seat, `The opponent can't pay ${pact.cost} for ${pact.name}: it loses the game.`);
      g.winner = "you";
    }
  }
  if (g.pacts?.some((x) => x.seat === seat)) g.pacts = g.pacts.filter((x) => x.seat !== seat);
  // The One Ring: a life for each burden counter, at its controller's upkeep.
  for (const c of g.sides[seat].battlefield) {
    if (!c.burden || !burdenDrawOf(book, c) || g.winner) continue;
    say(g, seat, `${faceName(c)}: ${who(seat)} ${verb(seat, "lose")} ${c.burden} life (its burden).`);
    loseLife(g, seat, c.burden, book);
  }
  // "At the beginning of each upkeep, create a 1/1 … Pest" (Beledros
  // Witherbloom): every upkeep, for whoever controls it.
  for (const s of ["you", "opp"] as Seat[]) {
    for (const c of [...g.sides[s].battlefield]) {
      const t = upkeepTokenOf(book, c);
      if (!t) continue;
      addTokens(g, s, { name: t.name, power: t.power, toughness: t.toughness, keywords: [], kind: "creature" }, t.count);
      say(g, s, `${faceName(c)}: ${s === "you" ? "you create" : "the opponent creates"} ${t.count === 1 ? "a" : t.count} ${t.name} token${t.count === 1 ? "" : "s"} (${t.power}/${t.toughness}).`);
    }
  }
  // Revel in Riches: ten Treasures at the upkeep win the game.
  const revel = g.sides[seat].battlefield.find((c) => winsWithTreasures(book, c));
  if (revel && g.sides[seat].battlefield.filter((c) => c.token?.kind === "artifact" && /^treasure$/i.test(c.name)).length >= 10) {
    g.winner = seat;
    say(g, seat, `${revel.name}: ${seat === "you" ? "you control" : "the opponent controls"} ten or more Treasures, and ${seat === "you" ? "you win" : "the opponent wins"}.`);
    return g;
  }
  // "At the beginning of your upkeep, …" (Phyrexian Arena), before the draw.
  for (const c of [...g.sides[seat].battlefield]) {
    const out = triggersOf(book, c).upkeep;
    if (out && !g.winner) applyOutcome(g, seat, c, out, book);
  }
  for (const c of [...g.sides[seat].battlefield]) {
    // Mana Crypt: "flip a coin. If you lose the flip, it deals 3 damage to you."
    const flip = coinFlipPainOf(book, c);
    if (!flip || g.winner) continue;
    if (coin.flip()) say(g, seat, `${c.name}: ${seat === "you" ? "you win" : "the opponent wins"} the flip.`);
    else {
      const dealt = scaleDamage(g, book, seat, c, seat, flip);
      say(g, seat, `${c.name}: ${seat === "you" ? "you lose" : "the opponent loses"} the flip, and it deals ${dealt} damage to ${seat === "you" ? "you" : "the opponent"}.`);
      loseLife(g, seat, dealt, book);
    }
  }
  // "Cumulative upkeep {1}" (Mystic Remora): an age counter, then pay for
  // each or sacrifice it. The opponent pays while it's {2} or less; yours
  // is yours to pay (or sacrifice) by hand.
  for (const c of [...g.sides[seat].battlefield]) {
    const each = cumulativeUpkeepOf(book, c);
    if (each === null || g.winner) continue;
    const age = (c.age ?? 0) + 1;
    update(g, c.iid, (x) => ({ ...x, age }));
    const owed = each * age;
    if (seat === "you") {
      say(g, "you", `${faceName(c)}: cumulative upkeep, now {${owed}}. Pay it, or sacrifice ${faceName(c)} from its menu.`);
      continue;
    }
    const sources = availableMana(g, seat, book);
    // Only while it leaves mana for the turn (a land still to play counts):
    // paid with its only land, Mystic Remora cost the opponent its whole turn.
    const mana = manaTotal(sources) + (!g.landPlayed && g.sides[seat].hand.some((x) => isLand(x)) ? 1 : 0);
    const paid = owed <= 2 && mana - owed >= 1 ? aiPay(g, seat, parseCost(`{${owed}}`), sources, book) : null;
    if (paid) {
      spend(g, seat, paid, sources, book);
      say(g, seat, `The opponent pays {${owed}} for ${faceName(c)}'s cumulative upkeep.`);
    } else {
      moveTo(g, c.iid, "graveyard");
      say(g, seat, `The opponent doesn't pay ${faceName(c)}'s cumulative upkeep: it's sacrificed.`);
    }
  }
  // Necropotence, Necrodominance: no draw step.
  const skips = g.sides[seat].battlefield.find((c) => skipsDrawOf(book, c));
  if (skips && g.turn > 1 && !g.winner) say(g, seat, `${faceName(skips)}: ${who(seat)} ${verb(seat, "skip")} the draw step.`);
  else if (g.turn > 1 && !g.winner) drawCards(g, seat, 1, book, { step: true });
  // Mana Vault, still tapped at the draw step.
  for (const c of g.sides[seat].battlefield) {
    const pain = c.tapped ? tappedPainOf(book, c) : 0;
    if (!pain || g.winner) continue;
    const dealt = scaleDamage(g, book, seat, c, seat, pain);
    say(g, seat, `${c.name} is tapped: it deals ${dealt} damage to ${seat === "you" ? "you" : "the opponent"}.`);
    loseLife(g, seat, dealt, book);
  }
  checkState(g, book);
  return g;
}

/** The coin for Mana Crypt: true wins the flip. A test sets it. */
export const coin = { flip: () => Math.random() < 0.5, d20: () => 1 + Math.floor(Math.random() * 20) };

/** The most cards a seat may keep at the end of its turn: seven, or none
    to speak of with "You have no maximum hand size" (Reliquary Tower). */
export const maxHandSize = (g: PracticeGame, seat: Seat, book: CardBook) =>
  g.sides[seat].battlefield.some((c) => noMaxHandSize(book, c))
    ? Infinity
    : Math.min(7, ...g.sides[seat].battlefield.map((c) => handSizeOf(book, c) ?? 7));

/** The end of your turn with more than seven cards in hand: the game asks
    for a discard (call it again until it changes nothing). */
export function playerCleanup(g0: PracticeGame, book: CardBook): PracticeGame {
  if (g0.winner || g0.choice || g0.active !== "you") return g0;
  const over = g0.sides.you.hand.length - maxHandSize(g0, "you", book);
  if (over <= 0) return g0;
  const g = structuredClone(g0);
  g.choice = { kind: "discard", source: "The end of your turn", by: "you", loot: true, cleanup: true };
  return g;
}

/** End the turn: damage and "until end of turn" wear off, and the other
    player's turn starts. */
export function endTurn(g0: PracticeGame, book: CardBook = {}, combos: DeckCombo[] = []): PracticeGame {
  if (g0.winner) return g0;
  const g = structuredClone(g0);
  g.combat = null;
  // A tax left unanswered wasn't paid.
  for (const tax of g.taxes ?? []) unpaid(g, tax, tax.count, book);
  delete g.taxes;
  // Damage and "until end of turn" wear off (the cleanup, here before the
  // end step's checks, which only touch players and copies).
  for (const seat of ["you", "opp"] as Seat[]) {
    const side = g.sides[seat];
    g.sides[seat] = { ...side, battlefield: side.battlefield.map(({ damage: _d, pump: _p, switched: _s, eot: _e, ...c }) => c) };
  }
  endStep(g, book);
  if (g.winner) return g;
  // Cards that were only its to play this turn (Jeska's Will) are gone.
  for (const seat of ["you", "opp"] as Seat[]) {
    const gone = g.sides[seat].hand.filter((c) => c.fleeting && (c.fleetingUntil === undefined || g.turn >= c.fleetingUntil));
    if (!gone.length) continue;
    for (const c of gone) moveTo(g, c.iid, "exile", { exact: true });
    say(g, seat, `${gone.map((c) => c.name).join(", ")} ${gone.length === 1 ? "stays" : "stay"} in exile: not played ${gone.some((c) => c.fleetingUntil !== undefined) ? "in time" : "this turn"}.`);
  }
  // The AI discards down to seven (you're asked: playerCleanup).
  if (g.active === "opp") {
    const max = maxHandSize(g, "opp", book);
    const gone: string[] = [];
    while (g.sides.opp.hand.length > max) {
      const pick = aiDiscardPick(g, "opp", book, combos);
      if (!pick) break;
      moveTo(g, pick.iid, "graveyard");
      gone.push(pick.name);
    }
    if (gone.length) say(g, "opp", `The opponent discards down to ${max} cards: ${gone.join(", ")}.`);
  }
  emptyPool(g);
  // An extra turn (Time Warp) comes before the other player's.
  if ((g.extraTurns?.[g.active] ?? 0) > 0) {
    g.extraTurns![g.active] -= 1;
    say(g, g.active, `${who(g.active)} ${verb(g.active, "take")} an extra turn.`);
    // The newest extra turn comes first, and Final Fortune's is the last.
    if ((g.doomTurns?.[g.active] ?? 0) > 0) {
      g.doomTurns![g.active] -= 1;
      g.doomed = g.active;
    }
  } else g.active = other(g.active);
  g.turn += 1;
  return startTurn(g, book);
}

/** The end step's automatic triggers: Kratos punishes the creatures that
    didn't attack, and Inalla's copies are exiled. (Braids asks, so the
    table runs it first: playerEndStep, aiEndStep.) */
function endStep(g: PracticeGame, book: CardBook) {
  const seat = g.active;
  // "At the beginning of your end step, …"
  for (const c of [...g.sides[seat].battlefield]) {
    const out = triggersOf(book, c).endStep;
    if (out && !g.winner) applyOutcome(g, seat, c, out, book);
  }
  for (const s of ["you", "opp"] as Seat[]) {
    for (const c of g.sides[s].battlefield) {
      if (!punishesIdleOf(book, c)) continue;
      const idle = g.sides[seat].battlefield.filter((x) => isCreature(book, x) && !(g.attacked ?? []).includes(x.iid)).length;
      if (!idle) continue;
      const dealt = scaleDamage(g, book, s, c, seat, idle);
      say(g, s, `${faceName(c)} deals ${dealt} damage to ${seat === "you" ? "you" : "the opponent"}: ${idle === 1 ? "a creature" : `${idle} creatures`} that didn't attack.`);
      loseLife(g, seat, dealt, book);
    }
  }
  for (const s of ["you", "opp"] as Seat[]) {
    for (const c of g.sides[s].battlefield.filter((x) => x.exileAtEnd)) {
      moveTo(g, c.iid, "exile");
      say(g, s, `The copy of ${c.name} is exiled.`);
    }
  }
  // Necropotence, Necrodominance: cards for life. Yours are yours to take
  // by hand.
  for (const c of [...g.sides[seat].battlefield]) {
    const kind = lifeForCardsOf(book, c);
    if (!kind || g.winner) continue;
    if (seat === "you") {
      say(g, "you", `${faceName(c)}: pay life for cards now if you want them (Draw, and your life total).`);
      continue;
    }
    const side = g.sides[seat];
    // It digs deep, as the card is played: every life above 15 (or what
    // the player's creatures threaten, and four) becomes a card, twenty at
    // most, and the best of them are kept at cleanup. Below that, two a
    // turn while it has 8 life left: it has no draw step.
    const safe = Math.max(15, lifeFloor(g, seat, book) + 4);
    const spare = side.life > safe ? Math.min(20, side.life - safe) : side.life > Math.max(8, lifeFloor(g, seat, book)) ? 2 : 0;
    // The card its own tutor put on top this turn is always taken, while a
    // life can be spared: it has no draw step to get it by.
    const sought = side.library[0]?.sought && side.life > 1 ? 1 : 0;
    const n = Math.max(0, Math.min(Math.max(spare, sought), side.library.length));
    if (!n) continue;
    loseLife(g, seat, n, book);
    if (kind === "draw") drawCards(g, seat, n, book);
    else g.sides[seat] = { ...g.sides[seat], library: g.sides[seat].library.slice(n), hand: [...g.sides[seat].hand, ...g.sides[seat].library.slice(0, n)] };
    say(g, seat, `${faceName(c)}: the opponent pays ${n} life for ${n} card${n === 1 ? "" : "s"}.`);
  }
  // A card a tutor put on top was "sought" for this turn only.
  for (const z of ["library", "hand"] as const) {
    if (!g.sides[seat][z].some((c) => c.sought)) continue;
    g.sides[seat] = {
      ...g.sides[seat],
      [z]: g.sides[seat][z].map((c) => {
        const plain = { ...c };
        delete plain.sought;
        return plain;
      }),
    };
  }
  // "At the beginning of the end step, sacrifice this" (Underworld Breach).
  for (const s of ["you", "opp"] as Seat[]) {
    for (const c of g.sides[s].battlefield.filter((x) => triggersOf(book, x).endSacrifice)) {
      moveTo(g, c.iid, "graveyard");
      say(g, s, `${s === "you" ? "You sacrifice" : "The opponent sacrifices"} ${faceName(c)}: it only lasts the turn.`);
      if (isCreature(book, c)) creatureDied(g, s, c, book);
    }
  }
  checkState(g, book);
  // Final Fortune's extra turn ends, and the game with it.
  if (g.doomed === seat && !g.winner) {
    g.winner = other(seat);
    say(g, null, seat === "you" ? "The extra turn is over: you lose the game." : "The opponent's extra turn is over: it loses the game. You win!");
  }
  if (g.doomed === seat) g.doomed = null;
}

// ── Your side (by hand) ────────────────────────────────────────────────

/** A card from your hand or command zone, played as the solo table would:
    a permanent onto the battlefield, an instant or sorcery to the graveyard.
    Not checked; you're the rules. */
/** Where you may play a card from: your hand, the command zone, or your
    graveyard when a card let you this turn (Silas Renn). */
const playableZone = (g: PracticeGame, at: { seat: Seat; zone: Zone; card: PlayCard }) =>
  at.seat === "you" && (at.zone === "hand" || at.zone === "command" || (at.zone === "graveyard" && !!g.mayCast?.includes(at.card.iid)));

export function playerPlay(g0: PracticeGame, iid: number, book: CardBook = {}): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || !playableZone(g0, at)) return g0;
  const g = structuredClone(g0);
  const card = at.card;
  if (at.zone === "command") g.tax.you += 1;
  if (at.zone === "graveyard") g.mayCast = g.mayCast!.filter((i) => i !== iid);
  // The face that's up is what's played (turn a modal card over for its land).
  if (isLand(card) && at.zone === "hand") g.landPlayed = true;
  const triggers = isLand(card) ? null : () => castTriggers(g, "you", card, book);
  if (resolvesToGraveyard(faceUpType(card))) {
    say(g, "you", `You cast ${card.name}.`, card);
    triggers?.();
    moveTo(g, iid, "graveyard");
  } else {
    say(g, "you", `You ${isLand(card) ? "play" : "cast"} ${card.name}.`, isLand(card) ? undefined : card);
    triggers?.();
    moveTo(g, iid, "battlefield");
    if (isLand(card)) landEntered(g, "you", book, at.zone === "hand" ? iid : undefined);
  }
  checkState(g, book);
  return g;
}

/** Your permanent has entered (it resolved, not countered): what the table
    carries out as it enters (Kefka's discard, Selvala's draw, Inalla's
    copy, the Elvenking's loot), and an Aura asks where it goes (then
    Light-Paws may search: the table opens that). */
export function playerEnters(g0: PracticeGame, iid: number, book: CardBook): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || at.seat !== "you" || at.zone !== "battlefield") return g0;
  const g = structuredClone(g0);
  const copied = entered(g, "you", at.card, book, { cast: true });
  if (copied && /\benters\b/i.test(faceText(infoOf(book, at.card), at.card))) say(g, "you", `Resolve: the copy's enters ability (${at.card.name}).`);
  if (discardTriggerOf(book, at.card)?.enters && !g.choice) discardTrigger(g, "you", at.card, book);
  if (isType(book, at.card, "aura") && !g.choice && auraHosts(g, "you", at.card, book).length) {
    const lightPaws = g.sides.you.battlefield.find((c) => auraTutorOf(book, c));
    g.choice = { kind: "attach", source: at.card.name, by: "you", aura: iid, tutor: lightPaws?.iid };
  }
  checkState(g, book);
  return g;
}

/** Your instant or sorcery has resolved (not countered): what the table
    carries out for it. A wheel: both hands go and both draw (the AI's
    hand isn't yours to move by hand). */
export function playerSpellResolves(g0: PracticeGame, iid: number, book: CardBook): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || at.seat !== "you" || at.zone !== "graveyard") return g0;
  const w = wheelSpellOf(book, at.card);
  const ts = w ? null : treasureSpellOf(book, at.card);
  const exiler = libraryExilerOf(infoOf(book, at.card));
  // Consultation or Pact goes for the win only with Thassa's Oracle in hand
  // or Laboratory Maniac out; as a tutor it's yours to resolve by hand.
  const goesForWin =
    !!exiler && (g0.sides.you.hand.some((c) => oracleWinOf(book, c)) || g0.sides.you.battlefield.some((c) => oracleWinOf(book, c) || emptyDrawWinsOf(book, c)));
  // Your storm spell: the table counts the copies; they're yours to resolve.
  const copies = hasStorm(infoOf(book, at.card)) ? stormCount(g0) : 0;
  const again = extraTurnOf(infoOf(book, at.card));
  if (!w && !ts && !goesForWin && !copies && !again) return g0;
  const g = structuredClone(g0);
  if (again) extraTurn(g, "you", at.card.name, extraTurnLosesOf(infoOf(book, at.card)));
  if (copies) say(g, "you", `${at.card.name}: storm, ${copies === 1 ? "a copy" : `${copies} copies`} (${copies + 1} in all). Resolve them by hand.`);
  if (goesForWin && exiler) libraryExile(g, "you", at.card.name, exiler, book);
  else if (w) wheel(g, "you", w, at.card.name, book, iid);
  else if (ts) {
    const then = { draw: ts.draw, treasures: treasureCount(g, "you", ts.treasures) };
    // The extra cost is yours to pick: the draw and the Treasures follow it.
    const fits = ts.cost === "discard" ? g.sides.you.hand.length > 0 : ts.cost === "sacrifice" ? g.sides.you.battlefield.some((c) => sacrificable(book, c, "artifact or creature")) : false;
    if (fits && !g.choice) {
      g.choice =
        ts.cost === "discard"
          ? { kind: "discard", source: at.card.name, by: "you", loot: true, then }
          : { kind: "sacrifice", source: at.card.name, by: "you", what: "artifact or creature", then };
      return g;
    }
    // Nothing to discard or sacrifice: the spell couldn't have been cast.
    if (ts.cost && !fits) say(g, "you", `(${at.card.name} needs ${ts.cost === "discard" ? "a card to discard" : "an artifact or creature to sacrifice"}: nothing happens. Undo takes it back.)`);
    else treasureSpellEffect(g, "you", at.card.name, then, book);
  }
  checkState(g, book);
  return g;
}

/** Your permanent's activated wheel (Magus of the Wheel): paid from your
    untapped mana, tapped and sacrificed as it says, then the wheel. */
export function playerWheelAbility(g0: PracticeGame, iid: number, book: CardBook): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || at.seat !== "you" || at.zone !== "battlefield") return g0;
  const wa = wheelAbilityOf(book, at.card);
  if (!wa || (wa.tap && at.card.tapped)) return g0;
  const g = structuredClone(g0);
  if (wa.tap) update(g, iid, (c) => ({ ...c, tapped: true }));
  if (wa.mana) payForYou(g, parseCost(wa.mana), `${at.card.name}'s ability`, book);
  if (wa.sacrifice) moveTo(g, iid, "graveyard");
  say(g, "you", `You ${wa.sacrifice ? "sacrifice" : "activate"} ${at.card.name}.`, at.card);
  wheel(g, "you", wa, at.card.name, book);
  checkState(g, book);
  return g;
}

/** Any other move of one of your cards (the ⋯ menu), or of the opponent's,
    to resolve your own spells: destroy, exile, return to hand. */
export function moveAnyCard(g0: PracticeGame, iid: number, to: Zone, opts: { bottom?: boolean } = {}): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || (at.zone === to && to !== "library")) return g0;
  const g = structuredClone(g0);
  // Your own commander goes where you put it; the opponent's goes back to
  // its command zone when you destroy or exile it.
  moveTo(g, iid, to, { ...opts, exact: at.seat === "you" });
  if (at.seat === "opp") {
    const verb = to === "graveyard" ? "destroy" : to === "exile" ? "exile" : to === "hand" ? "return" : "move";
    say(g, "you", `You ${verb} ${at.card.name}${to === "hand" ? " to its owner's hand" : ""}.`);
  }
  return g;
}

export function tapToggle(g0: PracticeGame, iid: number): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || at.zone !== "battlefield") return g0;
  const g = structuredClone(g0);
  update(g, iid, (c) => ({ ...c, tapped: !c.tapped }));
  return g;
}

export function adjustLife(g0: PracticeGame, seat: Seat, delta: number, book: CardBook): PracticeGame {
  const g = structuredClone(g0);
  if (delta < 0) loseLife(g, seat, -delta, book);
  else g.sides[seat] = { ...g.sides[seat], life: g.sides[seat].life + delta };
  checkState(g, book);
  return g;
}

/** You give the game up: the opponent wins, and the game is over (it counts
    as a loss in the deck's record). */
export function concede(g0: PracticeGame): PracticeGame {
  if (g0.winner) return g0;
  const g = structuredClone(g0);
  g.winner = "opp";
  g.choice = undefined;
  say(g, null, "You concede. The opponent wins.");
  return g;
}

/** Would drawing from an empty library win for this seat (Laboratory
    Maniac; Jace, Wielder of Mysteries)? */
export const winsOnEmptyDraw = (g: PracticeGame, seat: Seat, book: CardBook) => g.sides[seat].battlefield.some((c) => emptyDrawWinsOf(book, c));

/** You draw by hand (the Draw button): through the engine, so what watches
    your draws sees them (Nekusar, Smothering Tithe). */
export function playerDraws(g0: PracticeGame, n: number, book: CardBook): PracticeGame {
  // From an empty library only with Laboratory Maniac or Jace out: that wins.
  const left = g0.sides.you.library.length;
  if (g0.winner || n <= 0 || (!left && !winsOnEmptyDraw(g0, "you", book))) return g0;
  const g = structuredClone(g0);
  drawCards(g, "you", left ? Math.min(n, left) : 1, book);
  checkState(g, book);
  return g;
}

/** Replace your side (a solo-table move: draw, mulligan, shuffle…). */
export function withYourSide(g0: PracticeGame, fn: (s: PlaytestState) => PlaytestState): PracticeGame {
  const next = fn(g0.sides.you);
  if (next === g0.sides.you) return g0;
  return { ...g0, sides: { ...g0.sides, you: next } };
}

// ── The AI's side (checked) ────────────────────────────────────────────

export interface Step {
  game: PracticeGame;
  ok: boolean;
}

/** Why the AI can't cast a card it could pay for: it has no mana cost
    (Lotus Bloom is suspended, not cast), it's a Mox Diamond with no land
    card to discard, or it's an Aura with nothing to go on. `effects` are the
    plan's, for the target it names. */
export function uncastable(g: PracticeGame, seat: Seat, card: PlayCard, book: CardBook, effects: PlanAction["effects"] = []): string | null {
  const info = infoOf(book, card);
  if (info && !info.manaCost && /^suspend \d+/im.test(info.oracleText ?? "")) return `${card.name} has no mana cost: it can only be suspended.`;
  if (entersForALand(book, card) && !g.sides[seat].hand.some(isLand)) return `The opponent has no land card to discard for ${card.name}.`;
  // An Aura needs something to go on as it's cast. (The AI used to pay for
  // one with no creature in play, and lose it to the graveyard.)
  if (isType(book, card, "aura") && aiAuraHost(g, seat, card, effects, book) === undefined) return `${card.name} has nothing to enchant.`;
  // "As an additional cost to cast this spell, sacrifice a creature."
  const sac = sacrificeCostOf(info);
  if (sac && !g.sides[seat].battlefield.some((c) => sacrificable(book, c, sac))) return `${card.name} needs ${/^[aeiou]/.test(sac) ? "an" : "a"} ${sac} to sacrifice.`;
  // Demonic Consultation is the win with Thassa's Oracle. Without it it's a
  // tutor that costs the library above the card: only for a card the plan
  // names. (Cast with no name, it exiled 40 cards for the dearest spell
  // left. Tainted Pact with no name stops at its first spell.)
  if (seat === "opp" && libraryExilerOf(info) === "consultation" && !emptyLibraryWins(g, seat, book) && !effects.some((e) => e.type === "search" && (e.name ?? "").trim())) {
    return `${card.name} is for the win with Thassa's Oracle; as a tutor it needs a search effect naming the card`;
  }
  // A clone with nothing to copy is a blank card.
  if (seat === "opp" && cloneTypeOf(book, card) && !aiCloneTarget(g, seat, card, book)) return `${card.name} has no ${cloneTypeOf(book, card)} to copy`;
  return null;
}

/** A plan's removal spell aimed at something its text doesn't allow: a
    Pyroblast (blue only) on a red creature, a Doom Blade on a black one.
    The plan names its own targets, so the table checks them: a spell whose
    every "destroy / exile / counter target" asks for one colour may only
    hit that colour; a spell with one way to be cast is held to all of its
    conditions (type, cost, size, a keyword). Null when the targets are
    fine, or the card isn't one the table can read. */
function mistargeted(g: PracticeGame, card: PlayCard, effects: PlanAction["effects"], book: CardBook): string | null {
  const info = infoOf(book, card);
  const aimed = effects.filter((e) => e.type === "destroy" || e.type === "exile" || e.type === "bounce" || e.type === "damage");
  if (!info || !aimed.length) return null;
  const targets = aimed.flatMap((e) => {
    const iid = parseCardId(e.target);
    const at = iid === null ? null : findCard(g, iid);
    return at && at.zone === "battlefield" ? [at.card] : [];
  });
  if (!targets.length) return null;
  const gate = colourGateOf(info);
  const pipOf = (c: PlayCard) => (c.token ? "" : (infoOf(book, c)?.manaCost ?? "").split(" // ")[0]!);
  const off = gate ? targets.find((c) => !new RegExp(`\\{[^}]*${gate}[^}]*\\}`).test(pipOf(c))) : undefined;
  if (off) return `${card.name} can only hit a ${COLOUR_NAME[gate!]} card, and ${off.name} isn't one.`;
  // One way to cast it (no "Choose one"): every condition of its target.
  if (/•|\bchoose (?:one|two)\b/i.test(info.oracleText ?? "")) return null;
  const r = removalOf(info, "instant") ?? removalOf(info, "sorcery");
  if (!r) return null;
  const attacking = new Set(g.combat?.attackers ?? []);
  const bad = targets.find((c) => !removalCanTarget(book, r, c, attacking.has(c.iid)));
  return bad ? `${card.name} can't target ${bad.name}.` : null;
}

const COLOUR_NAME: Record<string, string> = { W: "white", U: "blue", B: "black", R: "red", G: "green" };

/** How many other cards a cast from the graveyard exiles while Underworld
    Breach is out on this side; 0 with none out. */
export function escapeCost(g: PracticeGame, seat: Seat, book: CardBook): number {
  const costs = g.sides[seat].battlefield.filter((c) => !c.token).map((c) => graveyardEscapeOf(infoOf(book, c))).filter((n) => n > 0);
  return costs.length ? Math.min(...costs) : 0;
}

/** A card in the graveyard that may be cast by escape now: a nonland card,
    with enough other cards there to exile. */
export function escapable(g: PracticeGame, seat: Seat, card: PlayCard, book: CardBook): boolean {
  const n = escapeCost(g, seat, book);
  const grave = g.sides[seat].graveyard;
  return n > 0 && !isLand(card) && grave.some((c) => c.iid === card.iid) && grave.length - 1 >= n;
}

/** The cards exiled for an escape: what the graveyard can best spare.
    Lands and bodies first; a combo's pieces, a storm spell, tutors and
    rituals (which escape themselves) last. */
function escapeFodder(g: PracticeGame, seat: Seat, card: PlayCard, n: number, book: CardBook, combos: DeckCombo[]): PlayCard[] {
  const worth = (c: PlayCard) => {
    if (isLand(c)) return 0;
    const info = infoOf(book, c);
    if (hasStorm(info)) return 6;
    const kept = handWorth(c, book, combos);
    // A permanent that isn't a piece is the same card again for more: it goes before a spell.
    return kept ? kept : resolvesToGraveyard(info?.typeLine ?? c.typeLine) ? 1 : 0.5;
  };
  return g.sides[seat].graveyard
    .filter((c) => c.iid !== card.iid)
    .sort((a, b) => worth(a) - worth(b))
    .slice(0, n);
}

/** Whether a card in the AI's hand (or command zone) can be cast now, and
    what it costs including commander tax. From the graveyard: only a card
    it may cast from there (Silas Renn's pick, or escape). */
export function castable(g: PracticeGame, seat: Seat, card: PlayCard, book: CardBook, zone: Zone): boolean {
  if (isLand(card)) return zone === "hand" && !g.landPlayed && g.active === seat;
  if (zone === "graveyard" && !g.mayCast?.includes(card.iid) && !escapable(g, seat, card, book)) return false;
  if (uncastable(g, seat, card, book)) return false;
  return aiPay(g, seat, spellCost(g, seat, card, book, zone), availableMana(g, seat, book, [card.iid], { commander: card.commander }), book) !== null;
}

/** A cast in stages, so the player can answer it: "pay" pays and announces
    it (the card waits where it is), then "resolve" carries it out or
    "counter" sends it to the graveyard (a commander to the command zone).
    Without a stage, a cast does both at once. */
export interface CastStage {
  stage?: "pay" | "resolve" | "counter";
  /** "counter": what countered it, for the log. */
  by?: string;
  /** The deck's combos, for a plan's "combo" action. */
  combos?: DeckCombo[];
  /** The coloured mana the rest of the plan will ask for (`manaAhead`): a
      generic cost is paid with what those spells don't need. */
  keep?: string[];
}

/** The coloured mana a plan's later actions will ask for: its casts'
    coloured pips, and its abilities' costs. (Mana Vault was paid for with
    the only red land, and the Jeska's Will and Gamble planned after it
    couldn't be cast.) */
export function manaAhead(g: PracticeGame, rest: PlanAction[], book: CardBook): string[] {
  const out: string[] = [];
  const add = (cost: string | null | undefined) => {
    for (const pip of parseCost(cost).pips) if (pip.length === 1 && /^[WUBRGC]$/.test(pip[0]!)) out.push(pip[0]!);
  };
  for (const a of rest) {
    if (a.kind === "cast") {
      const c = findCard(g, parseCardId(a.card) ?? -1)?.card;
      if (c) add(infoOf(book, c)?.manaCost);
    } else if (a.kind === "activate") add(a.mana);
  }
  return out;
}

// ── Combos (lib/practice/combos.ts) ────────────────────────────────────

/** Where a combo stands for a seat right now. */
export interface ComboStatus {
  /** Every piece is in place and its mana can be paid: it can go off. */
  ready: boolean;
  /** Pieces that must be on the battlefield and are still in hand or the
      command zone: cast them first. */
  toCast: PlayCard[];
  /** Pieces out of reach, and where each one is. */
  missing: { name: string; where: Zone | "nowhere" }[];
  /** With every piece in place, what still stops it. */
  blocked: string | null;
  /** What it asks for besides its pieces and isn't there yet (cards in the
      graveyard): it can't be fixed by casting a piece. */
  needs: string | null;
}

const COMBO_ZONE: Record<string, Zone> = { B: "battlefield", H: "hand", G: "graveyard", E: "exile", C: "command", L: "library" };
const ZONE_ORDER: Zone[] = ["battlefield", "hand", "command", "graveyard", "exile", "library"];
/** Do the combo's steps tap this card, or use an ability of its own? */
function usesByTapping(steps: string, name: string): boolean {
  const short = name.split(" // ")[0]!.split(",")[0]!.toLowerCase();
  const text = steps.toLowerCase();
  return ["tap " + short, "tapping " + short, "activate " + short, "activating " + short].some((t) => text.includes(t));
}
const sameCard = (card: PlayCard, name: string) => {
  const want = name.toLowerCase();
  return card.name.toLowerCase() === want || card.name.split(" // ")[0]!.toLowerCase() === want;
};

/** A piece of a combo, where the seat has it (the zone that suits the combo
    best), and whether that is where the combo wants it. */
function comboPiece(g: PracticeGame, seat: Seat, piece: DeckCombo["pieces"][number]) {
  const wanted = new Set(piece.zones.map((z) => COMBO_ZONE[z]).filter(Boolean) as Zone[]);
  // What the table doesn't model stands in: a card to be imprinted or
  // exiled ("E") counts from the hand, a commander piece from its zone.
  if (wanted.has("exile")) wanted.add("hand");
  const side = g.sides[seat];
  const found = ZONE_ORDER.flatMap((zone) => side[zone].filter((c) => sameCard(c, piece.name)).map((card) => ({ zone, card })));
  if (found.some((f) => f.card.commander) && wanted.has("hand")) wanted.add("command");
  const placed = found.find((f) => wanted.has(f.zone));
  return { wanted, placed, anywhere: found[0] };
}

export function comboStatus(g: PracticeGame, seat: Seat, combo: DeckCombo, book: CardBook): ComboStatus {
  const out: ComboStatus = { ready: false, toCast: [], missing: [], blocked: null, needs: null };
  // Cards in the graveyard (or the hand and graveyard) besides the pieces.
  const needs = comboNeeds(combo.prerequisites);
  const isPiece = (c: PlayCard) => combo.pieces.some((p) => sameCard(c, p.name));
  const side = g.sides[seat];
  const inGrave = side.graveyard.filter((c) => !isPiece(c)).length;
  const wantGrave = needs.graveyard + needs.plus.filter((x) => side.graveyard.some((c) => sameCard(c, x.name))).reduce((n, x) => n + x.count, 0);
  if (inGrave < wantGrave) out.needs = `It needs ${wantGrave} other cards in your graveyard (${inGrave} there).`;
  else if (needs.handOrGraveyard) {
    const have = inGrave + side.hand.filter((c) => !isPiece(c)).length;
    if (have < needs.handOrGraveyard) out.needs = `It needs ${needs.handOrGraveyard} other cards between your hand and graveyard (${have} there).`;
  }
  for (const piece of combo.pieces) {
    const { wanted, placed, anywhere } = comboPiece(g, seat, piece);
    if (placed) {
      // A creature that has to tap can't the turn it arrives (unless it has haste).
      const c = placed.card;
      if (placed.zone === "battlefield" && isCreature(book, c) && isSick(book, c, g.turn) && usesByTapping(combo.steps, c.name)) {
        out.blocked ??= `${c.name} arrived this turn: it can't be used yet.`;
      }
      continue;
    }
    // With Underworld Breach out, a piece in the graveyard is cast from
    // there: a permanent the combo wants in play is one more cast, and a
    // spell it wants in hand is cast by the combo itself.
    const fromGrave = anywhere?.zone === "graveyard" && escapable(g, seat, anywhere.card, book);
    const spell = !!anywhere && resolvesToGraveyard(infoOf(book, anywhere.card)?.typeLine ?? anywhere.card.typeLine);
    if (fromGrave && wanted.has("hand") && spell) continue;
    if (wanted.has("battlefield") && anywhere && (anywhere.zone === "hand" || anywhere.zone === "command" || (fromGrave && !spell))) out.toCast.push(anywhere.card);
    // A spell the combo wants in the graveyard (Brain Freeze, for
    // Underworld Breach): cast from the hand, that's where it goes.
    else if (wanted.has("graveyard") && anywhere?.zone === "hand" && resolvesToGraveyard(infoOf(book, anywhere.card)?.typeLine ?? anywhere.card.typeLine)) out.toCast.push(anywhere.card);
    else out.missing.push({ name: piece.name, where: anywhere?.zone ?? "nowhere" });
  }
  if (out.missing.length || out.toCast.length) return out;
  if (out.needs) {
    out.blocked = out.needs;
    return out;
  }
  if (!out.blocked && totalOf(parseCost(combo.manaNeeded)) > 0 && !aiPay(g, seat, parseCost(combo.manaNeeded), availableMana(g, seat, book), book)) {
    out.blocked = `It needs ${combo.manaNeeded} and the mana isn't there.`;
  }
  out.ready = !out.blocked;
  return out;
}

/** Go for a combo. "pay" checks it (every piece in place, the mana paid),
    casts the pieces it uses from the hand, and says what's coming: the
    table then stops for the player's answer. "resolve" looks again: with a
    piece gone it's broken; otherwise what it makes is carried out: a win
    ends the game, a mill empties the player's library, endless mana fills
    the pool for the rest of the phase, and anything else is said in the
    log. With no stage, both at once. */
/** A permanent of the seat's (or its commander, which endless mana casts)
    with an ability that turns endless mana into a win, payable from the
    mana floating now. */
export function comboSink(g: PracticeGame, seat: Seat, book: CardBook): PlayCard | null {
  const pool = poolSources(g.pool?.[seat]);
  for (const c of [...g.sides[seat].battlefield, ...g.sides[seat].command]) {
    if (c.token) continue;
    const cost = manaSinkOf(infoOf(book, c), !!c.flipped);
    if (cost && payCost(parseCost(cost), pool)) return c;
  }
  return null;
}

/** A loop's payoff, carried out (see loopPayoff). */
function loopEnds(g: PracticeGame, seat: Seat, payoff: NonNullable<ReturnType<typeof loopPayoff>>) {
  const foe = other(seat);
  if (payoff.how === "pinger") {
    say(g, seat, `Every spell of the loop is a hit from ${faceName(payoff.by)}. The opponent wins.`);
    g.winner = seat;
  } else if (payoff.kind === "win") {
    say(g, seat, `${payoff.by.name}, copied for every spell of the loop, ends it. The opponent wins.`);
    g.winner = seat;
  } else {
    g.sides[foe] = { ...g.sides[foe], graveyard: [...g.sides[foe].graveyard, ...g.sides[foe].library], library: [] };
    say(g, seat, `${payoff.by.name}, copied for every spell of the loop, puts ${foe === "you" ? "your" : "the opponent's"} whole library into the graveyard.`);
  }
}

/** What a loop that isn't a win by itself comes to at this table:
    - it casts spells without end, and a permanent hurts the player with
      each one (Vivi, Crystal, Gandalf): a win;
    - it casts without end, or puts the whole library within reach, and a
      storm spell finishes: Grapeshot is a win, Brain Freeze the player's
      library. The spell is in the hand, or anywhere in the deck when the
      loop reaches the library.
    Null: the loop does nothing the table can carry out. */
export function loopPayoff(g: PracticeGame, seat: Seat, combo: Pick<DeckCombo, "produces">, book: CardBook): { kind: "win" | "mill"; by: PlayCard; how: "pinger" | "storm" } | null {
  const casts = castsWithoutEnd(combo.produces);
  const reaches = reachesLibrary(combo.produces);
  if (!casts && !reaches) return null;
  const side = g.sides[seat];
  if (casts) {
    // Its commander counts from the command zone: a loop's mana casts it.
    const pinger = [...side.battlefield, ...side.command].find((c) => {
      const t = castTriggerOf(book, c);
      return !!t && (t.damage > 0 || t.drain > 0 || !!t.damagePerColor);
    });
    if (pinger) return { kind: "win", by: pinger, how: "pinger" };
  }
  const within = reaches ? [...side.hand, ...side.library, ...side.graveyard] : side.hand;
  const storms = within.filter((c) => hasStorm(infoOf(book, c)));
  const burn = storms.find((c) => burnOf(infoOf(book, c)) > 0);
  if (burn) return { kind: "win", by: burn, how: "storm" };
  const mill = storms.find((c) => /\btarget player mills\b/i.test(infoOf(book, c)?.oracleText ?? ""));
  if (mill && g.sides[other(seat)].library.length) return { kind: "mill", by: mill, how: "storm" };
  return null;
}

export function applyCombo(g0: PracticeGame, seat: Seat, combo: DeckCombo, book: CardBook, opts: { stage?: "pay" | "resolve" } = {}): Step {
  if (g0.winner) return { game: g0, ok: false };
  const g = structuredClone(g0);
  const names = combo.pieces.map((p) => p.name).join(" + ");
  const isSpell = (c: PlayCard) => resolvesToGraveyard(infoOf(book, c)?.typeLine ?? c.typeLine);
  if (opts.stage !== "resolve") {
    const status = comboStatus(g, seat, combo, book);
    if (!status.ready) {
      const why = status.missing.length
        ? `${status.missing.map((m) => m.name).join(" and ")} ${status.missing.length === 1 ? "isn't" : "aren't"} in place`
        : status.toCast.length
          ? `${status.toCast.map((c) => c.name).join(" and ")} must be cast first`
          : (status.blocked ?? "it isn't ready");
      refused(g, seat, `(${who(seat)} tried to go for ${names}, but ${why.replace(/\.$/, "")}.)`);
      return { game: g, ok: false };
    }
    const cost = parseCost(combo.manaNeeded);
    if (totalOf(cost) > 0) {
      const sources = availableMana(g, seat, book);
      const paid = aiPay(g, seat, cost, sources, book);
      if (!paid) return { game: g, ok: false };
      spend(g, seat, paid, sources, book);
      loseLife(g, seat, paid.life, book);
    }
    // Its pieces in hand are cast as part of it: a spell goes to the
    // graveyard, a permanent onto the battlefield.
    for (const piece of combo.pieces) {
      const at = comboPiece(g, seat, piece).placed;
      if (at && (at.zone === "hand" || at.zone === "command") && !piece.zones.includes("E")) moveTo(g, at.card.iid, isSpell(at.card) ? "graveyard" : "battlefield");
    }
    say(g, seat, `${seat === "you" ? "You go" : "The opponent goes"} for a combo: ${names}.`);
    say(g, seat, `It makes: ${combo.produces.slice(0, 4).join(", ") || "a loop"}.`);
    if (opts.stage === "pay") return { game: g, ok: true };
  }
  // Is every piece still there? (You may have answered.)
  for (const piece of combo.pieces) {
    const found = ZONE_ORDER.flatMap((zone) => g.sides[seat][zone].filter((c) => sameCard(c, piece.name)).map((card) => ({ zone, card })));
    const live = found.some((f) => (isSpell(f.card) ? f.zone === "graveyard" || f.zone === "hand" || f.zone === "exile" : f.zone === "battlefield" || (piece.zones.includes("G") && f.zone === "graveyard") || (piece.zones.includes("E") && (f.zone === "exile" || f.zone === "hand"))));
    if (!live) {
      say(g, seat, `The combo is broken: ${piece.name} is gone.`);
      return { game: g, ok: true };
    }
  }
  const outcome = comboOutcome(combo.produces);
  const headline = comboHeadline(combo);
  if (outcome === "win") {
    say(g, seat, `${names}: ${headline.toLowerCase()}. ${seat === "you" ? "You win." : "The opponent wins."}`);
    g.winner = seat;
  } else if (outcome === "mill") {
    const foe = other(seat);
    g.sides[foe] = { ...g.sides[foe], graveyard: [...g.sides[foe].graveyard, ...g.sides[foe].library], library: [] };
    say(g, seat, `${names}: ${foe === "you" ? "your" : "the opponent's"} whole library goes to the graveyard.`);
  } else if (outcome === "mana") {
    // Endless mana, as much as a turn can use, until the phase ends. A
    // unit of every colour pays for anything.
    // Of the colours it names ("Infinite red mana"), or of any colour.
    // Mana that only pays for abilities isn't mana for the hand.
    const any = combo.produces.some((p) => /colored mana|mana nonland permanents|infinite mana$/i.test(p) && !/only be spent to activate abilities/i.test(p));
    const letters: Record<string, string> = { white: "W", blue: "U", black: "B", red: "R", green: "G" };
    const named = [...new Set(combo.produces.flatMap((p) => letters[/^infinite (white|blue|black|red|green) mana\b/i.exec(p)?.[1]?.toLowerCase() ?? ""] ?? []))];
    const colourless = !any && !named.length;
    if (!g.pool) g.pool = { you: [], opp: [] };
    g.pool[seat] = [...g.pool[seat], ...Array<string>(40).fill(any ? "WUBRG" : named.length ? named.join("") : "C")];
    say(g, seat, `${names}: ${headline.toLowerCase()}. ${who(seat)} ${seat === "you" ? "have" : "has"} all the ${colourless ? "colourless " : ""}mana ${seat === "you" ? "you" : "it"} can use this phase.`);
    // With a way to spend it over and over (Kinnan's ability, Thrasios's),
    // endless mana is the game: the whole library, one activation at a time.
    const sink = comboSink(g, seat, book);
    // Or a loop that casts without end with something to make that count
    // (Vivi's hit for each spell, Grapeshot's copies), or one that reaches
    // the whole library and finds it there.
    const payoff = seat === "opp" ? loopPayoff(g, seat, combo, book) : null;
    if (sink && seat === "opp") {
      say(g, seat, `With endless mana, ${faceName(sink)}'s ability takes the opponent through its whole library. The opponent wins.`);
      g.winner = seat;
    } else if (payoff) loopEnds(g, seat, payoff);
  } else {
    const payoff = seat === "opp" ? loopPayoff(g, seat, combo, book) : null;
    if (payoff) loopEnds(g, seat, payoff);
    else say(g, seat, `${names}: ${combo.produces.slice(0, 3).join(", ").toLowerCase() || "a loop"}. (The table doesn't carry this one out: resolve it by hand.)`);
  }
  checkState(g, book);
  return { game: g, ok: true };
}

export function applyAction(g0: PracticeGame, seat: Seat, action: PlanAction, book: CardBook, opts: CastStage = {}): Step {
  if (g0.winner) return { game: g0, ok: false };
  const iid = parseCardId(action.card);
  const at = iid === null ? null : findCard(g0, iid);
  const g = structuredClone(g0);
  const fail = (why: string) => {
    refused(g, seat, why);
    return { game: g, ok: false };
  };
  if (action.kind === "combo") {
    const combo = opts.combos?.find((c) => c.id === action.card);
    if (!combo) return fail(`(The opponent tried a combo its deck doesn't have.)`);
    return applyCombo(g0, seat, combo, book, { stage: opts.stage === "counter" ? undefined : opts.stage });
  }
  if (!at || at.seat !== seat) return fail(`(The opponent tried to use a card it doesn't have.)`);
  const card = at.card;
  const info = infoOf(book, card);

  if (action.kind === "land") {
    if (at.zone !== "hand" || !canPlayAsLand(card)) return fail(`(The opponent tried to play ${card.name} as a land.)`);
    if (g.landPlayed) return fail(`(The opponent already played a land this turn.)`);
    g.landPlayed = true;
    // A modal card played as a land goes in land side up.
    const turned = !isLand(card);
    if (turned) update(g, card.iid, (c) => ({ ...c, flipped: true }));
    // A land that goes when another is played (City of Traitors) is tapped
    // for its mana first, as a player would: it floats for this turn's
    // spells. (It was sacrificed untapped, and its {C}{C} with it.)
    for (const c of g.sides[seat].battlefield.filter((x) => !x.tapped && x.iid !== card.iid && goesWhenALandIsPlayed(book, x))) {
      const made = manaOutput(infoOf(book, c), c.typeLine);
      if (!made?.amount) continue;
      const units = Array.from({ length: made.amount }, () => made.colors[0] ?? "C");
      update(g, c.iid, (x) => ({ ...x, tapped: true }));
      if (!g.pool) g.pool = { you: [], opp: [] };
      g.pool[seat] = [...g.pool[seat], ...units];
      say(g, seat, `${who(seat)} ${verb(seat, "tap")} ${c.name} for ${units.map((u) => `{${u}}`).join("")} first: it goes when another land is played.`);
    }
    say(g, seat, `${who(seat)} plays ${turned ? `${card.name.split(" // ")[1] ?? card.name} (the land side of ${card.name.split(" // ")[0]})` : card.name}.`);
    aiLandEnters(g, seat, card, book);
    return { game: g, ok: true };
  }

  if (action.kind === "cast") {
    // From its graveyard only when a card let it, this turn (Silas Renn).
    const fromGrave = at.zone === "graveyard" && !!g.mayCast?.includes(card.iid);
    // Or by escape, while Underworld Breach is out: its mana cost, and
    // three other cards of the graveyard exiled.
    const escaping = at.zone === "graveyard" && !fromGrave && escapable(g, seat, card, book);
    if (at.zone !== "hand" && at.zone !== "command" && !fromGrave && !escaping) return fail(`(The opponent tried to cast ${card.name} from its ${at.zone}.)`);
    if (isLand(card)) return fail(`(The opponent tried to cast the land ${card.name}.)`);
    if (opts.stage === "counter") {
      moveTo(g, card.iid, card.commander ? "command" : "graveyard");
      say(g, other(seat), `${opts.by ?? "A counterspell"} counters ${card.name}.`);
      return { game: g, ok: true };
    }
    if (opts.stage === "resolve") {
      resolveCast(g, seat, card, action, book, opts.combos ?? []);
      return { game: g, ok: true };
    }
    const no = uncastable(g, seat, card, book, action.effects) ?? mistargeted(g, card, action.effects, book);
    if (no) return fail(`(${no})`);
    const cost = spellCost(g, seat, card, book, at.zone);
    // A pump spell needs a creature of its own to go on.
    // (One mode of a "Choose one —" spell is a pump only when the plan says so.)
    const pump = pumpAsked(pumpSpellOf(info), action);
    const pumpHost = pump ? aiPumpHost(g, seat, action.effects, book) : undefined;
    if (pump && !pumpHost) return fail(`(${card.name} needs a creature of the opponent's to go on.)`);
    // Blazing Shoal: a red card from the hand instead of its mana, X that card's mana value.
    const pitched = pump?.pitch && !(action.x ?? 0) ? aiPitchPick(g, seat, card, pump.pitch, book, opts.combos ?? []) : undefined;
    // On a creature whose mana counts its power (Vivi), the pump comes
    // first: something else pays for it while anything else can.
    const held = pumpHost && powerManaOf(book, pumpHost) && !g.once?.includes(pumpHost.iid) ? [pumpHost.iid] : [];
    let sources = availableMana(g, seat, book, [card.iid, ...held], { commander: card.commander });
    let paid = pitched ? { tap: [], life: 0, used: {}, pain: 0 } : aiPay(g, seat, cost, sources, book, { x: action.x ?? 0, keep: opts.keep });
    if (!paid && held.length) {
      sources = availableMana(g, seat, book, [card.iid], { commander: card.commander });
      paid = aiPay(g, seat, cost, sources, book, { x: action.x ?? 0, keep: opts.keep });
    }
    if (!paid) return fail(`The opponent can't pay for ${card.name} yet.`);
    spend(g, seat, paid, sources, book);
    if (pitched) {
      moveTo(g, pitched.iid, "exile");
      say(g, seat, `${who(seat)} ${verb(seat, "exile")} ${pitched.name} from ${seat === "you" ? "your" : "its"} hand to pay for ${card.name}.`);
    }
    // The X it was cast with, for when it resolves.
    if (pump) update(g, card.iid, (c) => ({ ...c, paidX: pitched ? (infoOf(book, pitched)?.manaValue ?? 0) : (action.x ?? 0) }));
    // Its sacrifice, as it's cast (Culling the Weak, Diabolic Intent). A
    // Treasure spell's (Deadly Dispute) is taken as it resolves.
    const sacCost = treasureSpellOf(book, card) ? null : sacrificeCostOf(info);
    const fodder = sacCost ? aiSacrificePick(g, seat, sacCost, book) : null;
    if (fodder) {
      moveTo(g, fodder.iid, "graveyard");
      say(g, seat, `${who(seat)} ${verb(seat, "sacrifice")} ${fodder.name} for ${card.name}.`);
      if (isCreature(book, fodder)) creatureDied(g, seat, fodder, book);
    }
    if (at.zone === "command") g.tax[seat] += 1;
    if (fromGrave) g.mayCast = g.mayCast!.filter((i) => i !== card.iid);
    if (escaping) {
      const gone = escapeFodder(g, seat, card, escapeCost(g, seat, book), book, opts.combos ?? []);
      for (const c of gone) moveTo(g, c.iid, "exile");
      say(g, seat, `${who(seat)} ${verb(seat, "exile")} ${gone.map((c) => c.name).join(", ")} from ${seat === "you" ? "your" : "its"} graveyard: ${card.name} escapes.`);
    }
    const x = cost.xCount ? ` (X = ${pitched ? (infoOf(book, pitched)?.manaValue ?? 0) : (action.x ?? 0)})` : "";
    const target = action.effects.map((e) => parseCardId(e.target)).find((t) => t !== null);
    const on = pumpHost ? pumpHost.name : target !== undefined && target !== null ? findCard(g, target)?.card.name : undefined;
    if (paid.life) say(g, seat, `${who(seat)} ${verb(seat, "pay")} ${paid.life} life for ${card.name}.`);
    loseLife(g, seat, paid.life, book);
    say(g, seat, `${who(seat)} casts ${card.name}${x}${on ? ` on ${on}` : ""}${escaping ? " from its graveyard" : ""}.`, card);
    castTriggers(g, seat, card, book);
    checkState(g, book);
    if (opts.stage === "pay" || g.winner) return { game: g, ok: true };
    resolveCast(g, seat, card, action, book, opts.combos ?? []);
    return { game: g, ok: true };
  }

  // activate
  // A fetch land already cracked itself when it was played.
  if (at.zone === "graveyard" && fetchOf(info)) return { game: g0, ok: true };
  // Transmute, from the hand: paid, the card discarded, and a card of the
  // same mana value found. A sorcery's timing.
  const tm = at.zone === "hand" ? transmuteOf(info) : null;
  if (tm) {
    if (g.active !== seat || g.combat) return fail(`(${card.name} is transmuted in the opponent's own main phase.)`);
    const want = (action.effects.find((e) => e.type === "search")?.name ?? "").trim().toLowerCase();
    const found = g.sides[seat].library.find((c) => (c.name.toLowerCase() === want || c.name.toLowerCase().split(" // ")[0] === want) && (infoOf(book, c)?.manaValue ?? 0) === tm.manaValue);
    if (!found) return fail(`(${card.name} transmutes for a card with mana value ${tm.manaValue}: name one with a search effect.)`);
    const sources = availableMana(g, seat, book, [card.iid]);
    const paid = aiPay(g, seat, parseCost(tm.cost), sources, book, { keep: opts.keep });
    if (!paid) return fail(`The opponent can't pay to transmute ${card.name}.`);
    spend(g, seat, paid, sources, book);
    loseLife(g, seat, paid.life, book);
    moveTo(g, card.iid, "graveyard");
    moveTo(g, found.iid, "hand");
    g.sides[seat] = { ...g.sides[seat], library: shuffled(g.sides[seat].library) };
    say(g, seat, `${who(seat)} ${verb(seat, "transmute")} ${card.name}: it finds ${found.name}.`, card);
    checkState(g, book);
    return { game: g, ok: true };
  }
  if (at.zone !== "battlefield") return fail(`(The opponent tried to use ${card.name}, which isn't in play.)`);
  // Inalla's "tap five Wizards", Beledros's "pay 10 life: untap your
  // lands": the table carries them out, whatever effects the plan gave.
  const tribe = tapTribeOf(book, card);
  if (tribe && !action.tap_card && !action.mana) {
    if (!tapTribe(g, seat, card, tribe, book)) return fail(`(${faceName(card)} needs ${tribe.count} untapped ${tribe.type}s.)`);
    return { game: g, ok: true };
  }
  const untap = untapLandsOf(book, card);
  if (untap && !action.tap_card && !action.mana && (action.life ?? untap.life) >= untap.life) {
    if (!untapLands(g, seat, card, untap.life, book)) return fail(`(${faceName(card)}'s ability is once a turn.)`);
    return { game: g, ok: true };
  }
  // "{T}, Sacrifice a creature: Add {B}{B}" (Phyrexian Tower, Ashnod's
  // Altar): the table taps it, sacrifices the creature the plan names (or
  // the cheapest one) and adds the mana, whatever effects the plan gave.
  const sacMana = sacManaOf(info);
  if (sacMana) {
    if (sacMana.tap && card.tapped) return fail(`(${card.name} is already tapped.)`);
    const named = action.effects.map((e) => parseCardId(e.target)).map((t) => (t === null ? null : findCard(g, t))).find((x) => x && x.seat === seat && x.zone === "battlefield" && isCreature(book, x.card))?.card;
    const fodder = named ?? aiSacrificePick(g, seat, "creature", book);
    if (!fodder) return fail(`(${card.name} needs a creature to sacrifice.)`);
    if (sacMana.tap) update(g, card.iid, (c) => ({ ...c, tapped: true }));
    moveTo(g, fodder.iid, "graveyard");
    if (!g.pool) g.pool = { you: [], opp: [] };
    g.pool[seat] = [...g.pool[seat], ...sacMana.units];
    say(g, seat, `${who(seat)} ${verb(seat, "sacrifice")} ${fodder.name} to ${card.name}: it adds ${sacMana.units.map((u) => `{${u}}`).join("")}.`, card);
    creatureDied(g, seat, fodder, book);
    checkState(g, book);
    return { game: g, ok: true };
  }
  // Kefka's {8}: the table carries it out (the player picks what to
  // sacrifice; Kefka transforms), whatever effects the plan gave it.
  const edict = edictOf(book, card);
  if (edict && !action.tap_card && !action.sacrifice_card && (!action.mana || totalOf(parseCost(action.mana)) === totalOf(parseCost(edict.mana)))) {
    if (g.active !== seat || g.combat) return fail(`(${faceName(card)}'s ability is for its own main phase.)`);
    const sources = availableMana(g, seat, book);
    const paid = aiPay(g, seat, parseCost(edict.mana), sources, book);
    if (!paid) return fail(`The opponent can't pay for ${faceName(card)}'s ability.`);
    spend(g, seat, paid, sources, book);
    loseLife(g, seat, paid.life, book);
    say(g, seat, `${who(seat)} ${verb(seat, "activate")} ${faceName(card)}.`, card);
    edictResolve(g, seat, card, edict, book);
    checkState(g, book);
    return { game: g, ok: true };
  }
  // Magus of the Wheel, Jace's Archivist: the wheel is the table's.
  const wa = wheelAbilityOf(book, card);
  if (wa && !action.mana?.includes("{T}") && (!action.mana || totalOf(parseCost(action.mana)) === totalOf(parseCost(wa.mana)))) {
    if (wa.tap && card.tapped) return fail(`(${card.name} is already tapped.)`);
    if (wa.tap && isCreature(book, card) && isSick(book, card, g.turn)) return fail(`(${card.name} can't tap the turn it arrived.)`);
    const sources = availableMana(g, seat, book, wa.tap ? [card.iid] : []);
    const paid = aiPay(g, seat, parseCost(wa.mana), sources, book);
    if (!paid) return fail(`The opponent can't pay for ${card.name}'s ability.`);
    spend(g, seat, paid, sources, book);
    loseLife(g, seat, paid.life, book);
    if (wa.tap) update(g, card.iid, (c) => ({ ...c, tapped: true }));
    if (wa.sacrifice) moveTo(g, card.iid, "graveyard");
    say(g, seat, `${who(seat)} ${verb(seat, wa.sacrifice ? "sacrifice" : "activate")} ${card.name}.`, card);
    wheel(g, seat, wa, card.name, book);
    checkState(g, book);
    return { game: g, ok: true };
  }
  // An Equipment activated for its equip cost: the table attaches it, in
  // its own main phase, to a creature of its own.
  const eq = equipOf(book, card);
  if (eq && !action.tap_card && !action.sacrifice_card && totalOf(parseCost(action.mana)) === totalOf(parseCost(eq.cost))) {
    if (g.active !== seat || g.combat) return fail(`(${card.name} can only be equipped in the opponent's own main phase.)`);
    const host = aiEquipHost(g, seat, card, action.effects, book);
    if (host === undefined) return fail(`(${card.name} has no creature to equip.)`);
    const sources = availableMana(g, seat, book);
    const paid = aiPay(g, seat, parseCost(eq.cost), sources, book);
    if (!paid) return fail(`The opponent can't pay to equip ${card.name}.`);
    spend(g, seat, paid, sources, book);
    loseLife(g, seat, paid.life, book);
    update(g, card.iid, (c) => ({ ...c, attachedTo: host }));
    say(g, seat, `${who(seat)} ${verb(seat, "equip")} ${card.name} to ${findCard(g, host)?.card.name ?? "a creature"}.`, card);
    checkState(g, book);
    return { game: g, ok: true };
  }
  // Magda's and Sisay's abilities: a card from the library onto the battlefield.
  const fetch = permanentFetchOf(book, card);
  if (fetch) {
    const side = g.sides[seat];
    const tokens = side.battlefield.filter((c) => c.token?.kind === "artifact" && /^treasure$/i.test(c.name));
    if (tokens.length < fetch.treasures) return fail(`(${faceName(card)} needs ${fetch.treasures} Treasures.)`);
    // Sisay's power: hers, and one for each colour among her other legends.
    const legendColours = growsWithLegendColoursOf(book, card)
      ? new Set(side.battlefield.filter((c) => c.iid !== card.iid && !c.token && /\bLegendary\b/.test(infoOf(book, c)?.typeLine ?? c.typeLine ?? "")).flatMap((c) => colorsOfCost(infoOf(book, c)))).size
      : 0;
    const limit = fetch.underPower ? stats(book, card).power + legendColours : Infinity;
    const fits = side.library.filter((c) => fetch.test(c.typeLine, infoOf(book, c)) && (infoOf(book, c)?.manaValue ?? 0) < limit);
    if (!fits.length) return fail(`(${faceName(card)} has nothing to find.)`);
    if (fetch.cost) {
      const sources = availableMana(g, seat, book);
      const paid = aiPay(g, seat, parseCost(fetch.cost), sources, book, { keep: opts.keep });
      if (!paid) return fail(`The opponent can't pay for ${faceName(card)}'s ability.`);
      spend(g, seat, paid, sources, book);
      loseLife(g, seat, paid.life, book);
    }
    for (const t of tokens.slice(0, fetch.treasures)) moveTo(g, t.iid, "graveyard");
    // The card the plan names, if it's one the ability can find. Else a
    // piece of a combo, a draw engine, the most mana, the dearest.
    const named = (action.effects.find((e) => e.type === "search")?.name ?? "").trim().toLowerCase();
    const pieces = new Set((opts.combos ?? []).flatMap((k) => k.pieces.map((x) => x.name.toLowerCase())));
    const worth = (c: PlayCard) =>
      (pieces.has(c.name.toLowerCase()) ? 10000 : 0) +
      (lifeForCardsOf(book, c) || burdenDrawOf(book, c) || triggersOf(book, c).tax ? 5000 : 0) +
      (manaOutput(infoOf(book, c), c.typeLine)?.amount ?? 0) * 500 +
      (infoOf(book, c)?.manaValue ?? 0);
    const pick = fits.find((c) => c.name.toLowerCase() === named) ?? [...fits].sort((a, b) => worth(b) - worth(a))[0]!;
    g.sides[seat] = { ...g.sides[seat], library: shuffled(g.sides[seat].library.filter((c) => c.iid !== pick.iid)), battlefield: [...g.sides[seat].battlefield, { ...pick, tapped: false, enteredTurn: g.turn }] };
    say(g, seat, `${who(seat)} ${verb(seat, "activate")} ${faceName(card)}: ${pick.name} enters the battlefield.`, card);
    if (isLand(pick)) landEntered(g, seat, book);
    else entered(g, seat, pick, book, { cast: false });
    checkState(g, book);
    return { game: g, ok: true };
  }
  // Kinnan's and Thrasios's abilities: mana into cards, as often as it's paid.
  const dig = digAbilityOf(book, card);
  if (dig) {
    const sources = availableMana(g, seat, book);
    const paid = aiPay(g, seat, parseCost(dig.cost), sources, book, { keep: opts.keep });
    if (!paid) return fail(`The opponent can't pay for ${faceName(card)}'s ability.`);
    spend(g, seat, paid, sources, book);
    loseLife(g, seat, paid.life, book);
    const lib = g.sides[seat].library;
    if (dig.kind === "creature") {
      const seen = lib.slice(0, dig.look);
      // A piece of one of its combos first, then the dearest.
      const pieces = new Set((opts.combos ?? []).flatMap((k) => k.pieces.map((x) => x.name.toLowerCase())));
      const worth = (c: PlayCard) => (pieces.has(c.name.toLowerCase()) ? 1000 : 0) + (infoOf(book, c)?.manaValue ?? 0);
      const pick = seen.filter((c) => isCreature(book, c) && !/\bHuman\b/.test(infoOf(book, c)?.typeLine ?? c.typeLine ?? "")).sort((a, b) => worth(b) - worth(a))[0];
      const rest = shuffled(seen.filter((c) => c.iid !== pick?.iid));
      g.sides[seat] = { ...g.sides[seat], library: [...lib.slice(seen.length), ...rest] };
      if (pick) {
        g.sides[seat] = { ...g.sides[seat], battlefield: [...g.sides[seat].battlefield, { ...pick, tapped: false, enteredTurn: g.turn }] };
        say(g, seat, `${who(seat)} ${verb(seat, "activate")} ${faceName(card)}: of ${seen.length} cards, ${pick.name} enters the battlefield.`, card);
        entered(g, seat, pick, book, { cast: false });
      } else say(g, seat, `${who(seat)} ${verb(seat, "activate")} ${faceName(card)}: no creature among ${seen.length} cards.`, card);
    } else {
      const top = lib[0];
      if (!top) say(g, seat, `${who(seat)} ${verb(seat, "activate")} ${faceName(card)}: the library is empty.`, card);
      else if (isLand(top)) {
        g.sides[seat] = { ...g.sides[seat], library: lib.slice(1), battlefield: [...g.sides[seat].battlefield, { ...top, tapped: true, enteredTurn: g.turn }] };
        say(g, seat, `${who(seat)} ${verb(seat, "activate")} ${faceName(card)}: ${top.name} enters the battlefield tapped.`, card);
        landEntered(g, seat, book);
      } else {
        say(g, seat, `${who(seat)} ${verb(seat, "activate")} ${faceName(card)}: a card.`, card);
        drawCards(g, seat, 1, book);
      }
    }
    checkState(g, book);
    return { game: g, ok: true };
  }
  // The One Ring: tapped for a burden counter and a card for each one.
  if (burdenDrawOf(book, card)) {
    if (card.tapped) return fail(`(${card.name} is already tapped.)`);
    const burden = (card.burden ?? 0) + 1;
    update(g, card.iid, (c) => ({ ...c, tapped: true, burden }));
    say(g, seat, `${who(seat)} ${verb(seat, "tap")} ${faceName(card)}: a burden counter (${burden}), and ${burden === 1 ? "a card" : `${burden} cards`}.`, card);
    drawCards(g, seat, burden, book);
    checkState(g, book);
    return { game: g, ok: true };
  }
  // Necropotence's cards are the table's to take, at the end step. A plan's
  // own activation paid life for a note, and the note named the card on top.
  if (seat === "opp" && lifeForCardsOf(book, card)) return fail(`(${faceName(card)}'s cards are taken at the end step, by the table.)`);
  if (action.tap_card) {
    if (card.tapped) return fail(`(${card.name} is already tapped.)`);
    if (isCreature(book, card) && isSick(book, card, g.turn)) return fail(`(${card.name} can't tap the turn it arrived.)`);
  }
  const cost = parseCost(action.mana);
  const sources = availableMana(g, seat, book, action.tap_card ? [card.iid] : []);
  const paid = aiPay(g, seat, cost, sources, book, { life: action.life ?? 0, keep: opts.keep });
  if (!paid) return fail(`The opponent can't pay for ${card.name}'s ability.`);
  spend(g, seat, paid, sources, book);
  if (action.tap_card) update(g, card.iid, (c) => ({ ...c, tapped: true }));
  loseLife(g, seat, paid.life, book);
  if (action.sacrifice_card) moveTo(g, card.iid, "graveyard");
  say(g, seat, `${who(seat)} ${action.sacrifice_card ? "sacrifices" : "activates"} ${card.name}.`, card);
  applyEffects(g, seat, action.effects, book, card.name, card);
  // Wishclaw Talisman: after its search, the other player takes it.
  if (searchAbility(info)?.givesAway && !action.sacrifice_card) giveAway(g, card.iid);
  checkState(g, book);
  return { game: g, ok: true };
}

/** A permanent changes hands (Wishclaw Talisman): onto the other side's
    battlefield, as it was. */
function giveAway(g: PracticeGame, iid: number) {
  const at = findCard(g, iid);
  if (!at || at.zone !== "battlefield") return;
  const to = other(at.seat);
  g.sides[at.seat] = { ...g.sides[at.seat], battlefield: g.sides[at.seat].battlefield.filter((c) => c.iid !== iid) };
  g.sides[to] = { ...g.sides[to], battlefield: [...g.sides[to].battlefield, { ...at.card, attachedTo: undefined, enteredTurn: g.turn }] };
  say(g, to, `${to === "you" ? "You gain" : "The opponent gains"} control of ${at.card.name}.`);
}

/** The AI answers a spell the player has just cast: a hard counterspell
    from its hand, paid from its untapped mana (or its free alternative, for
    a big spell), when the spell is worth a card. A countered commander goes
    back to the command zone. Returns the game unchanged when it lets the
    spell be. */
/** Does the player's spell win the game, or set up a win the AI can
    see? A card that says so ("you win the game", an extra turn), a
    library-emptying spell next to Thassa's Oracle or Laboratory Maniac,
    or a creature, anthem or Craterhoof that makes the player's attack
    lethal this turn. The AI can't see the player's hand. */
export function threatens(g: PracticeGame, spell: PlayCard, book: CardBook): boolean {
  const text = faceText(infoOf(book, spell), spell);
  if (/\byou win the game\b|\bloses the game\b|\btakes? an extra turn\b/i.test(text)) return true;
  if (libraryExilerOf(infoOf(book, spell)) || emptyDrawWinsOf(book, spell)) return true;
  if (g.active !== "you" || g.combat) return false;
  // Lethal on board: the player's creatures that can attack, with this
  // spell's help (a hasty creature, "creatures you control get +N/+N", or
  // Craterhoof's +X/+X for each creature).
  // The spell itself is already on the battlefield when the AI answers (the
  // table plays it, then asks): it's counted once, as the hasty creature,
  // and a lord's bonus is already in every creature's stats.
  const able = g.sides.you.battlefield.filter((c) => c.iid !== spell.iid && isCreature(book, c) && canAttack(g, "you", c, book));
  const isHasty = isCreature(book, spell) && (has(book, spell, "Haste") || g.sides.you.battlefield.some((c) => globalKeywordsOf(book, c).includes("Haste")));
  const attackers = isHasty ? [...able, spell] : able;
  // "…creatures you control get +N/+N until end of turn" as it enters or
  // resolves; Craterhoof's X is every creature you control, itself too.
  const anthem = /creatures you control (?:gain [a-z ]+ and )?get \+(\d+|x)\/\+(?:\d+|x) until end of turn/i.exec(text);
  const mine = g.sides.you.battlefield.filter((c) => c.iid !== spell.iid && isCreature(book, c)).length + (isCreature(book, spell) ? 1 : 0);
  const bonus = anthem ? (anthem[1]!.toLowerCase() === "x" ? mine : Number(anthem[1])) : 0;
  const power = attackers.reduce((n, c) => n + Math.max(0, scaleDamage(g, book, "you", c, "opp", stats(book, c).power + bonus, true)), 0);
  const blockers = g.sides.opp.battlefield.filter((c) => isCreature(book, c) && !c.tapped).length;
  return attackers.length > blockers && power >= g.sides.opp.life;
}

export function aiResponds(g0: PracticeGame, iid: number, book: CardBook): PracticeGame {
  if (g0.winner) return g0;
  const at = findCard(g0, iid);
  if (!at || at.seat !== "you" || isLand(at.card)) return g0;
  const info = infoOf(book, at.card);
  const spell = { typeLine: info?.typeLine ?? at.card.typeLine ?? "", manaValue: info?.manaValue ?? 0, blue: isBlue(info) };
  const opp = g0.sides.opp;
  const options = opp.hand
    .map((c) => ({ c, k: counterOf(infoOf(book, c)) }))
    .filter((o): o is { c: PlayCard; k: NonNullable<typeof o.k> } => !!o.k && o.k.hits(spell))
    .sort((a, b) => (infoOf(book, a.c)?.manaValue ?? 0) - (infoOf(book, b.c)?.manaValue ?? 0));
  if (!options.length) return g0;
  // A spell that wins, or would let the player win this turn, is countered
  // whatever it costs, with a free counter if that's what there is.
  const critical = threatens(g0, at.card, book);
  const big = spell.manaValue >= 4 || at.card.commander || critical;
  const commanderOut = opp.battlefield.some((c) => c.commander);
  for (const { c, k } of options) {
    // Worth a card: two mana or more, the commander, or the one spell this
    // counter was made for (Mental Misstep on a one-drop).
    const exact = !k.hits({ ...spell, manaValue: spell.manaValue + 1 });
    if (spell.manaValue < 2 && !at.card.commander && !exact && !critical) continue;
    const sources = availableMana(g0, "opp", book);
    const paid = aiPay(g0, "opp", spellCost(g0, "opp", c, book, "hand"), sources, book, { x: k.xIsValue ? spell.manaValue : 0 });
    let free: "commander" | "exile-blue" | null = null;
    let pitched: PlayCard | null = null;
    if (!paid && k.free === "commander" && commanderOut) free = "commander";
    if (!paid && !free && k.free === "exile-blue" && big) {
      pitched = opp.hand.find((x) => x.iid !== c.iid && !isLand(x) && isBlue(infoOf(book, x))) ?? null;
      if (pitched) free = "exile-blue";
    }
    if (!paid && !free) continue;
    const g = structuredClone(g0);
    if (paid) {
      spend(g, "opp", paid, sources, book);
      loseLife(g, "opp", paid.life, book);
    }
    if (pitched) {
      moveTo(g, pitched.iid, "exile");
      loseLife(g, "opp", k.freeLife, book);
    }
    const how = pitched ? ` (exiling ${pitched.name})` : free === "commander" ? " (free: its commander is out)" : "";
    say(g, "opp", `The opponent counters ${at.card.name} with ${c.name}${how}.`, c);
    castTriggers(g, "opp", c, book);
    moveTo(g, c.iid, "graveyard");
    moveTo(g, iid, at.card.commander ? "command" : "graveyard");
    if (k.rider) say(g, "opp", `Resolve: ${k.rider}`);
    checkState(g, book);
    return g;
  }
  return g0;
}

// ── Tokens and counters (either side, from the table's menus) ──────────

/** Tokens that are artifacts, not creatures. */
const ARTIFACT_TOKENS = /^(treasure|food|clue|gold|blood|map|powerstone|junk|shard|incubator)$/i;

export interface TokenSpec {
  name: string;
  power: number;
  toughness: number;
  keywords: string[];
  kind: "creature" | "artifact";
  tapped?: boolean;
}

/** Treasure, Food or Clue tokens for a seat, through what changes them:
    Xorn and Jolene add a Treasure to each batch of Treasures; Academy
    Manufactor makes one of each of the three instead. Returns what was made,
    for the log ("3 Treasures and a Food"). */
function makeArtifacts(g: PracticeGame, seat: Seat, name: string, n: number, book: CardBook): string {
  if (n <= 0) return "";
  const field = g.sides[seat].battlefield;
  const counts: Record<string, number> = {};
  const add = (k: string, m: number) => (counts[k] = (counts[k] ?? 0) + m);
  const kinds = /^(Treasure|Food|Clue)$/i.test(name) && field.some((c) => oneOfEachOf(book, c)) ? ["Treasure", "Food", "Clue"] : [name];
  for (const k of kinds) add(k, n);
  if (counts.Treasure) add("Treasure", field.filter((c) => extraTreasureOf(book, c)).length);
  for (const [k, m] of Object.entries(counts)) addTokens(g, seat, { name: k, power: 0, toughness: 0, keywords: [], kind: "artifact" }, m);
  const parts = Object.entries(counts).map(([k, m]) => (m === 1 ? `a ${k}` : `${m} ${k === "Treasure" ? "Treasures" : `${k}s`}`));
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]!;
}

/** A seat makes Treasures from a card, said in the log. */
/** A creature of a seat's became tapped (it attacked, or was tapped for
    mana): Magda makes a Treasure for each Dwarf. */
function becameTapped(g: PracticeGame, seat: Seat, iid: number, book: CardBook) {
  const c = g.sides[seat].battlefield.find((x) => x.iid === iid);
  if (!c || !isCreature(book, c)) return;
  for (const m of g.sides[seat].battlefield) {
    const type = tapTreasureOf(book, m);
    if (type && isType(book, c, type)) treasures(g, seat, 1, faceName(m), book, ` (${c.name} was tapped)`);
  }
}

function treasures(g: PracticeGame, seat: Seat, n: number, source: string, book: CardBook, why = "") {
  const made = makeArtifacts(g, seat, "Treasure", n, book);
  if (made) say(g, seat, `${source}: ${seat === "you" ? "you make" : "the opponent makes"} ${made}${why}.`);
}

function addTokens(g: PracticeGame, seat: Seat, spec: TokenSpec, count: number) {
  for (let i = 0; i < Math.max(1, Math.min(20, count)); i++) {
    const token: PlayCard = {
      iid: g.nextIid++,
      name: spec.name.slice(0, 40) || "Token",
      imageUri: "",
      typeLine: spec.kind === "artifact" ? `Token Artifact — ${spec.name}` : `Token Creature — ${spec.name}`,
      tapped: !!spec.tapped,
      commander: false,
      enteredTurn: g.turn,
      token: {
        power: Math.max(0, Math.min(99, Math.floor(spec.power))),
        toughness: Math.max(spec.kind === "artifact" ? 0 : 1, Math.min(99, Math.floor(spec.toughness))),
        keywords: spec.keywords.slice(0, 6).map((k) => k.slice(0, 30)),
        kind: spec.kind,
      },
    };
    g.sides[seat] = { ...g.sides[seat], battlefield: [...g.sides[seat].battlefield, token] };
  }
}

/** Tokens a player makes by hand (a Treasure, a 1/1 Soldier…). */
export function createTokens(g0: PracticeGame, seat: Seat, spec: TokenSpec, count = 1): PracticeGame {
  const g = structuredClone(g0);
  const n = Math.max(1, Math.min(20, Math.floor(count)));
  addTokens(g, seat, spec, n);
  const stats = spec.kind === "artifact" ? "" : ` (${spec.power}/${spec.toughness})`;
  say(g, seat, `${seat === "you" ? "You create" : "The opponent creates"} ${n === 1 ? "a" : n} ${spec.name} token${n === 1 ? "" : "s"}${stats}.`);
  return g;
}

/** Put counters on a creature: +1/+1 (n > 0) or -1/-1 (n < 0). */
export function addCounters(g0: PracticeGame, iid: number, n: number, book: CardBook): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || at.zone !== "battlefield" || !n) return g0;
  const g = structuredClone(g0);
  update(g, iid, (c) => ({ ...c, counters: (c.counters ?? 0) + n }));
  say(g, at.seat, `${at.card.name} gets ${Math.abs(n) === 1 ? "a" : Math.abs(n)} ${n > 0 ? "+1/+1" : "-1/-1"} counter${Math.abs(n) === 1 ? "" : "s"}.`);
  checkState(g, book);
  return g;
}

/** A planeswalker now: by the type line of the face that's up. */
export const isPlaneswalker = (book: CardBook, card: PlayCard) =>
  !card.token && /\bPlaneswalker\b/.test(faceUpType({ typeLine: infoOf(book, card)?.typeLine ?? card.typeLine, flipped: card.flipped }));

/** A planeswalker's loyalty now: its counters, or what it starts with. */
export const loyaltyOf = (book: CardBook, card: PlayCard): number | null =>
  card.loyalty ?? (isPlaneswalker(book, card) ? (infoOf(book, card)?.loyalty ?? 0) : null);

/** Add loyalty counters to a planeswalker (n > 0), or remove them (n < 0:
    an ability's cost, or damage). With none left it goes to the graveyard. */
export function addLoyalty(g0: PracticeGame, iid: number, n: number, book: CardBook): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || at.zone !== "battlefield" || !n) return g0;
  const g = structuredClone(g0);
  const now = Math.max(0, (loyaltyOf(book, at.card) ?? 0) + n);
  update(g, iid, (c) => ({ ...c, loyalty: now }));
  say(g, at.seat, `${at.card.name}: ${n > 0 ? "+" : "−"}${Math.abs(n)} loyalty (now ${now}).`);
  checkState(g, book);
  return g;
}

// ── Triggers and choices the table carries out (K'rrik, Kefka, Vivi…) ──

/** A seat casts a spell: its permanents' "whenever you cast a … spell"
    triggers (K'rrik's counter, Vivi's counter and damage, prowess). */
/** The creature Tandem Lookout is paired with: its controller's creature
    that hurts with every spell (Vivi), else their biggest other one. */
function soulbondPartner(g: PracticeGame, seat: Seat, lookout: PlayCard, book: CardBook): PlayCard | undefined {
  const others = g.sides[seat].battlefield.filter((c) => c.iid !== lookout.iid && isCreature(book, c));
  return others.find((c) => (castTriggerOf(book, c)?.damage ?? 0) > 0) ?? [...others].sort((a, b) => stats(book, b).power - stats(book, a).power)[0];
}

/** A source of `seat`'s dealt damage to the other player: the cards that
    brings (Curiosity on the creature, Tandem Lookout's pair, Niv-Mizzet
    for damage outside combat), and for the opponent Thor's cards to play
    this turn. `source` is the permanent, when it is one. */
function dealtDamage(g: PracticeGame, seat: Seat, source: PlayCard | null, amount: number, combat: boolean, book: CardBook) {
  if (amount <= 0 || g.winner) return;
  const field = g.sides[seat].battlefield;
  const by: string[] = [];
  let draw = 0;
  if (source && field.some((c) => c.iid === source.iid)) {
    for (const a of field) {
      if (a.attachedTo === source.iid && drawsOnDamageAura(infoOf(book, a))) {
        draw += 1;
        by.push(a.name);
      }
      if (!a.token && soulbondDrawOf(infoOf(book, a))) {
        const partner = soulbondPartner(g, seat, a, book);
        if (partner && (source.iid === a.iid || source.iid === partner.iid)) {
          draw += 1;
          by.push(faceName(a));
        }
      }
    }
  }
  if (!combat) {
    for (const c of field) {
      if (c.token || !noncombatDrawOf(infoOf(book, c))) continue;
      draw += amount;
      by.push(faceName(c));
    }
  }
  if (draw) {
    say(g, seat, `${who(seat)} ${verb(seat, "draw")} ${draw === 1 ? "a card" : `${draw} cards`} (${by.join(", ")}).`);
    drawCards(g, seat, draw, book);
  }
  // Thor, Virtue of Courage: that many cards from the top, the opponent's
  // to play this turn (in its hand until the turn ends).
  if (!combat && seat === "opp" && g.active === seat) {
    for (const c of field) {
      if (c.token || !noncombatImpulseOf(infoOf(book, c))) continue;
      const top = g.sides[seat].library.slice(0, amount).map((x) => ({ ...x, fleeting: true }));
      if (!top.length) continue;
      g.sides[seat] = { ...g.sides[seat], library: g.sides[seat].library.slice(top.length), hand: [...g.sides[seat].hand, ...top] };
      say(g, seat, `${faceName(c)}: the opponent exiles the top ${top.length === 1 ? "card" : `${top.length} cards`} of its library, and may play ${top.length === 1 ? "it" : "them"} this turn.`);
    }
  }
}

function castTriggers(g: PracticeGame, seat: Seat, spell: PlayCard, book: CardBook) {
  // The second spell a player casts in a turn: Lotho, Monologue Tax.
  if (!g.spells) g.spells = { you: 0, opp: 0 };
  g.spells[seat] += 1;
  if (g.spells[seat] === 2) {
    for (const s of ["you", "opp"] as Seat[]) {
      for (const c of [...g.sides[s].battlefield]) {
        const t = treasureOnSecondSpellOf(book, c);
        if (!t || (!t.anyone && s === seat) || g.winner) continue;
        if (t.lose) {
          say(g, s, `${faceName(c)}: ${s === "you" ? "you lose" : "the opponent loses"} ${t.lose} life.`);
          loseLife(g, s, t.lose, book);
        }
        treasures(g, s, 1, faceName(c), book, ` (${seat === "you" ? "your" : "its"} second spell this turn)`);
      }
    }
  }
  // Storm-Kiln Artist: magecraft.
  if (/\b(Instant|Sorcery)\b/.test(frontLine(book, spell))) {
    for (const c of g.sides[seat].battlefield.filter((x) => treasureOnMagecraftOf(book, x))) treasures(g, seat, 1, faceName(c), book, " (magecraft)");
  }
  const info = infoOf(book, spell);
  const seen = { typeLine: info?.typeLine ?? spell.typeLine ?? "", manaCost: info?.manaCost ?? "" };
  const foe = other(seat);
  for (const c of [...g.sides[seat].battlefield]) {
    if (c.iid === spell.iid) continue;
    const t = castTriggerOf(book, c);
    if (!t || !t.hits(seen)) continue;
    const name = faceName(c);
    if (t.counters && isCreature(book, c)) {
      update(g, c.iid, (x) => ({ ...x, counters: (x.counters ?? 0) + t.counters }));
      say(g, seat, `${name} gets ${t.counters === 1 ? "a" : t.counters} +1/+1 counter${t.counters === 1 ? "" : "s"}.`);
    }
    if (t.pump && isCreature(book, c)) {
      update(g, c.iid, (x) => ({ ...x, pump: { power: (x.pump?.power ?? 0) + t.pump, toughness: (x.pump?.toughness ?? 0) + t.pump } }));
      say(g, seat, `${name} gets +${t.pump}/+${t.pump} until end of turn.`);
    }
    // Crystal: as much as the spell has colours.
    const hit = t.damage + (t.damagePerColor ? colorsOfCost(info).length : 0);
    if (hit) {
      const dealt = scaleDamage(g, book, seat, c, foe, hit);
      say(g, seat, `${name} deals ${dealt} damage to ${foe === "you" ? "you" : "the opponent"}.`);
      loseLife(g, foe, dealt, book);
      dealtDamage(g, seat, c, dealt, false, book);
    }
    if (t.drain) {
      say(g, seat, `${foe === "you" ? "You lose" : "The opponent loses"} ${t.drain} life (${name}).`);
      loseLife(g, foe, t.drain, book);
    }
    if (t.gain) {
      g.sides[seat] = { ...g.sides[seat], life: g.sides[seat].life + t.gain };
      say(g, seat, `${who(seat)} ${verb(seat, "gain")} ${t.gain} life (${name}).`);
    }
    if (t.draw) {
      say(g, seat, `${who(seat)} ${verb(seat, "draw")} ${t.draw} (${name}).`);
      drawCards(g, seat, t.draw, book);
    }
    if (t.token) {
      addTokens(g, seat, { ...t.token, kind: "creature" }, 1);
      say(g, seat, `${name} makes a ${t.token.name} token (${t.token.power}/${t.token.toughness}).`);
    }
  }
  castTaxes(g, seat, spell, book);
}

/** "Whenever an opponent casts a spell, you may draw a card unless that
    player pays {1}" (Rhystic Study, Esper Sentinel), on the other side of
    the table. The AI pays whenever it has the mana left after the spell.
    You are asked (payTax, declineTax), when you could pay; when you
    couldn't, the other side draws at once. */
function castTaxes(g: PracticeGame, seat: Seat, spell: PlayCard, book: CardBook) {
  const owner = other(seat);
  const creature = /\bCreature\b/.test((infoOf(book, spell)?.typeLine ?? spell.typeLine ?? "").split(" // ")[0]!);
  for (const c of [...g.sides[owner].battlefield]) {
    const t = triggersOf(book, c).tax;
    if (!t || g.winner) continue;
    if (t.noncreature && creature) continue;
    // "Their first … spell each turn": once a turn for this permanent.
    if (t.first) {
      if (g.once?.includes(c.iid)) continue;
      g.once = [...(g.once ?? []), c.iid];
    }
    const cost = t.cost === "power" ? stats(book, c).power : t.cost;
    if (cost <= 0) continue;
    const name = faceName(c);
    const sources = availableMana(g, seat, book);
    const price = parseCost(`{${cost}}`);
    if (seat === "you" && canPayTax(g, cost, book)) {
      owe(g, { source: name, cost, count: 1, gives: "draw" });
      continue;
    }
    const paid = seat === "you" ? null : aiPay(g, seat, price, sources, book);
    if (paid && !paid.life) {
      spend(g, seat, paid, sources, book);
      say(g, seat, `${who(seat)} ${verb(seat, "pay")} {${cost}} for ${name}.`);
    } else {
      say(g, owner, `${name}: ${seat === "you" ? "you don't" : "the opponent doesn't"} pay {${cost}}; ${owner === "you" ? "you draw" : "the opponent draws"} a card.`);
      drawCards(g, owner, 1, book);
    }
  }
}

/** The card the AI would rather lose from its hand: a land it has plenty
    of, else its most expensive card. */
function aiDiscardPick(g: PracticeGame, seat: Seat, book: CardBook, combos: DeckCombo[] = []): PlayCard | null {
  const side = g.sides[seat];
  if (!side.hand.length) return null;
  const landsOut = side.battlefield.filter(isLand).length;
  const lands = side.hand.filter(canPlayAsLand);
  if (lands.length >= 2 || (lands.length && landsOut >= 6)) return lands.find(isLand) ?? lands[0]!;
  // What it would least like to lose goes last: a way to win, a tutor, Ad
  // Nauseam, a card that only works on the right turn, a ritual. Of the
  // rest, the dearest to cast goes first.
  // A piece of one of its combos that wins.
  const keep = (c: PlayCard) => handWorth(c, book, combos);
  const spells = side.hand.filter((c) => !isLand(c)).sort((a, b) => keep(a) - keep(b) || (infoOf(book, b)?.manaValue ?? 0) - (infoOf(book, a)?.manaValue ?? 0));
  return spells[0] ?? side.hand[0]!;
}

/** How much a hand would hate to lose a card, 0 to 5: a way to win, a
    tutor, Ad Nauseam, a card that only works on the right turn, a draw
    engine, a ritual or a rock. An answer or a body is 0. */
function handWorth(c: PlayCard, book: CardBook, combos: DeckCombo[] = []): number {
  const pieces = new Set(combos.filter((k) => comboOutcome(k.produces) !== "other").flatMap((k) => k.pieces.map((p) => p.name.toLowerCase())));
  const info = infoOf(book, c);
  if (oracleWinOf(book, c) || libraryExilerOf(info)) return 5;
  if (pieces.has(c.name.toLowerCase()) || pieces.has(c.name.split(" // ")[0]!.toLowerCase())) return 4;
  if (tutorOf(info) || adNauseamOf(info) || triggersOf(book, c).endSacrifice) return 4;
  // A draw engine, or Jeska's Will.
  if (lifeForCardsOf(book, c) || triggersOf(book, c).tax || impulseOf(info)) return 3;
  if (ritualMana(info, { graveyard: 0, ritesInGraveyards: 0, foeHand: 1 }) || handManaOf(info) || landsForManaOf(info)) return 2;
  // A mana rock: the mana it'll need.
  if (manaOutput(info, c.typeLine) && !isCreature(book, c)) return 2;
  return 0;
}

/** "Each player discards a card. Then you draw a card for each card type
    among cards discarded this way" (Kefka, Court Mage, as it enters or
    attacks). The AI discards at once; you choose yours (the game's choice),
    unless your hand is empty. */
function discardTrigger(g: PracticeGame, by: Seat, source: PlayCard, book: CardBook) {
  const name = faceName(source);
  say(g, by, `${name}: each player discards a card.`);
  const discarded: string[] = [];
  const ai = aiDiscardPick(g, "opp", book);
  if (ai) {
    moveTo(g, ai.iid, "graveyard");
    say(g, "opp", `The opponent discards ${ai.name}.`);
    discarded.push(infoOf(book, ai)?.typeLine ?? ai.typeLine ?? "");
  }
  const choice: Choice = { kind: "discard", source: name, by, discarded };
  if (g.sides.you.hand.length) g.choice = choice;
  else drawForTypes(g, choice, book);
}

/** Kefka's draw: one card for each card type among the discards. */
function drawForTypes(g: PracticeGame, choice: Choice, book: CardBook) {
  const types = [...new Set((choice.discarded ?? []).flatMap(cardTypes))];
  if (!types.length) return;
  say(g, choice.by, `${who(choice.by)} ${verb(choice.by, "draw")} ${types.length} for the card types discarded (${types.join(", ")}).`);
  drawCards(g, choice.by, types.length, book);
}

/** Can this permanent be sacrificed to "sacrifices a <what>"? */
const sacrificable = (book: CardBook, c: PlayCard, what: string) =>
  /\bartifact or creature\b/.test(what)
    ? isCreature(book, c) || /\bArtifact\b/.test(frontLine(book, c))
    : /\bnonland\b/.test(what)
      ? !isLand(c)
      : /\bcreature\b/.test(what)
        ? isCreature(book, c)
        : /\bland\b/.test(what)
          ? isLand(c)
          : true;

/** The permanent the AI would rather lose: a token, a land it has plenty
    of, its cheapest card, and its commander last. */
function aiSacrificePick(g: PracticeGame, seat: Seat, what: string, book: CardBook): PlayCard | null {
  const field = g.sides[seat].battlefield.filter((c) => sacrificable(book, c, what));
  if (!field.length) return null;
  const lands = g.sides[seat].battlefield.filter(isLand).length;
  const cost = (c: PlayCard) => {
    // A commander that costs nothing (Rograkh) comes back for {2}: fodder.
    if (c.commander) return (infoOf(book, c)?.manaValue ?? 1) === 0 ? 0.6 : 100 + (infoOf(book, c)?.manaValue ?? 0);
    if (c.token) return isCreature(book, c) ? stats(book, c).power * 0.1 : 0.05;
    if (isLand(c)) return (lands >= 5 ? 0.5 : 8) + (/\bBasic\b/.test(c.typeLine ?? "") ? 0 : 0.3);
    return 2 + (infoOf(book, c)?.manaValue ?? 0);
  };
  return field.reduce((a, b) => (cost(b) < cost(a) ? b : a));
}

/** "Each opponent sacrifices a permanent of their choice. Transform Kefka."
    The AI picks its own; you pick yours (the game's choice). */
function edictResolve(g: PracticeGame, by: Seat, source: PlayCard, e: Edict, book: CardBook) {
  const name = faceName(source);
  const foe = other(by);
  if (foe === "opp") {
    const pick = aiSacrificePick(g, "opp", e.what, book);
    if (pick) {
      moveTo(g, pick.iid, "graveyard");
      say(g, "opp", `The opponent sacrifices ${pick.name}.`);
    } else say(g, "opp", `The opponent has nothing to sacrifice.`);
  } else if (g.sides.you.battlefield.some((c) => sacrificable(book, c, e.what))) {
    g.choice = { kind: "sacrifice", source: name, by, what: e.what };
  } else say(g, "you", `You have nothing to sacrifice.`);
  if (e.transform && !source.flipped) {
    update(g, source.iid, (c) => ({ ...c, flipped: true }));
    const back = source.name.split(" // ")[1]?.trim();
    say(g, by, `${name} transforms${back ? ` into ${back}` : ""}.`);
  }
}

/** The cards you may pick for the choice the game is waiting on. */
export function choiceTargets(g: PracticeGame, book: CardBook): number[] {
  const c = g.choice;
  if (!c) return [];
  const you = g.sides.you;
  switch (c.kind) {
    case "discard":
      return you.hand.filter((x) => c.only !== "land" || isLand(x)).map((x) => x.iid);
    case "imprint":
      return imprintable(g, "you", book).map((x) => x.iid);
    case "begin":
      // The card it costs (Gemstone Caverns), or the card itself (a Leyline).
      return c.exile ? you.hand.filter((x) => x.iid !== c.card).map((x) => x.iid) : c.card !== undefined ? [c.card] : [];
    case "sacrifice":
      return you.battlefield.filter((x) => (c.types ? sharedTypes(book, x, c.types).length > 0 : sacrificable(book, x, c.what ?? "permanent"))).map((x) => x.iid);
    case "put":
      return you.hand.filter((x) => isPermanentCard(book, x)).map((x) => x.iid);
    case "attach":
      // What the Aura's "Enchant …" line allows: a creature, a land, yours only…
      return auraHostsOf(g, c.aura, book);
  }
}

/** Your Equipment's equip: in your main phase, with a creature of yours to
    go on. It asks which creature; the cost is paid when you pick one, so
    changing your mind costs nothing. */
export function playerEquip(g0: PracticeGame, iid: number, book: CardBook): PracticeGame {
  const at = findCard(g0, iid);
  const eq = at && at.seat === "you" && at.zone === "battlefield" ? equipOf(book, at.card) : null;
  if (!at || !eq || g0.choice || g0.winner) return g0;
  if (g0.active !== "you" || g0.combat) return g0;
  if (!auraHostsOf(g0, iid, book).some((h) => h !== at.card.attachedTo)) return g0;
  const g = structuredClone(g0);
  g.choice = { kind: "attach", source: at.card.name, by: "you", aura: iid, equip: eq.cost, decline: "Cancel" };
  return g;
}

/** Whether your Equipment can be equipped now: your main phase, a creature
    of yours to go on (other than the one it's on). */
export function canEquip(g: PracticeGame, iid: number, book: CardBook): boolean {
  const at = findCard(g, iid);
  if (!at || at.seat !== "you" || at.zone !== "battlefield" || !equipOf(book, at.card)) return false;
  if (g.active !== "you" || g.combat || g.choice || g.winner) return false;
  return auraHostsOf(g, iid, book).some((h) => h !== at.card.attachedTo);
}

/** Take an Aura or an Equipment off what it's on, by hand. (An Aura
    stays in play: the table leaves the rules to you here.) */
export function playerUnattach(g0: PracticeGame, iid: number): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || at.zone !== "battlefield" || at.card.attachedTo === undefined) return g0;
  const g = structuredClone(g0);
  const host = findCard(g, at.card.attachedTo)?.card.name;
  update(g, iid, (c) => ({ ...c, attachedTo: undefined }));
  say(g, at.seat, `${at.card.name} comes off ${host ?? "what it was on"}.`);
  checkState(g, {});
  return g;
}

/** The permanents your Aura (by its id) may go on. */
function auraHostsOf(g: PracticeGame, aura: number | undefined, book: CardBook): number[] {
  const at = aura === undefined ? null : findCard(g, aura);
  return at ? auraHosts(g, "you", at.card, book).map((h) => h.card.iid) : [];
}

/** Your pick for the choice the game is waiting on: the card you discard,
    the permanent you sacrifice, the card you put onto the battlefield, or
    the creature your Aura goes on. */
export function resolveChoice(g0: PracticeGame, iid: number, book: CardBook): PracticeGame {
  const choice = g0.choice;
  if (!choice || !choiceTargets(g0, book).includes(iid)) return g0;
  const at = findCard(g0, iid)!;
  const g = structuredClone(g0);
  g.choice = null;
  if (choice.kind === "begin") {
    const opener = choice.card !== undefined ? findCard(g, choice.card) : null;
    if (opener?.zone === "hand") beginWith(g, "you", opener.card, choice.exile ? at.card : null, book);
    nextOpener(g, [...(choice.asked ?? []), ...(choice.card !== undefined ? [choice.card] : [])], book);
    checkState(g, book);
    return g;
  }
  if (choice.kind === "discard") {
    moveTo(g, iid, "graveyard");
    say(g, "you", `You discard ${at.card.name}${choice.card !== undefined ? ` for ${choice.source}` : ""}.`);
    if (!choice.loot) drawForTypes(g, { ...choice, discarded: [...(choice.discarded ?? []), infoOf(book, at.card)?.typeLine ?? at.card.typeLine ?? ""] }, book);
  } else if (choice.kind === "imprint") {
    const mox = choice.card !== undefined ? findCard(g, choice.card) : null;
    if (mox?.zone === "battlefield") imprint(g, "you", mox.card, at.card, book);
  } else if (choice.kind === "sacrifice") {
    moveTo(g, iid, "graveyard");
    say(g, "you", `You sacrifice ${at.card.name}${choice.braids ? ` (${choice.source})` : ""}.`);
    if (choice.braids === "yours") braidsAnswer(g, "you", sharedTypes(book, at.card, choice.types ?? BRAIDS_TYPES), choice.life ?? 2, choice.source, book);
  } else if (choice.kind === "put") {
    moveTo(g, iid, "battlefield");
    say(g, "you", `You put ${at.card.name} onto the battlefield (${choice.source}).`, at.card);
    if (isLand(at.card)) landEntered(g, "you", book);
    else entered(g, "you", at.card, book, { cast: false });
  } else if (choice.equip) {
    payForYou(g, parseCost(choice.equip), `equipping ${choice.source}`, book);
    update(g, choice.aura!, (c) => ({ ...c, attachedTo: iid }));
    say(g, "you", `You equip ${choice.source} to ${at.card.name}.`);
  } else {
    update(g, choice.aura!, (c) => ({ ...c, attachedTo: iid }));
    say(g, "you", `${choice.source} goes on ${at.card.name}.`);
  }
  // A Treasure spell: its draw and Treasures, now its extra cost is paid.
  if (choice.then) treasureSpellEffect(g, "you", choice.source, choice.then, book);
  checkState(g, book);
  return g;
}

/** Not doing what the choice offers, when it's optional: Braids's
    sacrifice (yours: nothing happens; the AI's: you lose the life and it
    draws), or The Ur-Dragon's permanent. */
export function declineChoice(g0: PracticeGame, book: CardBook): PracticeGame {
  const c = g0.choice;
  if (!c?.decline) return g0;
  const g = structuredClone(g0);
  g.choice = null;
  if (c.braids === "theirs") {
    say(g, "you", `You don't sacrifice: you lose ${c.life ?? 2} life, and the opponent draws a card.`);
    loseLife(g, "you", c.life ?? 2, book);
    drawCards(g, "opp", 1, book);
  }
  // Mox Diamond, with no land discarded: into the graveyard.
  if (c.kind === "discard" && c.only === "land" && c.card !== undefined && findCard(g, c.card)?.zone === "battlefield") {
    moveTo(g, c.card, "graveyard");
    say(g, "you", `You discard no land: ${c.source} goes to the graveyard.`);
  }
  if (c.kind === "imprint") say(g, "you", `You exile nothing with ${c.source}: it makes no mana.`);
  // It stays in your hand; on to the next card that may begin on the battlefield.
  if (c.kind === "begin") nextOpener(g, [...(c.asked ?? []), ...(c.card !== undefined ? [c.card] : [])], book);
  checkState(g, book);
  return g;
}

// ── Before the first turn ───────────────────────────────────────────────

/** The cards of a seat's opening hand that may begin the game on the
    battlefield now (rule 103.6): a Leyline; Gemstone Caverns for the
    player who isn't first, with another card in hand to exile for it. */
export function openersOf(g: PracticeGame, seat: Seat, book: CardBook): PlayCard[] {
  const hand = g.sides[seat].hand;
  return hand.filter((c) => {
    const o = openerOf(infoOf(book, c));
    return !!o && (!o.notFirst || g.first !== seat) && (!o.exile || hand.length > 1);
  });
}

/** A card begins the game on the battlefield. It isn't cast or played: no
    land drop is used, and nothing answers it. What it costs is exiled. */
function beginWith(g: PracticeGame, seat: Seat, card: PlayCard, exiled: PlayCard | null, book: CardBook) {
  const o = openerOf(infoOf(book, card));
  moveTo(g, card.iid, "battlefield");
  if (o?.luck) update(g, card.iid, (c) => ({ ...c, luck: true }));
  if (exiled) moveTo(g, exiled.iid, "exile");
  const cost = exiled ? `, and exile${seat === "you" ? "" : "s"} ${exiled.name}` : "";
  say(g, seat, `${seat === "you" ? "You begin" : "The opponent begins"} the game with ${card.name} on the battlefield${o?.luck ? ", with a luck counter" : ""}${cost}.`);
  if (!isLand(card)) entered(g, seat, card, book, { cast: false });
}

/** The opponent's own, decided by the table: every Leyline, and Gemstone
    Caverns for the card its hand can best spare. Never a way to win or a
    tutor, and never a land from a hand short of them: with nothing to
    spare, the Caverns stays in its hand as a land. */
export function aiOpeners(g0: PracticeGame, book: CardBook, combos: DeckCombo[] = []): PracticeGame {
  if (!openersOf(g0, "opp", book).length) return g0;
  const g = structuredClone(g0);
  for (const card of openersOf(g, "opp", book)) {
    const hand = g.sides.opp.hand;
    if (!hand.some((c) => c.iid === card.iid)) continue;
    const o = openerOf(infoOf(book, card))!;
    let exiled: PlayCard | null = null;
    if (o.exile) {
      const lands = hand.filter((c) => isLand(c) && c.iid !== card.iid).length;
      const spare = hand
        .filter((c) => c.iid !== card.iid && !openerOf(infoOf(book, c)) && handWorth(c, book, combos) < 3 && (!isLand(c) || lands > 3))
        // An answer or a body before a rock; of those, the dearest (the last it would cast).
        .sort((a, b) => handWorth(a, book, combos) - handWorth(b, book, combos) || Number(isLand(a)) - Number(isLand(b)) || (infoOf(book, b)?.manaValue ?? 0) - (infoOf(book, a)?.manaValue ?? 0))[0];
      if (!spare) continue;
      exiled = spare;
    }
    beginWith(g, "opp", card, exiled, book);
  }
  checkState(g, book);
  return g;
}

/** Ask the player about the next card of their opening hand that may begin
    the game on the battlefield. With none to ask about, the game is as it
    was (the same object). */
export function askOpener(g0: PracticeGame, book: CardBook): PracticeGame {
  if (g0.choice || !openersOf(g0, "you", book).length) return g0;
  const g = structuredClone(g0);
  nextOpener(g, [], book);
  return g;
}

function nextOpener(g: PracticeGame, asked: number[], book: CardBook) {
  const card = openersOf(g, "you", book).find((c) => !asked.includes(c.iid));
  if (!card) return;
  g.choice = { kind: "begin", source: card.name, by: "you", card: card.iid, exile: openerOf(infoOf(book, card))!.exile, asked, decline: "Keep it in hand" };
}

/** You activate your permanent's "each opponent sacrifices" ability: paid
    from your untapped mana, then the AI sacrifices what it would rather
    lose, and the card transforms if it says so. */
export function playerEdict(g0: PracticeGame, iid: number, book: CardBook): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || at.seat !== "you" || at.zone !== "battlefield") return g0;
  const e = edictOf(book, at.card);
  if (!e) return g0;
  const g = structuredClone(g0);
  const name = faceName(at.card);
  payForYou(g, parseCost(e.mana), `${name}'s ability`, book);
  say(g, "you", `You activate ${name}.`, at.card);
  edictResolve(g, "you", at.card, e, book);
  checkState(g, book);
  return g;
}

// ── Commanders' triggers (Winota, Selvala, Inalla, Light-Paws, Thranduil,
// The Ur-Dragon, Silas Renn, Braids, Beledros): see lib/practice/abilities.

/** A land entered under a seat's control: its landfall tokens (Thranduil). */
function landEntered(g: PracticeGame, seat: Seat, book: CardBook, played?: number) {
  // Tireless Provisioner: a Food or a Treasure; the table takes the Treasure.
  for (const c of g.sides[seat].battlefield.filter((x) => treasureOnLandfallOf(book, x))) treasures(g, seat, 1, faceName(c), book, " (landfall)");
  // "When you play another land, sacrifice this land" (City of Traitors).
  if (played !== undefined) {
    for (const c of g.sides[seat].battlefield.filter((x) => x.iid !== played && goesWhenALandIsPlayed(book, x))) {
      moveTo(g, c.iid, "graveyard");
      say(g, seat, `${who(seat)} ${verb(seat, "sacrifice")} ${c.name}: another land was played.`);
    }
  }
  for (const c of [...g.sides[seat].battlefield]) {
    const t = landfallTokenOf(book, c);
    if (!t) {
      // Any other landfall the table can do in full (life, a card, a Treasure).
      const out = triggersOf(book, c).landfall;
      if (out) applyOutcome(g, seat, c, out, book);
      continue;
    }
    addTokens(g, seat, { name: t.name, power: t.power, toughness: t.toughness, keywords: t.keywords, kind: "creature" }, t.count);
    say(g, seat, `${faceName(c)}: landfall, ${t.count === 1 ? "a" : t.count} ${t.name} token${t.count === 1 ? "" : "s"} (${t.power}/${t.toughness}).`);
  }
}

/** The cards in a seat's hand Chrome Mox may exile: nonartifact, nonland. */
const imprintable = (g: PracticeGame, seat: Seat, book: CardBook) => g.sides[seat].hand.filter((c) => !isLand(c) && !/\b(Artifact|Land)\b/.test(frontLine(book, c)));

/** Chrome Mox's imprint: the card is exiled, and the Mox makes its colours. */
function imprint(g: PracticeGame, seat: Seat, mox: PlayCard, card: PlayCard, book: CardBook) {
  const colors = colorsOfCost(infoOf(book, card));
  moveTo(g, card.iid, "exile");
  update(g, mox.iid, (c) => ({ ...c, imprint: colors }));
  say(g, seat, `${who(seat)} ${verb(seat, "exile")} ${card.name} with ${mox.name}: it makes ${colors.length ? colors.map((c) => `{${c}}`).join(" or ") : "no mana (the card has no colour)"}.`);
}

/** A permanent entered under a seat's control: Selvala's draw for the
    biggest creature, the Elvenking's loot, Inalla's copy (paid, {1}), and
    the AI's Light-Paws search. Returns whether a copy was made, so the AI's
    enters effects can happen again. */
function entered(g: PracticeGame, seat: Seat, card: PlayCard, book: CardBook, opts: { cast: boolean }): boolean {
  const at = findCard(g, card.iid);
  if (!at || at.zone !== "battlefield") return false;
  const now = at.card;
  // The One Ring, cast: protection from everything until its controller's next turn.
  if (opts.cast && shieldOnCastOf(book, now)) {
    g.shield = { ...g.shield, [seat]: true };
    say(g, seat, `${faceName(now)}: ${who(seat)} ${seat === "you" ? "have" : "has"} protection from everything until ${seat === "you" ? "your" : "its"} next turn. No damage gets through.`);
  }
  // Thassa's Oracle: devotion to blue against the library.
  if (oracleWinOf(book, now) && !g.winner) {
    const x = devotion(g, seat, "U", book);
    const left = g.sides[seat].library.length;
    if (x >= left) {
      g.winner = seat;
      say(g, seat, `${faceName(now)}: devotion to blue ${x}, ${left === 0 ? "and no cards left in the library" : `${left} cards in the library`}: ${seat === "you" ? "you win" : "the opponent wins"}.`);
      return false;
    }
    say(g, seat, `${faceName(now)}: devotion to blue ${x}, ${left} cards in the library: no win. (Ordering the top ${x} is left to ${seat === "you" ? "you" : "the table"}.)`);
  }
  // Mox Diamond: a land card discarded, or it goes to the graveyard.
  if (entersForALand(book, now)) {
    const lands = g.sides[seat].hand.filter(isLand);
    if (!lands.length) {
      moveTo(g, now.iid, "graveyard");
      say(g, seat, `${now.name} goes to the graveyard: ${seat === "you" ? "you have" : "the opponent has"} no land card to discard.`);
      return false;
    }
    if (seat === "opp") {
      // The land it needs least: one it has more of, then a basic.
      const count = (c: PlayCard) => lands.filter((x) => x.name === c.name).length;
      const pick = [...lands].sort((a, b) => count(b) - count(a) || Number(/\bBasic\b/.test(frontLine(book, b))) - Number(/\bBasic\b/.test(frontLine(book, a))))[0]!;
      moveTo(g, pick.iid, "graveyard");
      say(g, "opp", `The opponent discards ${pick.name} for ${now.name}.`);
    } else if (!g.choice) g.choice = { kind: "discard", source: now.name, by: "you", loot: true, only: "land", card: now.iid, decline: "Don't discard" };
  }
  // Chrome Mox: a nonartifact, nonland card exiled from hand gives it its colours.
  if (imprintsFromHand(book, now)) {
    const fits = imprintable(g, seat, book);
    if (seat === "opp") {
      // The card it can best spare: an answer or a body before a ritual,
      // never a way to win or a tutor (it took "the most expensive", and
      // exiled Thassa's Oracle and Ad Nauseam). Of those, one whose colour
      // the hand is shortest of; then the dearest.
      // (What the rest of the hand is short of: a card isn't exiled to make the colour only it asked for.)
      const give = (c: PlayCard) => {
        const short = colourNeeds(g, seat, book, c.iid);
        return Math.max(0, ...colorsOfCost(infoOf(book, c)).map((x) => short[x] ?? 0));
      };
      const pick = fits
        .filter((c) => colorsOfCost(infoOf(book, c)).length && handWorth(c, book) < 4)
        .sort((a, b) => handWorth(a, book) - handWorth(b, book) || give(b) - give(a) || (infoOf(book, b)?.manaValue ?? 0) - (infoOf(book, a)?.manaValue ?? 0))[0];
      if (pick) imprint(g, "opp", now, pick, book);
    } else if (fits.length && !g.choice) g.choice = { kind: "imprint", source: now.name, by: "you", card: now.iid, decline: "Exile nothing" };
  }
  // Dockside Extortionist: a Treasure for each artifact and enchantment
  // the other side controls.
  if (treasuresOnEnterForFoes(book, now)) {
    const x = g.sides[other(seat)].battlefield.filter((c) => /\b(Artifact|Enchantment)\b/.test(frontLine(book, c))).length;
    if (x) treasures(g, seat, x, faceName(now), book, ` (${x === 1 ? "an artifact or enchantment" : `${x} artifacts and enchantments`} on the other side)`);
    else say(g, seat, `${faceName(now)}: the other side has no artifacts or enchantments, so no Treasures.`);
  }
  // "When this enters, …": a card, tokens, life.
  const own = triggersOf(book, now).enters;
  if (own) applyOutcome(g, seat, now, own, book);
  // "Whenever a creature [you control] enters, …" on either side.
  if (isCreature(book, now)) {
    for (const s of ["you", "opp"] as Seat[]) {
      for (const c of [...g.sides[s].battlefield]) {
        const t = triggersOf(book, c).creatureEnters;
        if (!t || g.winner) continue;
        if (!t.anyone && s !== seat) continue;
        if (t.another && c.iid === now.iid) continue;
        if (t.nontoken && now.token) continue;
        if (t.minPower && stats(book, now).power < t.minPower) continue;
        if (t.keyword && !has(book, now, t.keyword)) continue;
        applyOutcome(g, s, c, t.out, book);
      }
    }
  }
  // Selvala: "its controller may draw a card if its power is greater than
  // each other creature's power".
  if (isCreature(book, now)) {
    const p = stats(book, now).power;
    const others = [...g.sides.you.battlefield, ...g.sides.opp.battlefield].filter((c) => c.iid !== now.iid && isCreature(book, c));
    if (others.every((c) => stats(book, c).power < p)) {
      for (const s of ["you", "opp"] as Seat[]) {
        for (const c of g.sides[s].battlefield) {
          if (c.iid === now.iid || !drawsForBiggest(book, c)) continue;
          say(g, seat, `${faceName(c)}: ${now.name} is the biggest creature; ${seat === "you" ? "you draw" : "the opponent draws"} a card.`);
          drawCards(g, seat, 1, book);
        }
      }
    }
  }
  // Thranduil, the Elvenking: another legendary Elf enters: draw two, then discard one.
  for (const c of [...g.sides[seat].battlefield]) {
    const l = lootOnEnterOf(book, c);
    if (!l || c.iid === now.iid || !isType(book, now, l.type) || (l.legendary && !isType(book, now, "legendary"))) continue;
    say(g, seat, `${faceName(c)}: ${seat === "you" ? "you draw" : "the opponent draws"} ${l.draw}, then discard${seat === "you" ? "" : "s"} a card.`);
    drawCards(g, seat, l.draw, book);
    if (seat === "opp") {
      const pick = aiDiscardPick(g, "opp", book);
      if (pick) {
        moveTo(g, pick.iid, "graveyard");
        say(g, "opp", `The opponent discards ${pick.name}.`);
      }
    } else if (!g.choice && g.sides.you.hand.length) g.choice = { kind: "discard", source: faceName(c), by: "you", loot: true };
  }
  // Inalla's eminence: another nontoken Wizard enters: pay {1} for a hasty copy.
  let copied = false;
  if (!now.token && !now.copy) {
    for (const c of [...g.sides[seat].battlefield, ...g.sides[seat].command]) {
      const e = copyOnEnterOf(book, c);
      if (!e || c.iid === now.iid || !isType(book, now, e.type)) continue;
      const cost = parseCost(e.cost);
      const sources = availableMana(g, seat, book);
      const paid = seat === "you" ? youPay(g, cost, sources, book) : aiPay(g, seat, cost, sources, book);
      if (!paid) {
        say(g, seat, `(${faceName(c)}: no mana left for a copy of ${now.name}.)`);
        break;
      }
      spend(g, seat, paid, sources, book);
      loseLife(g, seat, paid.life, book);
      const { counters: _c, damage: _d, attachedTo: _a, pump: _p, boost: _b, ...base } = now;
      const copy: PlayCard = { ...base, iid: g.nextIid++, copy: true, exileAtEnd: true, eot: ["Haste"], commander: false, enteredTurn: g.turn, tapped: false };
      g.sides[seat] = { ...g.sides[seat], battlefield: [...g.sides[seat].battlefield, copy] };
      say(g, seat, `${faceName(c)}: ${who(seat)} ${verb(seat, "pay")} ${e.cost} for a copy of ${now.name}, with haste. It's exiled at the end step.`, copy);
      entered(g, seat, copy, book, { cast: false });
      copied = true;
      break;
    }
  }
  // Light-Paws, the AI's (yours opens a search at the table): an Aura it
  // cast finds another, no pricier, with a new name, onto Light-Paws.
  if (opts.cast && seat === "opp" && isType(book, now, "aura")) {
    for (const lp of g.sides.opp.battlefield) if (auraTutorOf(book, lp)) aiAuraTutor(g, lp, now, book);
  }
  return copied;
}

/** What Light-Paws may find for an Aura of this mana value: an Aura no
    pricier, with a name none of your Auras has. */
export function auraTutorTest(g: PracticeGame, seat: Seat, aura: PlayCard, book: CardBook): (c: PlayCard) => boolean {
  const mv = infoOf(book, aura)?.manaValue ?? 0;
  const names = new Set(g.sides[seat].battlefield.filter((c) => isType(book, c, "aura")).map((c) => c.name));
  return (c) => isType(book, c, "aura") && (infoOf(book, c)?.manaValue ?? 0) <= mv && !names.has(c.name);
}

function aiAuraTutor(g: PracticeGame, lightPaws: PlayCard, aura: PlayCard, book: CardBook) {
  const test = auraTutorTest(g, "opp", aura, book);
  const pick = g.sides.opp.library.filter(test).sort((a, b) => (infoOf(book, b)?.manaValue ?? 0) - (infoOf(book, a)?.manaValue ?? 0))[0];
  g.sides.opp = { ...g.sides.opp, library: shuffled(g.sides.opp.library.filter((c) => c !== pick)) };
  if (!pick) {
    say(g, "opp", `${faceName(lightPaws)}: the opponent finds no Aura.`);
    return;
  }
  g.sides.opp = { ...g.sides.opp, library: [pick, ...g.sides.opp.library] };
  moveTo(g, pick.iid, "battlefield");
  update(g, pick.iid, (c) => ({ ...c, attachedTo: lightPaws.iid }));
  say(g, "opp", `${faceName(lightPaws)}: the opponent finds ${pick.name} and puts it on ${faceName(lightPaws)}.`, pick);
}

/** The permanents an Aura could go on, by its "Enchant …" line. */
function auraHosts(g: PracticeGame, seat: Seat, aura: PlayCard, book: CardBook): { seat: Seat; card: PlayCard }[] {
  const e = enchantsOf(book, aura);
  const seats: Seat[] = e.whose === "yours" ? [seat] : e.whose === "theirs" ? [other(seat)] : [seat, other(seat)];
  return seats.flatMap((s) => g.sides[s].battlefield.filter((c) => c.iid !== aura.iid && e.fits(c)).map((card) => ({ seat: s, card })));
}

/** An Aura that hurts what it's on: it goes on the other player's permanent. */
const HOSTILE_AURA = /can't attack|can't block|gets -\d|doesn't untap|loses all|you control enchanted|enchanted \w+'s controller (?:loses|sacrifices|discards)/;

/** Where the AI's Aura goes: on what its plan targets, else on the
    player's best permanent if it hurts (can't attack or block, -N/-N, you
    control it), else on its own best (Light-Paws, its commander, its
    biggest). "player" when it enchants a player; undefined when there is
    nothing for it to go on, which is also why it can't be cast. */
function aiAuraHost(g: PracticeGame, seat: Seat, aura: PlayCard, effects: PlanAction["effects"], book: CardBook): number | "player" | undefined {
  if (enchantsOf(book, aura).player) return "player";
  const hosts = auraHosts(g, seat, aura, book);
  const targeted = effects.map((e) => parseCardId(e.target)).find((t) => t !== null && hosts.some((h) => h.card.iid === t));
  if (targeted !== undefined && targeted !== null) return targeted;
  const best = (s: Seat) => {
    const cs = hosts.filter((h) => h.seat === s).map((h) => h.card);
    // Its own: Light-Paws first, then its commander. Then the biggest creature.
    const first = s === seat ? (cs.find((c) => auraTutorOf(book, c)) ?? cs.find((c) => c.commander)) : undefined;
    return first ?? [...cs].sort((a, b) => Number(isCreature(book, b)) - Number(isCreature(book, a)) || stats(book, b).power - stats(book, a).power)[0];
  };
  const hostile = HOSTILE_AURA.test(faceText(infoOf(book, aura), aura).toLowerCase());
  // Never a curse on its own permanent, never a gift to the player's.
  return best(hostile ? other(seat) : seat)?.iid;
}

/** A pump spell as this cast uses it: always, when it's all the card does;
    for one mode of a "Choose one —" spell, only when the plan has a pump effect. */
const pumpAsked = (pump: ReturnType<typeof pumpSpellOf>, action: PlanAction) => (pump && (!pump.modal || action.effects.some((e) => e.type === "pump")) ? pump : null);

/** The creature the AI's pump spell goes on: its own creature that the
    plan targets; else the one whose mana counts its power (Vivi), while
    that mana is still to be made this turn; else its biggest that can
    attack. Undefined: it has no creature. */
export function aiPumpHost(g: PracticeGame, seat: Seat, effects: PlanAction["effects"], book: CardBook): PlayCard | undefined {
  const own = g.sides[seat].battlefield.filter((c) => isCreature(book, c));
  const targeted = effects.map((e) => parseCardId(e.target)).find((t) => t !== null && own.some((c) => c.iid === t));
  if (targeted !== undefined && targeted !== null) return own.find((c) => c.iid === targeted);
  const engine = own.find((c) => powerManaOf(book, c) && !g.once?.includes(c.iid) && g.active === seat);
  if (engine) return engine;
  const ready = own.filter((c) => !c.tapped && !isSick(book, c, g.turn));
  return [...(ready.length ? ready : own)].sort((a, b) => stats(book, b).power - stats(book, a).power)[0];
}

/** The card of a colour the AI exiles from its hand to pay for a spell
    (Blazing Shoal): the dearest one it can spare, never a way to win or a
    tutor, and none that costs less than two (two cards for +1/+0).
    Undefined: none. */
function aiPitchPick(g: PracticeGame, seat: Seat, spell: PlayCard, colour: string, book: CardBook, combos: DeckCombo[]): PlayCard | undefined {
  const mv = (c: PlayCard) => infoOf(book, c)?.manaValue ?? 0;
  return g.sides[seat].hand
    .filter((c) => c.iid !== spell.iid && !isLand(c) && mv(c) >= 2 && colorsOfCost(infoOf(book, c)).includes(colour) && handWorth(c, book, combos) < 4)
    .sort((a, b) => mv(b) - mv(a) || handWorth(a, book, combos) - handWorth(b, book, combos))[0];
}

/** Where the AI equips: the creature of its own the plan targets, else its
    biggest one not carrying this Equipment already. Undefined: none. */
export function aiEquipHost(g: PracticeGame, seat: Seat, equipment: PlayCard, effects: PlanAction["effects"], book: CardBook): number | undefined {
  const hosts = auraHosts(g, seat, equipment, book)
    .map((h) => h.card)
    .filter((c) => c.iid !== equipment.attachedTo);
  const targeted = effects.map((e) => parseCardId(e.target)).find((t) => t !== null && hosts.some((c) => c.iid === t));
  if (targeted !== undefined && targeted !== null) return targeted;
  // Not one that's tapped or summoning sick when another can use it now.
  const ready = (c: PlayCard) => !c.tapped && !isSick(book, c, g.turn);
  return [...hosts].sort((a, b) => Number(ready(b)) - Number(ready(a)) || stats(book, b).power - stats(book, a).power)[0]?.iid;
}

/** The AI's Aura enters attached (see aiAuraHost). With nothing to enchant
    by then (its target left in response), it's put into the graveyard. */
function aiAttach(g: PracticeGame, seat: Seat, aura: PlayCard, action: PlanAction, book: CardBook) {
  const host = aiAuraHost(g, seat, aura, action.effects, book);
  if (host === "player") return;
  if (host === undefined) {
    moveTo(g, aura.iid, "graveyard");
    say(g, seat, `${aura.name} has nothing to enchant.`);
    return;
  }
  update(g, aura.iid, (c) => ({ ...c, attachedTo: host }));
  say(g, seat, `${aura.name} goes on ${findCard(g, host)?.card.name ?? "a permanent"}.`);
}

/** Winota: a non-Human attacker looks at the top six for a Human to put
    in tapped and attacking (indestructible this turn); the rest go to the
    bottom in a random order. The best Human is picked for you too. */
function winotaTrigger(g: PracticeGame, seat: Seat, source: PlayCard, w: { look: number; type: string }, book: CardBook) {
  const top = g.sides[seat].library.slice(0, w.look);
  const pick = top
    .filter((c) => isCreature(book, c) && isType(book, c, w.type))
    .sort((a, b) => (infoOf(book, b)?.manaValue ?? 0) - (infoOf(book, a)?.manaValue ?? 0) || stats(book, b).power - stats(book, a).power)[0];
  const rest = new Set(top.filter((c) => c !== pick).map((c) => c.iid));
  if (pick) {
    moveTo(g, pick.iid, "battlefield", { tapped: true });
    update(g, pick.iid, (c) => ({ ...c, eot: [...(c.eot ?? []), "Indestructible"] }));
    if (g.combat) g.combat = { ...g.combat, attackers: [...g.combat.attackers, pick.iid] };
    say(g, seat, `${faceName(source)}: ${who(seat)} ${verb(seat, "put")} ${pick.name} onto the battlefield tapped and attacking, indestructible this turn.`, pick);
    entered(g, seat, pick, book, { cast: false });
  } else say(g, seat, `${faceName(source)}: no ${w.type} among the top ${top.length}.`);
  const lib = g.sides[seat].library;
  g.sides[seat] = { ...g.sides[seat], library: [...lib.filter((c) => !rest.has(c.iid)), ...shuffled(lib.filter((c) => rest.has(c.iid)))] };
}

const isPermanentCard = (book: CardBook, c: PlayCard) => /\b(Artifact|Creature|Enchantment|Land|Planeswalker|Battle)\b/.test(frontLine(book, c));

/** The Ur-Dragon: Dragons attacked, so draw that many, then put a permanent
    card from the hand onto the battlefield: the AI its priciest; you choose
    (or none). */
function putFromHand(g: PracticeGame, seat: Seat, source: string, book: CardBook) {
  const hand = g.sides[seat].hand.filter((c) => isPermanentCard(book, c));
  if (!hand.length) return;
  if (seat === "you") {
    if (!g.choice) g.choice = { kind: "put", source, by: "you", decline: "None" };
    return;
  }
  const pick = [...hand].sort((a, b) => Number(isLand(a)) - Number(isLand(b)) || (infoOf(book, b)?.manaValue ?? 0) - (infoOf(book, a)?.manaValue ?? 0))[0]!;
  moveTo(g, pick.iid, "battlefield");
  say(g, "opp", `${source}: the opponent puts ${pick.name} onto the battlefield.`, pick);
  if (isLand(pick)) landEntered(g, "opp", book);
  else entered(g, "opp", pick, book, { cast: false });
}

const BRAIDS_TYPES = ["artifact", "creature", "enchantment", "land", "planeswalker"];
const sharedTypes = (book: CardBook, c: PlayCard, types: string[]) => cardTypes(frontLine(book, c)).filter((t) => types.includes(t));

/** Braids answered: the other player sacrifices a permanent sharing a type,
    or loses the life and Braids's controller draws. The AI keeps what's
    worth more than that; you choose (the game's choice). */
function braidsAnswer(g: PracticeGame, by: Seat, types: string[], life: number, source: string, book: CardBook) {
  const victim = other(by);
  const options = g.sides[victim].battlefield.filter((c) => sharedTypes(book, c, types).length);
  const pay = () => {
    say(g, victim, `${victim === "you" ? "You don't sacrifice: you lose" : "The opponent doesn't sacrifice: it loses"} ${life} life, and ${by === "you" ? "you draw" : "the opponent draws"} a card.`);
    loseLife(g, victim, life, book);
    drawCards(g, by, 1, book);
  };
  if (!options.length) return pay();
  if (victim === "you") {
    g.choice = { kind: "sacrifice", source, by, types, decline: `Lose ${life} life`, braids: "theirs", life };
    return;
  }
  // Fodder it won't miss; anything but its commander when the life hurts.
  const lands = g.sides.opp.battlefield.filter(isLand).length;
  const cheap = options.find((c) => c.token || c.copy || (isLand(c) && lands >= 6));
  const low = g.sides.opp.life <= life + 4;
  const pick = cheap ?? (low ? [...options].filter((c) => !c.commander).sort((a, b) => (infoOf(book, a)?.manaValue ?? 0) - (infoOf(book, b)?.manaValue ?? 0))[0] : undefined);
  if (!pick) return pay();
  moveTo(g, pick.iid, "graveyard");
  say(g, "opp", `The opponent sacrifices ${pick.name} (${source}).`);
}

/** Your end step, with Braids: you may sacrifice an artifact, creature,
    enchantment, land or planeswalker (the game's choice, with "Don't"). */
export function playerEndStep(g0: PracticeGame, book: CardBook): PracticeGame {
  if (g0.choice || g0.winner || g0.active !== "you") return g0;
  const braids = g0.sides.you.battlefield.find((c) => braidsOf(book, c));
  if (!braids || !g0.sides.you.battlefield.some((c) => sharedTypes(book, c, BRAIDS_TYPES).length)) return g0;
  const g = structuredClone(g0);
  g.choice = { kind: "sacrifice", source: faceName(braids), by: "you", types: BRAIDS_TYPES, decline: "Don't sacrifice", braids: "yours", life: braidsOf(book, braids)!.life };
  return g;
}

/** The AI's end step: Inalla taps five Wizards for 7 life as often as it
    can, and Braids sacrifices fodder (a copy about to be exiled, a token, a
    spare land) for the player to answer. */
export function aiEndStep(g0: PracticeGame, book: CardBook): PracticeGame {
  if (g0.winner || g0.active !== "opp") return g0;
  const g = structuredClone(g0);
  for (const c of [...g.sides.opp.battlefield]) {
    const t = tapTribeOf(book, c);
    if (!t) continue;
    for (let n = 0; n < 4 && !g.winner; n++) if (!tapTribe(g, "opp", c, t, book)) break;
  }
  const braids = g.sides.opp.battlefield.find((c) => braidsOf(book, c));
  if (braids && !g.choice && !g.winner) {
    const lands = g.sides.opp.battlefield.filter(isLand).length;
    const fodder =
      g.sides.opp.battlefield.find((c) => c.exileAtEnd) ??
      g.sides.opp.battlefield.find((c) => c.token) ??
      (lands >= 6 ? g.sides.opp.battlefield.find((c) => isLand(c) && /\bBasic\b/.test(c.typeLine ?? "")) : undefined);
    if (fodder) {
      const types = sharedTypes(book, fodder, BRAIDS_TYPES);
      moveTo(g, fodder.iid, "graveyard");
      say(g, "opp", `${faceName(braids)}: the opponent sacrifices ${fodder.name}. Sacrifice a ${types.join(" or ")}, or lose ${braidsOf(book, braids)!.life} life and it draws.`);
      braidsAnswer(g, "opp", types, braidsOf(book, braids)!.life, faceName(braids), book);
    }
  }
  checkState(g, book);
  return g;
}

/** Inalla: tap untapped Wizards (copies and tokens first; sickness doesn't
    matter, it isn't {T}) for the other player to lose the life. */
function tapTribe(g: PracticeGame, seat: Seat, source: PlayCard, t: { count: number; type: string; life: number }, book: CardBook): boolean {
  const ready = g.sides[seat].battlefield
    .filter((c) => !c.tapped && isCreature(book, c) && isType(book, c, t.type))
    .sort((a, b) => Number(!!b.exileAtEnd) - Number(!!a.exileAtEnd) || Number(!!b.token) - Number(!!a.token) || stats(book, a).power - stats(book, b).power);
  if (ready.length < t.count) return false;
  for (const c of ready.slice(0, t.count)) update(g, c.iid, (x) => ({ ...x, tapped: true }));
  const foe = other(seat);
  say(g, seat, `${faceName(source)}: ${who(seat)} ${verb(seat, "tap")} ${t.count} ${t.type}s; ${foe === "you" ? "you lose" : "the opponent loses"} ${t.life} life.`);
  loseLife(g, foe, t.life, book);
  checkState(g, book);
  return true;
}

/** Your Inalla: "Tap five untapped Wizards you control: Target player loses 7 life." */
export function playerTapTribe(g0: PracticeGame, iid: number, book: CardBook): PracticeGame {
  const at = findCard(g0, iid);
  const t = at && at.seat === "you" && at.zone === "battlefield" ? tapTribeOf(book, at.card) : null;
  if (!at || !t) return g0;
  const g = structuredClone(g0);
  if (!tapTribe(g, "you", at.card, t, book)) say(g, "you", `(${faceName(at.card)}: you need ${t.count} untapped ${t.type}s.)`);
  return g;
}

/** Beledros Witherbloom: pay 10 life, untap all your lands; once a turn. */
function untapLands(g: PracticeGame, seat: Seat, card: PlayCard, life: number, book: CardBook): boolean {
  if (g.once?.includes(card.iid)) return false;
  g.once = [...(g.once ?? []), card.iid];
  g.sides[seat] = { ...g.sides[seat], battlefield: g.sides[seat].battlefield.map((c) => (isLand(c) ? { ...c, tapped: false } : c)) };
  say(g, seat, `${who(seat)} ${verb(seat, "pay")} ${life} life to untap ${seat === "you" ? "your" : "its"} lands (${faceName(card)}).`);
  loseLife(g, seat, life, book);
  checkState(g, book);
  return true;
}

export function playerUntapLands(g0: PracticeGame, iid: number, book: CardBook): PracticeGame {
  const at = findCard(g0, iid);
  const u = at && at.seat === "you" && at.zone === "battlefield" ? untapLandsOf(book, at.card) : null;
  if (!at || !u || g0.once?.includes(iid)) return g0;
  const g = structuredClone(g0);
  untapLands(g, "you", at.card, u.life, book);
  return g;
}

/** The AI's casts from its graveyard this turn (Silas Renn), when it can
    pay: as actions for the table to play out. */
export function aiGraveyardCasts(g: PracticeGame, book: CardBook): PlanAction[] {
  return (g.mayCast ?? []).flatMap((iid) => {
    const c = g.sides.opp.graveyard.find((x) => x.iid === iid);
    if (!c || !castable(g, "opp", c, book, "graveyard")) return [];
    return [{ kind: "cast" as const, card: cardId(iid), x: null, tap_card: null, sacrifice_card: null, mana: null, life: null, effects: [] }];
  });
}

// ── Your casts, paid for you; your searches ─────────────────────────────

/** You cast a card: the mana it needs is tapped for you first (lands, then
    one-shot sources like a Treasure), then it's played as by hand. A card
    with another way to cast it (Force of Will) isn't tapped for, nor one you
    can't pay for (tap by hand); X is left to you. Undo puts it all back. */
export function playerCast(g0: PracticeGame, iid: number, book: CardBook): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || !playableZone(g0, at)) return g0;
  if (isLand(at.card) || g0.winner) return playerPlay(g0, iid, book);
  const info = infoOf(book, at.card);
  const cost = spellCost(g0, "you", at.card, book, at.zone);
  if (hasAltCost(info) || totalOf(cost) === 0) return playerPlay(g0, iid, book);
  const g = structuredClone(g0);
  payForYou(g, cost, at.card.name, book, at.card.commander);
  return playerPlay(g, iid, book);
}

/** What you'd pay for a cost now: mana, and with K'rrik 2 life for each
    {B} the mana can't cover, but never the life you have left. */
export function youPay(g: PracticeGame, cost: Cost, sources: Source[], book: CardBook) {
  const paid = payCost(cost, sources, { x: 0, lifeFor: lifeFor(g, "you", book) });
  return paid && paid.life + paid.pain < g.sides.you.life ? paid : null;
}

/** Pay a cost of yours from your untapped mana (and, with K'rrik, 2 life
    for each {B} the mana can't cover), or say to tap by hand. */
function payForYou(g: PracticeGame, cost: Cost, what: string, book: CardBook, commander = false) {
  const sources = availableMana(g, "you", book, [], { commander });
  const paid = youPay(g, cost, sources, book);
  if (!paid) {
    say(g, "you", `(Not enough untapped mana for ${what}: tap what you use by hand.)`);
    return;
  }
  // The tapped ones by name; a one-shot source (a Treasure) logs its own sacrifice.
  const names = paid.tap.filter((t) => t > 0 && !sources.find((x) => x.iid === t)?.sacrifice).map((t) => findCard(g, t)?.card.name ?? "");
  if (names.length || paid.life) say(g, "you", `You ${names.length ? `tap ${names.join(", ")}` : ""}${names.length && paid.life ? " and " : ""}${paid.life ? `pay ${paid.life} life` : ""} for ${what}${cost.xCount ? " (tap for X by hand)" : ""}.`);
  spend(g, "you", paid, sources, book);
  loseLife(g, "you", paid.life, book);
}

/** One find of a search: from your library to your hand or the
    battlefield. ("On top" waits for finishSearch, after the shuffle.) */
export function playerFind(g0: PracticeGame, iid: number, to: "hand" | "battlefield", tapped = false, book: CardBook = {}, attachTo?: number): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || at.seat !== "you" || at.zone !== "library") return g0;
  const g = structuredClone(g0);
  moveTo(g, iid, to, { tapped });
  // An Aura found for Light-Paws goes on Light-Paws.
  const host = attachTo !== undefined ? findCard(g, attachTo) : null;
  if (to === "battlefield" && host?.zone === "battlefield") update(g, iid, (c) => ({ ...c, attachedTo: attachTo }));
  say(g, "you", `You find ${at.card.name}${to === "hand" ? " (to your hand)" : host ? ` and put it on ${host.card.name}` : ""}.`);
  if (to === "battlefield") {
    if (isLand(at.card)) landEntered(g, "you", book);
    else entered(g, "you", at.card, book, { cast: false });
  }
  checkState(g, book);
  return g;
}

/** The end of a search: shuffle your library, then put what goes on top there. */
export function finishSearch(g0: PracticeGame, onTop: number[] = []): PracticeGame {
  const g = structuredClone(g0);
  g.sides.you = { ...g.sides.you, library: shuffled(g.sides.you.library) };
  for (const iid of onTop) {
    const at = findCard(g, iid);
    if (!at || at.zone !== "library") continue;
    g.sides.you = { ...g.sides.you, library: [at.card, ...g.sides.you.library.filter((c) => c.iid !== iid)] };
    say(g, "you", `You put ${at.card.name} on top of your library.`);
  }
  say(g, "you", `You shuffle your library.`);
  return g;
}

/** Use a permanent's search ability (crack a fetch land): its tap, life and
    sacrifice are paid here; a mana cost you pay by hand. The search follows. */
export function playerUseSearch(g0: PracticeGame, iid: number, ability: SearchAbility, book: CardBook = {}): PracticeGame {
  const at = findCard(g0, iid);
  if (!at || at.seat !== "you" || at.zone !== "battlefield") return g0;
  const g = structuredClone(g0);
  if (ability.tap) update(g, iid, (c) => ({ ...c, tapped: true }));
  if (ability.sacrifice) moveTo(g, iid, "graveyard");
  say(g, "you", `You ${ability.sacrifice ? "sacrifice" : "use"} ${at.card.name}${ability.life ? ` and pay ${ability.life} life` : ""} to search your library.`);
  loseLife(g, "you", ability.life, book);
  if (ability.givesAway && !ability.sacrifice) giveAway(g, iid);
  return g;
}

/** A paid-for cast takes effect: a permanent enters, a spell resolves. */
function resolveCast(g: PracticeGame, seat: Seat, card0: PlayCard, action: PlanAction, book: CardBook, combos: DeckCombo[] = []) {
  let card = card0;
  // A wheel is the table's to carry out, whatever effects the plan gave it.
  const w = wheelSpellOf(book, card);
  const ts = w ? null : treasureSpellOf(book, card);
  const exiler = libraryExilerOf(infoOf(book, card));
  if (exiler) {
    moveTo(g, card.iid, "graveyard");
    libraryExile(g, seat, card.name, exiler, book, action.effects.find((e) => e.type === "search" && (e.name ?? "").trim())?.name ?? "");
  } else if (w) {
    wheel(g, seat, w, card.name, book, card.iid);
    moveTo(g, card.iid, "graveyard");
  } else if (adNauseamOf(infoOf(book, card))) {
    // Card after card into the hand, each for its mana value in life,
    // while there's life to spare (it can't see the next one).
    moveTo(g, card.iid, "graveyard");
    let cards = 0;
    let paid = 0;
    while (g.sides[seat].library.length && g.sides[seat].life > AD_NAUSEAM_FLOOR && !g.winner) {
      const top = g.sides[seat].library[0]!;
      const mv = isLand(top) ? 0 : (infoOf(book, top)?.manaValue ?? 0);
      g.sides[seat] = { ...g.sides[seat], library: g.sides[seat].library.slice(1), hand: [...g.sides[seat].hand, top], life: g.sides[seat].life - mv };
      cards += 1;
      paid += mv;
    }
    say(g, seat, `${card.name}: ${who(seat)} ${verb(seat, "put")} ${cards} card${cards === 1 ? "" : "s"} into ${seat === "you" ? "your" : "its"} hand and ${verb(seat, "lose")} ${paid} life.`);
  } else if (ts) {
    // Its extra cost: the AI's own pick (the card it would discard, the
    // permanent it would rather lose). Then the draw and the Treasures.
    moveTo(g, card.iid, "graveyard");
    if (ts.cost === "discard") {
      const pick = aiDiscardPick(g, seat, book);
      if (pick) {
        moveTo(g, pick.iid, "graveyard");
        say(g, seat, `${who(seat)} ${verb(seat, "discard")} ${pick.name} (${card.name}).`);
      }
    } else if (ts.cost === "sacrifice") {
      const pick = aiSacrificePick(g, seat, "artifact or creature", book);
      if (pick) {
        moveTo(g, pick.iid, "graveyard");
        say(g, seat, `${who(seat)} ${verb(seat, "sacrifice")} ${pick.name} (${card.name}).`);
        if (isCreature(book, pick)) creatureDied(g, seat, pick, book);
      }
    }
    treasureSpellEffect(g, seat, card.name, { draw: ts.draw, treasures: treasureCount(g, seat, ts.treasures) }, book);
  } else if (resolvesToGraveyard(card.typeLine)) {
    // Storm: a copy for each spell cast before it this turn, by anyone.
    const copies = hasStorm(infoOf(book, card)) ? stormCount(g) : 0;
    if (copies) say(g, seat, `${card.name}: storm, ${copies === 1 ? "a copy" : `${copies} copies`}.`);
    // A ritual's mana is the table's to add, as the card reads now (Cabal
    // Ritual's threshold, Jeska's Will's count): the plan's own figure isn't used.
    const made = ritualMana(infoOf(book, card), {
      graveyard: g.sides[seat].graveyard.length,
      ritesInGraveyards: [...g.sides.you.graveyard, ...g.sides.opp.graveyard].filter((c) => c.name === card.name).length,
      foeHand: g.sides[other(seat)].hand.length,
    });
    // Gamble's discard is the table's too, at random (below): the plan's
    // own "discard a card" made it two cards lost for one.
    // Rain of Filth: every land is tapped for what it makes, then
    // sacrificed for one more. The opponent's lands all go: it's cast on
    // the turn it wins.
    const rain = seat === "opp" ? landsForManaOf(infoOf(book, card)) : null;
    if (rain) {
      const lands = g.sides[seat].battlefield.filter(isLand);
      if (!g.pool) g.pool = { you: [], opp: [] };
      for (const l of lands) {
        const out = l.tapped ? null : manaOutput(infoOf(book, l), l.typeLine, !!l.flipped);
        if (out?.amount) g.pool[seat] = [...g.pool[seat], ...Array.from({ length: out.amount }, () => out.colors.join("") || "C")];
        moveTo(g, l.iid, "graveyard");
        g.pool[seat] = [...g.pool[seat], rain];
      }
      say(g, seat, `${card.name}: ${who(seat)} ${verb(seat, "sacrifice")} ${lands.length === 1 ? "its land" : `its ${lands.length} lands`} for {${rain}} each.`);
    }
    const tutor = tutorOf(infoOf(book, card));
    const randomDiscard = !!tutor?.discardRandom;
    // A pump spell is the table's to carry out: on the creature it was
    // cast for, with the X that was paid.
    const pump = seat === "opp" ? pumpAsked(pumpSpellOf(infoOf(book, card)), action) : null;
    const pumpHost = pump ? aiPumpHost(g, seat, action.effects, book) : undefined;
    if (pump && pumpHost) {
      const x = findCard(g, card.iid)?.card.paidX ?? action.x ?? 0;
      // A new base (Secret Identity's 3/4) counts from the card's own.
      const printed = (n: number | null | undefined) => (typeof n === "number" ? n : 0);
      const own = pumpHost.token ?? { power: printed(infoOf(book, pumpHost)?.power), toughness: printed(infoOf(book, pumpHost)?.toughness) };
      const up = pump.base ? pump.base.power - own.power : pump.power === "x" ? x : pump.power === "switch" ? 0 : pump.power;
      const tough = pump.base ? pump.base.toughness - own.toughness : pump.toughness;
      update(g, pumpHost.iid, (c) => ({
        ...c,
        pump: { power: (c.pump?.power ?? 0) + up, toughness: (c.pump?.toughness ?? 0) + tough },
        // Two switches are none.
        ...(pump.power === "switch" ? { switched: !c.switched } : {}),
        ...(pump.keywords.length ? { eot: [...(c.eot ?? []), ...pump.keywords.map((k) => k[0]!.toUpperCase() + k.slice(1))] } : {}),
      }));
      const after = stats(book, findCard(g, pumpHost.iid)!.card);
      say(g, seat, `${card.name}: ${pumpHost.name} is ${after.power}/${after.toughness} until end of turn.`);
      if (pump.draw && !action.effects.some((e) => e.type === "draw")) drawCards(g, seat, pump.draw, book);
    }
    let effects = action.effects.filter(
      (e) => !(made && e.type === "mana") && !(randomDiscard && e.type === "discard" && e.player !== (seat === "opp" ? "player" : "ai")) && !(pump && e.type === "pump")
    );
    if (tutor) {
      // A tutor's find goes where the card says (the top, for Mystical
      // Tutor), whatever the plan said; and it finds one card.
      const to = tutorSearch(tutor, g.sides[seat].graveyard).to[0]!.zone;
      if (tutor.upkeep) g.pacts = [...(g.pacts ?? []), { seat, cost: tutor.upkeep, name: card.name }];
      let found = false;
      effects = effects.flatMap((e) => {
        if (e.type !== "search") return tutor.dig ? [] : [e];
        if (found) return [];
        found = true;
        // "…with mana value X or less": no bigger than the X that was paid.
        if (tutor.x) {
          const named = (e.name ?? "").trim().toLowerCase();
          const hit = g.sides[seat].library.find((c) => c.name.toLowerCase() === named || c.name.toLowerCase().split(" // ")[0] === named);
          const search = tutorSearch(tutor, g.sides[seat].graveyard);
          if (!hit || !search.test(hit.typeLine, infoOf(book, hit)) || (infoOf(book, hit)?.manaValue ?? 0) > (action.x ?? 0)) {
            say(g, seat, `${card.name} finds nothing it can take (X is ${action.x ?? 0}).`);
            return [];
          }
        }
        if (!tutor.dig) return [{ ...e, to }];
        // Lim-Dûl's Vault: five cards at a time, a life for each five passed.
        const want = (e.name ?? "").trim().toLowerCase();
        const at = g.sides[seat].library.findIndex((c) => c.name.toLowerCase() === want || c.name.toLowerCase().split(" // ")[0] === want);
        if (at < 0) return [{ ...e, to }];
        const price = Math.floor(at / tutor.dig);
        if (g.sides[seat].life - price < 5) {
          say(g, seat, `${card.name}: ${who(seat)} ${verb(seat, "stop")} looking: it would cost too much life.`);
          return [];
        }
        if (price) {
          say(g, seat, `${card.name}: ${who(seat)} ${verb(seat, "pay")} ${price} life to look further.`);
          loseLife(g, seat, price, book);
        }
        return [{ ...e, to }];
      });
    }
    // A draw spell that discards, exiles cards to play or untaps lands is
    // the table's to carry out (below): the plan's own draw and discard
    // would make it two.
    const loot = seat === "opp" ? lootOf(infoOf(book, card)) : null;
    if (loot) effects = effects.filter((e) => e.type !== "draw" && !(e.type === "discard" && e.player !== "player"));
    for (let i = 0; i <= copies && !g.winner; i++) {
      if (made?.length) applyEffects(g, seat, [{ type: "mana", target: null, player: null, amount: null, name: null, power: null, toughness: null, keywords: [], to: null, tapped: null, text: made.map((u) => `{${u}}`).join("") }], book, i ? `${card.name} (copy)` : card.name, card);
      applyEffects(g, seat, effects, book, i ? `${card.name} (copy)` : card.name, card);
      checkState(g, book);
    }
    if (loot && !g.winner) {
      // The spell itself is on its way to the graveyard, not a card to discard.
      moveTo(g, card.iid, "graveyard");
      const discard = (n: number) => {
        const gone: string[] = [];
        for (let i = 0; i < n; i++) {
          const pick = aiDiscardPick(g, seat, book, combos);
          if (!pick) break;
          moveTo(g, pick.iid, "graveyard");
          gone.push(pick.name);
        }
        return gone;
      };
      const before = loot.discardFirst ? discard(loot.discard ?? 0) : [];
      // "If you do": with no card to discard, no cards.
      const paid = !loot.discardFirst || before.length === (loot.discard ?? 0);
      if (before.length) say(g, seat, `${card.name}: ${who(seat)} ${verb(seat, "discard")} ${before.join(", ")}.`);
      if (paid && loot.draw) {
        say(g, seat, `${card.name}: ${who(seat)} ${verb(seat, "draw")} ${loot.draw === 1 ? "a card" : `${loot.draw} cards`}.`);
        drawCards(g, seat, loot.draw, book);
      }
      const after = loot.discardFirst ? [] : discard(loot.discard ?? 0);
      if (after.length) say(g, seat, `${card.name}: ${who(seat)} ${verb(seat, "discard")} ${after.join(", ")}.`);
      if (loot.impulse) {
        // Its to play until the end of its next turn: in its hand till then.
        const until = g.turn + (g.active === seat ? 2 : 1);
        const top = g.sides[seat].library.slice(0, loot.impulse).map((c) => ({ ...c, fleeting: true, ...(loot.impulseNow ? {} : { fleetingUntil: until }) }));
        g.sides[seat] = { ...g.sides[seat], library: g.sides[seat].library.slice(top.length), hand: [...g.sides[seat].hand, ...top] };
        if (top.length) {
          say(g, seat, `${card.name}: the opponent exiles the top ${top.length === 1 ? "card" : `${top.length} cards`} of its library, and may play ${top.length === 1 ? "it" : "them"} ${loot.impulseNow ? "this turn" : "until the end of its next turn"}.`);
        }
      }
      if (loot.untap) {
        const lands = g.sides[seat].battlefield.filter((c) => c.tapped && isLand(c)).slice(0, loot.untap);
        for (const l of lands) update(g, l.iid, (c) => ({ ...c, tapped: false }));
        if (lands.length) say(g, seat, `${card.name}: ${who(seat)} ${verb(seat, "untap")} ${lands.map((l) => l.name).join(", ")}.`);
      }
    }
    // Jeska's Will with a commander out: its other mode too. The top
    // three cards are its to play this turn (in hand until the turn ends).
    const impulse = g.sides[seat].battlefield.some((c) => c.commander) ? impulseOf(infoOf(book, card)) : 0;
    if (impulse && seat === "opp") {
      const top = g.sides[seat].library.slice(0, impulse).map((c) => ({ ...c, fleeting: true }));
      g.sides[seat] = { ...g.sides[seat], library: g.sides[seat].library.slice(top.length), hand: [...g.sides[seat].hand, ...top] };
      say(g, seat, `${card.name}: the opponent exiles the top ${top.length} cards of its library, and may play them this turn.`);
    }
    // Brainstorm: after the draw, the cards it would least like to keep go
    // back on top (the last one picked ends up on top).
    const ds = drawSpellOf(infoOf(book, card));
    const back = ds?.back ?? 0;
    // Its draw, when the plan left it out.
    if (back && !action.effects.some((e) => e.type === "draw")) drawCards(g, seat, ds!.draw, book);
    // The spell itself is on its way to the graveyard, not one of the cards to put back.
    if (back) moveTo(g, card.iid, "graveyard");
    for (let i = 0; i < back && g.sides[seat].hand.length; i++) {
      const pick = aiDiscardPick(g, seat, book);
      if (!pick) break;
      moveTo(g, pick.iid, "library");
    }
    if (back) say(g, seat, `${card.name}: ${who(seat)} ${verb(seat, "put")} ${back === 1 ? "a card" : `${back} cards`} back on top.`);
    // Gamble: after the search, a card at random goes.
    const others = g.sides[seat].hand.filter((c) => c.iid !== card.iid);
    if (tutorOf(infoOf(book, card))?.discardRandom && others.length) {
      const gone = others[Math.floor(Math.random() * others.length)]!;
      moveTo(g, gone.iid, "graveyard");
      say(g, seat, `${card.name}: ${who(seat)} ${verb(seat, "discard")} ${gone.name} at random.`);
    }
    if (extraTurnOf(infoOf(book, card)) && !g.winner) extraTurn(g, seat, card.name, extraTurnLosesOf(infoOf(book, card)));
    moveTo(g, card.iid, "graveyard");
  } else {
    moveTo(g, card.iid, "battlefield");
    // A clone enters as a copy of the best thing there is to copy: from
    // here on it is that card, until it leaves.
    const twin = aiCloneTarget(g, seat, card, book);
    if (twin) {
      const self = { name: card.name, typeLine: card.typeLine, imageUri: card.imageUri };
      update(g, card.iid, (c) => ({ ...c, cloneOf: self, name: twin.name, typeLine: twin.typeLine, imageUri: twin.imageUri, flipped: twin.flipped }));
      say(g, seat, `${self.name} enters as a copy of ${twin.name}.`);
      card = findCard(g, card.iid)!.card;
    }
    // An Aura goes on what it targets, or where it helps most.
    if (isType(book, card, "aura")) aiAttach(g, seat, card, action, book);
    // Kefka's discard is the table's to carry out, not the plan's.
    const auto = discardTriggerOf(book, card)?.enters;
    // What it does as it enters is the table's to carry out when it can do
    // all of it (lib/practice/triggers.ts): the plan's copy would do it twice.
    const tabled = !!triggersOf(book, card).enters || treasuresOnEnterForFoes(book, card);
    const effects = tabled ? [] : auto ? action.effects.filter((e) => e.type !== "discard" && e.type !== "draw") : action.effects;
    applyEffects(g, seat, effects, book, card.name, card);
    if (auto) discardTrigger(g, seat, card, book);
    // Inalla's copy enters too: its enters ability happens again.
    if (entered(g, seat, card, book, { cast: true }) && effects.length) applyEffects(g, seat, effects, book, `${card.name} (the copy)`, card);
  }
  checkState(g, book);
}

/** On your turn, the AI may answer one of your creatures with an instant
    from its hand (Swords to Plowshares, Lightning Bolt, Into the Roil):
    an attacker when you attack, or your biggest threat at the end of your
    turn. Returns the cast, as an action for the table to play out (and for
    you to answer), or null when nothing is worth it or payable. */
export function aiRemovalAction(g: PracticeGame, book: CardBook, targets: number[], when: "attack" | "end" | "main"): PlanAction | null {
  const opp = g.sides.opp;
  // On its own turn ("main") it uses its sorceries: the instants wait for yours.
  const options = opp.hand.flatMap((c) => {
    const r = removalOf(infoOf(book, c), when === "main" ? "sorcery" : "instant");
    return r ? [{ c, r }] : [];
  });
  if (!options.length) return null;
  const sources = availableMana(g, "opp", book);
  const affordable = options
    .filter(({ c }) => aiPay(g, "opp", spellCost(g, "opp", c, book, "hand"), sources, book) !== null)
    .sort((a, b) => (infoOf(book, a.c)?.manaValue ?? 0) - (infoOf(book, b.c)?.manaValue ?? 0));
  if (!affordable.length) return null;
  const attacking = new Set(g.combat?.attackers ?? []);
  const creatures = targets
    .map((iid) => g.sides.you.battlefield.find((c) => c.iid === iid))
    .filter((c): c is PlayCard => !!c && isCreature(book, c));
  const incoming = when === "attack" ? creatures.reduce((n, c) => n + stats(book, c).power, 0) : 0;
  const worth = (c: PlayCard) => stats(book, c).power >= (when === "attack" ? 3 : 4) || c.commander || (when === "attack" && incoming >= opp.life);
  const ranked = creatures.filter(worth).sort((a, b) => stats(book, b).power - stats(book, a).power || (infoOf(book, b)?.manaValue ?? 0) - (infoOf(book, a)?.manaValue ?? 0));
  for (const target of ranked) {
    const s = stats(book, target);
    const fit = affordable.find(({ r }) => {
      // What the card may hit at all: colour ("if it's blue"), type, cost, size.
      if (!removalCanTarget(book, r, target, attacking.has(target.iid))) return false;
      if (r.kind === "destroy" && indestructible(g, "you", target, book)) return false;
      if (r.kind === "damage" && (indestructible(g, "you", target, book) || r.amount < s.toughness - (target.damage ?? 0))) return false;
      return true;
    });
    if (!fit) continue;
    const effect: Effect = { type: fit.r.kind === "damage" ? "damage" : fit.r.kind, target: cardId(target.iid), player: null, amount: fit.r.amount || null, name: null, power: null, toughness: null, keywords: [], to: null, tapped: null, text: null };
    // What its controller gets: a token (Beast Within) or life (Swords to
    // Plowshares) is carried out; anything else is a note for you.
    const token = /creates? an? (\d+)\/(\d+) (?:[a-z]+ )*?([a-z]+) creature token/i.exec(fit.r.rider);
    const life = /gains life equal to its power/i.test(fit.r.rider);
    const blank = { ...effect, target: null, amount: null };
    const rider: Effect[] = !fit.r.rider
      ? []
      : token
        ? [{ ...blank, type: "token", player: "player", amount: 1, name: token[3]![0]!.toUpperCase() + token[3]!.slice(1), power: Number(token[1]), toughness: Number(token[2]) }]
        : life
          ? [{ ...blank, type: "life", player: "player", amount: s.power }]
          : [{ ...blank, type: "note", text: fit.r.rider }];
    return { kind: "cast", card: cardId(fit.c.iid), x: null, tap_card: null, sacrifice_card: null, mana: null, life: null, effects: [effect, ...rider] };
  }
  return null;
}

const seatOf = (caster: Seat, p: "ai" | "player" | null): Seat => (p === "player" ? "you" : p === "ai" ? "opp" : caster);

function applyEffects(g: PracticeGame, caster: Seat, effects: Effect[], book: CardBook, source: string, src: PlayCard | null = null) {
  for (const e of effects.slice(0, 20)) {
    const amount = Math.max(0, Math.min(99, Math.floor(e.amount ?? 0)));
    const targetIid = parseCardId(e.target);
    const target = targetIid === null ? null : findCard(g, targetIid);
    const onField = target && target.zone === "battlefield" ? target : null;
    switch (e.type) {
      case "damage": {
        if (e.target === "player" || e.target === "ai") {
          const s = e.target === "player" ? "you" : "opp";
          const dealt = scaleDamage(g, book, caster, src, s, amount);
          say(g, caster, `${source} deals ${dealt} damage to ${s === "you" ? "you" : "the opponent"}.`);
          loseLife(g, s, dealt, book);
          if (s !== caster) dealtDamage(g, caster, src ?? null, dealt, false, book);
        } else if (onField && isCreature(book, onField.card)) {
          const dealt = scaleDamage(g, book, caster, src, onField.seat, amount, false, true);
          update(g, onField.card.iid, (c) => ({ ...c, damage: (c.damage ?? 0) + dealt }));
          say(g, caster, `${source} deals ${dealt} damage to ${onField.card.name}.`);
        }
        break;
      }
      case "life": {
        const s = seatOf(caster, e.player);
        const delta = Math.max(-99, Math.min(99, Math.floor(e.amount ?? 0)));
        say(g, caster, `${s === "you" ? "You" : "The opponent"} ${delta >= 0 ? "gains" : "loses"} ${Math.abs(delta)} life.`);
        if (delta < 0) loseLife(g, s, -delta, book);
        else g.sides[s] = { ...g.sides[s], life: g.sides[s].life + delta };
        break;
      }
      case "destroy":
      case "exile":
      case "bounce": {
        if (!onField) break;
        if (e.type === "destroy" && indestructible(g, onField.seat, onField.card, book)) {
          say(g, caster, `${onField.card.name} is indestructible.`);
          break;
        }
        moveTo(g, onField.card.iid, e.type === "destroy" ? "graveyard" : e.type === "exile" ? "exile" : "hand");
        const verb = e.type === "destroy" ? "destroys" : e.type === "exile" ? "exiles" : "returns";
        say(g, caster, `${source} ${verb} ${onField.card.name}${e.type === "bounce" ? " to its owner's hand" : ""}.`);
        break;
      }
      case "tap":
      case "untap": {
        if (!onField) break;
        update(g, onField.card.iid, (c) => ({ ...c, tapped: e.type === "tap" }));
        say(g, caster, `${source} ${e.type}s ${onField.card.name}.`);
        break;
      }
      case "draw": {
        const s = seatOf(caster, e.player);
        drawCards(g, s, amount, book);
        say(g, caster, `${s === "you" ? "You draw" : "The opponent draws"} ${amount}.`);
        break;
      }
      case "mill": {
        const s = seatOf(caster, e.player);
        for (const c of g.sides[s].library.slice(0, amount)) moveTo(g, c.iid, "graveyard");
        say(g, caster, `${s === "you" ? "You mill" : "The opponent mills"} ${amount}.`);
        break;
      }
      case "discard": {
        const s = seatOf(caster, e.player);
        if (s === "you") {
          say(g, caster, `Resolve: discard ${amount} card${amount === 1 ? "" : "s"} (${source}).`);
        } else {
          // The AI discards its most expensive cards it can't use yet.
          const hand = [...g.sides.opp.hand].sort((a, b) => (infoOf(book, b)?.manaValue ?? 0) - (infoOf(book, a)?.manaValue ?? 0));
          for (const c of hand.slice(0, amount)) {
            moveTo(g, c.iid, "graveyard");
            say(g, caster, `The opponent discards ${c.name}.`);
          }
        }
        break;
      }
      case "token": {
        const s = seatOf(caster, e.player);
        const count = Math.max(1, Math.min(10, Math.floor(e.amount ?? 1)));
        const name = (e.name ?? "Token").slice(0, 40);
        const artifact = ARTIFACT_TOKENS.test(name) || (e.power === null && e.toughness === null);
        if (/^(treasure|food|clue)$/i.test(name)) {
          // Through Xorn and Academy Manufactor, like every Treasure.
          const made = makeArtifacts(g, s, name[0]!.toUpperCase() + name.slice(1).toLowerCase(), count, book);
          say(g, caster, `${source} makes ${made}.`);
          break;
        }
        addTokens(g, s, { name, power: e.power ?? 1, toughness: e.toughness ?? 1, keywords: e.keywords, kind: artifact ? "artifact" : "creature", tapped: !!e.tapped }, count);
        say(g, caster, `${source} makes ${count} ${name} token${count === 1 ? "" : "s"}${artifact ? "" : ` (${e.power ?? 1}/${e.toughness ?? 1})`}.`);
        break;
      }
      case "counters": {
        if (!onField || !isCreature(book, onField.card)) break;
        const n = Math.max(-20, Math.min(20, Math.floor(e.amount ?? 1)));
        update(g, onField.card.iid, (c) => ({ ...c, counters: (c.counters ?? 0) + n }));
        say(g, caster, `${onField.card.name} gets ${n >= 0 ? "+" : ""}${n} counter${Math.abs(n) === 1 ? "" : "s"}.`);
        break;
      }
      case "pump": {
        if (!onField || !isCreature(book, onField.card)) break;
        const p = Math.max(-20, Math.min(20, e.power ?? 0));
        const t = Math.max(-20, Math.min(20, e.toughness ?? 0));
        update(g, onField.card.iid, (c) => ({ ...c, pump: { power: (c.pump?.power ?? 0) + p, toughness: (c.pump?.toughness ?? 0) + t } }));
        say(g, caster, `${onField.card.name} gets ${p >= 0 ? "+" : ""}${p}/${t >= 0 ? "+" : ""}${t} until end of turn.`);
        break;
      }
      case "search": {
        const s = caster;
        const want = (e.name ?? "").trim().toLowerCase();
        const found = g.sides[s].library.find((c) => c.name.toLowerCase() === want || c.name.toLowerCase().split(" // ")[0] === want);
        if (!found) {
          say(g, caster, `${source} finds nothing called ${e.name ?? "that"}.`);
          break;
        }
        if (e.to === "top") {
          // Shuffled, then on top (Vampiric Tutor): the next card drawn.
          const rest = shuffled(g.sides[s].library.filter((c) => c.iid !== found.iid));
          g.sides[s] = { ...g.sides[s], library: [{ ...found, sought: true }, ...rest] };
          say(g, caster, `${source} finds a card and puts it on top of ${s === "you" ? "your" : "its"} library.`);
          break;
        }
        moveTo(g, found.iid, e.to === "hand" ? "hand" : "battlefield", { tapped: !!e.tapped });
        g.sides[s] = { ...g.sides[s], library: shuffled(g.sides[s].library) };
        say(g, caster, `${source} finds ${found.name}${e.to === "hand" ? " (to hand)" : ""}.`);
        if (e.to !== "hand") {
          if (isLand(found)) landEntered(g, s, book);
          else entered(g, s, found, book, { cast: false });
        }
        break;
      }
      case "mana": {
        // "{R}{R}{R}" (or "RRR"): floating until the end of the phase.
        const units = [...(e.text ?? "").toUpperCase().matchAll(/[WUBRGC]/g)].map((m) => m[0]).slice(0, 20);
        if (!units.length) break;
        if (!g.pool) g.pool = { you: [], opp: [] };
        g.pool[caster] = [...g.pool[caster], ...units];
        say(g, caster, `${source} adds ${units.map((u) => `{${u}}`).join("")}.`);
        break;
      }
      case "note": {
        if (e.text) say(g, caster, `Resolve: ${e.text.slice(0, 200)}`);
        break;
      }
    }
  }
}

// ── Combat ─────────────────────────────────────────────────────────────

/** Can this creature attack now? */
export function canAttack(g: PracticeGame, seat: Seat, card: PlayCard, book: CardBook): boolean {
  return (
    g.sides[seat].battlefield.some((c) => c.iid === card.iid) &&
    isCreature(book, card) &&
    !card.tapped &&
    !isSick(book, card, g.turn) &&
    !has(book, card, "Defender")
  );
}

export function canBlock(book: CardBook, blocker: PlayCard, attacker: PlayCard): boolean {
  if (blocker.tapped || !isCreature(book, blocker)) return false;
  if (has(book, attacker, "unblockable")) return false;
  if (has(book, attacker, "Flying") && !has(book, blocker, "Flying") && !has(book, blocker, "Reach")) return false;
  return true;
}

export function declareAttackers(g0: PracticeGame, seat: Seat, iids: number[], book: CardBook): PracticeGame {
  if (g0.winner || g0.active !== seat) return g0;
  const g = structuredClone(g0);
  // Mana empties between phases.
  if (g.pool) g.pool[seat] = [];
  const attackers: number[] = [];
  for (const iid of [...new Set(iids)]) {
    const card = g.sides[seat].battlefield.find((c) => c.iid === iid);
    if (!card || !canAttack(g, seat, card, book)) continue;
    attackers.push(iid);
    if (!has(book, card, "Vigilance")) {
      update(g, iid, (c) => ({ ...c, tapped: true }));
      becameTapped(g, seat, iid, book);
    }
  }
  if (!attackers.length) return g0;
  const names = attackers.map((i) => findCard(g, i)!.card.name);
  say(g, seat, `${who(seat)} attack${seat === "you" ? "" : "s"} with ${names.join(", ")}.`);
  const combat: Combat = { attacker: seat, attackers, blocks: {}, stage: "attack" };
  g.combat = combat;
  g.attacked = [...(g.attacked ?? []), ...attackers];
  // "Whenever Kefka attacks": its discard, before blocks.
  for (const iid of attackers) {
    const card = findCard(g, iid)!.card;
    if (discardTriggerOf(book, card)?.attacks && !g.choice) discardTrigger(g, seat, card, book);
  }
  // "Whenever this attacks, …": a token, a card, a drain.
  for (const iid of attackers) {
    const card = findCard(g, iid)?.card;
    const out = card ? triggersOf(book, card).attacks : undefined;
    if (card && out && !g.winner) applyOutcome(g, seat, card, out, book);
    // Goldspan Dragon: a Treasure as it attacks.
    if (card && treasureOnAttackOf(book, card)) treasures(g, seat, 1, faceName(card), book);
  }
  // Winota: each non-Human attacker brings a Human in from the top six.
  const winotas = g.sides[seat].battlefield.flatMap((c) => {
    const w = winotaOf(book, c);
    return w ? [{ c, w }] : [];
  });
  for (const iid of attackers) {
    const a = findCard(g, iid)?.card;
    if (!a) continue;
    for (const { c, w } of winotas) if (!isType(book, a, w.notType)) winotaTrigger(g, seat, c, w, book);
  }
  // The Ur-Dragon: one card for each attacking Dragon, then a permanent from the hand.
  for (const c of [...g.sides[seat].battlefield]) {
    const t = tribeAttackOf(book, c);
    if (!t) continue;
    const n = attackers.filter((iid) => {
      const a = findCard(g, iid)?.card;
      return !!a && isType(book, a, t.type);
    }).length;
    if (!n) continue;
    say(g, seat, `${faceName(c)}: ${n} ${t.type}${n === 1 ? "" : "s"} attack; ${seat === "you" ? "you draw" : "the opponent draws"} ${n}.`);
    drawCards(g, seat, n, book);
    putFromHand(g, seat, faceName(c), book);
  }
  checkState(g, book);
  return g;
}

/** Set blocks (attacker → blockers). Illegal ones are dropped: a blocker
    that can't block that attacker, one blocking twice, or a menace attacker
    with a single blocker. */
export function setBlocks(g0: PracticeGame, blocks: Record<number, number[]>, book: CardBook): PracticeGame {
  if (!g0.combat || g0.combat.stage !== "attack") return g0;
  const g = structuredClone(g0);
  const combat = g.combat!;
  const defender = other(combat.attacker);
  const used = new Set<number>();
  const clean: Record<number, number[]> = {};
  for (const a of combat.attackers) {
    const attacker = g.sides[combat.attacker].battlefield.find((c) => c.iid === a);
    if (!attacker) continue;
    const list = (blocks[a] ?? []).filter((b) => {
      const blocker = g.sides[defender].battlefield.find((c) => c.iid === b);
      if (!blocker || used.has(b) || !canBlock(book, blocker, attacker)) return false;
      used.add(b);
      return true;
    });
    if (list.length === 1 && has(book, attacker, "Menace")) {
      used.delete(list[0]!);
      continue;
    }
    if (list.length) clean[a] = list;
  }
  combat.blocks = clean;
  combat.stage = "blocked";
  for (const [a, bs] of Object.entries(clean)) {
    const an = findCard(g, Number(a))!.card.name;
    say(g, defender, `${bs.map((b) => findCard(g, b)!.card.name).join(" and ")} block${bs.length === 1 ? "s" : ""} ${an}.`);
  }
  if (!Object.keys(clean).length) say(g, defender, `No blocks.`);
  return g;
}

/** Combat damage: a first-strike step, then the regular one. */
export function resolveCombat(g0: PracticeGame, book: CardBook): PracticeGame {
  if (!g0.combat || g0.winner) return g0;
  let g = g0.combat.stage === "attack" ? setBlocks(g0, {}, book) : g0;
  g = structuredClone(g);
  const combat = g.combat!;
  const atk = combat.attacker;
  const def = other(atk);
  const alive = (iid: number) => g.sides.you.battlefield.some((c) => c.iid === iid) || g.sides.opp.battlefield.some((c) => c.iid === iid);
  const card = (iid: number) => findCard(g, iid)!.card;
  const strikesIn = (c: PlayCard, first: boolean) => {
    const fs = has(book, c, "First strike");
    const ds = has(book, c, "Double strike");
    return first ? fs || ds : !fs || ds;
  };
  for (const first of [true, false]) {
    const marks = new Map<number, number>();
    const deathtouched = new Set<number>();
    let toPlayer = 0;
    let cmdToPlayer = 0;
    // Attackers that hit the player this step, for "deals combat damage to
    // a player" triggers (Yuriko).
    const hitters: PlayCard[] = [];
    const hitFor = new Map<number, number>();
    const gain: Record<Seat, number> = { you: 0, opp: 0 };
    // Damage as it's dealt, through the multipliers (Fiery Emancipation,
    // Torbran…): marked on a creature, or taken by the defending player.
    // Lifelink gains what was really dealt.
    const mark = (iid: number, n: number, from: PlayCard, fromSeat: Seat, toSeat: Seat) => {
      if (n <= 0) return 0;
      const dealt = scaleDamage(g, book, fromSeat, from, toSeat, n, true, true);
      marks.set(iid, (marks.get(iid) ?? 0) + dealt);
      if (has(book, from, "Deathtouch")) deathtouched.add(iid);
      return dealt;
    };
    const hitPlayer = (attacker: PlayCard, n: number) => {
      const dealt = scaleDamage(g, book, atk, attacker, def, n, true);
      toPlayer += dealt;
      if (attacker.commander) cmdToPlayer += dealt;
      hitters.push(attacker);
      hitFor.set(attacker.iid, dealt);
      return dealt;
    };
    for (const a of combat.attackers) {
      if (!alive(a)) continue;
      const attacker = card(a);
      const blockers = (combat.blocks[a] ?? []).filter(alive);
      const wasBlocked = (combat.blocks[a] ?? []).length > 0;
      if (strikesIn(attacker, first)) {
        let left = stats(book, attacker).power;
        let dealt = 0;
        if (!wasBlocked) {
          if (left > 0) dealt += hitPlayer(attacker, left);
          left = 0;
        } else {
          blockers.forEach((b, i) => {
            const blocker = card(b);
            const need = has(book, attacker, "Deathtouch") ? 1 : Math.max(0, stats(book, blocker).toughness - (blocker.damage ?? 0) - (marks.get(b) ?? 0));
            const last = i === blockers.length - 1;
            const give = last && !has(book, attacker, "Trample") ? left : Math.min(left, need);
            dealt += mark(b, give, attacker, atk, def);
            left -= give;
          });
          if (left > 0 && has(book, attacker, "Trample")) dealt += hitPlayer(attacker, left);
        }
        if (has(book, attacker, "Lifelink") && dealt > 0) gain[atk] += dealt;
      }
      for (const b of blockers) {
        const blocker = card(b);
        if (!strikesIn(blocker, first)) continue;
        const dealt = mark(a, stats(book, blocker).power, blocker, def, atk);
        if (has(book, blocker, "Lifelink") && dealt > 0) gain[def] += dealt;
      }
    }
    for (const [iid, n] of marks) update(g, iid, (c) => ({ ...c, damage: (c.damage ?? 0) + n }));
    if (toPlayer) {
      say(g, atk, `${def === "you" ? "You take" : "The opponent takes"} ${toPlayer} combat damage.`);
      loseLife(g, def, toPlayer, book);
    }
    if (cmdToPlayer && g.commanderGame) g.cmdDamage[def] += cmdToPlayer;
    for (const s of ["you", "opp"] as Seat[]) {
      if (gain[s]) {
        g.sides[s] = { ...g.sides[s], life: g.sides[s].life + gain[s] };
        say(g, s, `${s === "you" ? "You gain" : "The opponent gains"} ${gain[s]} life (lifelink).`);
      }
    }
    for (const h of hitters) hitTriggers(g, atk, h, book, hitFor.get(h.iid) ?? 0);
    // "Whenever one or more creatures you control deal combat damage to a
    // player" (Professional Face-Breaker, Grim Hireling): once a step.
    if (hitters.length && !g.winner) {
      for (const c of [...g.sides[atk].battlefield]) {
        const t = treasureOnHitOf(book, c);
        if (t?.who === "group" && typeof t.n === "number") treasures(g, atk, t.n, faceName(c), book);
      }
    }
    for (const iid of deathtouched) {
      const c = findCard(g, iid);
      if (c && c.zone === "battlefield" && !indestructible(g, c.seat, c.card, book)) {
        moveTo(g, iid, "graveyard");
        say(g, c.seat, `${c.card.name} dies (deathtouch).`);
      }
    }
    checkState(g, book);
    if (g.winner) break;
  }
  g.combat = null;
  return g;
}

/** An attacker hit the player: its controller's "whenever a Ninja you
    control deals combat damage to a player" triggers (Yuriko's reveal and
    life loss, a card), and its own "whenever ~ deals combat damage to a
    player, draw a card". */
function hitTriggers(g: PracticeGame, seat: Seat, hitter: PlayCard, book: CardBook, damage = 0) {
  const foe = other(seat);
  dealtDamage(g, seat, hitter, damage, true, book);
  // Treasures for the hit: the creature's own (Ragavan, Ancient Copper
  // Dragon's d20), and Old Gnawbone's "that many" for any of yours.
  const own = treasureOnHitOf(book, hitter);
  if (own?.who === "self") {
    const n = own.n === "d20" ? coin.d20() : own.n === "damage" ? damage : own.n;
    treasures(g, seat, n, faceName(hitter), book, own.n === "d20" ? ` (rolled ${n})` : "");
    const top = own.exileTop ? g.sides[foe].library[0] : undefined;
    if (top) {
      moveTo(g, top.iid, "exile");
      say(g, seat, `${faceName(hitter)} exiles ${top.name} from the top of ${foe === "you" ? "your" : "the opponent's"} library. (Casting it this turn is left to you.)`);
    }
  }
  for (const c of g.sides[seat].battlefield) {
    const t = treasureOnHitOf(book, c);
    if (t?.who === "each" && damage > 0) treasures(g, seat, damage, faceName(c), book, ` (${hitter.name} dealt ${damage})`);
  }
  // Silas Renn: an artifact card from the graveyard may be cast this turn
  // (the priciest; yours shows "Cast it" in its menu).
  const kind = castFromGraveyardOnHitOf(book, hitter);
  if (kind) {
    const pick = g.sides[seat].graveyard
      .filter((c) => cardTypes(frontLine(book, c)).includes(kind) && !(g.mayCast ?? []).includes(c.iid))
      .sort((a, b) => (infoOf(book, b)?.manaValue ?? 0) - (infoOf(book, a)?.manaValue ?? 0))[0];
    if (pick) {
      g.mayCast = [...(g.mayCast ?? []), pick.iid];
      say(g, seat, `${faceName(hitter)}: ${seat === "you" ? "you" : "the opponent"} may cast ${pick.name} from ${seat === "you" ? "your" : "its"} graveyard this turn.`);
    }
  }
  // Dragon Mage: "deals combat damage to a player, each player discards
  // their hand, then draws seven cards".
  const hitWheel = wheelOnHitOf(book, hitter);
  if (hitWheel && !g.winner) wheel(g, seat, hitWheel, faceName(hitter), book);
  for (const c of [...g.sides[seat].battlefield]) {
    for (const t of hitTriggersOf(book, c)) {
      if (t.ninjas ? !isNinja(book, hitter) : c.iid !== hitter.iid) continue;
      const name = faceName(c);
      if (t.reveal) {
        const top = g.sides[seat].library[0];
        if (!top) continue;
        const mv = infoOf(book, top)?.manaValue ?? 0;
        drawCards(g, seat, 1, book);
        say(g, seat, `${name}: ${seat === "you" ? "you reveal" : "the opponent reveals"} ${top.name} and ${verb(seat, "put")} it into ${seat === "you" ? "your" : "its"} hand${mv ? `; ${foe === "you" ? "you lose" : "the opponent loses"} ${mv} life` : ""}.`);
        loseLife(g, foe, mv, book);
      }
      if (t.draw) {
        say(g, seat, `${who(seat)} ${verb(seat, "draw")} ${t.draw} (${name}).`);
        drawCards(g, seat, t.draw, book);
      }
    }
  }
}

// ── Ninjutsu (Yuriko) and sneak ────────────────────────────────────────

export interface NinjutsuOption {
  ninja: PlayCard;
  zone: "hand" | "command";
  /** What it costs now (a sneak from the command zone has the tax in it). */
  cost: string;
  /** The unblocked attackers it can replace. */
  unblocked: PlayCard[];
  /** Sneak: the card is cast for this cost. */
  sneak?: boolean;
  /** Sneak on an instant or sorcery: the spell is cast, nothing attacks in
      the returned creature's place. */
  spell?: boolean;
}

/** A cost with commander tax added to its generic part. */
const withTax = (cost: string, tax: number) => {
  if (!tax) return cost;
  const m = /^\{(\d+)\}/.exec(cost);
  return m ? `{${Number(m[1]) + tax}}${cost.slice(m[0].length)}` : `{${tax}}${cost}`;
};

/** After blocks: the ninjas a seat can bring in now, from its hand (or
    its command zone, for commander ninjutsu), that it can pay for. The
    same moment is sneak's: a card cast for its sneak cost, from the hand
    or (a commander, with its tax) the command zone. */
export function ninjutsuOptions(g: PracticeGame, seat: Seat, book: CardBook): NinjutsuOption[] {
  const combat = g.combat;
  if (!combat || combat.attacker !== seat || combat.stage !== "blocked" || g.winner) return [];
  const side = g.sides[seat];
  const unblocked = combat.attackers
    .filter((a) => !combat.blocks[a]?.length)
    .map((a) => side.battlefield.find((c) => c.iid === a))
    .filter((c): c is PlayCard => !!c);
  if (!unblocked.length) return [];
  const out: NinjutsuOption[] = [];
  for (const [zone, cards] of [
    ["hand", side.hand],
    ["command", side.command],
  ] as const) {
    for (const card of cards) {
      const n = ninjutsuOf(book, card);
      if (!n || (zone === "command" && !n.commander && !n.sneak)) continue;
      const text = withTax(n.cost, n.sneak && zone === "command" ? 2 * g.tax[seat] : 0);
      const cost = parseCost(text);
      const sources = availableMana(g, seat, book, [], { commander: !!n.sneak && card.commander });
      const paid = seat === "you" ? youPay(g, cost, sources, book) : aiPay(g, seat, cost, sources, book);
      if (paid) out.push({ ninja: card, zone, cost: text, unblocked, ...(n.sneak ? { sneak: true, spell: resolvesToGraveyard(faceUpType(card)) } : {}) });
    }
  }
  return out;
}

/** Ninjutsu: pay, return an unblocked attacker to its owner's hand, and
    put the ninja onto the battlefield tapped and attacking in its place.
    It isn't cast: no commander tax, and nothing counters it. Sneak is the
    same swap, but the card is cast: what watches your spells sees it, a
    creature's "when this enters" happens, and an instant or sorcery goes to
    the graveyard (you resolve it, as any spell of yours). */
export function ninjutsu(g0: PracticeGame, seat: Seat, ninjaIid: number, attackerIid: number, book: CardBook): PracticeGame {
  const opt = ninjutsuOptions(g0, seat, book).find((o) => o.ninja.iid === ninjaIid);
  const attacker = opt?.unblocked.find((a) => a.iid === attackerIid);
  if (!opt || !attacker) return g0;
  const g = structuredClone(g0);
  const name = faceName(opt.ninja);
  const commander = !!opt.sneak && opt.ninja.commander;
  if (seat === "you") payForYou(g, parseCost(opt.cost), opt.sneak ? `${name}'s sneak cost` : `${name}'s ninjutsu`, book, commander);
  else {
    const sources = availableMana(g, seat, book, [], { commander });
    const paid = aiPay(g, seat, parseCost(opt.cost), sources, book);
    if (!paid) return g0;
    spend(g, seat, paid, sources, book);
    loseLife(g, seat, paid.life, book);
  }
  const hand = seat === "you" ? "your" : "its";
  moveTo(g, attackerIid, "hand");
  if (!opt.sneak) {
    moveTo(g, ninjaIid, "battlefield", { tapped: true });
    g.combat = { ...g.combat!, attackers: g.combat!.attackers.map((a) => (a === attackerIid ? ninjaIid : a)) };
    say(g, seat, `${who(seat)} ${seat === "you" ? "use" : "uses"} ninjutsu: ${name} attacks in place of ${attacker.name}, which goes back to ${hand} hand.`, opt.ninja);
    return g;
  }
  if (opt.zone === "command") g.tax[seat] += 1;
  if (opt.spell) {
    g.combat = { ...g.combat!, attackers: g.combat!.attackers.filter((a) => a !== attackerIid) };
    say(g, seat, `${who(seat)} ${verb(seat, "cast")} ${name} for its sneak cost (${opt.cost}): ${attacker.name} goes back to ${hand} hand.`, opt.ninja);
    castTriggers(g, seat, opt.ninja, book);
    moveTo(g, ninjaIid, "graveyard");
  } else {
    moveTo(g, ninjaIid, "battlefield", { tapped: true });
    g.combat = { ...g.combat!, attackers: g.combat!.attackers.map((a) => (a === attackerIid ? ninjaIid : a)) };
    say(g, seat, `${who(seat)} ${verb(seat, "cast")} ${name} for its sneak cost (${opt.cost}): it enters tapped and attacking in place of ${attacker.name}, which goes back to ${hand} hand.`, opt.ninja);
    castTriggers(g, seat, opt.ninja, book);
    const now = findCard(g, ninjaIid);
    if (now?.zone === "battlefield") entered(g, seat, now.card, book, { cast: true });
  }
  checkState(g, book);
  return g;
}

/** The AI's ninjutsu after your blocks: a ninja with a hit trigger
    (Yuriko) first, then the biggest, each for its least valuable unblocked
    attacker (not its commander, not another ninja), when the swap is worth
    it. */
export function aiNinjutsu(g0: PracticeGame, book: CardBook): PracticeGame {
  let g = g0;
  const worth = (c: PlayCard) => (c.token ? 0.5 : (infoOf(book, c)?.manaValue ?? 0));
  const triggers = (c: PlayCard) => hitTriggersOf(book, c).some((t) => t.ninjas) || g.sides.opp.battlefield.some((x) => hitTriggersOf(book, x).some((t) => t.ninjas));
  for (let i = 0; i < 3; i++) {
    // The AI sneaks creatures in; a sneaked instant or sorcery is left to its turn's plan.
    const options = ninjutsuOptions(g, "opp", book).filter((o) => !o.spell);
    if (!options.length) break;
    const score = (o: NinjutsuOption) => (hitTriggersOf(book, o.ninja).length ? 100 : 0) + stats(book, o.ninja).power + (o.zone === "command" ? 1 : 0);
    const best = options.reduce((a, b) => (score(b) > score(a) ? b : a));
    const back = best.unblocked
      .filter((a) => !a.commander && !isNinja(book, a))
      .sort((x, y) => worth(x) - worth(y) || stats(book, x).power - stats(book, y).power)[0];
    if (!back) break;
    if (!triggers(best.ninja) && stats(book, best.ninja).power <= stats(book, back).power) break;
    const next = ninjutsu(g, "opp", best.ninja.iid, back.iid, book);
    if (next === g) break;
    g = next;
  }
  return g;
}

// ── Scry (your side) ───────────────────────────────────────────────────

/** You scry: the cards you looked at go back, some on top in the order you
    set, the rest on the bottom. The log says how many, not which. */
export function playerScry(g0: PracticeGame, top: number[], bottom: number[]): PracticeGame {
  const n = top.length + bottom.length;
  if (!n) return g0;
  const next = scry(g0.sides.you, top, bottom);
  if (next === g0.sides.you) return g0;
  const g = structuredClone(g0);
  g.sides.you = next;
  say(g, "you", `You scry ${n}: ${top.length} on top, ${bottom.length} on the bottom.`);
  return g;
}
