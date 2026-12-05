import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { Card } from "../../engine/cards.js";
import {
  CARD,
  CHIP,
  FELT_BACK,
  FELT_RADIUS,
  SHOE,
  type Anchor,
  type Bar,
  type CardSpot,
  type ChipColor,
  type ChipStack,
  type SceneLayout,
} from "./layout.js";

/** The scene's colours, read from Perron's tokens and the page's own table colours. */
export interface Palette {
  background: string;
  felt: string;
  feltPrint: string;
  rail: string;
  fixture: string;
  tray: string;
  brand: string;
  cardFace: string;
  cardInk: string;
  cardRed: string;
  cardBack: string;
  barChosen: string;
  barOther: string;
  chips: Record<ChipColor, string>;
  fonts: { display: string; body: string; data: string };
}

const RED_SUITS = new Set(["♥", "♦"]);
const TARGET = new THREE.Vector3(0, 0, 0.75);
const HOME = new THREE.Vector3(0, 6.2, 8.3);
/** The narrowest shape the home view fits; a narrower canvas moves the camera back. */
const FIT_ASPECT = 1.42;
const ORBIT = { azimuth: 0.7, up: 0.3, down: 0.25 };

function canvasTexture(width: number, height: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext("2d")!, width, height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

interface CardObject {
  group: THREE.Group;
  face: THREE.MeshStandardMaterial;
  spot: CardSpot;
  /** 0 face up, 1 face down; eased towards the spot's. */
  down: number;
  faceKey: string;
}

interface BarObject {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  height: number;
  bar: Bar;
}

/**
 * The blackjack table in three.js: built once, then moved towards each new layout. It draws only
 * while something is moving, so a still table costs nothing.
 */
export class TableScene {
  /** Called after every frame, for the page to pin its labels to the picture. */
  onFrame: (() => void) | null = null;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(36, 1, 0.1, 100);
  private readonly fixtures = new THREE.Group();
  private readonly chips = new THREE.Group();
  private readonly cards = new Map<string, CardObject>();
  private readonly bars = new Map<string, BarObject>();
  private readonly textures = new Map<string, THREE.Texture>();
  private readonly cardGeometry = new RoundedBoxGeometry(CARD.width, CARD.thickness, CARD.height, 2, 0.05);
  private readonly faceGeometry = new THREE.PlaneGeometry(CARD.width, CARD.height);
  private readonly chipGeometry = new THREE.CylinderGeometry(CHIP.radius, CHIP.radius, CHIP.height * 0.92, 40);
  private readonly ring: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private palette: Palette;
  private layout: SceneLayout | null = null;
  private chipsKey = "";
  private width = 1;
  private height = 1;
  private azimuth = 0;
  private lift = 0;
  private frame = 0;
  private last = 0;
  private disposed = false;
  /** Snap instead of easing, for visitors who ask for less motion. */
  still: boolean;

  constructor(canvas: HTMLCanvasElement, palette: Palette, still: boolean) {
    this.palette = palette;
    this.still = still;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.shadowMap.enabled = true;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a9498, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(-3, 9, 5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7 });
    sun.shadow.bias = -0.0005;
    this.scene.add(sun);

    // The ring round the hand Jev is playing.
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.012, 8, 96), new THREE.MeshBasicMaterial({ transparent: true }));
    this.ring.rotation.x = Math.PI / 2;
    this.ring.visible = false;
    this.scene.add(this.fixtures, this.chips, this.ring);

    this.buildFixtures();
  }

  setPalette(palette: Palette) {
    this.palette = palette;
    for (const texture of this.textures.values()) texture.dispose();
    this.textures.clear();
    this.buildFixtures();
    for (const object of this.cards.values()) {
      object.faceKey = "";
      (object.group.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material.color.set(palette.cardFace);
    }
    this.chipsKey = "";
    if (this.layout) this.setLayout(this.layout);
    this.invalidate();
  }

  setSize(width: number, height: number, pixelRatio: number) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setPixelRatio(Math.min(2, pixelRatio));
    this.renderer.setSize(this.width, this.height, false);
    this.placeCamera();
    this.invalidate();
  }

  /** Turns the view by a drag, within a small arc so the table never leaves the picture. */
  orbit(dAzimuth: number, dLift: number) {
    this.azimuth = THREE.MathUtils.clamp(this.azimuth + dAzimuth, -ORBIT.azimuth, ORBIT.azimuth);
    this.lift = THREE.MathUtils.clamp(this.lift + dLift, -ORBIT.down, ORBIT.up);
    this.placeCamera();
    this.invalidate();
  }

  resetView() {
    this.azimuth = 0;
    this.lift = 0;
    this.placeCamera();
    this.invalidate();
  }

  /** Where a point on the table falls in the canvas, in CSS pixels from its top left. */
  project(anchor: Anchor): { x: number; y: number } {
    const point = new THREE.Vector3(anchor.x, anchor.y, anchor.z).project(this.camera);
    return { x: ((point.x + 1) / 2) * this.width, y: ((1 - point.y) / 2) * this.height };
  }

  setLayout(layout: SceneLayout) {
    this.layout = layout;
    const spots = [...layout.dealer, ...layout.hands.flatMap((hand) => hand.cards)];
    const keep = new Set(spots.map((spot) => spot.key));
    for (const [key, object] of this.cards) {
      if (keep.has(key)) continue;
      this.scene.remove(object.group);
      object.face.dispose();
      this.cards.delete(key);
    }
    for (const spot of spots) {
      const object = this.cards.get(spot.key) ?? this.addCard(spot);
      object.spot = spot;
      // A card turned face up shows its face from the start of the turn.
      if (spot.card) this.showFace(object, spot.card);
    }

    this.setChips([...layout.bankroll, ...layout.hands.flatMap((hand) => hand.bet)]);
    this.setBars(layout.bars);

    const active = layout.hands.find((hand) => hand.active);
    this.ring.visible = Boolean(active);
    if (active) {
      const xs = active.cards.map((card) => card.x);
      const centre = (Math.min(...xs) + Math.max(...xs)) / 2;
      const reach = (Math.max(...xs) - Math.min(...xs)) / 2 + CARD.width * 0.95;
      this.ring.position.set(centre, 0.012, active.cards[0]?.z ?? 0);
      this.ring.scale.set(reach, CARD.height * 0.78, 1);
      this.ring.material.color.set(this.palette.brand);
    }
    this.invalidate();
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      for (const material of [object.material].flat()) material.dispose();
    });
    for (const texture of this.textures.values()) texture.dispose();
    this.renderer.dispose();
  }

  private invalidate() {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame((time) => this.tick(time));
  }

  private tick(time: number) {
    this.frame = 0;
    const dt = Math.min(0.05, this.last ? (time - this.last) / 1000 : 0.016);
    this.last = time;
    // Ease towards the layout; 1 snaps.
    const ease = this.still ? 1 : 1 - Math.exp(-dt * 9);
    let moving = false;

    for (const object of this.cards.values()) {
      const { group, spot } = object;
      const to = new THREE.Vector3(spot.x, spot.y + CARD.thickness / 2 + 0.003, spot.z);
      const far = group.position.distanceTo(to);
      group.position.lerp(to, ease);
      // A card rides a low arc from the shoe and settles flat.
      if (far > 0.02 && !this.still) group.position.y = Math.max(group.position.y, to.y + Math.min(0.35, far * 0.18));
      group.rotation.y += (spot.turn - group.rotation.y) * ease;
      const scale = group.scale.x + (spot.scale - group.scale.x) * ease;
      group.scale.setScalar(scale);
      const down = spot.faceDown ? 1 : 0;
      object.down += (down - object.down) * ease;
      group.rotation.z = object.down * Math.PI;
      // Mid-turn the card lifts off the felt so its corner doesn't cut through it.
      group.position.y += Math.sin(object.down * Math.PI) * CARD.width * 0.5 * scale;
      if (far > 0.002 || Math.abs(down - object.down) > 0.002) moving = true;
      else {
        group.position.copy(to);
        object.down = down;
        group.rotation.z = down * Math.PI;
      }
    }

    for (const object of this.bars.values()) {
      const gap = object.bar.height - object.height;
      object.height = Math.abs(gap) < 0.002 ? object.bar.height : object.height + gap * ease;
      if (object.height !== object.bar.height) moving = true;
      object.mesh.scale.y = object.height;
      object.mesh.position.y = object.height / 2;
    }

    this.renderer.render(this.scene, this.camera);
    this.onFrame?.();
    if (moving) this.invalidate();
    else this.last = 0;
  }

  private placeCamera() {
    const aspect = this.width / this.height;
    this.camera.aspect = aspect;
    const offset = HOME.clone().sub(TARGET).multiplyScalar(Math.max(1, FIT_ASPECT / aspect));
    const spherical = new THREE.Spherical().setFromVector3(offset);
    spherical.theta += this.azimuth;
    spherical.phi = THREE.MathUtils.clamp(spherical.phi - this.lift, 0.2, 1.35);
    this.camera.position.copy(TARGET).add(new THREE.Vector3().setFromSpherical(spherical));
    this.camera.lookAt(TARGET);
    this.camera.updateProjectionMatrix();
  }

  private texture(key: string, make: () => THREE.Texture): THREE.Texture {
    let texture = this.textures.get(key);
    if (!texture) {
      texture = make();
      this.textures.set(key, texture);
    }
    return texture;
  }

  private faceTexture(card: Card): THREE.Texture {
    const { palette } = this;
    return this.texture(`face-${card.rank}${card.suit}`, () =>
      canvasTexture(500, 700, (g, w, h) => {
        g.beginPath();
        g.roundRect(4, 4, w - 8, h - 8, 44);
        g.fillStyle = palette.cardFace;
        g.fill();
        g.strokeStyle = "rgba(18,24,27,.18)";
        g.lineWidth = 4;
        g.stroke();
        g.fillStyle = RED_SUITS.has(card.suit) ? palette.cardRed : palette.cardInk;
        g.font = `600 120px ${palette.fonts.data}`;
        g.textAlign = "left";
        g.textBaseline = "top";
        g.fillText(card.rank, 40, 36);
        g.font = `110px ${palette.fonts.body}`;
        g.fillText(card.suit, 44, 170);
        g.font = `330px ${palette.fonts.body}`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(card.suit, w / 2 + 30, h / 2 + 60);
      }),
    );
  }

  private backTexture(): THREE.Texture {
    const { palette } = this;
    return this.texture("back", () =>
      canvasTexture(500, 700, (g, w, h) => {
        g.beginPath();
        g.roundRect(4, 4, w - 8, h - 8, 44);
        g.fillStyle = palette.cardBack;
        g.fill();
        g.save();
        g.clip();
        g.strokeStyle = "rgba(255,255,255,.28)";
        g.lineWidth = 14;
        for (let i = -h; i < w + h; i += 40) {
          g.beginPath();
          g.moveTo(i, 0);
          g.lineTo(i + h, h);
          g.stroke();
        }
        g.restore();
        g.beginPath();
        g.roundRect(34, 34, w - 68, h - 68, 26);
        g.strokeStyle = "rgba(255,255,255,.7)";
        g.lineWidth = 8;
        g.stroke();
      }),
    );
  }

  private addCard(spot: CardSpot): CardObject {
    const group = new THREE.Group();
    const body = new THREE.Mesh(this.cardGeometry, new THREE.MeshStandardMaterial({ color: this.palette.cardFace, roughness: 0.6 }));
    body.castShadow = true;
    body.receiveShadow = true;
    const face = new THREE.MeshStandardMaterial({ transparent: true, roughness: 0.55 });
    const top = new THREE.Mesh(this.faceGeometry, face);
    top.rotation.x = -Math.PI / 2;
    top.position.y = CARD.thickness / 2 + 0.0006;
    const back = new THREE.Mesh(this.faceGeometry, new THREE.MeshStandardMaterial({ map: this.backTexture(), transparent: true, roughness: 0.55 }));
    back.rotation.x = Math.PI / 2;
    back.position.y = -CARD.thickness / 2 - 0.0006;
    group.add(body, top, back);
    // Every card starts at the shoe, back up, and turns over as it lands.
    group.position.set(SHOE.x, SHOE.y, SHOE.z);
    group.rotation.y = -0.35;
    group.scale.setScalar(spot.scale);
    const start = this.still ? (spot.faceDown ? 1 : 0) : 1;
    const object: CardObject = { group, face, spot, down: start, faceKey: "" };
    if (this.still) group.position.set(spot.x, spot.y, spot.z);
    this.scene.add(group);
    this.cards.set(spot.key, object);
    return object;
  }

  private showFace(object: CardObject, card: Card) {
    const key = `${card.rank}${card.suit}`;
    if (object.faceKey === key) return;
    object.faceKey = key;
    object.face.map = this.faceTexture(card);
    object.face.needsUpdate = true;
  }

  private chipMaterials(color: ChipColor): THREE.Material[] {
    const fill = this.palette.chips[color];
    const edge = this.texture(`chip-${color}`, () =>
      canvasTexture(256, 16, (g, w, h) => {
        g.fillStyle = fill;
        g.fillRect(0, 0, w, h);
        g.fillStyle = "rgba(255,255,255,.85)";
        for (let i = 0; i < 8; i++) g.fillRect(i * 32, 3, 12, h - 6);
      }),
    );
    const side = new THREE.MeshStandardMaterial({ map: edge, roughness: 0.45 });
    const cap = new THREE.MeshStandardMaterial({ color: fill, roughness: 0.45 });
    return [side, cap, cap];
  }

  private setChips(stacks: ChipStack[]) {
    const key = stacks.map((s) => `${s.key}:${s.color}:${s.count}:${s.x.toFixed(2)}:${s.z.toFixed(2)}`).join("|");
    if (key === this.chipsKey) return;
    this.chipsKey = key;
    for (const child of [...this.chips.children]) {
      this.chips.remove(child);
      for (const material of [(child as THREE.Mesh).material].flat()) material.dispose();
    }
    for (const stack of stacks) {
      const materials = this.chipMaterials(stack.color);
      for (let i = 0; i < stack.count; i++) {
        const chip = new THREE.Mesh(this.chipGeometry, materials);
        // Each chip sits a hair off the one below and turned, as a hand-made stack does.
        chip.position.set(stack.x + Math.sin(i * 1.7) * 0.012, CHIP.height / 2 + i * CHIP.height, stack.z + Math.cos(i * 2.3) * 0.012);
        chip.rotation.y = i * 0.9;
        chip.castShadow = true;
        chip.receiveShadow = true;
        this.chips.add(chip);
      }
    }
  }

  private setBars(bars: Bar[]) {
    const keep = new Set(bars.map((bar) => bar.option));
    for (const [option, object] of this.bars) {
      if (keep.has(option)) continue;
      this.scene.remove(object.mesh);
      object.mesh.geometry.dispose();
      object.mesh.material.dispose();
      this.bars.delete(option);
    }
    for (const bar of bars) {
      let object = this.bars.get(bar.option);
      if (!object) {
        // One unit tall, stretched to its height, so growing it is a scale and not a new shape.
        const mesh = new THREE.Mesh(new RoundedBoxGeometry(0.26, 1, 0.26, 3, 0.05), new THREE.MeshStandardMaterial({ roughness: 0.4 }));
        mesh.castShadow = true;
        object = { mesh, height: this.still ? bar.height : 0.02, bar };
        this.scene.add(mesh);
        this.bars.set(bar.option, object);
      }
      object.bar = bar;
      object.mesh.position.set(bar.x, object.height / 2, bar.z);
      object.mesh.material.color.set(bar.chosen ? this.palette.barChosen : this.palette.barOther);
    }
  }

  /** The table itself: felt, rail, chip tray, shoe and discard tray. Rebuilt when the colours change. */
  private buildFixtures() {
    const { palette, fixtures } = this;
    for (const child of [...fixtures.children]) {
      fixtures.remove(child);
      if (!(child instanceof THREE.Mesh)) continue;
      child.geometry.dispose();
      for (const material of [child.material].flat()) material.dispose();
    }
    this.scene.background = new THREE.Color(palette.background);
    const R = FELT_RADIUS;
    const add = (mesh: THREE.Mesh, cast = true) => {
      mesh.castShadow = cast;
      mesh.receiveShadow = true;
      fixtures.add(mesh);
      return mesh;
    };

    // The felt: a half disc, with the house rules printed along an arc as on a real table.
    const half = new THREE.Shape();
    half.moveTo(-R, -FELT_BACK);
    half.absarc(0, -FELT_BACK, R, Math.PI, 2 * Math.PI, false);
    half.lineTo(-R, -FELT_BACK);
    const feltGeometry = new THREE.ShapeGeometry(half, 96);
    feltGeometry.rotateX(-Math.PI / 2);
    const position = feltGeometry.attributes.position!;
    const uv = feltGeometry.attributes.uv!;
    for (let i = 0; i < position.count; i++) uv.setXY(i, (position.getX(i) + R) / (2 * R), 1 - (position.getZ(i) - FELT_BACK) / R);
    const print = canvasTexture(2048, 1024, (g, w) => {
      const scale = w / (2 * R);
      const cx = w / 2;
      g.fillStyle = palette.felt;
      g.fillRect(0, 0, w, 1024);
      g.fillStyle = palette.feltPrint;
      g.strokeStyle = palette.feltPrint;
      const arc = (radius: number, text: string, font: string) => {
        g.font = font;
        g.textAlign = "center";
        g.textBaseline = "middle";
        let angle = Math.PI / 2 + g.measureText(text).width / (radius * scale) / 2;
        for (const letter of text) {
          const turn = g.measureText(letter).width / (radius * scale);
          angle -= turn / 2;
          g.save();
          g.translate(cx + Math.cos(angle) * radius * scale, Math.sin(angle) * radius * scale);
          g.rotate(angle - Math.PI / 2);
          g.fillText(letter, 0, 0);
          g.restore();
          angle -= turn / 2;
        }
      };
      arc(2.6, "BLACKJACK PAYS 3 TO 2", `600 52px ${palette.fonts.display}`);
      arc(2.27, "DEALER STANDS ON SOFT 17 · INSURANCE PAYS 2 TO 1", `600 30px ${palette.fonts.body}`);
      g.lineWidth = 5;
      g.beginPath();
      g.arc(cx, 0, 2.9 * scale, 0.12 * Math.PI, 0.88 * Math.PI);
      g.stroke();
    });
    this.textures.get("felt")?.dispose();
    this.textures.set("felt", print);
    add(new THREE.Mesh(feltGeometry, new THREE.MeshStandardMaterial({ map: print, roughness: 0.95 })), false);

    // The padded rail round the curve, and the straight edge the dealer stands behind.
    const railShape = new THREE.Shape();
    railShape.moveTo(R + 0.55, FELT_BACK);
    railShape.absarc(0, FELT_BACK, R + 0.55, 0, Math.PI, false);
    railShape.lineTo(-R, FELT_BACK);
    railShape.absarc(0, FELT_BACK, R, Math.PI, 0, true);
    railShape.lineTo(R + 0.55, FELT_BACK);
    const railGeometry = new THREE.ExtrudeGeometry(railShape, { depth: 0.16, bevelEnabled: true, bevelSize: 0.1, bevelThickness: 0.08, bevelSegments: 6, curveSegments: 96 });
    railGeometry.rotateX(Math.PI / 2);
    railGeometry.translate(0, 0.16, 0);
    const railMaterial = new THREE.MeshStandardMaterial({ color: palette.rail, roughness: 0.35 });
    add(new THREE.Mesh(railGeometry, railMaterial));
    const backEdge = add(new THREE.Mesh(new RoundedBoxGeometry(2 * R + 1.3, 0.3, 0.5, 3, 0.08), railMaterial.clone()));
    backEdge.position.set(0, 0.05, FELT_BACK - 0.25);

    // The dealer's chip tray.
    const tray = add(new THREE.Mesh(new RoundedBoxGeometry(2.6, 0.12, 0.5, 3, 0.04), new THREE.MeshStandardMaterial({ color: palette.tray, roughness: 0.5 })));
    tray.position.set(0, 0.06, FELT_BACK + 0.35);
    const trayChip = new THREE.CylinderGeometry(0.13, 0.13, 0.035, 28);
    const trayColors: ChipColor[] = ["yellow", "blue", "black", "green", "blue", "yellow", "black", "green"];
    trayColors.forEach((color, column) => {
      const material = new THREE.MeshStandardMaterial({ color: palette.chips[color], roughness: 0.5 });
      for (let k = 0; k < 7; k++) {
        const chip = new THREE.Mesh(trayChip, material);
        chip.rotation.x = Math.PI / 2;
        chip.position.set(-1.05 + column * 0.3, 0.17, FELT_BACK + 0.17 + k * 0.045);
        fixtures.add(chip);
      }
    });

    // The shoe at the dealer's left hand, with the next card showing, and the discard tray opposite.
    const boxMaterial = new THREE.MeshStandardMaterial({ color: palette.fixture, roughness: 0.35 });
    const shoe = add(new THREE.Mesh(new RoundedBoxGeometry(0.85, 0.55, 1.1, 4, 0.08), boxMaterial));
    shoe.position.set(2.9, 0.3, FELT_BACK + 0.75);
    shoe.rotation.y = -0.35;
    const next = add(new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.42, 0.06), new THREE.MeshStandardMaterial({ color: palette.cardBack })), false);
    next.position.set(SHOE.x, SHOE.y, SHOE.z);
    next.rotation.y = -0.35;
    const discard = add(new THREE.Mesh(new RoundedBoxGeometry(0.75, 0.35, 0.95, 3, 0.06), boxMaterial.clone()));
    discard.position.set(-2.95, 0.18, FELT_BACK + 0.7);
    discard.rotation.y = 0.35;
  }
}
