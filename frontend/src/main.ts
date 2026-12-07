/**
 * Three World.
 */
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import './ui/theme.css';

import * as THREE from 'three';
import location from '../config/location.json';
import type { LocationConfig } from './world/types';
import { localClock, skyAt } from './world/sun';
import { installHeightFog } from './world/fog';
import { installCloudShadow } from './world/clouds/shadow';
import { CloudSystem } from './world/clouds/clouds';
import { Renderer, type Quality } from './world/renderer';
import { SkySystem } from './world/sky';
import { createTerrain, groundWeather, setGroundWeather } from './world/ground';
import { Precipitation } from './world/precip';
import { WaterSim } from './world/water';
import { Airborne } from './world/airborne';
import { Lightning } from './world/lightning';
import { Ambience } from './audio/ambience';
import { cloudShadow } from './world/clouds/shadow';
import { smoothstep } from './weather/state';
import { createOrbit } from './camera/orbit';
import { EnvHud } from './ui/envHud';
import { PerfHud } from './ui/perfHud';
import { QualityDock } from './ui/qualityDock';
import { TimeSlider } from './ui/timeslider';
import { WeatherPanel } from './ui/weatherPanel';
import { WeatherSystem } from './weather/system';
import { AirQuality } from './weather/airquality';
import { h } from './ui/dom';
import { PlacePicker } from './ui/placePicker';
import { SeasonPanel } from './ui/seasonPanel';
import { SeasonModel } from './place/season';
import { deviceCoords, loadPlace, placeAt, savePlace, shouldAskForDevicePlace, type Place } from './place/place';

// where the world is: the place chosen on the map (kept in this browser), else this device's
// location (asked once), else config/location.json
const loc = loadPlace(location as LocationConfig);

installHeightFog();
installCloudShadow();

const worldEl = document.getElementById('world')!;
const uiEl = document.getElementById('ui')!;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(52, 1, 0.05, 7000);
camera.position.set(6, 2.2, 8);

const savedQuality = (localStorage.getItem('threeworld.quality') as Quality) || 'balanced';
const renderer = new Renderer(worldEl, scene, camera, { quality: savedQuality, adaptive: true });
const sky = new SkySystem(renderer.renderer, scene, loc.lat, loc.lon);
renderer.setAerial(sky.aerial);
sky.setShadowSize(renderer.shadowSize);
renderer.onShadowSize = (s) => sky.setShadowSize(s);

const terrain = createTerrain();
scene.add(terrain);

const clouds = new CloudSystem(renderer.renderer);
clouds.setQuality(renderer.quality);
scene.add(clouds.composite);
sky.setCloudPanorama(clouds.panorama);

// water on the ground: every mm of rain soaks in, flows downhill and gathers into puddles
const water = new WaterSim(renderer.renderer);

const precip = new Precipitation();
precip.setQuality(renderer.quality);
scene.add(precip.group);
// lightning, and the sound of the weather (thunder arrives after the flash, at the speed of sound)
const lightning = new Lightning();
scene.add(lightning.group);
const sound = new Ambience();
lightning.onThunder = (distance, ground, strength) => sound.thunder(distance, ground, strength);
const earWind = new THREE.Vector3();

const airborne = new Airborne();
airborne.setQuality(renderer.quality);
scene.add(airborne.group);
/** Drift of wind ripples on puddles: cat's-paws move at a few percent of the wind speed. */
const puddleWind = new THREE.Vector2();
const windTmp = new THREE.Vector3();

const orbit = createOrbit(camera, renderer.canvas);
const focus = new THREE.Vector3(0, 0.4, 0);

const hud = new EnvHud(loc);
/** Switch the whole world to another place (the page restarts there). */
function usePlace(p: Place) {
  savePlace(p);
  window.location.reload();
}
const picker = new PlacePicker(uiEl, loc, usePlace);
hud.onPlaceClick = () => picker.open();
if (shouldAskForDevicePlace(loc)) {
  void deviceCoords().then(async (c) => {
    if (!c) return; // declined or unavailable: stay with the configured place
    const p = await placeAt(c.lat, c.lon, 'device');
    if (p) usePlace(p);
  });
}
const timeSlider = new TimeSlider(() => localClock(new Date(), loc.timezone).hour * 60);
hud.mountTimeSlider(timeSlider.el);

let snapLight = false;

function skyDate(): Date {
  const now = new Date();
  const want = timeSlider.minutes;
  if (want === null) return now;
  const local = localClock(now, loc.timezone);
  return new Date(now.getTime() + (want / 60 - local.hour) * 3_600_000);
}

hud.setSkyDate(skyDate);

// weather: live data with manual overrides; Live on the card resets time and weather together
const weather = new WeatherSystem(loc.lat, loc.lon);
// the simulated water starts from what the recent weather left, and again whenever that is rebuilt
water.reset(weather.ground);
weather.onSettle = () => water.reset(weather.ground);
weather.start();
// the real air (smog, dust, clean air after rain) sets the haze in the sky
const air = new AirQuality(loc.lat, loc.lon);
air.start();
const weatherPanel = new WeatherPanel(weather);
weatherPanel.air = () => sky.airInfo;
hud.mountWeatherPanel(weatherPanel.el);

// season and surroundings: from the place and the local date, or chosen by hand
const seasons = new SeasonModel(loc.lat, loc.lon);
const localMonth = () => Number(localClock(skyDate(), loc.timezone).dateKey.slice(5, 7));
const seasonPanel = new SeasonPanel(seasons, localMonth);
hud.mountWeatherPanel(seasonPanel.el);
hud.setWeather(weather);
timeSlider.othersLive = () => weather.isLive;
timeSlider.onLive = () => weather.clearManual(skyDate());

timeSlider.onChange = () => {
  skyAtMs = 0;
  snapLight = true;
  weather.jumpTo(skyDate());
  clouds.nudge();
  sky.refreshEnvironment();
  hud.setPreviewing(timeSlider.minutes !== null);
  weatherPanel.refresh();
};
weatherPanel.onChange = () => {
  clouds.nudge();
  sky.refreshEnvironment();
  timeSlider.refresh();
};

uiEl.append(
  hud.el,
  h('div', { class: 'hint glass', 'aria-hidden': 'true' }, 'Drag to orbit · scroll to zoom'),
);

function cycleQuality(): Quality {
  const order: Quality[] = ['balanced', 'high', 'low'];
  const next = order[(order.indexOf(renderer.quality) + 1) % order.length];
  renderer.setQuality(next);
  precip.setQuality(next);
  airborne.setQuality(next);
  clouds.setQuality(next);
  try {
    localStorage.setItem('threeworld.quality', next);
  } catch {
    /* private mode */
  }
  return next;
}

const perfHud = new PerfHud(() => renderer.renderer);
const qualityDock = new QualityDock(renderer.quality, cycleQuality);
const soundVal = h('span', { class: 'qd-val' });
const soundBtn = h(
  'button',
  {
    class: 'qd-btn',
    type: 'button',
    title: 'Sound starts after your first click (a browser rule)',
    'aria-label': 'Turn sound on or off',
    // waiting for the browser to allow audio: a click here starts it rather than turning it off
    onclick: () => sound.setEnabled(sound.enabled && !sound.running ? true : !sound.enabled),
  },
  h('span', { class: 'qd-lbl' }, 'Sound'),
  soundVal,
);
const paintSound = () => {
  soundVal.textContent = !sound.enabled ? 'Off' : sound.running ? 'On' : 'Paused';
};
sound.onChange = paintSound;
paintSound();
uiEl.append(h('div', { class: 'ui-tl' }, perfHud.el, qualityDock.el, h('section', { class: 'qd glass', 'aria-label': 'Sound' }, soundBtn)));

let frames = 0;
let shownDate = skyDate();
let month = localMonth();
let skyState = skyAt(shownDate, loc.lat, loc.lon);
let skyAtMs = 0;
const timer = new THREE.Timer();
timer.connect(document);

window.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'q' || e.target instanceof HTMLInputElement) return;
  qualityDock.set(cycleQuality());
});

function tick() {
  const t0 = performance.now();
  timer.update();
  const dt = Math.min(timer.getDelta(), 0.1);
  const elapsed = timer.getElapsed();

  if (performance.now() - skyAtMs > 1000) {
    skyAtMs = performance.now();
    shownDate = skyDate();
    month = localMonth();
    skyState = skyAt(shownDate, loc.lat, loc.lon);
    sky.setAir(air.at(shownDate.getTime()));
  }
  weather.update(dt, shownDate, skyState.sunAlt, { x: camera.position.x, z: camera.position.z, sunDir: skyState.sunDir });

  orbit.update();
  focus.copy(orbit.target);

  sky.setWeather(weather.current);
  sky.setSurroundings(seasons.settings.setting);
  sky.update(skyState, camera, focus, elapsed, { date: shownDate, dt, snap: frames === 0 || snapLight });
  renderer.setNightVision(sky.nightVision);
  lightning.gain = sky.displayGain;
  lightning.update(dt, camera, weather, weather.current.cloudBase, weather.current.visibility);
  clouds.setFlash(lightning.flash.pos, lightning.flash.intensity);
  clouds.update(dt, camera, weather, sky, skyState);
  precip.update(dt, camera, renderer.renderer, weather, sky);
  // every drop and flake that landed this frame puts its water where it hit
  precip.renderImpacts(renderer.renderer, water.impacts, dt, water.grid);
  airborne.update(dt, camera, renderer.renderer, weather, sky, seasons.season(month), seasons.settings.setting, skyState.sunAlt);
  sky.setDust(airborne.dustStorm);
  weather.wind.velocityAt(2, windTmp);
  puddleWind.x += windTmp.x * 0.04 * dt;
  puddleWind.y += windTmp.z * 0.04 * dt;
  const wx = weather.current;
  const here = weather.localPrecip; // rain where the viewer is, not the regional average
  const rainOnGround = wx.precipType === 'snow' ? 0 : here * (wx.precipType === 'sleet' ? 0.5 : 1);
  setGroundWeather(weather.ground, rainOnGround, puddleWind, weather.wind.speed, dt);
  {
    // what the air can evaporate (mm/h): sun, wind and warmth drive it, humid air holds it back
    const sun = smoothstep(-2, 25, skyState.sunAlt) * cloudShadow.params.value.w;
    const warm = wx.tempC > 0 ? 1 + wx.tempC / 25 : 0.3;
    const evaporation = (0.03 + 0.7 * sun) * (1 + wx.windSpeed / 5) * (1 - 0.85 * wx.humidity) * warm;
    const melt = wx.tempC > 0.5 ? 0.3 * (wx.tempC - 0.5) + 0.8 * sun : 0;
    const snowFalling = wx.precipType === 'snow' ? here : wx.precipType === 'sleet' ? here * 0.5 : 0;
    weather.wind.velocityAt(1.7, earWind, true, camera.position.x, camera.position.z);
    sound.update(dt, { rain: rainOnGround, snow: snowFalling, wind: Math.hypot(earWind.x, earWind.z) });
    const cover = precip.coverage;
    water.update(dt, {
      rain: rainOnGround,
      snow: snowFalling,
      evaporation,
      melt,
      cover: { x: camera.position.x, z: camera.position.z, rainHalf: cover.rainHalf, snowHalf: cover.snowHalf },
      now: groundWeather.uWxTime.value,
    });
  }
  if (frames === 0 || snapLight) renderer.snapExposure(sky.exposureFor(camera));
  else renderer.setExposure(sky.exposureFor(camera), dt);
  snapLight = false;
  const tRender = performance.now();
  renderer.render(dt);
  const renderMs = performance.now() - tRender;
  const workMs = performance.now() - t0;
  perfHud.record(dt, renderMs, workMs);
  frames++;
}

function frame() {
  tick();
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
// dev only: poke at the running world from the console (window.tw.weather.ground.puddles = 1, …)
if (import.meta.env.DEV) Object.assign(window, { tw: { tick, weather, air, timeSlider, sky, precip, clouds, water, airborne, seasons, lightning, sound, camera, orbit, renderer, scene } });
