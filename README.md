# Frontline Studio

A browser tool for making war maps. You paint territory onto satellite imagery, keep a casualty count, put troop numbers on the fronts, and save the state of the map as keyframes. Playing the keyframes back gives a time-lapse in which the fronts advance, the date runs and the counters roll. Cinema mode hides every control so you can screen-record the result.

In Battle mode you do not paint at all: pick two countries, or build alliances, and watch the war play out by itself. Fight mode leaves the map out: pick two countries and watch their soldiers, tanks and bombers fight.

Everything runs in the browser. There is no server, account or database. Your project is kept in the browser and can be saved to a file.

## Features

- Satellite base map with a flat (Mercator) or globe view, country borders, and an optional cloud and vignette layer
- Brush from 10 to 250 km that paints or erases territory, with an option to stop at the coastline
- Click a country, or type its name, to annex it to the active faction
- Any number of factions and vassals, each with its own colours and flag. Name a new one after a country and it gets that flag
- Casualty panel with a row per lead faction, ally flags beneath, and counters that rise as you paint
- Date display and an optional picture beneath it, both saved per keyframe
- Troop counters that can be dragged and turned from -60 to 60 degrees, and eight kinds of battle stamp
- Keyframe timeline with scrubbing, looping, 1x, 2x and 4x speed, and a duration for each transition
- Undo and redo for up to 100 steps
- Battle mode: two countries, or up to six alliances of any size, fight a war you watch and can edit afterwards
- Armies in battles are small national flags, lined up along the whole front on both sides
- At the big moments the map zooms into the fighting: soldiers, tanks and bombers under the flags of both sides
- One switch turns a battle into a 16:9 MP4 video, ready to download
- Fight mode: two countries, full screen, with a winner you can choose or leave to chance, and its own 16:9 video
- Works on phones and tablets by touch, upright or sideways
- Autosave in the browser, and project files you can save, open or drop onto the window

The first visit opens a demo, "Europe, 1939". Its troop and casualty numbers are illustrative, not sourced.

## Quick start

You need Node.js 22.12 or newer (22, 24, or 26 and up).

```bash
npm install
npm run dev
```

Open http://localhost:3000. The browser needs WebGL 2, and an internet connection for the satellite imagery and flags.

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm start` | Serve the production build |
| `npm run typecheck` | Type check |
| `npm test` | Unit tests |

GitHub Actions runs the type check, the tests and the build on pull requests and on pushes to `main`.

### Trying it on a phone

Both servers can be reached from other devices on your network, at the "Network" address they print.

- **Production build:** run `npm run build`, then `npm start`, and open that address on the phone.
- **Development server:** Next.js blocks other devices by default, and the page stays on "Loading the editor". Add your computer's address to `next.config.ts`, for example `allowedDevOrigins: ["192.168.1.20"]`, and restart `npm run dev`.

## Battle mode

Switch from Editor to Battle at the top. Your project waits in the editor meanwhile and is not touched.

1. **Two countries** is a duel. **Alliances** has two to six sides with as many countries as you like. Tap countries on the map or search for them; Random draws a line-up of neighbours.
2. **Armies: Real** sizes them by population and economy, so the favourite usually wins. **Even** gives every side the same army.
3. Start the battle. You can pause, scrub, change the speed and read the war log beside the map. Every battle is different.
4. At the end: **Rematch** fights it again, **Full screen** plays it in cinema mode, and **Edit it** opens it in the editor as a normal project with keyframes.

**Armies.** Small flags along the front are the units: they line up on both sides, march with it, and leave when their country surrenders. In an alliance every country fights under its own flag. They are there while a battle is shown and in its video, not after **Edit it**.

**Fight scenes.** At two to four big moments of a war the map dives into the front and shows the fight there: soldiers first, then tanks, and a bombing run for the last one. Both armies carry the flags of the countries that are fighting, the one that is winning on the map wins, and it comes from the side where its land is. **Skip** goes back to the map. The scenes show blood and add 15 to 35 seconds to a battle. The **Fight scenes** switch turns them off, also in videos. You hear the fighting too, at normal speed only: the speaker button beside **Skip** and the **Sound** switch in the setup turn that off and on.

**Videos.** Switch on **Create video** before you start, and the battle turns into a 16:9 video by itself. When it is done you can watch it and press **Download video**. A battle you have already watched can be made into one from its result, with **Create 16:9 video**. Choose 1080p or 720p, and 60 or 30 frames a second. Making one takes a while, longer at 60 frames a second and on a phone; keep the page open. It works in Chrome, Edge and other browsers with WebCodecs. The fights in a video have their sound when **Sound** is on; the rest of it is silent.

The army sizes, casualties and outcomes are a game, not a forecast.

## Fight mode

Switch to Fight at the top. There is no map and no war here, only the fights.

1. Pick two countries, or let **Random** draw them.
2. **What to watch:** **Full** is two fights on foot and then the big one with tanks and bombers. **Soldiers**, **Tanks** and **Bombing** show only that.
3. **Who wins:** **Surprise me**, or one of the two. The first country is always on the left and the second on the right.
4. **Start fight.** You can pause (also with Space), skip to the next round or stop. Cinema mode hides the controls.
5. At the end: **Watch again**, **New fight**, or **Create 16:9 video**, which has a title before each round, the fighting with its sound, and the winner.

## On a phone

Tools are along the bottom edge, with the setting you need most (brush size, stamp, search) in the row above the timeline. **Side** switches faction and **Options** opens the full inspector. Project files, the globe and other map settings are under the three dots at the top.

One finger uses the tool in hand; two fingers move, zoom, turn and tilt the map. Cinema mode goes full screen where the browser allows it, and the screen stays awake while a time-lapse plays.

If the map stutters, the resolution drops by itself when that helps. **Graphics** under the three dots or in "Map and playback" forces it: Sharp or Fast. The choice is kept per device.

## Tools and shortcuts

On a Mac, use Command in place of Ctrl.

| Key | Action |
| --- | --- |
| V | Navigate: drag, zoom, rotate and tilt the map |
| C | Assign countries: click to annex, click again or Alt+click to release |
| B | Brush: drag to paint. Hold Shift to swap paint and erase |
| T | Troop counters: click a front to place them |
| S | Battle stamps |
| E | Switch the brush between paint and erase |
| [ and ] | Brush radius, 5 km at a time. With Shift, 25 km |
| 1 to 9 | Pick a faction, in the order they are numbered in the faction switcher |
| Space | Play or pause. With the brush, hold Space and drag to move the map |
| , and . | Previous and next keyframe |
| K | Capture a keyframe |
| H | Cinema mode on or off |
| Esc | Leave cinema mode, or clear the selection |
| Delete | Remove the selected counter or stamp |
| Ctrl+Z | Undo |
| Ctrl+Shift+Z, Ctrl+Y | Redo |
| Ctrl+S | Save a project file |
| Ctrl+O | Open a project file |
| ? | Show the shortcuts |

Double-click a faction to rename it. Shortcuts pause while you type or have a dialog open, except saving and opening a file. In Battle mode only the ones for playback, cinema mode and this list work, and in Fight mode Space, cinema mode and this list. If you move around with Tab, Space presses the control in focus instead of playing.

## Making a time-lapse

1. Paint the opening situation, set the date, and press K to capture the first keyframe.
2. Move the fronts, change the date, and press K again. Repeat for each stage of the war.
3. Set the time between keyframes in the timeline. Each keyframe also stores the camera, so you can move the view as you go.
4. Press H for cinema mode, start your screen recorder, and press Space to play.

In cinema mode the pointer disappears after two seconds. If you have no keyboard, tap the screen or move the pointer into the top right corner to bring up an exit button. In full screen, the first Esc leaves full screen and the second leaves cinema mode; H leaves cinema mode directly.

"Map and playback" in the inspector has switches for following the camera, for animating fronts instead of cutting between them, and for the imagery credit in cinema mode.

## Project files

A project file is JSON with this outline:

| Field | Contents |
| --- | --- |
| `format`, `version` | `"frontline-studio"` and `1` |
| `name`, `savedAt` | Project name and an ISO timestamp |
| `settings`, `camera` | Map and playback settings, current view |
| `factions` | Name, colours, flag and overlord of each faction |
| `scene` | The map as you left it |
| `keyframes` | Scene, camera and transition time in milliseconds for each one |
| `pools` | Scenes, territory maps, shapes and uploaded images, each stored once |

Keyframes usually share most of their geometry, so scenes and shapes are written once in `pools` and referred to by index. Files with scenes and shapes written inline are read too. Territories are GeoJSON MultiPolygon coordinates in longitude and latitude, rounded to 5 decimals. Uploaded pictures are embedded; linked ones are stored as links. The types are in `types/war.ts` and the reader and writer in `lib/projectIO.ts`.

The autosaved copy lives in the browser's IndexedDB. Clearing site data removes it, so save a file for anything you want to keep.

## How it works

The app is Next.js, React and TypeScript, with MapLibre GL for the map, Zustand for state and Tailwind CSS for styling. The whole editor is client-only and starts in `components/WarMapApp.tsx`.

**State.** `store/warStore.ts` holds the project and the editor state. `scene` is what the map and the HUD draw, in editing and in playback alike: the playback engine only writes scenes into the store. Scenes are never changed in place, so undo steps and keyframes share whatever stayed the same and "same object" means "unchanged". The map instance and country shapes live apart in `store/mapStore.ts`, so they never reach the undo history or a file.

**Painting.** Each brush movement is a union for one faction and a difference for all the others. Doing that to whole country outlines with a general polygon library is too slow to repeat every frame, and floating-point clipping can fail or leave slivers. So `lib/geo/` has its own engine, which runs in a web worker:

- Coordinates are integers on a grid of 1e-7 degrees, about 1 cm, so crossing tests are exact.
- Only the edges near the brush are recomputed. A stroke costs what it touches, not what the country weighs.
- `lib/geoClient.ts` is the only way in. It batches pointer positions, moves geometry to the worker as buffers and returns just the factions that changed.
- `lib/geoOperations.ts` has the same operations in Turf, used for one-off work and as a fallback.

**Playback.** `lib/playbackEngine.ts` runs the clock and moves the camera, and `lib/interpolate.ts` works out dates, counters and markers in between. The fronts come from `lib/frontMorph.ts`: land that changes hands is overrun by a front that starts at the conqueror's border and arrives at the new one. Neighbours share exact border points throughout, so no gaps open between them. This is computed ahead of time in a second worker, so preparing it does not hold up painting.

**Moving fronts.** Shapes are not redrawn step by step while a front moves. `components/map/tools/conquestLayer.ts` gets the land once, as triangles, plus the time at which the front reaches each place, and the graphics card works out on every frame which side of the front each pixel is on. So a front moves as smoothly as the screen can show it. The same layer draws the lines and the glow, lights up land that was taken a moment ago, and adds the small irregularities of a real front. `lib/conquest/` has the data behind it. The ordinary map layers are for editing: they are hidden while a film runs and take over again when somebody paints.

**Videos.** `lib/video/` makes them on the device, one frame after the other, so a slow phone needs longer but gets the same smooth file. For every frame it moves the film on by exactly one step, waits until no satellite tile is missing, draws the map at the size of the video, and paints the clouds, counters, stamps and the display over it on a canvas (`painter.ts`). The browser's own encoder writes the frames (WebCodecs, through [Mediabunny](https://mediabunny.dev)). `format.ts` lists what is tried: H.264 first, and also at 1792 x 1008, because encoders in many phones only take multiples of 16. Whatever the screen looks like, the same war is directed once more for a wide picture.

**Battles.** `lib/battle/` fights a war on a grid of about 11,000 cells in a worker of its own: pressure along the fronts, terrain, offensives, landings, encirclements, falling capitals and surrender. `director.ts` turns that into ordinary keyframes, with exact borders cut from the country shapes, a camera that follows the news, counters, stamps and headlines, so the result can be edited like any other project. While it is watched, the moving fronts come straight from the simulation (`film.ts`), which knows when every square of land fell, counters follow their front (`tracks.ts`), and every flag is a unit that holds a place on it (`units.ts`). The same seed gives the same war.

**Fight scenes.** `lib/battle/fights.ts` picks the moments and who wins them. The scenes were modelled and animated in Blender and are videos in `public/fights/` without any flags. Below the picture, each frame of them also holds the light that falls on the flags and which spot of a flag every pixel shows, so `lib/fights/painter.ts` can put any flag on every sleeve, helmet and tank in one pass of a shader, and mirror a scene without mirroring its flags. Playback stops for a fight as an interlude of the timeline (`show.ts`); a video of the battle reads the same scenes frame by frame (`film.ts`). The sound of a scene is an MP3 next to its video, which `sound.ts` keeps in step while you watch and `lib/video/soundtrack.ts` mixes into a video. The sounds are free public-domain (CC0) recordings and ones made for this app, listed in `lib/fights/SOUND-CREDITS.md`.

**Where things are**

| Path | Contents |
| --- | --- |
| `app/` | Page, layout, error page, icon, fonts |
| `components/editor/` | Top bar, tools, inspector, dialogs |
| `components/battle/` | Battle mode: line-up, war log, result |
| `components/fight/` | Fight mode: the panel and what takes the place of the map |
| `components/fights/`, `lib/fights/` | Fights up close: the scenes, their flags, the way in and out |
| `components/map/` | Map, brush, country tool, markers |
| `components/hud/` | Casualties, date, picture, clouds |
| `components/timeline/` | Keyframe dock |
| `components/ui/` | Shared controls |
| `lib/`, `workers/` | Geometry, playback, battles, videos, project files, autosave |
| `store/`, `types/` | State and domain types |
| `public/data/`, `public/scenarios/` | Country shapes, country figures and the demo |
| `tests/` | Unit tests |
| `scripts/` | Rebuild the country shapes, the country figures and the demo |

## Deploying

The app is a static Next.js page and needs no configuration or environment variables.

1. Push the repository to GitHub.
2. In Vercel, choose Add New, then Project, and import the repository.
3. Keep the detected Next.js settings and deploy.

Later pushes to the main branch deploy automatically. Any host that can run `npm run build` and `npm start` works as well. There, set the domain for link previews yourself: it is `metadataBase` in `app/layout.tsx`, which Vercel fills in on its own.

## Data and credits

- **Satellite imagery:** Esri World Imagery (Esri, Maxar, Earthstar Geographics and others). Attribution is required. The credit stays on screen in cinema mode by default; if you switch it off, credit the imagery in the video or its description. Check Esri's terms before using it in commercial work or monetised videos.
- **Country shapes:** Natural Earth, public domain. They show de facto borders of the present day, which may differ from official claims and from historical borders. `scripts/build-countries.mjs` rebuilds the file.
- **Country figures:** population, GDP and capitals from Natural Earth, public domain. `public/data/README.txt` explains how army sizes come from them.
- **Flags:** flagcdn.com, loaded as needed.
- **Typeface:** Archivo, SIL Open Font License. The licence is in `app/fonts/Archivo-LICENSE.txt`.
- **Share image** (`app/opengraph-image.jpg`): made with NASA Blue Marble imagery, public domain.
