# crayon-mode

**A Claude Code skill that makes your three.js game look like a five-year-old drew it in crayon.**

![Before: a plain grey three.js game. After: the same game as a kid's crayon drawing](examples/before-after.gif)

## Install

```bash
npx skills add Jasbenben/crayon-mode
```

## Use

In your game's folder, start Claude Code and type:

```
/crayon-mode
```

Claude reads your game and drops in [`crayon.js`](skills/crayon-mode/crayon.js), which does the following:

- Every colour snaps to a 16-colour crayon box, picked with kid logic: grass is green, the sky is blue.
- Surfaces fill with waxy diagonal scribbles: a different stroke angle per object, uneven pressure, and paper grain showing through.
- Outlines are wobbly dark crayon (never pure black) that re-draws 12 times a second, like a flipbook.
- The colouring goes outside the lines. On purpose.
- Shadows become scribbled hatching, and the sky becomes scribbled blue.
- There's a sun with a smiley face in the corner. Obviously. (`sunFace: false` takes the face off.)
- Everything is generated in shaders, with no image files.

Claude then takes a before and after screenshot and shows you both. Press **K** (or the key you chose) to toggle crayon on and off. Crayon stays at 60 fps: it measured 213 fps at 1080p on an Apple M4, and it lowers its internal resolution by itself on slower machines.

Not using three.js? Claude explains how to get the same look in Unity, Godot, Unreal, Babylon.js, PlayCanvas or a 2D engine instead ([engines.md](skills/crayon-mode/engines.md)).

| Before | After |
|---|---|
| ![before](examples/before.png) | ![after](examples/after.png) |

Sister skill: [clay-mode](https://github.com/Jasbenben/clay-mode) turns your game into stop-motion clay.

MIT licensed.
