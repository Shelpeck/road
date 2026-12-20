# Backflip Rush

A small browser game made with Next.js. Oncoming cars head straight at you. Steer between lanes, backflip over traffic, and see how long you can survive.

## How to play

| Action | Keyboard | Touch |
| --- | --- | --- |
| Steer left / right | ← → or A D | Drag on the road, or use ◀ ▶ |
| Drive forward / back | ↑ ↓ or W S | Drag on the road |
| Backflip | Space, or double-tap ↑ or W | FLIP button, or double-tap the road |
| Pause | P or Esc | ❚❚ |
| Start / retry | Enter | Buttons |

- A backflip uses one charge. You can hold up to 3 charges, and you start with 1.
- Pick up the yellow energy bars to get charges back.
- Cars can't hit you while you're in the air, but if you land on one you crash.
- Traffic speeds up in steps. Every 20 seconds it eases up to the next speed and then holds steady, until top speed at 2 minutes.
- Red arrows under the top bar show where cars are about to appear, and the camera pulls back as you go faster.

## Comfort mode

Fast-scrolling games can make some people feel uneasy or motion-sick. The game reduces this in a few ways:

- **Always on:** smooth interpolated rendering, so motion has no stutter at any refresh rate. Lane markings also dim and stretch as you speed up, and the roadside stripes fade out.
- **Comfort mode toggle** (on the start, pause and game-over screens): no screen shake, a fixed camera, softer lights and stripes, and fewer particles. It turns on by default when the system's reduced-motion setting is on.

Comfort mode only changes how the game looks. Traffic, timing and scores are identical.

## Seeds (replayable levels)

Every run uses a **seed** such as `NEON-4821`. Traffic and energy bars come from a deterministic random generator (mulberry32, seeded from a hash of the seed text). The simulation runs on a fixed 1/120 s step, and nothing the player does uses up random numbers, so **the same seed always gives the same level**.

- Type any seed you like on the start screen, or press ⟳ for a random one.
- After a crash, choose **Retry same seed** to play the same level again.
- **Copy challenge link** copies a link like `/?seed=NEON-4821` that you can send to a friend.
- Your best time for each seed is saved in your browser.

## Run locally

```bash
npm install
npm run dev        # http://localhost:3000
npm run build      # static site in ./out
```

## Deploy to Netlify

The project uses a static export (`output: "export"`), and `netlify.toml` is already set up:

- Build command: `npm run build`
- Publish directory: `out`

You can deploy it any of these ways:

1. **From Git:** push this folder to GitHub, then go to Netlify → *Add new site* → *Import an existing project*. The settings are picked up from `netlify.toml`.
2. **Drag and drop:** run `npm run build`, then drag the `out` folder onto app.netlify.com/drop.
3. **CLI:** `npx netlify-cli deploy --prod`.

## Code layout

- `lib/rng.ts`: seed hashing and the seeded random generator
- `lib/engine.ts`: game loop, simulation, collisions and canvas drawing
- `components/Game.tsx`: React UI (menus, seed input, touch controls)
