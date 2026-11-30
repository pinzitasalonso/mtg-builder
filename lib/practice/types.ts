// Types for a practice game against the AI (docs/practice-vs-ai.md).

import type { PlaytestState } from "../playtest";

/** "you" is the player at the screen; "opp" is the AI. */
export type Seat = "you" | "opp";
export const other = (s: Seat): Seat => (s === "you" ? "opp" : "you");

/** What a card is, from Scryfall: the same for every copy. */
export interface CardInfo {
  name: string;
  imageUri: string;
  typeLine: string | null;
  manaCost: string | null;
  manaValue: number;
  oracleText: string | null;
  power: number | null;
  toughness: number | null;
  /** Scryfall's keyword list: "Flying", "Trample", "Haste"… */
  keywords: string[];
  /** Colours of mana it can add (W U B R G C), from Scryfall. */
  producedMana: string[];
  /** A transforming card's back face: its stats, when it has them. */
  back?: { power: number | null; toughness: number | null };
  /** A planeswalker's starting loyalty. */
  loyalty?: number;
}

/** Card info by lowercased name. */
export type CardBook = Record<string, CardInfo>;

export interface LogLine {
  seat: Seat | null;
  text: string;
  /** The card a cast (or counter) line is about: the table shows the last
      few as "Last played", like the stack. */
  card?: { iid: number; name: string; imageUri: string };
  /** A move of the opponent's that the table refused ("can't pay for Gamble
      yet"). It's kept for the match's trace and the opponent's next brief,
      and never shown to the player: it names cards in the opponent's hand. */
  hidden?: boolean;
}

export interface Combat {
  attacker: Seat;
  /** Attacking creatures, by iid. */
  attackers: number[];
  /** Attacker iid → its blockers, in damage order. */
  blocks: Record<number, number[]>;
  /** "attack" while blocks are being chosen; "blocked" once they're set. */
  stage: "attack" | "blocked";
}

export interface PracticeGame {
  sides: Record<Seat, PlaytestState>;
  /** Counts every player's turn: 1 is the first player's first turn. */
  turn: number;
  active: Seat;
  first: Seat;
  landPlayed: boolean;
  combat: Combat | null;
  log: LogLine[];
  winner: Seat | null;
  /** Commander combat damage each seat has taken. */
  cmdDamage: Record<Seat, number>;
  /** Times each seat has cast its commander from the command zone. */
  tax: Record<Seat, number>;
  commanderGame: boolean;
  /** The next free iid, for tokens. */
  nextIid: number;
  /** Mana added by a spell or ability (a ritual), spent before any source
      is tapped and emptied at the end of each phase: one colour letter a
      unit (W U B R G C). Missing in games started before it existed. */
  pool?: Record<Seat, string[]>;
  /** A choice the player has to make before the game goes on (Kefka's
      discard, a sacrifice). */
  choice?: Choice | null;
  /** This turn: the creatures that attacked (Kratos), the once-a-turn
      abilities used (Vivi's mana, Beledros), and the cards that may be cast
      from a graveyard (Silas Renn). */
  attacked?: number[];
  once?: number[];
  mayCast?: number[];
  /** A Pact cast: paid for at its caster's next upkeep, or the game is lost
      (Summoner's Pact). */
  pacts?: { seat: Seat; cost: string; name: string }[];
  /** A player with protection from everything until their next turn (The
      One Ring, as it's cast): damage to them is prevented. */
  shield?: Partial<Record<Seat, boolean>>;
  /** What the player may pay to stop the opponent's card (Rhystic Study,
      Smothering Tithe), waiting for their answer: pay, or don't. */
  taxes?: PendingTax[];
  /** Cards each seat has drawn this turn (Narset's "one card each turn"). */
  drawn?: Record<Seat, number>;
  /** Extra turns each seat has coming (Time Warp): taken before the other
      player's next turn. */
  extraTurns?: Record<Seat, number>;
  /** Of those, the ones that cost the game: "At the beginning of that
      turn's end step, you lose the game" (Final Fortune). `doomed` is the
      seat taking such a turn now. */
  doomTurns?: Record<Seat, number>;
  doomed?: Seat | null;
  /** Spells each seat has cast this turn (Lotho's "second spell"). */
  spells?: Record<Seat, number>;
}

/** "…unless that player pays {1}": the player's to decide. Unanswered at
    the end of the turn, it wasn't paid. */
export interface PendingTax {
  /** The opponent's card asking. */
  source: string;
  /** Generic mana, each time. */
  cost: number;
  /** How many times it's owed (a card drawn each, for Smothering Tithe). */
  count: number;
  /** What the opponent gets each time it isn't paid. */
  gives: "draw" | "treasure";
}

/** What the player picks: a card from their hand to discard, or one of
    their permanents to sacrifice. */
export interface Choice {
  /** discard: a card from your hand. sacrifice: one of your permanents.
      put: a permanent card from your hand onto the battlefield (The
      Ur-Dragon). attach: the creature your Aura (or Equipment) goes on. imprint: a
      nonartifact, nonland card from your hand, exiled with Chrome Mox.
      begin: before the first turn, a card of your opening hand that may
      begin the game on the battlefield (`card`): you pick the card itself
      (a Leyline), or the card you exile for it (Gemstone Caverns: `exile`). */
  kind: "discard" | "sacrifice" | "put" | "attach" | "imprint" | "begin";
  /** The card asking, for the prompt. */
  source: string;
  /** Who controls it. */
  by: Seat;
  /** A discard: the cards already discarded the same way (the AI's), whose
      card types count with yours for the draw after. */
  discarded?: string[];
  /** A sacrifice: what kind of permanent ("permanent", "creature"). */
  what?: string;
  /** A sacrifice: it must share one of these card types (Braids). */
  types?: string[];
  /** A discard that draws nothing after (a loot). */
  loot?: boolean;
  /** The button for not doing it, when it's optional ("Lose 2 life"). */
  decline?: string;
  /** Braids, Arisen Nightmare: your own end step ("yours": you may
      sacrifice), or the opponent's ("theirs": sacrifice, or lose 2 life and
      it draws). */
  braids?: "yours" | "theirs";
  /** Braids: the life not sacrificing costs. */
  life?: number;
  /** A discard: only this kind of card ("land": Mox Diamond). */
  only?: "land";
  /** The permanent asking (Mox Diamond, Chrome Mox): not discarding sends
      Mox Diamond to the graveyard. */
  card?: number;
  /** A discard at the end of your turn, down to seven cards. */
  cleanup?: boolean;
  /** begin: it costs a card exiled from your hand, and the cards of your
      opening hand you've already answered for. */
  exile?: boolean;
  asked?: number[];
  /** A Treasure spell's extra cost (Big Score's discard, Deadly Dispute's
      sacrifice): what it does once the cost is paid. */
  then?: { draw: number; treasures: number };
  /** attach: the Aura (or Equipment), and whether Light-Paws searches for another after. */
  aura?: number;
  tutor?: number;
  /** attach: an Equipment's equip, and what it costs (paid when you pick). */
  equip?: string;
}

// ── The AI's plan, as the model writes it (and the fallback planner). ──
// Cards are named by their id in the brief ("c10023"); players are "ai" (the
// opponent) and "player" (you). Every field is present; unused ones are null.

export type EffectType =
  | "damage"
  | "life"
  | "destroy"
  | "exile"
  | "bounce"
  | "tap"
  | "untap"
  | "draw"
  | "discard"
  | "mill"
  | "token"
  | "counters"
  | "pump"
  | "search"
  | "mana"
  | "note";

export interface Effect {
  type: EffectType;
  /** A card id ("c123"), or "ai" / "player" for damage. */
  target: string | null;
  player: "ai" | "player" | null;
  amount: number | null;
  /** Token or searched card name. */
  name: string | null;
  power: number | null;
  toughness: number | null;
  keywords: string[];
  to: "battlefield" | "hand" | "top" | null;
  tapped: boolean | null;
  text: string | null;
}

export interface PlanAction {
  /** combo: go for one of the deck's combos (lib/practice/combos.ts); `card` is the combo's id. */
  kind: "land" | "cast" | "activate" | "combo";
  card: string;
  /** X, for a spell with X in its cost. */
  x: number | null;
  /** Activate: the ability's costs. */
  tap_card: boolean | null;
  sacrifice_card: boolean | null;
  mana: string | null;
  life: number | null;
  effects: Effect[];
}

export interface TurnPlan {
  main: PlanAction[];
  attack: string[];
  after_combat: PlanAction[];
  say: string;
}
