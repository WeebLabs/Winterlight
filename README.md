# Winterlight

A live wallpaper: an endless, slow walk along a snowy forest trail at night, sparsely dressed for Christmas with warm-white string lights and decorated trees. It is rendered in real time with Three.js (r170) and lit by global illumination that is path traced on the GPU and baked as the trail is built.

**[Open the live demo](https://weeblabs.github.io/Winterlight/)**

Be sure to stop by the [Weeb Labs Discord server](https://discord.gg/RCyqxAQ5xS), where you'll find plenty of impassioned nerbs sharing their creations and offering a helping hand!

![A walk through snowy woods at night: lamplit stone bridges, a bandstand between glowing Christmas trees, a fox crossing the trail, a candlelit shrine and a village](media/walk.gif)

*Scenes from several forests, at normal walking speed, in the Slate evening colour grade.*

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
| `Space` | Pauses the walk, and its sound |
| Any click or key | Starts the sound (browsers do not allow it sooner) |
| `S` | Turns the sound on or off |
| Up and down arrows | Change the volume |
| `,` or the button in the corner | Opens the settings |

| Page option | Effect |
| --- | --- |
| `?seed=N` | Grows a different forest |
| `?villages` | Reaches the first village after 100 m of forest |
| `?novillages` | Forest all the way |
| `?s=N` | Starts N metres along the trail |
| `?speed=N` | Walks at N m/s (default 1.1) |
| `?notitle` | Skips the title |
| `?freeze` | Holds still, for screenshots |
| `?look=yaw,pitch` | Turns the view by that many degrees, for screenshots |
| `?sound` | Starts the sound without waiting for a click, where the browser allows it |
| `?nosound` | No sound at all |
| `?grade=ID` | Starts with that colour grade (`slate`, the default, `winterlight`, `golden`, `rose`, `violet`, `teal`, `forest`, `postcard`, `deep`) |
| `?meet=KIND` | Meets a `fox`, `deer`, `hare` or `owl` as soon as it can |
| `?diag` | Logs start-up timings and long frames to the console and `window.__diag` |

## Settings

Move the mouse and a button appears in the bottom right corner. It opens a panel (`src/settings.js`) with:

- **Colour grade.** Nine of them, each shown on the view as it is now. Slate evening is the default.
- **Picture.** Brightness, contrast, colour, warmth, glow, film grain and resolution. Left on Automatic, the resolution drops only when frames take too long.
- **Falling snow.** How much there is, how bright and how large the flakes are, and how much they glow near lights.
- **The walk.** Pace, wind, mist, and how often animals are met.
- **Sound.** On or off, and the volume.

What you choose is remembered between visits. Reset puts everything but the sound back. `?freeze` ignores the remembered settings, so screenshots always come out the same.

## Colour grades

A grade (`src/grade.js`) sets the exposure and contrast, and says what colour the moonlight and the lamplight should look. Nearly everything in the scene is lit by a mixture of those two, so one colour matrix takes both to their new colours and every mixture follows.

Each grade was fitted to the reference pictures. A set of 11 views of the walk was graded, and the numbers were adjusted until the views matched a picture's spread from dark to light, and the average colour of its blues and its golds at each brightness. The fit pulls gently toward the original look, so a picture with no moonlight or no lamplight in it cannot push the other too far. The one called Winterlight was fitted to the four pictures that look most like photographs. The default is Slate evening, a softer look with gentle contrast.

## How the trail is put together

The trail is a chain of **sections** laid along one continuous centreline (`src/track.js`). Distance along the trail is `s` and the sideways offset is `lat`. The ground and the trail are pure functions of `(s, lat)`, and trees are scattered on a grid keyed to absolute cells, so sections meet without seams.

Each section type is declared in `src/sections/index.js` with a class, a length and a **style**: trail width, how much it winds, how hilly it is, tree density, the width of any clearing, and how much decoration it carries. The track blends styles over 30 m either side of each seam, so the path, the ground and the forest ease from one kind of place into the next.

The trail reaches its first village after 200 or 300 m, and then another after every three to five stretches of forest.

## Villages

A village (`src/sections/village.js`) asks the track for a wider, straighter, flatter road and a 32 m clearing, and the forest on either side thins out to make room. Its `build()` fills the clearing: an arch over the road at each end, two loose rows of houses with paths, fences, lit trees and snowmen, and halfway along a square with a church, a great tree, market stalls and a well. Every village is laid out afresh from its section's seed.

The houses and the church are in `src/world/buildings.js`, and the smaller things in `src/world/props.js`. `src/world/shape.js` is the workshop they are made in: boxes, bars and sheets of snow. Each is built once, at start-up, and instanced. `Decor.prop` places one, with its lamps, its strings of lights, its smoke, and its box in the bake.

- **Windows** look into a room behind them. The shader follows the line of sight to the room's walls, and draws curtains, frost, and on the sill an arch of candles, a paper star or a small tree.
- **Around a house** the ground is made level, and snow banks against the walls, deeper out of the wind (`Section.driftHouse`). Logs are stacked by a side wall, a barrel stands at a corner and a snow shovel by the door.
- **Surfaces.** Boxes have slightly rounded edges that catch the light, and no two boards are quite the same colour (`Shape.box`). Plaster is uneven, streaked below the eaves and damp at its foot.
- **Snow on a roof** takes its light from six probes round each spot, and most from those that see any. With one, probes buried in the house showed as dark blots.

## Landmarks

Most stretches of forest have a place worth stopping for (`src/sections/landmarks.js`): the trail lined with candles in lanterns of ice, a woodcutter's cabin, a stone bridge over a frozen brook, a wayside shrine, a sleigh full of parcels, or a bandstand. They come up in a shuffled order, each once before any comes again. The track's plan decides which and where, because the bridge's brook is cut into the ground itself (`Track.brookS`).

## Lights

`src/world/decor.js` hangs them all. The forest is mostly warm white, with coloured lights now and then, and the villages have both.

- **Warm-white bulbs**, on trees and strings.
- **C9 bulbs**, the old big ones of painted glass, in red, blue, green, orange and yellow. Each is a small lamp with a shape of its own. They line eaves and gables, hang over the road, and dress some trees.
- **Miniature lights** in the same colours, closer together, on trees and market stalls.
- **Candles**, in clips on some trees, in lanterns of ice, on the shrine and in windows.

Every light has its colour in the bake too, so coloured bulbs tint the snow and the mist around them. Where one source in the bake stands for a whole stretch of a mixed string, it takes the colours' average.

## Trees

Each spruce (`src/world/trees.js`) is a stack of loose whorls of drooping boughs. Up close, a bough is a thin limb carrying up to 18 separate sprigs, with a fringe of others hanging beneath it. Each sprig is its own small card, bowed and turned a little differently from its neighbours and cut out by a needle texture, so needles stay at a believable size and a bough has depth. Snow lies along the limb and out along the sprigs like fingers. The shader works out the outline of each lump pixel by pixel. Folded noise shapes it into rounded pads with shaded creases between them, thinning at the rim until needles show through. The same pads wear away the edges of a lump seen from the side, which would otherwise show its flat triangles. Smaller pads of snow, with needles sticking out through them, are drawn into the texture. A dark core with a ragged rim hides the sky near the trunk.

Farther off, a bough is one card carrying a drawing of the same limb, with the same sprigs in the same places (`BOUGH` is the shared plan), and a second card hangs below it for the fringe. Pines have shoots of their own, with long needles in tufts. Up close these turn every way, and farther off a pine's bough is two or three cards tilted about the limb, so the crown is a set of clouds and not of plates. All the drawings are made once at start-up, in one texture.

A little light from the night sky is added to needles and to the snow on them (`SKY_LEAK` in `src/world/kit.js`). It stands for the sky seen through gaps too fine for the bake, and keeps a dark stand from becoming one black shape. The cards use alpha to coverage, so their edges stay fine under multisampling.

There are five levels of detail. Every level has the same boughs in the same places, so a tree keeps its outline as it changes level:

- **Full, within 14 m.** Separate sprigs in two segments, the limbs' wood, and the roundest snow. About 22,000 to 100,000 triangles a tree.
- **Near, to 30 m.** The same sprigs, flat, with lighter snow. Under 40% of the triangles. The small filler sprays draw in toward the trunk, out of sight, between 18 m and 28 m.
- **Middle, to 60 m.** Whole boughs as cards, and no fillers.
- **Light, to 100 m.** Fewer vertices again.
- **Lightest, beyond 100 m.** One clump of snow per bough.

Five times a second, each section sorts its trees between the levels by distance, with 1 m of hysteresis so a tree near a boundary does not flip back and forth. It leaves out trees outside the view. A tree that changes level dissolves from one level's geometry to the other's over 0.6 s. For that time it is drawn at both levels, with complementary patterns of dropped pixels. Between 112 m and 130 m, trees dissolve into the fog the same way, and beyond that they are not drawn at all.

### Kinds of tree and how they stand

The same builder makes every conifer, from options listed above `FirVariant`: full spruces, narrow spires, old thin ones that have lost boughs, tall ones with a crown high on a bare trunk, pines, one broken off by a storm, saplings, and the even ones that get decorated.

**Bark** (`barkPlates` in `src/world/kit.js`) is split into long plates, each its own shade, with dark furrows wandering between them.

`scatterTrees` in `src/sections/base.js` plants them. The forest changes from place to place (`standAt`): thickets of spruce, stands of pines with little under them, and mixed woods. Every so often the trees stand back from the trail on one side (`gladeAt`), and one sees across a clearing into the forest behind. Each section also looks for up to two gaps through which a small lit tree can be seen far back in the woods (`src/sections/forest.js`). Trees stand up to 89 m to either side, about as far as the ground goes. Beyond that the sky shader takes over, with three ridges of spruces, one behind the other, and mist between them.

## Undergrowth, dead wood, boulders and lanterns

`src/world/flora.js` builds what stands and lies between the trees, and `scatterFlora` in `src/sections/base.js` places it:

- **Shrubs.** Frosted twigs, low bushes weighed down by snow, bushes with red berries, and tufts of dead grass. All are fans of curved cards cut out by a twig texture. Each patch of ground favours one kind.
- **Birches.** Pale, leaning stems with dark flecks, whose limbs end in the same frosted twigs. They grow in loose groups.
- **Dead wood.** Standing dead trees, stumps, and fallen trunks with a broken ridge of snow along them.
- **Boulders.** Split along flat faces, with a pillow of snow on top. Large ones have smaller ones around them.
- **Lanterns.** On timber posts or iron crooks, tied with a red bow, up to two per section. Each is a light source in the bake, and hangs free so the wind can swing it. The glass is brightest where the line of sight passes near the flame.

These use the spruce shader, so they take the same baked light. Apart from the lantern flames, they are not in the path tracer's scene model, but they do cast shadows (see Shadows and highlights). The bare trunks of pines and other tall trees are in it, and so are the houses, as boxes with a pitched roof.

## Wind

There is one wind (`src/world/wind.js`), and everything reads it: the trees, the undergrowth, the lights, the falling snow and the sound. Gusts are three waves that travel through the forest at 6.5 m/s, so you can watch one arrive from upwind, pass over and move on. It blows harder where the trail lies open, and there are quiet minutes and blowy ones.

- **Trees.** The stem leans with the gust and rocks at its own pace, small trees faster than large ones. The boughs ride up and down, each part of the crown in its own time, and the twigs shiver. The rule depends only on where a point is on its tree, so every level of detail moves alike and the snow stays on the branches.
- **Lights and ornaments.** Each bulb, bauble and wire carries what it hangs from, and is moved by the same rule as the tree. A string between two trees follows both ends, and its sagging part swings about the line between them.
- **Lanterns.** Each is a damped pendulum, stepped every frame.
- **Shed snow.** Branches let go of their snow sooner in a gust.

The field exists twice, in GLSL and in JavaScript, and the two must match: the shader moves a tree and the script moves the star on top. All of it is made of phases wrapped to one turn, so nothing jumps when the scene origin moves, however long the walk lasts. The baked light stays as it is in still air, because nothing moves far. With reduced motion turned on in the system settings, the wind drops to 40%.

## Sound

All the sound is synthesised, so there are no sound files. `src/voices.js` makes each sound as samples, in a worker (`src/synth.js`) so the walk does not stutter, and `src/sound.js` plays them.

- **Wind.** Filtered pink noise: a low body, the sough of the needles, whose pitch rises with the gust, and a thin hiss at its height. Each ear listens to the gusts 13 m out on its own side, so a gust crosses from one side to the other as the trees bend.
- **Footsteps.** Hundreds of tiny clicks and a creak of packing snow, in time with the distance walked. They are deeper and duller where a drift covers the trail.
- **Things in the scene.** Snow sliding from a branch, baubles touching when a gust stirs a decorated tree, and lantern hooks squeaking after a wide swing. Each is placed where it happens, and is fainter and duller with distance. A village's church bell strikes six slow notes as one comes near.
- **An owl,** far off, every few minutes, between gusts. One sitting near the trail hoots softly from where it sits.

`GAIN` in `src/sound.js` sets the balance. The volume and whether the sound is on are remembered between visits. Sound stops while the page is hidden.

## Ground snow

The snow is modelled on photographs of real trails and on how wind moves snow. Shapes down to about half a metre are real geometry, so the baked light and shadows follow them.

**The trail** (`src/track.js`). `edgeDist(s, lat)` gives the distance to the trail's edge, which wanders, bulges and breaks up differently on each side. The floor is sunken and trampled. Its walls are steep in places and slumped in others, with broken heaps and loose clods along them.

**Wind** (`windAt(s)`). Each stretch is more or less exposed, from 0 (sheltered) to 1 (windswept). The wind keeps one compass direction, so which bank it crosses first depends on where the trail is heading.

- **Sheltered stretches.** Soft lumps, and pits where snow has dropped from the branches.
- **Exposed stretches.** Snow waves with crisp crests, ripples, and crust cut into low steps. The upwind bank grows a sharp lip and the downwind one is packed into a ramp.
- **Drifts across the trail.** Tongues creep out from the upwind bank, with a long gentle back and a short steep face. They bury the footprints, and some reach right across.

**Around things** (`Section.driftAround`). Conifers have a hollow around the trunk and a lumpy ring where the branches shed snow. Boulders, shrubs and posts gather a mound and trail a tapering tail downwind, with a hollow scoured in front of the solid ones. All of it is stronger where the wind is.

**At the foot of bare trunks** (`Section.bankTrunks`). The strip of ground is too coarse for shapes this small, so each pine, birch, dead tree and lamp post gets a finer patch of ground of its own. It uses the ground's material and lightmap, and flattens out into the strip at its rim, so no edge shows. The snow is banked higher on some sides than others, runs out over the buried roots, and leaves a dark crease along the bark.

**Fine detail** (the ground shader in `src/world/kit.js`). People tread in each other's steps, which wears two beaten paths, one for each way. Over them go the fresh prints of six walkers, one of them a child (`walker`, `ways`). Each strays from the beaten path in a way of their own, further on a wide road, and comes and goes along the walk. No two steps are alike: they differ in length, turn and depth, and new snow has half filled some. The snow between is packed smooth, and some stretches have a sled's runners. Loose crumbs lie along the paths and the broken edges. It is a height field that bends the normal, and each kind of detail fades out as it shrinks toward a pixel. Ground seen at a shallow angle has long, thin pixels, so the fading goes by a size between their length and their width (`footprint`): by length alone, all but the nearest snow would lose its detail and look smeared.

The grain of the powder (`powder`) covers everything. It is three octaves of noise that are always about as fine as the pixels can hold, the finest fading in and the coarsest out as the camera comes nearer, so the snow is powdery at any distance. On a steep bank it is laid on from the sides as well as from above, so it is not drawn out down the slope.

The shader's random numbers come from two small textures, because hashing them made the shader much slower.

**Light.** Lying snow is matt. The shading wraps a little past the terminator, as light does in snow, and brightens slightly toward the moon. The only shine is the glitter.

**Glitter** (`glitter` in `src/world/kit.js`). Snow is strewn with flat ice crystals that act as tiny mirrors. Each flashes when the angle between the eye and a light is just right, so the snow glitters as the camera moves and is still when the camera is.

- Every crystal has a fixed place, a brightness and a random vector, which decides the viewing directions it flashes in. At walking pace a flash lasts roughly 0.1 to 0.4 s, longer in the distance.
- They are sparse, and only a few are bright. They are thicker in some patches than in others, and sparse where the trail is trodden.
- They take the baked light: blue from the moon, warm from the lamps, none in deep shadow. They fade out between 22 m and 45 m.
- The spacing follows the size of a pixel, and each crystal is drawn as a round point no more than about a pixel wide, so it does not smear on ground seen at a shallow angle.
- Snow lying on boulders, stumps, roofs and benches glitters too; snow on the branches does not.

`GLITTER_SHARE` sets how many crystals there are, and `GLITTER` how bright they are. The idea of seeding sparkles on a grid fixed in the world comes from Wang and Bowles, *A Robust and Flexible Real-Time Sparkle Effect* (2016).

The camera follows `walkH`, the ground evened out over a stride or two, so it does not jolt over the bumps. New sections are built about 2 ms at a time over many frames.

## Lighting

There are no real-time lights. Each section is lit by `src/gi.js`, which path traces it on the GPU once the next section exists, in slices across frames:

- **Scene model.** A top-down map of the ground, plus the foliage of every nearby tree as a participating medium (a 0.5 m voxel grid that follows the terrain). The bulbs act as point lights, with the sky and the moon around them.
- **Ground lightmap.** It is laid out along the trail, at 0.2 m near the path. It stores sky, bulb and bounce irradiance, plus moon visibility.
- **Probe grid.** A 1 m grid that follows the terrain, for trees and ornaments. It stores mean radiance plus its directional (first-order spherical harmonic) term, and moon visibility.
- **Bounces.** The bake runs three passes, and each pass feeds the previous pass's results back in where a ray lands on snow or in branches. The final image therefore carries three bounces off the snow and the foliage.

At most 256 light sources go into one bake. Where there are more bulbs than that, the strong ones, such as lanterns, always keep their place, and the rest are thinned out evenly without losing any power. Single lights and strings cast more light than their looks suggest (`cast` in `src/world/decor.js`), so that they leave a pool on the snow.

**A village street** is meant to have pools of gold with blue snow between them. So the street lamps and windows are strong, and are marked as hooded: most of their light goes down onto the snow close by (`thrown` in `src/gi.js`). The strings over the street and along the eaves throw little light, as they hang everywhere and would wash the whole street in one even glow. The strengths are in `lantern`, `run` and `span` in `src/world/decor.js`, and in `house` in `src/world/buildings.js`.

The balance between dark, moonlight and gold is set in a few places: `BULB_I`, `SKY_L` and `MOON_E` in `src/gi.js` for the sources, the colours and the fog in `src/config.js`, and the grades in `src/grade.js` for the finished picture. The spread from dark to light was matched to the reference pictures, in which most of the frame is dark, moonlit snow sits in the middle, and only the lights and the snow close to them are bright.

### Shadows and highlights

The path tracer works in steps of half a metre, too coarse for a fence or a lamp post. So the last step of each bake (`src/shade.js`) lets the true shapes cast shadows. It picks points on the lights: 8 on the moon, 32 over the sky, 4 in each strong lamp and 72 among the small bulbs. For each one it draws the scene as seen from there, and marks the ground that point cannot see. Averaged, this gives soft-edged shadows. It adds two things to a section:

- **A map of the ground** within 20 m of the trail: moonlight past everything, and how much of the lamplight and skylight gets past small things. The last two scale the path traced light, which already knows about trees and houses.
- **A depth map from the moon,** so that roofs, walls and branches also catch shadows.

Real crowns let some light seep through, so shade is never quite black (`giSeep` in `src/world/kit.js`). Trees sway but their shadows do not, and a lantern's swinging head casts none.

Every surface but snow has a shine that suits it: iron, ribbon and paint most, bark least. It comes from the moon, and from the direction and strength of the lamplight that the probes hold (`GI_FOLIAGE_LIGHT`). Snow stays matt apart from its glitter.

The moon is stored as visibility, not light, so materials can apply it with their own per-pixel normals and footprints and snow clumps still catch it. Sections are built 400 m ahead and stay hidden until their bake is finished, and fog hides everything beyond about 180 m.

Each pass is traced in slices of 2 rays per texel across the whole target, added together, rather than all rays for a few rows at a time. Each draw then has many short-lived pixels, which keeps the GPU busy without any one draw running long. A section has over a minute before it can be seen, and the baker spreads the work evenly over it, finishing by the time the section is 200 m away. It works in gulps, one every few frames, because even the thinnest slice costs the GPU about a millisecond to set up.

### Keeping it smooth

`src/pace.js` watches how long frames take and picks the resolution. It begins at up to 8 million pixels and finds its level behind the title, then remembers it for that size of window. It lowers the resolution only when nearly half of all frames come late, never below half of the display's own. For a steady few late frames it takes one further step of 6%.

The rest is a matter of never doing much at once:

- **Order.** Trees are drawn nearest first, then the ground, then the sky, so what is hidden is not shaded. The ground shader is the dearest, and skips every kind of print that cannot reach a pixel.
- **Building.** A new section is built in steps of a millisecond or two (`*build` and `*groundSteps`).
- **Trees.** Sections take turns to sort their trees by distance, and send the GPU only what has changed.
- **First use.** One of everything is drawn, out of sight, at start-up, and each animal as soon as it is built. Skinned meshes are given their bounding sphere, or Three.js works it out from every hair the first time it draws one, which took a whole frame.

Measured on an Apple M1 Max in headless Chrome on a 60 Hz clock, walking the same stretch with the version before this work and with this one. A frame is late if it takes over 20 ms:

| | Before | Now |
| --- | --- | --- |
| Forest, 1600 × 900, twice the usual speed | longest 50 ms, when an animal appeared | 5 late in 7,791, longest 67 ms |
| Village, 3200 × 1800 | 4% late, longest 150 ms | 2% late, none in the last 20 s |
| Forest, 6720 × 3780 | 39% late, longest 267 ms | 5% late, 1% in the last 15 s, longest 150 ms |

- **One frame** of forest at 3200 × 1800 takes the GPU about 14.7 ms, down from 16.6 ms. Timings drift by up to a fifth as the machine warms up or does other work.
- **A change of resolution** can hold up a frame by 30 to 200 ms at the largest sizes.
- **High refresh rates.** At 3024 × 1964 a frame takes longer than the 8.3 ms that 120 Hz allows, so expect 60 Hz there. The walk has not been timed on a 120 Hz display.

## Wildlife

`src/world/wildlife.js` decides who is met and when: something every 55 to 130 m, the first within 40 m of the start. In villages only foxes and owls appear. Clicking an animal startles it.

- **Fox.** Trots out of the trees about ten metres ahead with its head low and usually stops short of the trail to look, often with one forefoot raised. Then it sinks down and darts across. On the far side it drops back to a trot, and sometimes looks back.
- **Deer.** A doe, a pair, a doe with a fawn, or a stag, at the edge of the trees and never on the trail. They raise their heads as the walker comes near, then walk off into the forest. Places are chosen where trees do not hide them, by a light if there is one.
- **Hare.** Sits beside the trail in its white winter coat, back on its haunches with its forefeet down. When the walker is near it presses itself flat, then bolts from side to side into the forest, where it sometimes stops to look back.
- **Snowy owl.** On a lamp post, a lantern or a village's entrance arch. Its head follows the walker, its eyes are half closed, it blinks, and now and then it hoots. Some fly off when one comes close, and keep flying until they have faded out of sight.

How they are made:

- **Bodies** (`src/world/animals.js`, `src/world/beast.js`). Each is described by a skeleton and a few dozen rounded cones, which are run together into one skin. Fur is that skin drawn again up to 11 times, each layer farther out with fewer hairs. They are built in small steps once the walk has begun.
- **Movement** (`src/world/creature.js`). Nothing is recorded. A planted foot stays where it is until its turn to step, and the legs, back, neck and tail follow from the feet and the ground.
  - The fox walks and trots with its feet almost in one line, the hind foot landing in the print of the forefoot. It gallops with its feet bunched under a rounded back, then stretched out, its tail level behind it.
  - The hare bounds: its forefeet land one after the other, its hind feet swing past them and land together in front, and throw it into a long flat leap with its legs trailing. Slower, it hops the same way.
  - The owl's wings beat from the shoulder. The elbow and wrist follow a little later, and the wing folds on the way up. In flight its body lies flat, its head reaches forward and its tail opens.
- **Light.** They read the baked light where they stand. They cast shadows in moonlight, darken the snow under them, and leave footprints.
- **Cost.** At 1600 × 900, about 0.2 ms a frame when none is near, on top of about 9.5 ms, and 2 ms more with three deer seven metres away. The script takes about 0.15 ms a frame.

## Mist, bloom and sky

- **Mist** (`src/post.js`). At a quarter of the resolution, each view ray is marched through the air, picking up the light the baker stored in the probe grids. The halo round a lit tree and the shafts of moonlight between trunks are therefore the path-traced light itself. Near the trail, the shafts have the true outlines of trees and roofs, from the moon's depth map, and some light strays into their shadows. The mist gathers in slowly drifting banks. `MIST` in `src/config.js` sets how thick it is. The scene's own fog still does the dimming with distance.
- **Grade** (`src/post.js`). Contrast is raised about a fixed middle brightness, by brightness alone so colours keep their hue. Then come the grade's colours and the tone curve, which is AgX: as a light grows brighter it pales toward white as on film, without its hue sliding.
- **Bloom** (`src/post.js`). A chain of half-size copies, blurred on the way down and up. It replaces Three's `UnrealBloomPass`, whose glows came out square.
- **Sky** (`src/world/sky.js`). Banks of cloud drift over, with a thin veil nearly everywhere, and stars show where it opens. A second look at the cloud, a little way toward the moon, tells how much moonlight has already been lost, so banks have a bright side and a dark one. The moon is a day or two short of full and about twice its true size, with its seas and brightest craters in their places. A shooting star crosses now and then.
- **Mountains** (`src/world/range.js`). The horizon is a real landscape nearly 50 km across, drawn once at start-up as one long picture, 8192 pixels round. Each spot is lit by the moon, unless another mountain is in the way, and by the sky. Steep faces are rock and the rest is snow. A wide valley opens toward the moon. Three ridges of spruces stand in front.
- **Falling snow** (`src/world/snowfall.js`). The flakes hold their place in the world and the walk goes through them. They are densest within a few metres, where they can be seen to stream past; distant ones are smaller and dimmer. Most flakes are ragged clumps of crystals and a few are single six-armed crystals, drawn once at start-up (`src/world/flakes.js`). They turn over as they fall, with the big clumps dropping fastest, and ride the same wind as the trees. Each is drawn out slightly along its path, and those right by the lens are out of focus. A small dense box of flakes surrounds the camera, inside a large sparse one. Now and then a branch sheds its snow.
- **Light on the falling snow** (`flakeLight`). Snow in the air sends most light on in the direction it was going, so a flake between you and a lamp flares, and one with the lamp behind you is dull. Each flake reads the baked light where it is, and which way it mostly comes from. The 16 lamps that matter most nearby add what the probes, a metre apart, are too coarse to hold. Flakes are three times as bright as lying snow in the same light (`GAIN`), so in the dark they are hardly seen. A few more boxes of snow stand still round the nearest lanterns and lit trees (`HALOS`), as that is where falling snow is seen best.

## Files

| Path | Contents |
| --- | --- |
| `index.html` | The page, the title and the import map |
| `src/main.js` | Renderer, camera rig, start-up, main loop |
| `src/pace.js` | Finds the resolution that keeps the walk smooth |
| `src/track.js` | Centreline, section plan, style blending, ground height, rebasing |
| `src/gi.js` | The GPU path tracer and bake queue |
| `src/shade.js` | Baked shadows of real shapes, from the moon, the sky and the lamps |
| `src/post.js` | Lit mist, bloom, tone mapping, vignette and grain |
| `src/grade.js` | The colour grades |
| `src/settings.js` | The settings panel |
| `src/sound.js` | What the walker hears: the wind, footsteps and the sounds of the scene |
| `src/voices.js`, `src/synth.js` | The synthesised sounds, and the worker that makes them |
| `src/sections/` | Section types: the base class, the forest and its landmarks, and the village |
| `src/world/trees.js` | The procedural conifers and their needle textures |
| `src/world/flora.js` | Shrubs, birches, dead wood, boulders, lanterns and the twig texture |
| `src/world/shape.js` | The workshop for building things from simple solids |
| `src/world/buildings.js` | Houses, the church, windows, garlands and wreaths |
| `src/world/props.js` | Market stalls, the bridge, the sleigh and other things around the houses and the trail |
| `src/world/decor.js` | Bulbs, lanterns, string lights, garlands, decorated trees, ornaments and stars |
| `src/world/wind.js` | The wind, for the shaders and for the script |
| `src/world/kit.js` | Shared materials and shaders (trees, ground snow and trail, bulbs, haze) |
| `src/world/sky.js` | Stars, the Milky Way, cloud, the moon and shooting stars |
| `src/world/range.js` | The mountains and distant forest, drawn once at start-up |
| `src/world/flakes.js` | The snowflake drawings |
| `src/world/snowfall.js` | Falling snow, and the snow shed by branches |
| `src/world/wildlife.js` | Which animals are met, where, and what they do; their tracks and shadows |
| `src/world/creature.js` | How they move: legs, gaits, head and tail, and the owl |
| `src/world/animals.js` | The shapes and coats of the deer, fox, hare and owl |
| `src/world/beast.js` | Builds a body and its fur from such a description |
| `tools/serve.py` | The development server, with caching off |

## Community and support

The [Weeb Labs Discord server](https://discord.gg/RCyqxAQ5xS) is home to all of my projects, Winterlight included. Drop in to show off your favourite forest, ask for help, report a bug or pitch an idea. You'll usually find someone happy to dig in!

Winterlight is free to use. If you enjoy it and would like to support further work, you can donate through [Ko-fi](https://ko-fi.com/weeblabs) or [Patreon](https://patreon.com/weeblabs). The same links appear under the **Sponsor** button at the top of this repository.

## Licence

Winterlight is released under the [MIT License](LICENSE). Three.js, which the page loads separately, is also under the MIT licence.
