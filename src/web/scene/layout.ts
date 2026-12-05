import { formatTotal, type Card } from "../../engine/cards.js";
import type { Table } from "../playback.js";

/**
 * Where everything lies on the 3D table, worked out from the table alone so it can be tested
 * without a renderer. Units are metres-ish: the felt is a half disc of radius FELT_RADIUS whose
 * straight edge, the dealer's, runs along z = FELT_BACK; Jev sits at the middle of the curve.
 * x runs to Jev's right, z towards Jev, y up.
 */
export const FELT_RADIUS = 4.6;
export const FELT_BACK = -2;
export const CARD = { width: 0.62, height: 0.87, thickness: 0.018 };
export const CHIP = { radius: 0.24, height: 0.05 };
/** Where dealt cards come from: the mouth of the shoe. */
export const SHOE = { x: 2.72, y: 0.32, z: FELT_BACK + 1.25 };

export interface CardSpot {
  /** Stable while the card stays the same card in the same place, so it animates in once. */
  key: string;
  card: Card | null;
  x: number;
  y: number;
  z: number;
  /** Turn about the vertical axis, in radians. */
  turn: number;
  scale: number;
  faceDown: boolean;
}

export type ChipColor = "yellow" | "black" | "green" | "blue";

export interface ChipStack {
  key: string;
  color: ChipColor;
  count: number;
  x: number;
  z: number;
}

export interface Bar {
  option: string;
  probability: number;
  chosen: boolean;
  x: number;
  z: number;
  height: number;
}

/** A point labels are pinned to: the page draws its words there, over the canvas. */
export interface Anchor {
  x: number;
  y: number;
  z: number;
}

export interface HandSpot {
  cards: CardSpot[];
  bet: ChipStack[];
  /** Under the hand, towards Jev: its total, bet and result. */
  label: Anchor;
  active: boolean;
}

export interface SceneLayout {
  dealer: CardSpot[];
  dealerLabel: Anchor;
  hands: HandSpot[];
  bankroll: ChipStack[];
  bars: Bar[];
}

/** A small turn that differs per card, so the cards don't lie machine-straight. */
function jitter(index: number): number {
  return Math.sin(index * 12.9898 + 4.1) * 0.06;
}

const DEALER_Z = -0.9;
const BAR = { width: 0.26, floor: 0.15, perUnit: 1.6 };

/**
 * The felt narrows towards Jev, so the more hands there are, the further up the table they lie.
 * Each row is for a number of hands: where the hands, the bars and the bankroll go.
 */
const ARRANGEMENTS = [
  { handZ: 1.4, spread: 0, shift: 0, scale: 1, fan: 1.1, barX: 1.5, barZ: 0.95, barGap: 0.38, bankroll: { x: -2.6, z: 0.3 } },
  { handZ: 1.0, spread: 1.9, shift: 0, scale: 1, fan: 1.1, barX: 2.05, barZ: 0.5, barGap: 0.34, bankroll: { x: -2.9, z: 0.1 } },
  { handZ: 0.4, spread: 1.25, shift: -0.75, scale: 0.8, fan: 0.6, barX: 2.1, barZ: 0.2, barGap: 0.34, bankroll: { x: -2.25, z: -0.85 } },
  { handZ: 0.4, spread: 1.25, shift: -0.75, scale: 0.8, fan: 0.6, barX: 2.1, barZ: 0.2, barGap: 0.34, bankroll: { x: -2.25, z: -0.85 } },
] as const;

function dealerSpots(table: Table): CardSpot[] {
  const cards: (Card | null)[] = table.holeHidden && table.dealer.length === 1 ? [table.dealer[0]!, null] : table.dealer;
  const step = Math.min(0.74, 2 / Math.max(1, cards.length));
  const start = -((cards.length - 1) * step) / 2;
  return cards.map((card, i) => ({
    // The hole card keeps its key when it's turned over, so the scene flips it where it lies.
    key: `dealer-${i}`,
    card,
    x: start + i * step,
    y: i * 0.004,
    z: DEALER_Z + jitter(i + 7) * 0.4,
    turn: jitter(i + 3),
    scale: 1,
    faceDown: card === null,
  }));
}

/** Chips for an amount of money, largest first; an amount that isn't a multiple of 5 is rounded down. */
export function chipsFor(amount: number): { color: ChipColor; count: number }[] {
  const denominations: [ChipColor, number][] = [
    ["yellow", 500],
    ["black", 100],
    ["green", 25],
    ["blue", 5],
  ];
  let left = Math.max(0, Math.floor(amount / 5) * 5);
  const stacks: { color: ChipColor; count: number }[] = [];
  for (const [color, value] of denominations) {
    const count = Math.floor(left / value);
    left -= count * value;
    if (count > 0) stacks.push({ color, count });
  }
  return stacks;
}

/**
 * Jev's bankroll as it would sit in front of a player: the same money as `chipsFor`, but with
 * some of it kept in small chips, so there are stacks of every colour and not one tall pile.
 */
export function bankrollChips(amount: number): { color: ChipColor; count: number }[] {
  let left = Math.max(0, Math.floor(amount / 5) * 5);
  const take = (value: number, next: number, change: number) => {
    // The odd chips, plus one larger chip's worth of change when there's enough left to break.
    let count = (left % next) / value;
    if (left - count * value >= 2 * next) count += change;
    left -= count * value;
    return count;
  };
  const blue = take(5, 25, 5);
  const green = take(25, 100, 4);
  const hundreds = left / 100;
  const yellow = hundreds > 12 ? Math.floor((hundreds - 5) / 5) : 0;
  const black = hundreds - yellow * 5;
  const stacks: { color: ChipColor; count: number }[] = [
    { color: "yellow", count: yellow },
    { color: "black", count: black },
    { color: "green", count: green },
    { color: "blue", count: blue },
  ];
  return stacks.filter((stack) => stack.count > 0);
}

export function layoutScene(table: Table, bankroll: number | null): SceneLayout {
  const count = table.hands.length;
  const arrangement = ARRANGEMENTS[Math.min(Math.max(count, 1), ARRANGEMENTS.length) - 1]!;
  const { handZ, scale } = arrangement;
  const hands = table.hands.map((hand, h): HandSpot => {
    const centre = (h - (count - 1) / 2) * arrangement.spread + arrangement.shift;
    const fan = Math.min(0.38 * scale, arrangement.fan / Math.max(1, hand.cards.length - 1));
    const start = centre - ((hand.cards.length - 1) * fan) / 2;
    const cards = hand.cards.map((card, i) => ({
      key: `hand-${h}-${i}`,
      card,
      x: start + i * fan,
      y: i * 0.02,
      z: handZ - 0.05 + Math.min(i, 3) * 0.1 * scale,
      turn: jitter(h * 5 + i),
      scale,
      faceDown: false,
    }));
    const betZ = handZ + 0.8 * scale;
    const bet = chipsFor(hand.bet).map((stack, i, all) => ({
      key: `bet-${h}-${stack.color}`,
      ...stack,
      x: centre + (i - (all.length - 1) / 2) * CHIP.radius * 2.2,
      z: betZ,
    }));
    return { cards, bet, label: { x: centre, y: 0.02, z: betZ + 0.4 }, active: table.active === h };
  });

  // Jev's bankroll in a tight cluster on the felt to the left of the hands, clear of the rail.
  const piles = bankroll === null ? [] : bankrollChips(bankroll).flatMap((stack) => {
    // A tall pile is split into stacks of at most 12 so it doesn't tower over the table.
    const parts = Math.ceil(stack.count / 12);
    return Array.from({ length: parts }, (_, p) => ({ color: stack.color, count: Math.ceil((stack.count - p) / parts) }));
  });
  const placedBankroll = piles.slice(0, 4).map((stack, i) => ({
    key: `bankroll-${i}`,
    ...stack,
    x: arrangement.bankroll.x + (i % 2) * 0.6 + Math.floor(i / 2) * 0.3,
    z: arrangement.bankroll.z + Math.floor(i / 2) * 0.6,
  }));

  const call = table.net === null ? table.decision : null;
  const options = call ? Object.entries(call.decision.probabilities as Record<string, number>).sort(([, a], [, b]) => b - a) : [];
  const bars = options.map(([option, probability], i) => ({
    option,
    probability,
    chosen: option === call!.decision.choice,
    x: arrangement.barX + i * arrangement.barGap,
    z: arrangement.barZ,
    height: BAR.floor + probability * BAR.perUnit,
  }));

  return {
    dealer: dealerSpots(table),
    dealerLabel: { x: 0, y: 0.02, z: DEALER_Z + 0.72 },
    hands,
    bankroll: placedBankroll,
    bars,
  };
}

/** The table in words, for the canvas's label: what a screen reader hears in place of the picture. */
export function describeTable(table: Table): string {
  const cards = (list: readonly Card[]) => list.map((c) => `${c.rank}${c.suit}`).join(" ");
  if (table.dealer.length === 0 && table.hands.length === 0) return "The blackjack table, waiting for the deal.";
  const dealer = `Dealer: ${cards(table.dealer)}${table.holeHidden ? " and a face-down card" : `, ${formatTotal(table.dealer)}`}.`;
  const hands = table.hands.map((hand, i) => {
    const name = table.hands.length > 1 ? `Jev's hand ${i + 1}` : "Jev";
    const result = hand.outcome ? `, ${hand.outcome}` : "";
    return `${name}: ${cards(hand.cards)}, ${formatTotal(hand.cards)}${result}.`;
  });
  const call = table.net === null && table.decision ? ` Jev's call: ${table.decision.decision.choice}.` : "";
  return `${dealer} ${hands.join(" ")}${call}`;
}
