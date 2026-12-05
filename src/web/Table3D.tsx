import { Tag, Text } from "@mylder/perron";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatTotal, handTotal } from "../engine/cards.js";
import { money } from "../engine/narrate.js";
import type { Table } from "./playback.js";
import { describeTable, layoutScene, type Anchor } from "./scene/layout.js";
import type { Palette, TableScene } from "./scene/TableScene.js";

/** Reads the scene's colours off the page, so the table follows Perron's tokens in both themes. */
function readPalette(host: HTMLElement): Palette {
  const probe = document.createElement("span");
  probe.style.display = "none";
  host.append(probe);
  // A custom property comes back unresolved, so each colour is read through a real property.
  const color = (name: string) => {
    probe.style.color = `var(${name})`;
    return getComputedStyle(probe).color;
  };
  const font = (name: string) => getComputedStyle(host).getPropertyValue(name).trim();
  const palette: Palette = {
    background: color("--perron-color-surface-default"),
    felt: color("--table-felt"),
    feltPrint: color("--table-felt-print"),
    rail: color("--table-rail"),
    fixture: color("--table-fixture"),
    tray: color("--perron-color-surface-inset"),
    brand: color("--perron-color-surface-brand"),
    cardFace: color("--table-card"),
    cardInk: color("--perron-palette-neutral-900"),
    cardRed: color("--perron-palette-red-500"),
    cardBack: color("--perron-palette-yellow-500"),
    barChosen: color("--table-bar-chosen"),
    barOther: color("--table-bar-other"),
    chips: {
      yellow: color("--perron-color-surface-brand"),
      black: color("--perron-palette-neutral-900"),
      green: color("--table-chip-green"),
      blue: color("--table-bar-chosen"),
    },
    fonts: {
      display: font("--perron-font-family-display"),
      body: font("--perron-font-family-body"),
      data: font("--perron-font-family-data"),
    },
  };
  probe.remove();
  return palette;
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Label {
  key: string;
  anchor: Anchor;
  content: ReactNode;
}

const OUTCOMES = {
  blackjack: { label: "Blackjack", color: "success" },
  win: { label: "Win", color: "success" },
  push: { label: "Push", color: "neutral" },
  lose: { label: "Lose", color: "danger" },
  bust: { label: "Bust", color: "danger" },
  surrender: { label: "Surrender", color: "warning" },
} as const;

const signed = (amount: number) => `${amount > 0 ? "+" : ""}${money(amount)}`;

/**
 * The table in 3D. The picture is three.js on a canvas; the words on it (totals, bets, results,
 * the share behind each bar) are page text pinned over it, so they stay sharp and readable.
 * Until the scene has loaded, or where WebGL isn't available, `fallback` shows instead.
 */
export function Table3D({ table, bankroll, theme, fallback }: { table: Table; bankroll: number | null; theme: string; fallback: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const scene = useRef<TableScene | null>(null);
  const anchors = useRef<Anchor[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  const layout = useMemo(() => layoutScene(table, bankroll), [table, bankroll]);

  const labels: Label[] = [];
  if (table.dealer.length > 0) {
    labels.push({
      key: "dealer",
      anchor: layout.dealerLabel,
      content: <span className="pin-text">Dealer · {formatTotal(table.holeHidden ? table.dealer.slice(0, 1) : table.dealer)}</span>,
    });
  }
  table.hands.forEach((hand, i) => {
    const outcome = hand.outcome ? OUTCOMES[hand.outcome] : null;
    const bust = handTotal(hand.cards).total > 21;
    labels.push({
      key: `hand-${i}`,
      anchor: layout.hands[i]!.label,
      content: (
        <>
          <span className="pin-text" data-danger={bust || undefined}>
            {table.hands.length > 1 ? `Jev ${i + 1}` : "Jev"} · {formatTotal(hand.cards)} · {money(hand.bet)}
          </span>
          {outcome && (
            <span className="pop">
              <Tag color={outcome.color}>
                {outcome.label} {signed(hand.net ?? 0)}
              </Tag>
            </span>
          )}
        </>
      ),
    });
  });
  for (const bar of layout.bars) {
    labels.push({
      key: `bar-${bar.option}`,
      anchor: { x: bar.x, y: bar.height + 0.1, z: bar.z },
      content: (
        <span className="pin-bar" data-chosen={bar.chosen || undefined}>
          {Math.round(bar.probability * 100)}%{bar.chosen && <small>{bar.option}</small>}
        </span>
      ),
    });
  }
  anchors.current = labels.map((label) => label.anchor);

  // Build the scene once. three.js loads on its own, after the page has painted.
  useEffect(() => {
    const host = stage.current!;
    let cancelled = false;
    let made: TableScene | null = null;
    const pin = () => {
      const items = overlay.current?.children;
      if (!items || !made) return;
      for (let i = 0; i < items.length; i++) {
        const anchor = anchors.current[i];
        if (!anchor) continue;
        const at = made.project(anchor);
        (items[i] as HTMLElement).style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, 0)`;
      }
    };
    const resize = () => made?.setSize(host.clientWidth, host.clientHeight, window.devicePixelRatio);
    const observer = new ResizeObserver(resize);

    import("./scene/TableScene.js")
      .then(({ TableScene }) => {
        if (cancelled) return;
        made = new TableScene(canvas.current!, readPalette(host), reducedMotion());
        made.onFrame = pin;
        scene.current = made;
        resize();
        observer.observe(host);
        setState("ready");
        // The cards and the felt are drawn with Perron's fonts: draw them again once those are in.
        void document.fonts.ready.then(() => !cancelled && made?.setPalette(readPalette(host)));
      })
      .catch(() => !cancelled && setState("failed"));

    return () => {
      cancelled = true;
      observer.disconnect();
      made?.dispose();
      scene.current = null;
    };
  }, []);

  // Recolour when the theme changes, by the toggle or by the system.
  useEffect(() => {
    const recolour = () => stage.current && scene.current?.setPalette(readPalette(stage.current));
    recolour();
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    dark.addEventListener("change", recolour);
    return () => dark.removeEventListener("change", recolour);
  }, [theme, state]);

  useEffect(() => {
    scene.current?.setLayout(layout);
  }, [layout, state]);

  // Drag turns the table a little; a double click puts it back.
  useEffect(() => {
    const target = canvas.current!;
    let last: { x: number; y: number } | null = null;
    const down = (event: PointerEvent) => {
      last = { x: event.clientX, y: event.clientY };
      target.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (!last) return;
      // A finger turns the table sideways only, so dragging up and down still scrolls the page.
      const lift = event.pointerType === "touch" ? 0 : (event.clientY - last.y) * 0.004;
      scene.current?.orbit((last.x - event.clientX) * 0.005, lift);
      last = { x: event.clientX, y: event.clientY };
    };
    const up = () => (last = null);
    const reset = () => scene.current?.resetView();
    target.addEventListener("pointerdown", down);
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
    target.addEventListener("dblclick", reset);
    return () => {
      target.removeEventListener("pointerdown", down);
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      target.removeEventListener("dblclick", reset);
    };
  }, []);

  return (
    <div ref={stage} className="stage" data-state={state}>
      <canvas ref={canvas} className="stage-canvas" role="img" aria-label={describeTable(table)} />
      {state === "ready" ? (
        <>
          <div ref={overlay} className="pins" aria-hidden="true">
            {labels.map((label) => (
              <div key={label.key} className="pin">
                {label.content}
              </div>
            ))}
          </div>
          <Text variant="caption" emphasis="tertiary" className="stage-hint">
            Drag to turn the table · double-click to reset
          </Text>
        </>
      ) : (
        <div className="stage-fallback">{fallback}</div>
      )}
    </div>
  );
}
