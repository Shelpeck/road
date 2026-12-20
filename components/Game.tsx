"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Engine, type GameResult, type Phase } from "@/lib/engine";
import { randomSeedName } from "@/lib/rng";

const COMFORT_KEY = "backflip-rush:comfort";

const cleanSeed = (s: string) => s.trim().toUpperCase().slice(0, 24);

export default function Game({ font }: { font: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const [phase, setPhase] = useState<Phase>("menu");
  const [seed, setSeed] = useState("");
  const [result, setResult] = useState<GameResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [comfort, setComfort] = useState(false);

  // Comfort mode: remembered per browser; defaults on when the OS asks for reduced motion.
  useEffect(() => {
    let on = false;
    try {
      const saved = localStorage.getItem(COMFORT_KEY);
      on = saved === null ? window.matchMedia("(prefers-reduced-motion: reduce)").matches : saved === "1";
    } catch {
      /* storage unavailable */
    }
    setComfort(on);
  }, []);
  useEffect(() => {
    engineRef.current?.setComfort(comfort);
  }, [comfort, phase]);
  const toggleComfort = (on: boolean) => {
    setComfort(on);
    try {
      localStorage.setItem(COMFORT_KEY, on ? "1" : "0");
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new Engine(
      canvas,
      {
        onPhase: setPhase,
        onGameOver: setResult,
      },
      `${font}, system-ui, sans-serif`,
    );
    engineRef.current = engine;
    const fromUrl = new URLSearchParams(window.location.search).get("seed");
    setSeed(fromUrl ? cleanSeed(fromUrl) : randomSeedName());
    return () => engine.destroy();
  }, [font]);

  const play = useCallback((s: string) => {
    const value = cleanSeed(s) || randomSeedName();
    setSeed(value);
    setResult(null);
    setCopied(false);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("seed", value);
      window.history.replaceState(null, "", url.toString());
    } catch {
      /* ignore */
    }
    engineRef.current?.start(value);
    canvasRef.current?.focus();
  }, []);

  const copyLink = async () => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("seed", seed);
      await navigator.clipboard.writeText(url.toString());
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  // Enter = play / retry from menus
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "BUTTON") return; // the form/button handles it
      if (phase === "menu" || phase === "over") play(seed);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, seed, play]);

  const hold = (dir: number) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      engineRef.current?.setSteer(dir);
    },
    onPointerUp: () => engineRef.current?.setSteer(0),
    onPointerLeave: () => engineRef.current?.setSteer(0),
    onPointerCancel: () => engineRef.current?.setSteer(0),
  });

  return (
    <div className="shell">
      <div className="stage">
        <canvas ref={canvasRef} className="screen" tabIndex={0} aria-label="Backflip Rush game" />

        {phase === "menu" && (
          <div className="overlay">
            <h1 className="title">
              Backflip
              <br />
              Rush
            </h1>
            <p className="tag">Dodge oncoming traffic. Backflip over it. Survive.</p>
            <SeedForm seed={seed} setSeed={setSeed} onPlay={play} label="Start" />
            <ComfortToggle on={comfort} onChange={toggleComfort} />
            <ul className="help">
              <li>
                <b>← → ↑ ↓</b> or <b>W A S D</b> drive · drag on touch
              </li>
              <li>
                <b>Space</b> or double-tap <b>↑</b> / <b>W</b> to backflip (needs a charge)
              </li>
              <li>Grab yellow energy bars to refill flips (max 3)</li>
              <li>
                <b>P</b> pause · same seed = same traffic
              </li>
            </ul>
          </div>
        )}

        {phase === "paused" && (
          <div className="overlay">
            <h2 className="title small">Paused</h2>
            <button className="btn primary" onClick={() => engineRef.current?.resume()}>
              Resume
            </button>
            <button className="btn" onClick={() => play(seed)}>
              Restart seed
            </button>
            <ComfortToggle on={comfort} onChange={toggleComfort} />
          </div>
        )}

        {phase === "over" && result && (
          <div className="overlay">
            <h2 className="title small">Crashed!</h2>
            <div className="score">{result.time.toFixed(1)}s</div>
            <p className="tag">
              {result.newBest ? "New best on this seed!" : `Best on this seed: ${result.best.toFixed(1)}s`}
            </p>
            <div className="stats">
              <span>{result.flips} flips</span>
              <span>{result.bars} bars</span>
              <span>seed {result.seed}</span>
            </div>
            <button className="btn primary" onClick={() => play(result.seed)}>
              Retry same seed
            </button>
            <button className="btn" onClick={() => play(randomSeedName())}>
              New random seed
            </button>
            <button className="btn ghost" onClick={copyLink}>
              {copied ? "Link copied" : "Copy challenge link"}
            </button>
            <SeedForm seed={seed} setSeed={setSeed} onPlay={play} label="Play seed" compact />
            <ComfortToggle on={comfort} onChange={toggleComfort} />
          </div>
        )}
      </div>

      {(phase === "playing" || phase === "crashing") && (
        <div className="pad">
          <button className="padbtn" aria-label="Steer left" {...hold(-1)}>
            ◀
          </button>
          <button
            className="padbtn flip"
            aria-label="Backflip"
            onPointerDown={(e) => {
              e.preventDefault();
              engineRef.current?.flip();
            }}
          >
            FLIP
          </button>
          <button className="padbtn" aria-label="Steer right" {...hold(1)}>
            ▶
          </button>
          <button className="padbtn pause" aria-label="Pause" onClick={() => engineRef.current?.pause()}>
            ❚❚
          </button>
        </div>
      )}
    </div>
  );
}

function ComfortToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="comfort">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Comfort mode
        <small>Calmer visuals, no shake. Same traffic and scores.</small>
      </span>
    </label>
  );
}

function SeedForm({
  seed,
  setSeed,
  onPlay,
  label,
  compact,
}: {
  seed: string;
  setSeed: (s: string) => void;
  onPlay: (s: string) => void;
  label: string;
  compact?: boolean;
}) {
  return (
    <form
      className={compact ? "seed compact" : "seed"}
      onSubmit={(e) => {
        e.preventDefault();
        onPlay(seed);
      }}
    >
      <label htmlFor={compact ? "seed2" : "seed1"}>Seed</label>
      <div className="row">
        <input
          id={compact ? "seed2" : "seed1"}
          value={seed}
          onChange={(e) => setSeed(e.target.value.toUpperCase())}
          maxLength={24}
          spellCheck={false}
          autoComplete="off"
        />
        <button type="button" className="btn icon" aria-label="Random seed" onClick={() => setSeed(randomSeedName())}>
          ⟳
        </button>
      </div>
      <button type="submit" className={compact ? "btn" : "btn primary"}>
        {label}
      </button>
    </form>
  );
}
