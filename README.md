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

Each spruce (`src/world/trees.js`) is a stack of whorls of separate drooping branches. A branch is a spray of needles, which is a card cut out by a needle texture drawn once at start-up, with a few rounded clumps of snow lying along its top that stop short of the tip. A dark core inside the crown hides the sky near the trunk. The gaps between branches toward the outside stay open, which gives the silhouette its ragged edge. The needle cards use alpha to coverage, so their edges stay fine under multisampling.

There are four levels of detail. Every level has the same branches in the same places, so a tree keeps its outline as it changes level. The lower levels draw each branch and clump of snow with fewer vertices:

- **Full, within 28 m.** It adds small filler sprays between the branches. These draw in toward the trunk, out of sight, between 17 m and 26 m.
- **Middle, to 60 m.** It has no filler sprays.
- **Light, to 100 m.** It draws each branch and clump with fewer vertices again.
- **Lightest, beyond 100 m.** It draws one clump of snow per branch.

Five times a second, each section sorts its trees between the levels by distance, with 1 m of hysteresis so a tree near a boundary does not flip back and forth. It leaves out trees outside the view. A tree that changes level dissolves from one level's geometry to the other's over 0.6 s. For that time it is drawn at both levels, with complementary patterns of dropped pixels. Between 112 m and 130 m, trees dissolve into the fog the same way, and beyond that they are not drawn at all.

## Ground snow

The ground strip has the shape of the land, with the trodden trail, its banks, and drifts (`src/track.js`). The ground shader adds finer detail as a height field and shades it by bending the normal:

- **Everywhere.** Soft drifts, wind ripples and fine grain, laid out in world space. They repeat every 256 m, so they line up again after the scene is recentred.
- **On the trail.** Boot prints from five walkers of different ages, overlapping and some going each way. Each print has snow pushed up around it, and its inside is darker. Between the prints lies lumpy packed snow, along with a sled's two runner grooves, which come and go. All of this repeats over exactly 4096 m along the trail, so sections meet without seams.

Each kind of detail fades out as it shrinks toward a pixel, so distant snow stays calm. The baked sky light is reduced on detail that faces away from the sky, so the snow keeps its relief in the shade. Toward the moon, the snow has a broad gloss that shows most at low angles.

## Lighting

There are no real-time lights. Each section is lit by `src/gi.js`, which path traces it on the GPU once the next section exists, in slices across frames:

- **Scene model.** A top-down map of the ground, plus the foliage of every nearby tree as a participating medium (a 0.5 m voxel grid that follows the terrain). The bulbs act as point lights, with the sky and the moon around them.
- **Ground lightmap.** It is laid out along the trail, at 0.2 m near the path. It stores sky, bulb and bounce irradiance, plus moon visibility.
- **Probe grid.** A 1 m grid that follows the terrain, for trees and ornaments. It stores mean radiance plus its directional (first-order spherical harmonic) term, and moon visibility.
- **Bounces.** The bake runs three passes, and each pass feeds the previous pass's results back in where a ray lands on snow or in branches. The final image therefore carries three bounces off the snow and the foliage.

The moon is stored as visibility, not light, so materials can apply it with their own per-pixel normals and footprints and snow clumps still catch it. Sections are built 340 m ahead and stay hidden until their bake is finished, and fog hides everything beyond about 180 m.

Each pass is traced in slices of 2 rays per texel across the whole target, added together, rather than all rays for a few rows at a time. Each draw then has many short-lived pixels, which keeps the GPU busy without any one draw running long. While idle, the baker learns the display's usual frame interval, and while baking it takes only as much work as keeps frames close to it. It caps its pace at about 5 s per section, and lifts the cap only if an unbaked section gets within 200 m.

Measured on an Apple-silicon laptop at 120 Hz, before the current trees went in:
- **Start-up.** The page shows after about 2.5 s, behind the title.
- **Idle.** Frames have a median of 8.3 ms and a 99th percentile of 10.2 ms.
- **Baking.** At the 99th percentile, frames are 10.3 ms, about the same as idle. Under 1% of baking frames miss a single refresh.

Since then, the trees and the ground snow have been rebuilt. They were timed back to back against the old versions on the same laptop, while its GPU was running slowly and readings varied by several milliseconds between runs. The trees cost about the same as before, about 3.5 ms in that state. The rest of the frame, ground included, came within about 0.5 ms of before. Frame pacing while walking has not been measured again.

## Files

| Path | Contents |
| --- | --- |
| `index.html` | The page, the title and the import map |
| `src/main.js` | Renderer, camera rig, start-up, main loop, adaptive resolution |
| `src/track.js` | Centreline, section plan, style blending, ground height, rebasing |
| `src/gi.js` | The GPU path tracer and bake queue |
| `src/post.js` | Bloom, tone mapping, vignette and grain |
| `src/sections/` | Section types: the base class, forest and the village placeholder |
| `src/world/trees.js` | The procedural snow-laden spruce and its needle texture |
| `src/world/decor.js` | Bulbs, string lights, garlands, decorated trees, ornaments and stars |
| `src/world/kit.js` | Shared materials and shaders (trees, ground snow and trail, bulbs, haze) |
| `src/world/sky.js` | Stars, the Milky Way and the distant ridge |
| `src/world/snowfall.js` | Falling snow |
| `tools/serve.py` | The development server, with caching off |
