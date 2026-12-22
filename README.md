# Winterlight

A live wallpaper: an endless, slow walk along a snowy forest trail at night, sparsely dressed for Christmas with warm-white string lights and decorated trees. It is rendered in real time with Three.js (r170) and lit by global illumination that is path traced on the GPU and baked as the trail is built.

## Running it

The page is made of ES modules, so it has to be served over http rather than opened as a file. The included server turns caching off, so a reload always picks up edits:

```bash
python3 tools/serve.py
```

Then open `http://localhost:8766`.

| Input | Action |
| --- | --- |
| Mouse movement | Turns your gaze gently toward the pointer |
| Click a tree | A branch lets go of its snow |
| Click the open sky | A shooting star |
| Double-click, or `F` | Toggles full screen |
| `Space` | Pauses the walk |

| Page option | Effect |
| --- | --- |
| `?seed=N` | Grows a different forest |
| `?villages` | Puts village clearings (placeholders for now) between stretches of forest |
| `?s=N` | Starts N metres along the trail |
| `?speed=N` | Walks at N m/s (default 1.1) |
| `?notitle` | Skips the title |
| `?freeze` | Holds still, for screenshots |
| `?look=yaw,pitch` | Turns the view by that many degrees, for screenshots |
| `?diag` | Logs start-up timings and long frames to the console and `window.__diag` |

## How the trail is put together

The trail is a chain of **sections** laid along one continuous centreline (`src/track.js`). Distance along the trail is `s` and the sideways offset is `lat`. The ground and the trail are pure functions of `(s, lat)`, and trees are scattered on a grid keyed to absolute cells, so sections meet without seams.

Each section type is declared in `src/sections/index.js` with a class, a length and a **style**: trail width, how much it winds, how hilly it is, tree density, the width of any clearing, and how much decoration it carries. The track blends styles over 30 m either side of each seam, so the path, the ground and the forest ease from one kind of place into the next.

Villages slot in through this mechanism. `VillageSection` (`src/sections/village.js`) is a placeholder whose style already asks for a wider, straighter, flatter road and a 32 m clearing. The forest on either side thins out to make room for it. Building the village itself means filling that clearing in its `build()`.

## Trees

Each spruce (`src/world/trees.js`) is a stack of loose whorls of drooping boughs. Up close, a bough is a thin limb carrying up to 18 separate sprigs, with a few more hanging beneath it. Each sprig is its own small card, bowed and turned a little differently from its neighbours and cut out by a needle texture, so needles stay at a believable size and a bough has depth. Snow lies along the limb and out along the sprigs like fingers, and a finer dusting is drawn into the texture. A dark core with a ragged rim hides the sky near the trunk.

Farther off, a bough is one card carrying a drawing of the same limb, with the same sprigs in the same places (`BOUGH` is the shared plan). Both drawings are made once at start-up, in one texture. The cards use alpha to coverage, so their edges stay fine under multisampling.

There are five levels of detail. Every level has the same boughs in the same places, so a tree keeps its outline as it changes level:

- **Full, within 14 m.** Separate sprigs in two segments, the limbs' wood, and the roundest snow. About 39,000 to 89,000 triangles a tree.
- **Near, to 30 m.** The same sprigs, flat, with lighter snow. Under 40% of the triangles. The small filler sprays draw in toward the trunk, out of sight, between 18 m and 28 m.
- **Middle, to 60 m.** One card per bough, and no fillers.
- **Light, to 100 m.** Fewer vertices again.
- **Lightest, beyond 100 m.** One clump of snow per bough.

Five times a second, each section sorts its trees between the levels by distance, with 1 m of hysteresis so a tree near a boundary does not flip back and forth. It leaves out trees outside the view. A tree that changes level dissolves from one level's geometry to the other's over 0.6 s. For that time it is drawn at both levels, with complementary patterns of dropped pixels. Between 112 m and 130 m, trees dissolve into the fog the same way, and beyond that they are not drawn at all.

## Undergrowth, birches and lanterns

`src/world/flora.js` builds what stands between the spruces, and `scatterFlora` in `src/sections/base.js` places it:

- **Frosted shrubs.** Fans of curved cards cut out by a twig texture, thickest along the edge of the trail.
- **Birches.** Pale, leaning stems with dark flecks, whose limbs end in the same frosted twigs. They grow in loose groups.
- **Boulders.** Each has a pillow of snow on top.
- **Lanterns.** Posts beside the trail, up to two per section. Each lantern is a light source in the bake.

These use the spruce shader, so they take the same baked light. Apart from the lantern flames, they are not in the bake's scene model, so they cast no baked shadows.

## Ground snow

The snow is modelled on photographs of real trails and on how wind moves snow. Shapes down to about half a metre are real geometry, so the baked light and shadows follow them.

**The trail** (`src/track.js`). `edgeDist(s, lat)` gives the distance to the trail's edge, which wanders, bulges and breaks up differently on each side. The floor is sunken and trampled. Its walls are steep in places and slumped in others, with broken heaps and loose clods along them.

**Wind** (`windAt(s)`). Each stretch is more or less exposed, from 0 (sheltered) to 1 (windswept). The wind keeps one compass direction, so which bank it crosses first depends on where the trail is heading.

- **Sheltered stretches.** Soft lumps, and pits where snow has dropped from the branches.
- **Exposed stretches.** Snow waves with crisp crests, ripples, and crust cut into low steps. The upwind bank grows a sharp lip and the downwind one is packed into a ramp.
- **Drifts across the trail.** Tongues creep out from the upwind bank, with a long gentle back and a short steep face. They bury the footprints, and some reach right across.

**Around things** (`Section.driftAround`). Conifers have a hollow around the trunk and a lumpy ring where the branches shed snow. Boulders, shrubs and posts gather a mound and trail a tapering tail downwind, with a hollow scoured in front of the solid ones. All of it is stronger where the wind is.

**Fine detail** (the ground shader in `src/world/kit.js`). Old dents trodden into each other, fresher boot prints from three walkers, crumbs, a sled's runner grooves now and then, and grain. It is a height field that bends the normal, and each kind of detail fades out as it shrinks toward a pixel. Its random numbers come from two small textures, because hashing them made the shader much slower.

**Light.** Lying snow is matt. The shading wraps a little past the terminator, as light does in snow, and brightens slightly toward the moon. The only sparkle is the glints of single crystals.

The camera follows `walkH`, the ground evened out over a stride or two, so it does not jolt over the bumps. New sections are built about 2 ms at a time over many frames.

## Lighting

There are no real-time lights. Each section is lit by `src/gi.js`, which path traces it on the GPU once the next section exists, in slices across frames:

- **Scene model.** A top-down map of the ground, plus the foliage of every nearby tree as a participating medium (a 0.5 m voxel grid that follows the terrain). The bulbs act as point lights, with the sky and the moon around them.
- **Ground lightmap.** It is laid out along the trail, at 0.2 m near the path. It stores sky, bulb and bounce irradiance, plus moon visibility.
- **Probe grid.** A 1 m grid that follows the terrain, for trees and ornaments. It stores mean radiance plus its directional (first-order spherical harmonic) term, and moon visibility.
- **Bounces.** The bake runs three passes, and each pass feeds the previous pass's results back in where a ray lands on snow or in branches. The final image therefore carries three bounces off the snow and the foliage.

The moon is stored as visibility, not light, so materials can apply it with their own per-pixel normals and footprints and snow clumps still catch it. Sections are built 340 m ahead and stay hidden until their bake is finished, and fog hides everything beyond about 180 m.

Each pass is traced in slices of 2 rays per texel across the whole target, added together, rather than all rays for a few rows at a time. Each draw then has many short-lived pixels, which keeps the GPU busy without any one draw running long. While idle, the baker learns the display's usual frame interval, and while baking it takes only as much work as keeps frames close to it. It caps its pace at about 5 s per section, and lifts the cap only if an unbaked section gets within 200 m.

Measured on an Apple M1 Max in headless Chrome, on a 60 Hz clock:

| | Before the drifts | Before the mist and undergrowth |
| --- | --- | --- |
| GPU time per frame, 1656 × 1626 | 4.9 to 5.2 ms | 4.8 to 5.2 ms |
| GPU time per frame, 3024 × 1964 | 8.9 to 9.4 ms | 9.8 to 10.5 ms |

The two versions were timed in turn, twice each. While the laptop is busy or throttled, readings can be two or three times higher.

The drifts and the new trail have only been timed while the GPU was busy with other work. Run in turn with the version before them at 1656 × 1626, they made a frame up to about 20% slower, and typically about 10%. The later rebuild of the trees draws around a million more triangles a frame, but its GPU time, also measured on a busy machine, was within the noise. The table needs repeating on an idle machine.

- **Walking.** Over 40 s at 1600 × 900 and twice the usual speed, with sections baking along the way, no frame in 2,400 took longer than 20 ms.
- **High refresh rates.** At 3024 × 1964 a frame takes longer than the 8.3 ms that 120 Hz allows, so expect 60 Hz there. The walk has not been timed on a 120 Hz display since these changes.

## Mist, bloom and sky

- **Mist** (`src/post.js`). At a quarter of the resolution, each view ray is marched through the air, picking up the light the baker stored in the probe grids. The halo round a lit tree and the shafts of moonlight between trunks are therefore the path-traced light itself. `MIST` in `src/config.js` sets how thick it is. The scene's own fog still does the dimming with distance.
- **Bloom** (`src/post.js`). A chain of half-size copies, blurred on the way down and up. It replaces Three's `UnrealBloomPass`, whose glows came out square.
- **Sky** (`src/world/sky.js`). Fine stars, a faint Milky Way, drifting cloud lit by the moon, the moon, and snowy mountains above a dark treeline. A shooting star crosses now and then.
- **Falling snow** (`src/world/snowfall.js`). Most flakes are ragged clumps of crystals and a few are single six-armed crystals, drawn once at start-up (`src/world/flakes.js`). They turn over as they fall, with the big clumps dropping fastest, and ride a wind that gusts, stronger where the trail lies open. Each is drawn out slightly along its path, and those right by the lens are out of focus. A small dense box of flakes surrounds the camera, inside a large sparse one. Every flake reads the baked light where it is, so it turns gold near a lit tree. Now and then a branch sheds its snow.

## Files

| Path | Contents |
| --- | --- |
| `index.html` | The page, the title and the import map |
| `src/main.js` | Renderer, camera rig, start-up, main loop, adaptive resolution |
| `src/track.js` | Centreline, section plan, style blending, ground height, rebasing |
| `src/gi.js` | The GPU path tracer and bake queue |
| `src/post.js` | Lit mist, bloom, tone mapping, vignette and grain |
| `src/sections/` | Section types: the base class, forest and the village placeholder |
| `src/world/trees.js` | The procedural snow-laden spruce and its needle textures |
| `src/world/flora.js` | Shrubs, birches, boulders, lantern posts and the twig texture |
| `src/world/decor.js` | Bulbs, lanterns, string lights, garlands, decorated trees, ornaments and stars |
| `src/world/kit.js` | Shared materials and shaders (trees, ground snow and trail, bulbs, haze) |
| `src/world/sky.js` | Stars, the Milky Way, cloud, the moon, shooting stars and mountains |
| `src/world/flakes.js` | The snowflake drawings |
| `src/world/snowfall.js` | Falling snow, and the snow shed by branches |
| `tools/serve.py` | The development server, with caching off |
