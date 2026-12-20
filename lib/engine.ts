import { Rng, hashSeed } from "./rng";

// ---------------------------------------------------------------------------
// World constants (logical pixels; the canvas is scaled to fit the screen)
// ---------------------------------------------------------------------------
export const W = 420;
export const H = 720;
const ROAD_L = 50;
const ROAD_R = 370;
const LANES = 4;
const LANE_W = (ROAD_R - ROAD_L) / LANES;
const laneX = (i: number) => ROAD_L + LANE_W * (i + 0.5);

const PLAYER_W = 40;
const PLAYER_H = 72;
const PLAYER_Y = H - 130; // start position, and the point the camera zooms around
const MIN_Y = 220; // how far up the road you can drive
const MAX_Y = H - 48; // how far back you can drop
const STEER_SPEED = 400; // px/s sideways
const DRIVE_SPEED = 300; // px/s forward / back
const DOUBLE_TAP_MS = 300; // two presses of a flip key within this = backflip
const FLIP_TIME = 0.85; // seconds in the air
const MAX_CHARGES = 3;
const START_CHARGES = 1;
const STEP = 1 / 120; // fixed simulation step -> identical runs for identical seeds

// Speed rises in tiers: every 20 s it eases up over 3 s, then holds steady,
// so your eyes get time to settle. Tier 0 = 240 px/s ... tier 6 = 720 px/s.
const BASE_SPEED = 240;
const TIER_STEP = 80;
const TIER_EVERY = 20;
const TIER_RAMP = 3;
const MAX_TIER = 6;
const ease = (x: number) => x * x * (3 - 2 * x);
export function speedAt(t: number): number {
  const k = Math.min(MAX_TIER, Math.floor(t / TIER_EVERY));
  if (k === 0) return BASE_SPEED;
  const into = t - k * TIER_EVERY;
  const f = into < TIER_RAMP ? ease(into / TIER_RAMP) : 1;
  return BASE_SPEED + TIER_STEP * (k - 1 + f);
}

type CarKind = "sedan" | "truck" | "sport";
interface Car {
  x: number;
  y: number;
  w: number;
  h: number;
  py: number; // y at the previous simulation step (for smooth rendering)
  lane: number;
  speed: number; // own speed toward the player, on top of road scroll
  color: string;
  kind: CarKind;
}
interface Pickup {
  x: number;
  y: number;
  py: number;
  taken: boolean;
}
interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
}
interface FloatText {
  text: string;
  x: number;
  y: number;
  life: number;
  color: string;
}

export interface GameResult {
  seed: string;
  time: number;
  flips: number;
  bars: number;
  best: number;
  newBest: boolean;
}

export type Phase = "menu" | "playing" | "paused" | "crashing" | "over";

export interface EngineCallbacks {
  onPhase?: (phase: Phase) => void;
  onGameOver?: (r: GameResult) => void;
}

const CAR_COLORS = ["#ff4d6d", "#ffb703", "#8ecae6", "#f1f1f1", "#b388ff", "#ff7b00", "#4cc9f0", "#e63946", "#a8dadc"];

const bestKey = (seed: string) => `backflip-rush:best:${seed}`;
function readBest(seed: string): number {
  try {
    return Number(localStorage.getItem(bestKey(seed))) || 0;
  } catch {
    return 0;
  }
}
function writeBest(seed: string, v: number) {
  try {
    localStorage.setItem(bestKey(seed), String(v));
  } catch {
    /* storage unavailable: ignore */
  }
}

export class Engine {
  private ctx: CanvasRenderingContext2D;
  private raf = 0;
  private last = 0;
  private acc = 0;
  private dpr = 1;
  private font: string;

  phase: Phase = "menu";
  seed = "";

  // simulation state
  private t = 0;
  private scroll = 0; // total road scrolled (for dashes / scenery)
  private speed = 0;
  private trafficRng = new Rng(1);
  private pickupRng = new Rng(2);
  private nextWave = 0;
  private nextPickup = 0;
  private cars: Car[] = [];
  private pickups: Pickup[] = [];
  private px = laneX(1);
  private charges = START_CHARGES;
  private flipT = -1; // <0 = on the ground
  private flips = 0;
  private bars = 0;
  private best = 0;
  private crashTimer = 0;
  private tier = 0;

  // rendering smoothness: previous-step values + how far we are into the next step
  private prevScroll = 0;
  private prevPx = laneX(1);
  private carY = PLAYER_Y;
  private prevCarY = PLAYER_Y;
  private prevFlipT = -1;
  private alpha = 1;

  // comfort mode: calmer visuals, same gameplay
  private comfort = false;

  // input
  private keys = new Set<string>();
  private steerBtn = 0; // -1, 0, 1 from on-screen buttons
  private pointerX: number | null = null;
  private pointerY = 0;
  private lastTap = -1e9; // time of the last flip-key press (keyboard) for double-tap
  private lastPointerTap = -1e9; // same for touch / mouse on the road

  // cosmetics (not part of the deterministic simulation)
  private particles: Particle[] = [];
  private texts: FloatText[] = [];
  private shake = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private cb: EngineCallbacks = {},
    font = "system-ui, sans-serif",
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D not supported");
    this.ctx = ctx;
    this.font = font;
    this.resize();
    window.addEventListener("resize", this.resize);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    document.addEventListener("visibilitychange", this.onVisibility);
    canvas.addEventListener("pointerdown", this.onPointer);
    canvas.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerUp);
    this.raf = requestAnimationFrame(this.frame);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    window.removeEventListener("resize", this.resize);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.canvas.removeEventListener("pointerdown", this.onPointer);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
  }

  // ------------------------------------------------------------------ public
  start(seed: string) {
    this.seed = seed;
    const h = hashSeed(seed);
    // Two independent streams: traffic and pickups never affect each other,
    // and nothing the player does consumes random numbers.
    this.trafficRng = new Rng(h);
    this.pickupRng = new Rng(h ^ 0x9e3779b9);
    this.t = 0;
    this.speed = speedAt(0);
    this.tier = 0;
    this.cars = [];
    this.pickups = [];
    this.nextWave = 1.2;
    this.nextPickup = this.pickupRng.range(3, 5);
    this.px = laneX(1);
    this.charges = START_CHARGES;
    this.flipT = -1;
    this.flips = 0;
    this.bars = 0;
    this.best = readBest(seed);
    this.particles = [];
    this.texts = [];
    this.shake = 0;
    this.acc = 0;
    this.prevPx = this.px;
    this.carY = PLAYER_Y;
    this.prevCarY = PLAYER_Y;
    this.lastTap = -1e9;
    this.lastPointerTap = -1e9;
    this.prevScroll = this.scroll;
    this.prevFlipT = -1;
    this.keys.clear();
    this.setPhase("playing");
  }

  pause() {
    if (this.phase === "playing") this.setPhase("paused");
  }
  resume() {
    if (this.phase === "paused") {
      this.last = performance.now();
      this.setPhase("playing");
    }
  }
  togglePause() {
    if (this.phase === "playing") this.pause();
    else if (this.phase === "paused") this.resume();
  }

  flip() {
    if (this.phase !== "playing" || this.flipT >= 0) return;
    if (this.charges <= 0) {
      this.texts.push({ text: "NO FLIP", x: this.px, y: this.carY - 60, life: 0.8, color: "#ff8fa3" });
      return;
    }
    this.charges--;
    this.flips++;
    this.flipT = 0;
    this.texts.push({ text: "BACKFLIP!", x: this.px, y: this.carY - 70, life: 1, color: "#7df9ff" });
  }

  setSteer(dir: number) {
    this.steerBtn = dir;
  }

  /** Comfort mode: no screen shake, fixed camera, softer stripes and lights. Gameplay is identical. */
  setComfort(on: boolean) {
    this.comfort = on;
  }

  // ------------------------------------------------------------------ input
  private onKeyDown = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase();
    if ([" ", "arrowup", "arrowleft", "arrowright", "arrowdown"].includes(k)) e.preventDefault();
    if (e.repeat) return;
    this.keys.add(k);
    // Space backflips at once. ↑ / W also drive forward, so they need a double-tap.
    if (k === " ") this.flip();
    else if (k === "arrowup" || k === "w") {
      const now = performance.now();
      if (now - this.lastTap < DOUBLE_TAP_MS) {
        this.flip();
        this.lastTap = -1e9;
      } else {
        this.lastTap = now;
      }
    }
    if (k === "p" || k === "escape") this.togglePause();
  };
  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.key.toLowerCase());
  };
  private onBlur = () => {
    this.keys.clear();
    this.pause();
  };
  private onVisibility = () => {
    if (document.hidden) this.pause();
  };
  /** Screen point -> road coordinates, undoing the camera zoom. */
  private toWorld(clientX: number, clientY: number) {
    const r = this.canvas.getBoundingClientRect();
    const z = this.zoom();
    const sx = ((clientX - r.left) / r.width) * W;
    const sy = ((clientY - r.top) / r.height) * H;
    return { x: W / 2 + (sx - W / 2) / z, y: PLAYER_Y + (sy - PLAYER_Y) / z };
  }
  private onPointer = (e: PointerEvent) => {
    if (this.phase !== "playing") return;
    // double-tap the road to backflip
    const now = performance.now();
    if (now - this.lastPointerTap < DOUBLE_TAP_MS) {
      this.flip();
      this.lastPointerTap = -1e9;
    } else {
      this.lastPointerTap = now;
    }
    const p = this.toWorld(e.clientX, e.clientY);
    this.pointerX = p.x;
    this.pointerY = p.y;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };
  private onPointerMove = (e: PointerEvent) => {
    if (this.pointerX === null) return;
    const p = this.toWorld(e.clientX, e.clientY);
    this.pointerX = p.x;
    this.pointerY = p.y;
  };
  private onPointerUp = () => {
    this.pointerX = null;
  };

  private resize = () => {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.canvas.width = Math.round(W * this.dpr);
    this.canvas.height = Math.round(H * this.dpr);
  };

  private setPhase(p: Phase) {
    this.phase = p;
    this.cb.onPhase?.(p);
  }

  // ------------------------------------------------------------------ loop
  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.1, (now - (this.last || now)) / 1000);
    this.last = now;

    if (this.phase !== "paused") this.alpha = 1; // keep the blend while paused so nothing jumps
    if (this.phase === "playing") {
      this.acc += dt;
      while (this.acc >= STEP) {
        this.step(STEP);
        this.acc -= STEP;
        if (this.phase !== "playing") break;
      }
      // Draw positions blended between the last two steps, so motion is smooth
      // on any refresh rate instead of stalling/jumping when frame times drift.
      if (this.phase === "playing") this.alpha = Math.min(1, this.acc / STEP);
    } else if (this.phase === "menu") {
      this.scroll += 120 * dt;
    } else if (this.phase === "crashing") {
      this.crashTimer -= dt;
      if (this.crashTimer <= 0) this.finish();
    }
    if (this.phase !== "paused") this.updateCosmetics(dt);
    this.render();
  };

  // One fixed simulation step. Traffic depends only on the seed and time.
  private step(dt: number) {
    this.prevScroll = this.scroll;
    this.prevPx = this.px;
    this.prevCarY = this.carY;
    this.prevFlipT = this.flipT;
    for (const c of this.cars) c.py = c.y;
    for (const p of this.pickups) p.py = p.y;

    this.t += dt;
    const diff = Math.min(1, this.t / 90);
    this.speed = speedAt(this.t);
    this.scroll += this.speed * dt;

    // --- spawn traffic waves
    if (this.t >= this.nextWave) {
      this.spawnWave(diff);
      const base = Math.max(0.42, 1.25 - this.t * 0.01);
      this.nextWave = this.t + base * this.trafficRng.range(0.75, 1.25);
    }
    // --- spawn energy bars
    if (this.t >= this.nextPickup) {
      const lane = this.pickupRng.int(0, LANES - 1);
      this.pickups.push({ x: laneX(lane), y: -170, py: -170, taken: false });
      this.nextPickup = this.t + this.pickupRng.range(4.5, 8);
    }

    // --- move traffic (cars behind slower cars in the same lane slow down)
    for (const c of this.cars) {
      let sp = c.speed;
      for (const o of this.cars) {
        if (o !== c && o.lane === c.lane && o.y > c.y && o.y - o.h / 2 - (c.y + c.h / 2) < 24) {
          sp = Math.min(sp, o.speed);
        }
      }
      c.speed = sp;
      c.y += (this.speed + c.speed) * dt;
    }
    this.cars = this.cars.filter((c) => c.y - c.h / 2 < H + 40);
    for (const p of this.pickups) p.y += this.speed * dt;
    this.pickups = this.pickups.filter((p) => p.y < H + 40 && !p.taken);

    // --- player steering (left/right) and driving (forward/back)
    let dir = this.steerBtn;
    if (this.keys.has("arrowleft") || this.keys.has("a")) dir -= 1;
    if (this.keys.has("arrowright") || this.keys.has("d")) dir += 1;
    let vdir = 0;
    if (this.keys.has("arrowup") || this.keys.has("w")) vdir -= 1;
    if (this.keys.has("arrowdown") || this.keys.has("s")) vdir += 1;
    const toward = (from: number, to: number, max: number) => from + Math.sign(to - from) * Math.min(Math.abs(to - from), max);
    if (this.pointerX !== null && dir === 0 && vdir === 0) {
      // touch / mouse drag: the car follows your finger
      this.px = toward(this.px, this.pointerX, STEER_SPEED * 1.3 * dt);
      this.carY = toward(this.carY, this.pointerY, DRIVE_SPEED * 1.3 * dt);
    } else {
      this.px += Math.sign(dir) * STEER_SPEED * dt;
      this.carY += Math.sign(vdir) * DRIVE_SPEED * dt;
    }
    this.px = Math.max(ROAD_L + PLAYER_W / 2 + 4, Math.min(ROAD_R - PLAYER_W / 2 - 4, this.px));
    this.carY = Math.max(MIN_Y, Math.min(MAX_Y, this.carY));

    // --- flip
    if (this.flipT >= 0) {
      this.flipT += dt / FLIP_TIME;
      if (this.flipT >= 1) {
        this.flipT = -1;
        this.burst(this.px, this.carY + PLAYER_H / 2, 14, ["#cfd8dc", "#90a4ae"], 140);
      }
    }

    // --- pickups
    for (const p of this.pickups) {
      if (Math.abs(p.x - this.px) < PLAYER_W / 2 + 12 && Math.abs(p.y - this.carY) < PLAYER_H / 2 + 16) {
        p.taken = true;
        this.bars++;
        if (this.charges < MAX_CHARGES) {
          this.charges++;
          this.texts.push({ text: "+1 FLIP", x: p.x, y: p.y - 20, life: 0.9, color: "#ffe14d" });
        } else {
          this.texts.push({ text: "FLIPS FULL", x: p.x, y: p.y - 20, life: 0.9, color: "#ffe14d" });
        }
        this.burst(p.x, p.y, 18, ["#ffe14d", "#fff7b0", "#ffb703"], 220);
      }
    }

    // --- collisions (invulnerable while in the air)
    if (this.flipT < 0) {
      for (const c of this.cars) {
        if (
          Math.abs(c.x - this.px) < (c.w + PLAYER_W) / 2 - 2 &&
          Math.abs(c.y - this.carY) < (c.h + PLAYER_H) / 2 - 8
        ) {
          this.crash();
          return;
        }
      }
    }

    // --- speed tiers
    const k = Math.min(MAX_TIER, Math.floor(this.t / TIER_EVERY));
    if (k > this.tier) {
      this.tier = k;
      this.texts.push({
        text: k === MAX_TIER ? "TOP SPEED" : `SPEED ${k + 1}`,
        x: W / 2,
        y: H / 2 - 120,
        life: 1.4,
        color: "#ffffff",
      });
    }
  }

  private spawnWave(diff: number) {
    const r = this.trafficRng;
    let n = 1;
    if (r.next() < 0.25 + diff * 0.55) n++;
    if (r.next() < diff * 0.45) n++;
    n = Math.min(n, LANES - 1); // always leave at least one open lane
    const lanes = [0, 1, 2, 3];
    for (let i = lanes.length - 1; i > 0; i--) {
      const j = Math.floor(r.next() * (i + 1));
      [lanes[i], lanes[j]] = [lanes[j], lanes[i]];
    }
    for (let i = 0; i < n; i++) {
      const lane = lanes[i];
      const roll = r.next();
      const kind: CarKind = roll < 0.68 ? "sedan" : roll < 0.88 ? "truck" : "sport";
      const w = kind === "truck" ? 52 : kind === "sport" ? 42 : 46;
      const h = kind === "truck" ? 110 : kind === "sport" ? 68 : 74;
      const speed = r.range(40, 140) * (1 + diff * 0.6) * (kind === "sport" ? 1.5 : kind === "truck" ? 0.7 : 1);
      const color = kind === "truck" ? r.pick(["#5c6b7a", "#d9822b", "#2b6cb0"]) : r.pick(CAR_COLORS);
      // Spawn well above the view; the lead grows with speed so warning time stays useful.
      const lead = 150 + this.speed * 0.35;
      const y = -h / 2 - lead - r.range(0, 140);
      const jitter = r.range(-6, 6); // no perfectly safe spot on the lane lines
      this.cars.push({ x: laneX(lane) + jitter, y, py: y, w, h, lane, speed, color, kind });
    }
  }

  private crash() {
    this.burst(this.px, this.carY, 60, ["#ff7b00", "#ffb703", "#ff4d6d", "#555", "#999"], 380);
    this.shake = this.comfort ? 0 : 0.45;
    this.crashTimer = 1.0;
    this.setPhase("crashing");
  }

  private finish() {
    const time = Math.round(this.t * 10) / 10;
    const newBest = time > this.best;
    if (newBest) {
      this.best = time;
      writeBest(this.seed, time);
    }
    this.setPhase("over");
    this.cb.onGameOver?.({ seed: this.seed, time, flips: this.flips, bars: this.bars, best: this.best, newBest });
  }

  // ------------------------------------------------------------- cosmetics
  private burst(x: number, y: number, n: number, colors: string[], power: number) {
    if (this.comfort) n = Math.ceil(n / 2);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = power * (0.3 + Math.random() * 0.7);
      const max = 0.4 + Math.random() * 0.6;
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        life: max,
        max,
        size: 2 + Math.random() * 4,
        color: colors[Math.floor(Math.random() * colors.length)],
      });
    }
  }

  private updateCosmetics(dt: number) {
    for (const p of this.particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt + (this.phase === "playing" ? this.speed * dt * 0.5 : 0);
      p.vx *= 0.96;
      p.vy *= 0.96;
      p.life -= dt;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
    for (const t of this.texts) {
      t.life -= dt;
      t.y -= 40 * dt;
    }
    this.texts = this.texts.filter((t) => t.life > 0);
    this.shake = Math.max(0, this.shake - dt);
    // exhaust sparkle while flipping
    if (this.phase === "playing" && this.flipT >= 0 && !this.comfort && Math.random() < 0.6) {
      this.particles.push({
        x: this.px + (Math.random() - 0.5) * 30,
        y: this.carY + 30,
        vx: (Math.random() - 0.5) * 40,
        vy: 80 + Math.random() * 60,
        life: 0.4,
        max: 0.4,
        size: 2 + Math.random() * 2,
        color: Math.random() < 0.5 ? "#7df9ff" : "#ffffff",
      });
    }
  }

  // ---------------------------------------------------------------- render
  private speedFrac() {
    return Math.max(0, Math.min(1, (this.speed - BASE_SPEED) / (TIER_STEP * MAX_TIER)));
  }

  /** Camera zoom: pulls back as speed rises so you see further ahead. Fixed in comfort mode. */
  private zoom() {
    return this.comfort ? 0.84 : 1 - 0.16 * this.speedFrac();
  }

  private render() {
    const g = this.ctx;
    const a = this.alpha;
    const lerp = (p: number, c: number) => p + (c - p) * a;
    const scroll = lerp(this.prevScroll, this.scroll);
    const px = lerp(this.prevPx, this.px);
    const carY = lerp(this.prevCarY, this.carY);
    const flipT = this.flipT >= 0 && this.prevFlipT >= 0 ? lerp(this.prevFlipT, this.flipT) : this.flipT;
    const z = this.zoom();

    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.save();
    if (this.shake > 0 && !this.comfort) {
      const m = this.shake * 18;
      g.translate((Math.random() - 0.5) * m, (Math.random() - 0.5) * m);
    }
    // camera: zoom around the player's spot near the bottom of the screen
    g.translate(W / 2, PLAYER_Y);
    g.scale(z, z);
    g.translate(-W / 2, -PLAYER_Y);
    const view = {
      top: PLAYER_Y - PLAYER_Y / z - 20,
      bottom: PLAYER_Y + (H - PLAYER_Y) / z + 20,
      left: W / 2 - W / 2 / z - 20,
      right: W / 2 + W / 2 / z + 20,
    };
    this.drawWorld(g, scroll, view);

    // pickups (under cars)
    for (const p of this.pickups) this.drawBar(g, p.x, lerp(p.py, p.y));
    // traffic
    for (const c of this.cars) this.drawHeadlightCone(g, c.x, lerp(c.py, c.y), c.w, c.h);
    for (const c of this.cars) {
      const y = lerp(c.py, c.y);
      this.drawShadow(g, c.x, y, c.w, c.h, 1);
      drawCarTop(g, c.x, y, c.w, c.h, c.color, false, c.kind);
    }
    // player
    if (this.phase !== "crashing" && this.phase !== "over") this.drawPlayer(g, px, carY, flipT);

    // particles
    for (const p of this.particles) {
      g.globalAlpha = Math.max(0, p.life / p.max);
      g.fillStyle = p.color;
      g.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
    g.globalAlpha = 1;

    // floating text
    g.textAlign = "center";
    for (const t of this.texts) {
      g.globalAlpha = Math.min(1, t.life * 2);
      g.font = `22px ${this.font}`;
      g.lineWidth = 4;
      g.strokeStyle = "rgba(0,0,0,.6)";
      g.strokeText(t.text, t.x, t.y);
      g.fillStyle = t.color;
      g.fillText(t.text, t.x, t.y);
    }
    g.globalAlpha = 1;
    g.restore();

    if (this.phase === "playing" || this.phase === "paused") this.drawWarnings(g, z, lerp);
    if (this.phase !== "menu") this.drawHud(g);
  }

  /** Red arrows under the HUD for cars about to come into view. */
  private drawWarnings(g: CanvasRenderingContext2D, z: number, lerp: (p: number, c: number) => number) {
    const edge = 50; // just below the HUD bar
    const range = 320; // start warning this many screen px before the car shows
    for (const c of this.cars) {
      const y = lerp(c.py, c.y);
      const bottom = PLAYER_Y + (y + c.h / 2 - PLAYER_Y) * z; // car's front edge on screen
      if (bottom >= edge || bottom < edge - range) continue;
      const k = 1 - (edge - bottom) / range; // 0 = far, 1 = about to appear
      const sx = W / 2 + (c.x - W / 2) * z;
      const s = 7 + 5 * k;
      g.globalAlpha = 0.25 + 0.75 * k;
      g.fillStyle = "#ff4d6d";
      g.beginPath();
      g.moveTo(sx - s, edge + 6);
      g.lineTo(sx + s, edge + 6);
      g.lineTo(sx, edge + 6 + s * 1.1);
      g.closePath();
      g.fill();
    }
    g.globalAlpha = 1;
  }

  private drawWorld(
    g: CanvasRenderingContext2D,
    scroll: number,
    v: { top: number; bottom: number; left: number; right: number },
  ) {
    const f = this.speedFrac();
    const calm = this.comfort;
    // first y >= view top for a pattern with this period and offset
    const from = (period: number, off: number) => Math.floor((v.top - off) / period) * period + off;

    // roadside
    g.fillStyle = "#16202c";
    g.fillRect(v.left, v.top, v.right - v.left, v.bottom - v.top);
    // Roadside stripes fade out with speed: fast stripes in the corner of your
    // eye are a main trigger of "I'm moving" unease. Off in comfort mode.
    const stripeA = calm ? 0 : 1 - 0.8 * f;
    if (stripeA > 0.02) {
      g.globalAlpha = stripeA;
      g.fillStyle = "#1b2734";
      for (let y = from(60, scroll % 60); y < v.bottom; y += 60) {
        g.fillRect(v.left, y, ROAD_L - 6 - v.left, 26);
        g.fillRect(ROAD_R + 6, y + 30, v.right - ROAD_R - 6, 26);
      }
      g.globalAlpha = 1;
    }

    // road + edge lines
    g.fillStyle = "#2b2f38";
    g.fillRect(ROAD_L, v.top, ROAD_R - ROAD_L, v.bottom - v.top);
    g.fillStyle = calm ? "rgba(255,204,51,.6)" : "#ffcc33";
    g.fillRect(ROAD_L + 4, v.top, 4, v.bottom - v.top);
    g.fillRect(ROAD_R - 8, v.top, 4, v.bottom - v.top);

    // Lane dashes: dimmer and longer as speed rises, so they blur into soft
    // streaks instead of flickering past.
    const dashA = calm ? 0.28 : 0.75 - 0.42 * f;
    const dashLen = calm ? 62 : 40 + 32 * f;
    g.fillStyle = `rgba(240,240,240,${dashA})`;
    for (let i = 1; i < LANES; i++) {
      const x = ROAD_L + LANE_W * i - 2;
      for (let y = from(80, scroll % 80) - 80; y < v.bottom; y += 80) g.fillRect(x, y, 4, dashLen);
    }

    // street lamps
    const glow = 0.22 * (calm ? 0.5 : 1 - 0.4 * f);
    for (const side of [0, 1]) {
      const x = side ? ROAD_R + 22 : ROAD_L - 22;
      for (let y = from(220, (scroll + side * 110) % 220) - 220; y < v.bottom + 80; y += 220) {
        const grad = g.createRadialGradient(x, y, 0, x, y, 70);
        grad.addColorStop(0, `rgba(255,214,140,${glow})`);
        grad.addColorStop(1, "rgba(255,214,140,0)");
        g.fillStyle = grad;
        g.fillRect(x - 70, y - 70, 140, 140);
        g.fillStyle = "#3a4656";
        g.fillRect(x - 3, y - 3, 6, 6);
        g.fillStyle = "#ffe0a3";
        g.beginPath();
        g.arc(x + (side ? -10 : 10), y, 3.5, 0, Math.PI * 2);
        g.fill();
      }
    }
  }

  private drawHeadlightCone(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
    const y0 = y + h / 2;
    const a = this.comfort ? 0.16 : 0.28;
    const grad = g.createLinearGradient(0, y0, 0, y0 + 150);
    grad.addColorStop(0, `rgba(255,240,180,${a})`);
    grad.addColorStop(1, "rgba(255,240,180,0)");
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(x - w / 2 + 4, y0);
    g.lineTo(x + w / 2 - 4, y0);
    g.lineTo(x + w / 2 + 26, y0 + 150);
    g.lineTo(x - w / 2 - 26, y0 + 150);
    g.closePath();
    g.fill();
  }

  private drawShadow(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, s: number) {
    g.fillStyle = "rgba(0,0,0,.35)";
    g.beginPath();
    g.ellipse(x + 4, y + 6, (w / 2 + 2) * s, (h / 2) * s, 0, 0, Math.PI * 2);
    g.fill();
  }

  private drawBar(g: CanvasRenderingContext2D, x: number, y: number) {
    const pulse = this.comfort ? 0.8 : 0.6 + 0.4 * Math.sin(performance.now() / 150);
    const grad = g.createRadialGradient(x, y, 0, x, y, 34);
    grad.addColorStop(0, `rgba(255,225,77,${0.45 * pulse})`);
    grad.addColorStop(1, "rgba(255,225,77,0)");
    g.fillStyle = grad;
    g.fillRect(x - 34, y - 34, 68, 68);
    // battery-style energy bar
    g.fillStyle = "#1a1a1a";
    roundRect(g, x - 11, y - 20, 22, 40, 5);
    g.fill();
    g.fillStyle = "#ffe14d";
    roundRect(g, x - 8, y - 17, 16, 34, 3);
    g.fill();
    g.fillStyle = "#1a1a1a";
    g.fillRect(x - 5, y - 24, 10, 5);
    // lightning mark
    g.beginPath();
    g.moveTo(x + 2, y - 12);
    g.lineTo(x - 5, y + 2);
    g.lineTo(x - 0.5, y + 2);
    g.lineTo(x - 2, y + 12);
    g.lineTo(x + 5, y - 2);
    g.lineTo(x + 0.5, y - 2);
    g.closePath();
    g.fill();
  }

  private drawPlayer(g: CanvasRenderingContext2D, x: number, y: number, flipT: number) {
    if (flipT < 0) {
      this.drawShadow(g, x, y, PLAYER_W, PLAYER_H, 1);
      drawPlayerCar(g, x, y);
      return;
    }
    const p = flipT;
    const lift = Math.sin(p * Math.PI);
    const ang = p * Math.PI * 2;
    const sy = Math.cos(ang);
    // shadow stays on the road and shrinks as the car rises
    g.globalAlpha = 1 - 0.5 * lift;
    this.drawShadow(g, x, y, PLAYER_W, PLAYER_H, 1 - 0.35 * lift);
    g.globalAlpha = 1;
    // glow ring
    g.strokeStyle = `rgba(125,249,255,${(this.comfort ? 0.25 : 0.5) * lift})`;
    g.lineWidth = 3;
    g.beginPath();
    g.ellipse(x, y, 40 + lift * 20, 50 + lift * 20, 0, 0, Math.PI * 2);
    g.stroke();

    const scale = 1 + 0.45 * lift;
    g.save();
    g.translate(x, y - lift * 55);
    g.scale(scale, scale * Math.max(0.05, Math.abs(sy)));
    if (sy >= 0) drawPlayerCar(g, 0, 0);
    else drawUnderside(g, 0, 0, PLAYER_W, PLAYER_H);
    g.restore();
  }

  private drawHud(g: CanvasRenderingContext2D) {
    g.fillStyle = "rgba(10,14,20,.55)";
    g.fillRect(0, 0, W, 46);
    g.textBaseline = "middle";
    g.font = `24px ${this.font}`;
    g.textAlign = "left";
    g.fillStyle = "#ffffff";
    g.fillText(`${this.t.toFixed(1)}s`, 14, 24);
    g.textAlign = "right";
    g.font = `15px ${this.font}`;
    g.fillStyle = "#9fb3c8";
    g.fillText(`BEST ${this.best.toFixed(1)}s`, W - 14, 24);
    g.textAlign = "center";
    g.fillStyle = "#6b7f95";
    g.font = `13px ${this.font}`;
    g.fillText(`SEED ${this.seed}`, W / 2, 24);

    // flip charges
    const bx = 14;
    const by = H - 40;
    g.fillStyle = "rgba(10,14,20,.6)";
    roundRect(g, bx - 6, by - 14, 136, 36, 8);
    g.fill();
    g.textAlign = "left";
    g.fillStyle = "#ffffff";
    g.font = `14px ${this.font}`;
    g.fillText("FLIP", bx + 2, by + 4);
    for (let i = 0; i < MAX_CHARGES; i++) {
      const on = i < this.charges;
      g.fillStyle = on ? "#ffe14d" : "rgba(255,255,255,.15)";
      roundRect(g, bx + 46 + i * 26, by - 7, 20, 22, 4);
      g.fill();
    }
    g.textBaseline = "alphabetic";
  }
}

// ---------------------------------------------------------------- drawing
function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function shade(hex: string, amt: number) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v + amt * 255)));
  const r = c((n >> 16) & 255);
  const gg = c((n >> 8) & 255);
  const b = c(n & 255);
  return `rgb(${r},${gg},${b})`;
}

/** Top-down car. facingUp=true means the front points to the top of the screen. */
function drawCarTop(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  facingUp: boolean,
  kind: CarKind,
) {
  g.save();
  g.translate(x, y);
  if (!facingUp) g.rotate(Math.PI);
  // wheels
  g.fillStyle = "#111";
  const wy = h / 2 - 16;
  for (const sx of [-1, 1])
    for (const syy of [-1, 1]) g.fillRect(sx * (w / 2) - (sx > 0 ? 3 : 2), syy * wy - 7, 5, 14);
  // body
  g.fillStyle = color;
  roundRect(g, -w / 2, -h / 2, w, h, kind === "truck" ? 5 : 10);
  g.fill();
  if (kind === "truck") {
    // cab + cargo box
    g.fillStyle = shade(color, -0.15);
    roundRect(g, -w / 2 + 3, -h / 2 + 30, w - 6, h - 34, 3);
    g.fill();
    g.fillStyle = "rgba(20,30,45,.85)";
    roundRect(g, -w / 2 + 6, -h / 2 + 8, w - 12, 12, 3);
    g.fill();
  } else {
    // windshield, roof, rear window
    g.fillStyle = "rgba(20,30,45,.85)";
    roundRect(g, -w / 2 + 6, -h / 2 + 16, w - 12, 15, 4);
    g.fill();
    g.fillStyle = shade(color, -0.12);
    roundRect(g, -w / 2 + 6, -h / 2 + 31, w - 12, h * 0.3, 4);
    g.fill();
    g.fillStyle = "rgba(20,30,45,.85)";
    roundRect(g, -w / 2 + 7, -h / 2 + 31 + h * 0.3, w - 14, 9, 3);
    g.fill();
    if (kind === "sport") {
      g.fillStyle = "rgba(255,255,255,.8)";
      g.fillRect(-3, -h / 2 + 2, 6, h - 4);
    }
  }
  // headlights (front) and tail lights (back)
  g.fillStyle = "#fff6c8";
  g.fillRect(-w / 2 + 4, -h / 2 + 1, 9, 4);
  g.fillRect(w / 2 - 13, -h / 2 + 1, 9, 4);
  g.fillStyle = "#ff3045";
  g.fillRect(-w / 2 + 4, h / 2 - 4, 8, 3);
  g.fillRect(w / 2 - 12, h / 2 - 4, 8, 3);
  g.restore();
}

/** The hero car: a low, angular electric pickup-ish wedge. */
function drawPlayerCar(g: CanvasRenderingContext2D, x: number, y: number) {
  const w = PLAYER_W;
  const h = PLAYER_H;
  g.save();
  g.translate(x, y);
  // wheels
  g.fillStyle = "#0d0d0d";
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) g.fillRect(sx * (w / 2) - (sx > 0 ? 3 : 3), sy * (h / 2 - 16) - 8, 6, 16);
  // angular steel body
  g.fillStyle = "#c9d1d9";
  g.beginPath();
  g.moveTo(-w / 2 + 6, -h / 2);
  g.lineTo(w / 2 - 6, -h / 2);
  g.lineTo(w / 2, -h / 2 + 14);
  g.lineTo(w / 2, h / 2 - 4);
  g.lineTo(w / 2 - 3, h / 2);
  g.lineTo(-w / 2 + 3, h / 2);
  g.lineTo(-w / 2, h / 2 - 4);
  g.lineTo(-w / 2, -h / 2 + 14);
  g.closePath();
  g.fill();
  // ridge shading
  g.fillStyle = "#e9eef2";
  g.beginPath();
  g.moveTo(-w / 2 + 6, -h / 2);
  g.lineTo(0, -h / 2 + 30);
  g.lineTo(w / 2 - 6, -h / 2);
  g.closePath();
  g.fill();
  // glass triangle roof
  g.fillStyle = "#132233";
  g.beginPath();
  g.moveTo(-w / 2 + 6, -h / 2 + 18);
  g.lineTo(w / 2 - 6, -h / 2 + 18);
  g.lineTo(w / 2 - 7, h / 2 - 22);
  g.lineTo(-w / 2 + 7, h / 2 - 22);
  g.closePath();
  g.fill();
  g.fillStyle = "rgba(125,249,255,.35)";
  g.fillRect(-w / 2 + 9, -h / 2 + 20, 6, 20);
  // bed
  g.fillStyle = "#9aa5b1";
  g.fillRect(-w / 2 + 5, h / 2 - 20, w - 10, 15);
  // light bar front and back
  g.fillStyle = "#e8fbff";
  g.fillRect(-w / 2 + 4, -h / 2 + 1, w - 8, 3);
  g.fillStyle = "#ff3045";
  g.fillRect(-w / 2 + 4, h / 2 - 4, w - 8, 3);
  g.restore();
}

function drawUnderside(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  g.save();
  g.translate(x, y);
  g.fillStyle = "#1b1f24";
  roundRect(g, -w / 2, -h / 2, w, h, 8);
  g.fill();
  // battery pack
  g.fillStyle = "#2c333b";
  roundRect(g, -w / 2 + 6, -h / 2 + 18, w - 12, h - 36, 4);
  g.fill();
  g.strokeStyle = "#7df9ff";
  g.lineWidth = 1;
  for (let i = 1; i < 5; i++) {
    const yy = -h / 2 + 18 + ((h - 36) / 5) * i;
    g.beginPath();
    g.moveTo(-w / 2 + 8, yy);
    g.lineTo(w / 2 - 8, yy);
    g.stroke();
  }
  // wheels with rims
  for (const sx of [-1, 1])
    for (const sy of [-1, 1]) {
      g.fillStyle = "#050505";
      g.fillRect(sx * (w / 2) - 5, sy * (h / 2 - 16) - 9, 10, 18);
      g.fillStyle = "#8a96a3";
      g.fillRect(sx * (w / 2) - 2, sy * (h / 2 - 16) - 4, 4, 8);
    }
  // axles
  g.fillStyle = "#555";
  g.fillRect(-w / 2, -h / 2 + 15, w, 3);
  g.fillRect(-w / 2, h / 2 - 18, w, 3);
  g.restore();
}
