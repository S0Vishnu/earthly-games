# Weather system plan

**Status:** phases 1–5 are in the app. The continuous weather state, live Open-Meteo data, wind, HUD controls, rain, snow, hail, wet ground and puddles, volumetric clouds and cloud shadows, shower cells and sunshowers, the rainbow, lightning, thunder, and procedural sound all run from `src/weather`, `src/world`, `src/audio`, and `src/ui`. Puddles reflect the sky environment, not the screen. The notes below are the original plan; they are not a backlog of missing phases.

Goal: weather that looks and behaves like the real thing — volumetric clouds, rain that the wind
slants, sunshowers, wet ground and puddles, snow and hail, lightning and thunder, and sound.

Decisions so far:

- **Renderer:** stay on WebGL2 with the current post pipeline. Target is 60 fps on a mid-range
  4 GB laptop GPU at *Balanced*, with *Low* and *High* scaling the expensive parts.
- **Source:** live Open-Meteo data sets the overall conditions. A local simulation adds individual
  cloud and rain cells that drift with the wind. Manual overrides sit in the HUD, and **Live** resets
  everything (time and weather).
- **Extras:** lightning and thunder, sound, snow and hail, rainbows and puddles.
- **Order:** weather model, wind and rain first; volumetric clouds next.

---

## 1. Weather model (`src/weather/`)

Replace the single `WeatherKind` with a continuous state, so any mix is possible (rain in
sunshine, wind with no rain, fog with drizzle):

| Field | Unit | Notes |
| --- | --- | --- |
| `cloudLow`, `cloudMid`, `cloudHigh` | 0–1 | cover per layer (Open-Meteo gives all three) |
| `cloudBase` | m | from temperature and dew point (≈ 125 m per °C of spread) |
| `precipRate` | mm/h | 0.1 drizzle … 4 heavy … 50 violent |
| `precipType` | rain / snow / sleet / hail | from temperature, freezing level, CAPE |
| `windSpeed`, `windDir`, `gust` | m/s, ° from | at 10 m; scaled up with height (log profile) |
| `tempC`, `dewPointC`, `humidity` | | drive haze and drying |
| `visibility` | m | fog density = 3.912 / visibility (Koschmieder) |
| `lightningRate` | flashes/min | from CAPE and weather code 95–99 |
| `wetness`, `puddles`, `snowCover` | 0–1 | **accumulate** over time, dry with sun, wind and warmth |

- `live.ts` — Open-Meteo `current` and `hourly` (cloud layers, rain, showers, snowfall, wind
  direction and gusts, humidity, dew point, visibility, CAPE, freezing level). Hourly values are
  interpolated so nothing jumps when data refreshes.
- `wind.ts` — `windAt(pos, height, t)`: mean wind plus gusts (moving gust fronts from noise),
  stronger and turning slightly clockwise with height, so clouds drift a bit differently from
  the rain below them.
- `cells.ts` — local rain/storm cells: position, radius, strength, life cycle (grow, peak, decay),
  carried by the wind at cloud height. Rain at the camera = widespread rain + nearby cells. This is
  what makes a **sunshower**: a cell is overhead or upwind while the sun shines beside it, and the
  wind carries its rain out ahead of the cloud.
- Everything moves toward its target over minutes, never instantly (except when you drag a
  slider, which applies straight away).
- `overrides.ts` — manual values from the HUD win over live; **Live** clears them.

## 2. Wind, rain, snow and hail (first build)

- **Particles on the GPU.** One instanced mesh of streaks in a box that follows the camera
  (~50 m). Positions wrap in the vertex shader, so the CPU does no per-drop work.
- **Real fall speeds** from drop size (drizzle ≈ 2 m/s, 2 mm ≈ 6.5 m/s, 5 mm ≈ 9 m/s), with drop
  sizes drawn from a Marshall–Palmer distribution for the current rate.
- **Wind slants the rain:** velocity = fall + wind at that height, plus gusts. Streak length and
  direction follow the velocity as the eye sees it (≈ 1/60 s), so a gust visibly sweeps the rain.
- **Lighting:** drops lit by sun, moon and sky; bright when backlit by a low sun (the sunshower look).
- **Distant rain:** a screen-space rain layer plus heavier haze; later, rain shafts under clouds.
- **Splashes:** small bursts where drops hit the terrain (`heightAt`), and animated ripple rings in
  the ground shader on puddles.
- **Wet ground:** darker and glossier concrete as `wetness` rises; **puddles** fill low spots
  (height-field hollows plus noise) and reflect the sky; both dry out over time.
- **Snow:** same system, slow (~1 m/s) fluttering flakes; `snowCover` whitens the ground.
  **Hail:** fast, small, bouncing pellets.
- **Quality:** particle count, splash count and ripple detail scale with the preset.

## 3. HUD controls

In the top-right card, under the time slider:

- weather presets (Clear, Cloudy, Overcast, Fog, Drizzle, Rain, Storm, Sunshower, Snow)
- sliders: cloud cover, rain/snow rate, wind speed, temperature
- a small compass dial for wind direction (also shows live direction)
- one **Live** button that returns time *and* all weather to live data

## 4. Volumetric clouds

- Raymarched cloud layer (≈ 1.5–8 km up, base from `cloudBase`), rendered as its own pass before
  tone mapping, then blended with the existing haze so the horizon still meets the ground.
- **Shapes:** 3D noise textures (Perlin-Worley 128³ for shape, Worley 32³ for detail) built once on
  the GPU at startup. A 2D **weather map** (~30 km square, follows the camera, scrolled by the wind)
  holds coverage, cloud type (flat stratus … tall cumulonimbus) and rain per location — live cover
  and the local cells paint into it.
- **Light:** Beer–Lambert with the "powder" darkening, two-lobe phase function (bright silver
  lining toward the sun), approximate multiple scattering, short march toward the sun, sky light
  from above and ground light from below. Sunset colours come from the existing sky model.
- **Speed:** march at ¼ resolution, spread across frames with temporal reprojection, then a
  depth-aware upscale. Step counts scale with quality.
- **Ties into everything else:** cloud **shadows** move across the ground; the sun dims when a
  cloud covers it; reflections and exposure follow; **rain shafts** hang under raining clouds,
  tilted by the wind. The current flat clouds in `Sky.js` are switched off.

## 5. Sunshowers and rainbows

- Cells from §1 produce rain in sunshine naturally.
- **Rainbow:** primary bow at 42° around the point opposite the sun, fainter reversed secondary at
  51°, darker band between them. Shown only when the sun is lower than 42°, the sun is not blocked
  where you stand, and there is rain in that direction. Brightness follows how much rain is there.

## 6. Lightning and thunder

- Branching bolts (with bloom), cloud-to-ground and in-cloud; in-cloud flashes light the cloud
  volume from inside; ground and scene briefly lit.
- Thunder arrives after distance ÷ 343 m/s: a sharp crack when close, a long rumble when far.

## 7. Sound (Web Audio)

- Rain bed that crossfades light → heavy with the rate; wind noise filtered by speed, swelling with
  gusts; thunder. Generated procedurally (no audio files or licences needed); recorded samples can be
  swapped in later. Starts after the first click (browser rule). Mute toggle in the HUD.

---

## Build order

| Phase | Delivers | App works after? |
| --- | --- | --- |
| 1 | Weather model, live data (extended), wind, HUD controls + Live | yes — current visuals, driven by the new state |
| 2 | Rain, snow, hail particles, splashes, wet ground, puddles | yes |
| 3 | Volumetric clouds, cloud shadows, rain shafts | yes — flat clouds removed |
| 4 | Local cells, sunshowers, rainbows | yes |
| 5 | Lightning, thunder, sound | yes |

## Risks

- **Cloud cost** is the big one. If ¼-res + temporal still misses 60 fps at Balanced, Low falls back
  to fewer steps and a lower cloud resolution; the plan keeps clouds isolated in one pass so they
  can be tuned without touching anything else.
- **Puddle reflections** use the sky environment map, not true screen-space reflections, at first;
  SSR can come later if it's worth the cost.
- **Live data** is hourly-ish; the local cells are what make it feel alive between updates.
