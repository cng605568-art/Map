# Frontline Studio

A browser tool for making war maps. You paint territory onto satellite imagery, keep a casualty count, put troop numbers on the fronts, and save the state of the map as keyframes. Playing the keyframes back gives a time-lapse in which the fronts advance, the date runs and the counters roll. Cinema mode hides every control so you can screen-record the result.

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

Double-click a faction to rename it. Shortcuts pause while you type or have a dialog open, except saving and opening a file. If you move around with Tab, Space presses the control in focus instead of playing.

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

**Playback.** `lib/playbackEngine.ts` runs the clock and moves the camera, and `lib/interpolate.ts` works out dates, counters and markers in between. The fronts come from `lib/frontMorph.ts`: land that changes hands is overrun by a front that starts at the conqueror's border and arrives at the new one. Neighbours share exact border points throughout, so no gaps open between them. These in-between shapes are computed ahead of time in a second worker, so preparing them does not hold up painting.

**Where things are**

| Path | Contents |
| --- | --- |
| `app/` | Page, layout, error page, icon, fonts |
| `components/editor/` | Top bar, tools, inspector, dialogs |
| `components/map/` | Map, brush, country tool, markers |
| `components/hud/` | Casualties, date, picture, clouds |
| `components/timeline/` | Keyframe dock |
| `components/ui/` | Shared controls |
| `lib/`, `workers/` | Geometry, playback, project files, autosave |
| `store/`, `types/` | State and domain types |
| `public/data/`, `public/scenarios/` | Country shapes and the demo |
| `tests/` | Unit tests |
| `scripts/` | Rebuild the country shapes and the demo |

## Deploying

The app is a static Next.js page and needs no configuration or environment variables.

1. Push the repository to GitHub.
2. In Vercel, choose Add New, then Project, and import the repository.
3. Keep the detected Next.js settings and deploy.

Later pushes to the main branch deploy automatically. Any host that can run `npm run build` and `npm start` works as well. There, set the domain for link previews yourself: it is `metadataBase` in `app/layout.tsx`, which Vercel fills in on its own.

## Data and credits

- **Satellite imagery:** Esri World Imagery (Esri, Maxar, Earthstar Geographics and others). Attribution is required. The credit stays on screen in cinema mode by default; if you switch it off, credit the imagery in the video or its description. Check Esri's terms before using it in commercial work or monetised videos.
- **Country shapes:** Natural Earth, public domain. They show de facto borders of the present day, which may differ from official claims and from historical borders. `scripts/build-countries.mjs` rebuilds the file.
- **Flags:** flagcdn.com, loaded as needed.
- **Typeface:** Archivo, SIL Open Font License. The licence is in `app/fonts/Archivo-LICENSE.txt`.
- **Share image** (`app/opengraph-image.jpg`): made with NASA Blue Marble imagery, public domain.
