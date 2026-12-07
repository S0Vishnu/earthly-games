# Realism plan

**Status:** phase 6 is in the app (physical atmosphere, aerial perspective, light shafts, the catalogue night sky, light pollution, and air-quality haze), and so is the night-vision colour shift from phase 11. Phases 7–10, the rest of phase 11 (drops on the lens, glare and lens flare), and phase 12 are still ahead. Adaptive quality already scales the renderer, clouds, precipitation, and airborne particles.

Next steps after the weather system (phases 1–5, see `weather-plan.md`), in the order chosen,
with optimisation last. Each phase leaves the app working and is tested in the app before the
next starts.

| Phase | Area | Delivers |
| --- | --- | --- |
| 6 | Sky and light | Physical atmosphere and aerial perspective, light shafts, real night sky, light pollution, air-quality haze |
| 7 | Clouds | Mammatus, virga, lenticulars, contrails, valley fog; sharper and farther cloud shadows |
| 8 | Water, snow and ground | Puddle reflections, ice and frost, dew, steam, drifting snow and sparkle, hail, damp rings |
| 9 | Air and life | Grass and plants in the wind, insects, birds, heat shimmer |
| 10 | Sound | Directional thunder with echoes, rain by surface, sounds of the day and season, live lightning |
| 11 | Camera and eye | Drops on the lens, night vision, glare and lens flare |
| 12 | Optimisation | Profiling, per-system budgets, adaptive quality, cheaper paths everywhere |

---

## Phase 6 — Sky and light

**6.1 Physical atmosphere (Hillaire 2020).** Replace three's `Sky` and the hand-tuned twilight
table with precomputed lookup tables, rebuilt only when the sun or air changes:

- *transmittance* (sun light through the atmosphere), *multiple scattering*, a *sky-view* table
  for the sky dome, and an *aerial-perspective* volume (froxels) for everything in the scene;
- Rayleigh, Mie (aerosols) and ozone absorption with real coefficients. Twilight colours, the
  blue hour, the pink Belt of Venus and the Earth's shadow rising after sunset come out of the
  physics instead of being painted;
- aerial perspective replaces the exponential fog for distance (the far hills go blue and hazy
  by the true amount); fog/mist stays as its own layer for visibility below ~5 km;
- the clouds' light and ambient, the reflections' environment and the sun's colour all read
  from the same tables, so everything agrees.

**6.2 Light shafts.** Shadowed in-scattering along view rays, inside the aerial-perspective
volume: each froxel looks up the cloud shadow map (and the sun's shadow map near the camera).
Beams appear through cloud gaps and in rain and dust (more aerosol = brighter beams), and
anticrepuscular rays converge on the point opposite the sun. Runs at froxel resolution, cheap.

**6.3 Real night sky.**
- Stars: the Yale Bright Star Catalogue (~9,100 stars to magnitude 6.5, public domain),
  packed small; positions from right ascension and declination via local sidereal time for
  the place and time; brightness from magnitude, colour from B–V index; twinkle from
  turbulence (stronger near the horizon, with wind).
- Planets, Sun and Moon positions and magnitudes from `astronomy-engine` (MIT).
- Milky Way: a low-resolution all-sky map (public-domain NASA data) in galactic coordinates,
  rotated into place.
- Moon: a public-domain lunar colour map, correct libration and phase lighting, earthshine,
  dimmed and reddened near the horizon by the atmosphere tables.
- What is visible follows sky brightness: twilight, moonlight, light pollution and haze set
  the faintest visible magnitude.

**6.4 Light pollution.** Sky glow from the "surroundings" setting (wild, rural, town, city:
roughly Bortle 1–8), as orange-grey light scattered by the same atmosphere (stronger in haze
and under cloud, which reflects it back down). Raises the faintest visible star magnitude.

**6.5 Air-quality haze.** Open-Meteo Air Quality API (hourly PM2.5, PM10, dust, aerosol
optical depth) drives the Mie aerosol amount in the atmosphere tables and the visibility, so
North Indian winter smog and pre-monsoon dust look as they do. Shown in the HUD weather card.
Falls back to the weather's visibility when unavailable.

*Risk:* the atmosphere rework touches every frame. It replaces `sky.ts` and `fog.ts`
internals; the clouds, water and particles keep their interfaces.

**Status: built** (`src/world/atmosphere/`, `src/world/sky.ts`, `src/weather/airquality.ts`).
How it differs from the plan above:

- All sky light is *pre-exposed*: the eye's adaptation multiplies every light before rendering,
  so half-float buffers hold a moonless night and a sunlit noon alike. Adaptation is compressed
  (×6.6 per tenfold drop in light) down to dusk, then opens almost in proportion (rod vision).
  The renderer adds a mild Purkinje shift (colours fade toward blue-green) in deep darkness.
- Stars: 5,044 stars to magnitude 6 from d3-celestial's Hipparcos-based catalogue (BSD-3), not
  the Yale catalogue. Their screen brightness is perceptual (each magnitude ×1.66 above the
  eye's threshold), since a point of light can't be shown at its true brightness on a screen.
- Milky Way: painted from d3-celestial's five brightness contours, not a NASA image.
- Moon: NASA's LROC colour map, lit from the real sun direction (phase and crescent tilt
  follow), Lommel–Seeliger shading, earthshine. Libration isn't modelled.
- The world's rim fades into the sky view's distant plain, so the edge of the ground is hidden
  by the same haze the atmosphere computes.
- Lightning stays in display units (a flash isn't adapted to).

## Phase 7 — Clouds

- **Mammatus:** pouch-shaped lobes on the underside of storm anvils (convective, decaying
  cells), from a sagging-lobe density term below the anvil.
- **Virga:** rain shafts that fade before reaching the ground when the air below the base is
  dry. Evaporation depth from the temperature–dew-point spread; no rain lands if it all evaporates.
- **Lenticulars:** smooth lens clouds standing over and downwind of hills when the air is
  stable and the wind strong. Placed from the terrain and wind; they stay put while the wind
  blows through them.
- **Contrails:** aircraft trails where the upper air is cold and moist enough (the
  Schmidt–Appleman criterion, from Open-Meteo pressure-level humidity and temperature at
  250 hPa). Short-lived in dry air, spreading into cirrus in moist air; drifting with the upper wind.
- **Fog in hollows:** radiation fog that settles in low ground on clear, calm, humid nights
  and lifts in the morning sun (from the ground-temperature model in 8.2).
- **Cloud shadows:** cascaded maps — a sharp near map (higher resolution, ~4 km) and a far one
  (~60 km) — so shadows sweep across the distant hills, too.

## Phase 8 — Water, snow and ground

- **Puddle reflections:** screen-space reflections (depth and normal march) on standing water
  and wet surfaces, falling back to the sky environment where the ray leaves the screen. Hills,
  clouds, lightning and the sun's glare appear in puddles; rain rings distort them.
- **Ground temperature model** (shared by the next items): the surface warms in sun and cools
  by radiation on clear calm nights, below the air temperature; wind and cloud reduce it.
- **Freezing:** below 0 °C standing water turns to ice (glossy, slippery-looking, no ripples),
  thin films to black ice; it thaws above freezing. Frost (white, crystalline sparkle) forms
  when the ground falls below 0 °C and below the dew point.
- **Dew:** on clear, calm nights when the ground drops to the dew point, the surface gets a
  fine beaded sheen; it evaporates in the morning sun (simulated water layer, so it can
  combine with puddles).
- **Steam after rain:** thin mist rising from warm, wet, sunlit ground (evaporation rate from
  the water simulation), low and drifting with the wind.
- **Wind-driven snow:** snow on the ground moves downwind in strong wind (in the same grid),
  piling into drifts in the lee of rises; blowing snow particles near the ground; sparkle from
  individual crystals catching the sun.
- **Hail:** pellets bounce and roll (ballistic bounces with damping), pile briefly and whiten
  the ground, then melt into the water simulation.
- **Damp rings:** as puddles evaporate the shallow edges dry first; the concrete under the old
  shoreline stays dark a while, drying inward.

## Phase 9 — Air and life

- **Grass and plants in the wind:** instanced grass blades (GPU, with distance LOD) over
  natural patches of the plain, bending with the local wind and gusts (the same gust field as
  the rain), showing gust waves travelling across the field; flattened by heavy rain, bowed by
  snow, coloured by season and dryness. Low shrubs later; trees as a possible follow-up.
- **Insects:** gnat swarms over a fixed spot on warm, calm evenings (more in the monsoon),
  midges near water, fewer in wind and rain; lit against the low sun.
- **Birds:** small flocks crossing the sky with flocking behaviour, roosting flights at dusk,
  swifts feeding low and fast before a storm (high humidity, falling pressure).
- **Heat shimmer and mirages:** on hot sunny afternoons, screen-space refraction above hot
  ground and an inferior mirage near the horizon (sky reflected in the "wet" road effect),
  driven by the ground temperature model.

## Phase 10 — Sound

- **Directional thunder:** 3D panning (HRTF) from the strike's position; echoes off the hills
  (delays and filters from the terrain distances), so far thunder rolls around the horizon.
- **Rain by surface:** the mix around the listener from the water simulation and ground
  state — hiss on concrete, plinks on puddles, patter on leaves and grass, muffled on snow.
- **Sounds of the day and season:** dawn chorus and daytime birds; crickets at night (chirp rate
  follows the temperature, Dolbear's law); frogs in the monsoon; wind whistling and buffeting
  in a gale. All synthesised; volume and mix by time, season, weather and surroundings.
- **Live lightning (optional):** real strikes near the place from a public lightning network
  (Blitzortung). Its data terms are non-commercial with attribution; if that doesn't suit, the
  simulated lightning stays.

## Phase 11 — Camera and eye

- **Drops on the lens:** when the view faces into the rain (and wind), drops land on the lens,
  grow, merge and run down, refracting the scene; they clear when the rain stops. Optional
  toggle ("eye" vs "camera").
- **Night vision:** in very low light colours fade and shift toward blue-grey (the Purkinje
  shift) and fine detail softens, as human vision does.
- **Glare and lens flare:** a physically based bloom kernel, starburst glare around the sun,
  lightning and bright reflections, and faint lens ghosts in camera mode.

## Phase 12 — Optimisation

- **Measure:** GPU timer queries per pass (atmosphere, clouds, shadows, water, particles, grass,
  post) shown in the perf HUD; a fixed benchmark route through day, storm, night and snow.
- **Budgets:** a frame budget per system at each quality level (e.g. 60 fps at Balanced on a
  4 GB laptop GPU, 30 fps on Low for integrated graphics).
- **Adaptive quality per system:** each system scales its own cost (cloud steps and resolution,
  froxel size, particle counts, grass density, SSR steps) to stay within budget, not only the
  global render scale.
- **Cheaper paths:** checkerboard cloud rendering, skipping empty sky, updating the water and
  shadow maps less often when nothing changes, stopping idle systems completely (no rain, no
  wind), fewer state changes and draw calls.
- **Loading and memory:** lazy-load the map library and star data, compress textures, release
  unused render targets.
- **CPU work off the main thread** (leaves, birds, cells) in a worker if it shows in profiles.
- **Evaluate WebGPU** (compute shaders for water, particles, grass) once the WebGL path is
  measured, keeping WebGL as the fallback.
