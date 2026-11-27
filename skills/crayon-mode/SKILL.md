---
name: crayon-mode
description: Makes a three.js game look like a five-year-old drew it in crayon. Snaps every colour to a 16-crayon box, fills surfaces with waxy diagonal scribbles (a different angle per object, uneven pressure, paper grain showing through), draws wobbly dark outlines that boil 12 times a second like a flipbook, colours outside the lines on purpose, hatches shadows, scribbles the sky blue and puts a smiling sun in the corner, with a key to toggle it on and off. All generated in shaders, no image files. Use when the user types /crayon-mode or asks for a crayon, kid's drawing, hand-drawn, doodle, colouring-book or scribble look. For other engines (Unity, Godot, Unreal, Babylon, PlayCanvas) it explains how to get the same look.
argument-hint: "[toggle key, default K]"
---

# crayon-mode

Make the user's game look like a kid's crayon drawing while it stays fully playable at 60 fps.
Only the look changes: never touch game rules, physics, collisions, input or timing.

The engine is in [crayon.js](crayon.js) next to this file (three.js r155 or newer; it imports only `three`). It renders the scene once into two render targets at the same time: each mesh writes its flat colour and how lit it is, plus its normal and an object id. A single full-screen pass then draws the page:

- **Paper.** Off-white with procedural grain. No image files; everything is generated in the shader.
- **Crayon box.** Every colour is snapped to a 16-colour crayon box (`CRAYONS`). Near-white parts stay as faint wax on paper, like a kid who didn't bother.
- **Wax fill.** Screen-space diagonal scribbles with noise and a different stroke angle per object. Pressure is uneven along each stroke, and the paper's tooth shows through.
- **Outlines.** They come from depth (inverse-depth second difference), normal creases and object-id edges. They are drawn as a wobbly, uneven, broken crayon line in each object's dark crayon (dark brown, dark green or indigo), never pure black. The wobble re-rolls 12 times a second, so it boils like a flipbook.
- **Outside the lines.** The fill is sampled a few pixels off the outline, with jitter, so colour spills over the edges on purpose and leaves paper gaps on the other side.
- **Hatching and sky.** Shadows (the dark sides and cast shadows) become scribbled hatching in the object's dark crayon. Empty sky becomes a band of blue scribbles that fades to bare paper toward the horizon.
- **Sun.** A crayon sun with wiggly rays and a smiley face sits in the top corner of the sky (`sunFace`, default on; `crayon.wink = true` makes it wink).
- **Explosions.** `crayon.burst()` draws a kid's spiky explosion: red, orange and yellow star scribbles that pop and wobble.
- **Quality.** It drops its internal resolution automatically if the frame rate falls, and a toggle key switches it on and off.

`$ARGUMENTS` may name the toggle key (for example `Y` or `F3`). Default: `K`.

## 0. Check the engine

Look at `package.json`, imports and project files.

- **three.js** (including React Three Fiber, Threlte or TresJS on top of three): continue below.
- **Anything else** (Unity, Godot, Unreal, Babylon.js, PlayCanvas, Bevy, a 2D engine): do not edit code. Read [engines.md](engines.md) and give the user the recipe for their engine, adapted to what you see in their project. Then stop.

## 1. Read the game first

Find and note:

1. Where `WebGLRenderer`, `Scene` and the main camera are created, and where `renderer.render(scene, camera)` (or an `EffectComposer`) is called.
2. How objects are named or built: mesh names, parent groups, factory functions, GLTF node names. You will colour by role.
3. Visual effects: explosions, particles, smoke, flashes. Note the spawn functions and how they fade.
4. The keys the game already uses. The toggle key must be free; if `K` is taken, pick a free one and tell the user.
5. The main sun light (`DirectionalLight`). Crayon-mode turns on cast shadows from it so they can be hatched.

## 2. Take the "before" screenshot

Use [scripts/shoot.mjs](scripts/shoot.mjs). It opens the game in headless Chrome on a virtual clock. The game advances exactly the time you ask for, and `Math.random` is seeded, so before and after match frame for frame. Random-driven extras like camera shake can still differ slightly, because new objects use up random numbers.

```bash
# once, if Playwright is missing (it uses the installed Google Chrome when there is one):
npm i -D playwright            # and, only if Chrome is not installed: npx playwright install chromium
# start the dev server in the background on a free port (e.g. npx vite --port 5400 --strictPort), then:
mkdir -p crayon-shots
node "${CLAUDE_SKILL_DIR}/scripts/shoot.mjs" --url "http://localhost:PORT/" --out crayon-shots/before.png --t 2
```

- **Sun placement.** The sun sits in a top corner of the screen, behind everything. In tall or portrait views a big character's head may cover it; switch `sunCorner` if so.
- **Pick a good moment.** It should show the game at its best: characters on screen and moving, the boss visible, an effect going off. Try a few `--t` values and keep the best. Use a demo or attract mode, URL flags, or `--keys "0.2:KeyW:down,1.0:Space,1.4:KeyE"` to play it.
- **URL flags.** Add the game's own flags (a demo mode, `?capture` to hide the HUD); when combining flags use `&`, e.g. `?demo&capture&crayon=0`.
- **Sizes.** Stills default to 960x540 and GIFs to 480 px wide.
- **Errors.** The script prints page errors, console errors and warnings (WebGL ones included) and failed requests. Their absence means a clean run.
- **Keep the command fixed.** Use exactly the same command for the after shot.
- **Reloads.** The script reloads the page once before shooting, so a dev server re-optimising new imports can't spoil the shot.
- **Look at it.** Look at `before.png` yourself before you move on.

## 3. Install and wire it up

Copy `"${CLAUDE_SKILL_DIR}/crayon.js"` into the project's source folder, e.g. `src/crayon.js`. It only imports `three`.

```js
import { CrayonMode, CRAYONS as C } from './crayon.js';                  // C is for colorFor (step 4)

const crayon = new CrayonMode(renderer, scene, camera, { colorFor });   // after renderer, scene, camera exist
if (new URLSearchParams(location.search).get('crayon') !== '0') crayon.enable();
crayon.bindKey('KeyK');                                                 // the toggle key
if (new URLSearchParams(location.search).has('fps')) crayon.showFps();

// in the loop, replace  renderer.render(scene, camera)  with:
crayon.render(scene, camera);
```

- **EffectComposer:** while crayon is on, call `crayon.render(scene, camera)` instead of `composer.render()`. Bloom and glow don't belong in a crayon drawing. Keep the composer for when it is off.
- **React Three Fiber:** create it with `useThree()`, then `useFrame(() => crayon.render(scene, camera), 1)`, which takes over rendering.
- **New meshes:** these are converted on the frame they first render. Call `crayon.convert(obj)` to do it at spawn time if you want.
- **Hidden things:** while crayon is on, these are hidden during the crayon pass because they can't be drawn in crayon: `Points`, `Line`s, `Sprite`s, custom `ShaderMaterial`s (sky domes, water), additive glows, anything your `skip: (obj) => …` returns true for, and `scene.background` (the page draws the sky). Swap sprites and points for meshes if they matter.
- **See-through and fading things:** a kid either draws the smoke or doesn't. Transparent meshes are drawn solid while their opacity is at least 0.35, then disappear. Crayon follows the opacity whether the game fades `mesh.material` or keeps its own reference to the original material. If a fade looks abrupt, shrink the mesh as it fades.

## 4. Colour it the way a kid would

Write `colorFor(mesh, originalMaterial)`, returning a hex colour or `null`. Whatever you return is snapped to the nearest crayon. `null` keeps the game's own colour, snapped (grey parts get a random bright crayon). Decide by name, parent group or factory. Most prototypes are grey, and this is where it becomes a drawing. Kid logic, using the `CRAYONS` names:

| Thing | Crayon |
|---|---|
| Grass, leaves, the ground | `green` |
| Sky, water, windows | `skyBlue` (water can be `blue`) |
| Dirt, paths, sand | `tan`; tree trunks, doors, fences `brown` |
| House walls | one loud colour each: `yellow`, `pink`, `skyBlue`, `orange`; roofs `red`, `blue`, `brown`, `violet` |
| Hero | a bright crayon (`orange`, `pink`, `red`), `white` eyes, `indigo` pupils, `brown` shoes |
| Monster / dragon | `green` or `violet` body, `yellow` belly, `white` teeth and horns, `red` mouth, `orange` spikes. Pick the body colour that stands out from the ground |
| Metal, stone | `grey` |
| Fire, explosions | `red`, `orange`, `yellow` |

The 16 crayons: `red orange yellow green darkGreen skyBlue blue indigo violet pink peach tan brown darkBrown grey white`. Keep neighbours different and the hero the brightest thing on screen. When many meshes share a name, pick by their parent group:

```js
const WALLS = [C.yellow, C.pink, C.skyBlue, C.orange];
function groupIndex(mesh, name) {          // 0, 1, 2… for each group of that name, e.g. each house
  let g = mesh.parent;
  while (g && g.name !== name) g = g.parent;
  return g && g.parent ? g.parent.children.filter((c) => c.name === name).indexOf(g) : 0;
}
// in colorFor:  if (mesh.name === 'house-walls') return WALLS[groupIndex(mesh, 'house') % WALLS.length];
```

Textured or vertex-coloured models are snapped per pixel.

## 5. Effects

Explosions should look like a kid drew "BOOM". Keep the trigger, sound, damage and shake. While `crayon.enabled`, add a burst and drop the original effect's flash, fireball and glow; debris and smoke meshes are optional (see below):

```js
function explode(pos) {
  if (crayon.enabled) {
    crayon.burst(pos.clone().add(new THREE.Vector3(0, 1, 0)), { size: 1 });
    spawnOriginalExplosion(pos, { flash: false });  // or skip it entirely
  } else {
    spawnOriginalExplosion(pos);
  }
}
```

- **Shape and placement:** `burst` is a spiky red/orange/yellow star scribble that always faces the camera and is centred on the position you give, so lift it about 1 unit off the ground.
- **Options:** `size` (1 is about 3 m across) and `life` (seconds, default 1.1).
- **Colours:** it keeps its own colours (`colorFor` is not applied to it).
- **Debris and smoke:** opaque debris and smoke from the original effect are drawn in crayon automatically. Keep them only if they read well next to the star; if they clutter it (rocks sitting inside the star at the screenshot moment), give the game's effect a way to skip them while crayon is on. Crayon bursts still playing when crayon is turned off are removed by `disable()`.

## 6. Options

| Option | Default | What it does |
|---|---|---|
| `strokeSize` | 1 | Stroke spacing (1 = 9 px at 1080p, chunky enough for a phone) |
| `lineWidth`, `wobble` | 1, 1 | Outline thickness and wobble |
| `spill` | 1 | How far colour goes outside the lines |
| `hatch` | 1 | Shadow hatching strength |
| `boilFps` | 12 | How often lines and strokes are redrawn |
| `sky` | true | Scribbled blue sky where nothing is drawn |
| `sun`, `sunFace`, `sunCorner` | true, true, `'right'` | The crayon sun, its smiley face, and which top corner |
| `shadows` | true | Cast shadows from the main sun light, drawn as hatching |
| `quality` | `'auto'` | `'auto'` drops internal resolution below ~55 fps; or `'high'`, `'medium'`, `'low'` |
| `clock` | `performance.now` | `() => seconds`, for replays or frame-exact video capture |

`crayon.wink = true` makes the sun wink. `crayon.sunOverride = { x: 0.5, y: 0.3, size: 0.15 }` places and sizes the sun yourself (screen fractions, y from the top), e.g. for a cutscene; `null` puts it back in its corner.

## 7. Take the "after" shots and look at them

Run exactly the same command as the before shot, then a 4-second GIF with a contact sheet of its frames:

```bash
node "${CLAUDE_SKILL_DIR}/scripts/shoot.mjs" --url "http://localhost:PORT/" --out crayon-shots/after.png --t 2
node "${CLAUDE_SKILL_DIR}/scripts/shoot.mjs" --url "http://localhost:PORT/" --gif crayon-shots/after.gif --sheet crayon-shots/after-sheet.png --t 1 --seconds 4 --fps 12
for f in before after; do ffmpeg -y -loglevel error -i crayon-shots/$f.png -vf scale=360:-1 crayon-shots/$f-phone.png; done
```

Open `before.png`, `after.png`, both `-phone.png` copies and `after-sheet.png` with the Read tool. The phone copies are 360 px wide, which is how most people will see it. The Read tool shows one frame of a GIF; the sheet shows 12. The after shot must obviously look like a kid's crayon drawing at phone size, and better and funnier than the before. Check:

- Strokes are visible, colours are crayon-box bright, paper shows through, and the outlines are dark, wobbly and not black.
- Colour goes over the lines. The sky is scribbled blue and the sun smiles.
- Characters and the boss read clearly (faces visible, not lost in hatching). Nothing is missing, black or flickering, and there are no stray lines across flat ground.
- In the sheet, outlines and strokes differ from frame to frame (the boil), and effects pop.

If it isn't there yet, fix it and shoot again. Common fixes:

- Dull or samey colours: rework `colorFor`.
- Strokes too fine on a small screen: `strokeSize: 1.3`.
- Lines too thin: `lineWidth: 1.3`.
- Too much hatching on a character: `hatch: 0.7`, or brighten the light.

## 8. Check the frame rate

```bash
node "${CLAUDE_SKILL_DIR}/scripts/shoot.mjs" --url "http://localhost:PORT/" --perf 6 --size 1920x1080
node "${CLAUDE_SKILL_DIR}/scripts/shoot.mjs" --url "http://localhost:PORT/?crayon=0" --perf 6 --size 1920x1080
```

This prints the uncapped frame rate with crayon on and off. 60 fps needs under 16.7 ms per frame; leave plenty of headroom, because a normal laptop GPU can be several times slower than yours. For reference, the page pass costs about 3 ms at 1080p on an Apple M4. `quality: 'auto'` also drops the internal resolution to 80%, then 66%, in a real browser if it can't keep up, and logs `[crayon] …`.

## 9. Show the user

Show `crayon-shots/before.png` and `crayon-shots/after.png` (and the GIF), say which key toggles crayon, and list anything that was hidden or left alone (custom shaders, sprites, points).
