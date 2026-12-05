import assert from "node:assert/strict";
import { test } from "vitest";
import type { Card } from "../src/engine/cards.js";
import type { Table } from "../src/web/playback.js";
import { bankrollChips, chipsFor, describeTable, FELT_BACK, FELT_RADIUS, layoutScene } from "../src/web/scene/layout.js";

const card = (rank: Card["rank"], suit: Card["suit"] = "♠"): Card => ({ rank, suit });

const table = (over: Partial<Table> = {}): Table => ({
  round: 1,
  bet: 10,
  dealer: [card("10", "♦")],
  holeHidden: true,
  hands: [{ cards: [card("9"), card("7", "♥")], bet: 10 }],
  active: 0,
  decision: null,
  net: null,
  log: [],
  ...over,
});

/** Inside the felt's half disc, with room for the rail. */
const onFelt = (x: number, z: number, margin = 0.3) =>
  z > FELT_BACK + margin && Math.hypot(x, z - FELT_BACK) < FELT_RADIUS - margin;

test("chips break an amount into the fewest chips, largest first", () => {
  assert.deepEqual(chipsFor(940), [
    { color: "yellow", count: 1 },
    { color: "black", count: 4 },
    { color: "green", count: 1 },
    { color: "blue", count: 3 },
  ]);
  assert.deepEqual(chipsFor(10), [{ color: "blue", count: 2 }]);
  assert.deepEqual(chipsFor(0), []);
});

test("the bankroll is the same money in chips of every colour", () => {
  const value = { yellow: 500, black: 100, green: 25, blue: 5 };
  for (const amount of [0, 5, 20, 145, 940, 1000, 1215, 2500, 12345]) {
    const stacks = bankrollChips(amount);
    assert.equal(stacks.reduce((sum, s) => sum + s.count * value[s.color], 0), Math.floor(amount / 5) * 5, `${amount}`);
  }
  assert.deepEqual(bankrollChips(1000).map((s) => s.color), ["black", "green", "blue"]);
});

test("the hole card lies face down beside the upcard until the reveal, and keeps its key", () => {
  const hidden = layoutScene(table(), 1000);
  assert.equal(hidden.dealer.length, 2);
  assert.equal(hidden.dealer[1]!.faceDown, true);
  const shown = layoutScene(table({ dealer: [card("10", "♦"), card("6")], holeHidden: false }), 1000);
  assert.equal(shown.dealer[1]!.faceDown, false);
  assert.equal(shown.dealer[1]!.key, hidden.dealer[1]!.key);
});

test("every chip and card lies on the felt, however the round goes", () => {
  const four = Array.from({ length: 4 }, () => ({ cards: [card("8"), card("3"), card("2"), card("A"), card("4")], bet: 20 }));
  for (const [hands, bankroll] of [
    [table().hands, 1000],
    [four, 12345],
    [four.slice(0, 2), 5],
  ] as const) {
    const layout = layoutScene(table({ hands: [...hands], dealer: [card("10"), card("2"), card("3"), card("A"), card("4")], holeHidden: false }), bankroll);
    const spots = [...layout.dealer, ...layout.hands.flatMap((h) => h.cards), ...layout.bankroll, ...layout.hands.flatMap((h) => h.bet)];
    for (const spot of spots) assert.ok(onFelt(spot.x, spot.z), `${spot.key} at ${spot.x}, ${spot.z} is off the felt`);
  }
});

test("split hands don't overlap each other or the bars for Jev's call", () => {
  const hands = Array.from({ length: 4 }, () => ({ cards: [card("8"), card("3")], bet: 10 }));
  const decision = { kind: "action" as const, hand: 3, decision: { choice: "hit", probabilities: { hit: 0.6, stand: 0.3, double: 0.1 }, confidence: 0.6, source: "local" as const } };
  const layout = layoutScene(table({ hands, active: 3, decision }), 1000);
  const edges = layout.hands.map((h) => [Math.min(...h.cards.map((c) => c.x)) - 0.25, Math.max(...h.cards.map((c) => c.x)) + 0.25]);
  for (let i = 1; i < edges.length; i++) assert.ok(edges[i]![0]! > edges[i - 1]![1]!, `hands ${i} and ${i + 1} overlap`);
  assert.ok(layout.bars[0]!.x - 0.13 > edges.at(-1)![1]!);
  assert.ok(onFelt(layout.bars.at(-1)!.x, layout.bars.at(-1)!.z));
});

test("the bars show Jev's call, tallest first, and go once the round is settled", () => {
  const decision = { kind: "action" as const, hand: 0, decision: { choice: "hit", probabilities: { stand: 0.15, hit: 0.54, surrender: 0.31 }, confidence: 0.54, source: "local" as const } };
  const bars = layoutScene(table({ decision }), 1000).bars;
  assert.deepEqual(bars.map((b) => b.option), ["hit", "surrender", "stand"]);
  assert.deepEqual(bars.map((b) => b.chosen), [true, false, false]);
  assert.ok(bars[0]!.height > bars[1]!.height && bars[1]!.height > bars[2]!.height);
  assert.deepEqual(layoutScene(table({ decision, net: -10 }), 1000).bars, []);
});

test("the table reads in words for a screen reader", () => {
  assert.equal(describeTable(table({ dealer: [], hands: [] })), "The blackjack table, waiting for the deal.");
  assert.equal(describeTable(table()), "Dealer: 10♦ and a face-down card. Jev: 9♠ 7♥, 16.");
});
