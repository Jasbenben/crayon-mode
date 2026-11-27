# crayon-mode in other engines

`crayon.js` is three.js only. For other engines, don't rewrite the user's code. Give them this recipe, adapted to their project (name their real materials, cameras and effects). The look is always the same two steps:

**A. Scene pass into two buffers.** Each object writes its flat albedo (snapped to the 16 crayons below), how directly lit it is (0–1, including cast shadows), its view-space normal and an object id.

**B. One full-screen "page" pass:**

1. Off-white paper `#fbf6e9` with value-noise grain.
2. Read the fill 4–8 px away from the current pixel (low-frequency noise plus a fixed offset), so colour spills past the outlines.
3. Snap the fill to the nearest crayon. Draw wax strokes: rotate screen coordinates by a per-object angle (20–70°, either direction), make rows 9 px apart (at 1080p), wobble each row with noise, vary pressure along it, and erase where the paper's tooth (high-frequency noise) is deep.
4. Where the light is below 0.6, add hatching strokes at another angle in the object's dark crayon. Below 0.3, add a second, cross-hatched layer.
5. Where nothing was drawn (sky), add near-horizontal blue scribbles that fade out from the top of the screen to bare paper around the middle.
6. Outlines: offset the lookup with noise (±4 px) that re-rolls 12 times a second. Find edges from the inverse-depth second difference, normal creases (dot < 0.78) and object-id changes, with a width that varies 2–4 px. Draw them in the dark crayon of the nearest object (dark brown for warm colours, dark green for greens, indigo for the rest), broken up by paper grain. Never black.
7. A sun in the top corner: a yellow scribbled disc, an orange rim, 11 wiggly orange rays and a smiley face (two dots and an arc), drawn only on sky.

The 16 crayons (sRGB): red e63b2e, orange f7882f, yellow fcd535, green 3aa64c, darkGreen 1e6a3c, skyBlue 58b9ec, blue 2f62d3, indigo 2c2a6b, violet 8c55c6, pink f37fb0, peach f8c79c, tan d9a467, brown 8b5433, darkBrown 4b2d1f, grey 9c9aa3, white fbf8f2.

The page pass in [crayon.js](crayon.js) (`POST_FRAG`) is plain GLSL and ports almost line for line to HLSL, Godot shading language or WGSL.

## Unity (URP)

- **Scene pass:** set every renderer to an Unlit Shader Graph (or a small HLSL shader) that outputs the snapped albedo plus a light term computed from `GetMainLight()` (`saturate(dot(N, L)) * shadowAttenuation`). Render normals and ids with a Renderer Feature that draws the opaque layer a second time with an override material writing `normalVS * 0.5 + 0.5` and a per-renderer id (set through a `MaterialPropertyBlock`). URP's `_CameraNormalsTexture` from the Depth Normals prepass also works for normals.
- **Page pass:** a Full Screen Pass Renderer Feature with a Fullscreen Shader Graph, or an HLSL port of `POST_FRAG`. Feed it the albedo/light target, the normals/id target and `_CameraDepthTexture`, and set `_Tick` from a script every 1/12 s.

## Godot 4

- **Scene pass:** a spatial `ShaderMaterial` with `render_mode unshaded` that writes the snapped albedo, with the light term computed in `light()` into a varying, or simply `ALBEDO` with a `light()` that writes `DIFFUSE_LIGHT`.
- **Page pass:** a full-screen `MeshInstance3D` quad (or a `CompositorEffect` in 4.3+) that reads `hint_screen_texture`, `hint_depth_texture` and `hint_normal_roughness_texture`. Use the object's albedo hue as a stand-in for the id if you don't render ids. Port `POST_FRAG` into its `fragment()`.
- `RenderingServer.global_shader_parameter_set("crayon_tick", tick)` drives the 12 fps boil.

## Unreal Engine 5

- **Scene pass:** keep the materials but snap Base Color to the palette in a Material Function, and give every material the same Custom Stencil-free setup.
- **Page pass:** a Post Process Material (Blendable Location: Before Tonemapping). Read SceneTexture:BaseColor (the albedo), WorldNormal and SceneDepth from the GBuffer. Compute "light" as `luminance(PostProcessInput0) / luminance(BaseColor)`, and use CustomDepth/Stencil for object ids. Port `POST_FRAG` into a Custom HLSL node.
- Set the tick from a Material Parameter Collection on a 1/12 s timer.

## Babylon.js

- **Scene pass:** a `GeometryBufferRenderer` (normals, depth) plus a `ShaderMaterial` or `CustomMaterial` that outputs the snapped albedo and light into a `MultiRenderTarget`.
- **Page pass:** a `PostProcess` with the ported fragment shader.

## PlayCanvas

- Render the albedo/light and normal/id targets with a camera layer of override materials, then draw the page pass as a post effect (`pc.PostEffect`) with the ported shader.

## 2D engines (Phaser, PixiJS, Godot 2D, Unity 2D)

2D is easier: there's no depth.

- Render the game to a texture. In a full-screen filter, snap colours to the crayon box and draw the wax strokes (one angle per sprite, using a per-sprite tint channel or a second id render).
- Outline the sprites with an alpha-edge filter, then offset the fill sample a few pixels to colour outside the lines.
- Add paper grain, a scribbled sky band and the smiling sun as filters or overlay graphics drawn with the same stroke function.
- Re-roll the wobble 12 times a second.
