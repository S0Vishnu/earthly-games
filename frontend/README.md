# Three World

The Earthly Games frontend: a browser world that follows a real place. Procedural ground, a physically based atmosphere, the real night sky, volumetric clouds, rain and snow, lightning, and an HDR image pipeline with eye adaptation. Live weather, air quality, and local time come from the place you pick, via [Open-Meteo](https://open-meteo.com/).

## Project layout

```
frontend/
├── config/
│   └── location.json          # Fallback place when nothing is saved in the browser
├── docs/
│   ├── weather-plan.md        # Weather system: what shipped, and the original plan
│   └── realism-plan.md        # Later realism work, after the weather system
├── src/                       # Vite root
│   ├── index.html
│   ├── main.ts                # Scene, UI, and the render loop
│   ├── assets/sky/             # Moon map, star catalogue, Milky Way outlines (see CREDITS.md)
│   ├── audio/ambience.ts       # Procedural rain, wind, and thunder
│   ├── brand/                  # Logo; mark.svg is the favicon
│   ├── camera/orbit.ts         # Orbit controls
│   ├── place/                  # Chosen place, and season from date and climate
│   ├── weather/                # Live weather, air quality, wind, shower cells
│   ├── world/                  # Sky, clouds, ground, water, precipitation, lightning
│   │   ├── atmosphere/         # Physical atmosphere and the night sky
│   │   └── clouds/             # Volumetric clouds, noise, cloud shadows
│   └── ui/                    # Clock, place map, weather, season, quality, perf
├── package.json
├── tsconfig.json
└── vite.config.ts            # Dev server on 127.0.0.1:5000; build output in dist/
```

`dist/` is created by `npm run build`. Dependencies install into `node_modules/` and are not part of the source tree.

## Quick start

From this folder:

```bash
npm install
npm run dev
```

Open the URL Vite prints. The default is `http://127.0.0.1:5000`. Node 20 or newer.

## Using it

- **Drag** to orbit, **scroll** to zoom. Arrow keys nudge the camera (OrbitControls).
- **Q**, or the Quality control, cycles Balanced, High, and Low. The choice is kept in this browser. Quality also eases off when the frame rate drops.
- The top-left perf pill cycles FPS, RAM, GPU, CPU, and heap.
- The clock card shows local time and weather. **Change** opens a map: search, or use this device's location, then switch the world to that place. The choice is stored in this browser. With nothing saved, the app asks for the device location once, then falls back to [`config/location.json`](config/location.json).
- The card beside the clock previews another time, weather presets, cloud cover, precipitation, wind, and temperature. The wind dial sets direction. **Live** (or **Back to live**) returns time and weather to the forecast.
- Season, climate, and surroundings can stay automatic or be set by hand. They change dust, pollen, leaves, and similar things in the air.
- The sound button turns procedural rain, wind, and thunder on or off. Browsers start audio only after the first click or key press.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the production build |
| `npm run typecheck` | TypeScript check (`tsc --noEmit`) |

## What is in the app

- Physical atmosphere (transmittance, multiple scattering, sky view, aerial perspective) and a night sky of catalogue stars, planets, the Milky Way, and a lunar map (`src/assets/sky/moon.webp`). Credits are in [`src/assets/sky/CREDITS.md`](src/assets/sky/CREDITS.md).
- Volumetric clouds, cloud shadows, light shafts, and a rainbow in sunlit rain.
- Live Open-Meteo weather and air quality, with shower cells, wind, and manual overrides. Offline, a gentle simulation stands in.
- Rain, snow, and hail; wet ground and puddles from the rain that fell; lightning and thunder; procedural ambience.
- Dust, pollen, seed fluff, blowing sand, and wind-blown leaves, from season and surroundings.
- HDR pipeline: ambient occlusion, eye adaptation, a Purkinje shift in very dim light, bloom, AgX, SMAA, vignette, and grain.

## Still on the realism plan

Not built yet: extra cloud types (mammatus, virga, lenticulars, contrails), ice, frost, dew, and steam, plants and animals, rain that sounds different on each surface, directional thunder, drops on the lens, and lens flare. See [`docs/realism-plan.md`](docs/realism-plan.md). The weather system those steps sit on is described in [`docs/weather-plan.md`](docs/weather-plan.md).
