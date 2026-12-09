import * as THREE from 'three';
import location from '../../config/location.json';
import { Ambience } from '../audio/ambience';
import { createOrbit } from '../camera/orbit';
import { deviceCoords, loadPlace, placeAt, savePlace, shouldAskForDevicePlace, type Place } from '../place/place';
import { SeasonModel } from '../place/season';
import type { GamePhase, GamePlayer, PlayerTransform } from '../types/multiplayer';
import { h } from '../ui/dom';
import { EnvHud } from '../ui/envHud';
import { PerfHud } from '../ui/perfHud';
import { PlacePicker } from '../ui/placePicker';
import { QualityDock } from '../ui/qualityDock';
import { SeasonPanel } from '../ui/seasonPanel';
import { TimeSlider } from '../ui/timeslider';
import { WeatherPanel } from '../ui/weatherPanel';
import { AirQuality } from '../weather/airquality';
import { smoothstep } from '../weather/state';
import { WeatherSystem } from '../weather/system';
import { Airborne } from '../world/airborne';
import { CloudSystem } from '../world/clouds/clouds';
import { cloudShadow, installCloudShadow } from '../world/clouds/shadow';
import { installHeightFog } from '../world/fog';
import { createTerrain, groundWeather, setGroundWeather } from '../world/ground';
import { Lightning } from '../world/lightning';
import { Precipitation } from '../world/precip';
import { Renderer, type Quality } from '../world/renderer';
import { SkySystem } from '../world/sky';
import { localClock, skyAt } from '../world/sun';
import type { LocationConfig } from '../world/types';
import { WaterSim } from '../world/water';
import { PlayerController } from './PlayerController';
import { PlayerCubeManager } from './PlayerCubeManager';

export interface WorldEngineCallbacks {
  getPlayersMap: () => Map<string, GamePlayer>;
  getLocalPlayerId: () => string | null;
  onLocalTransform: (transform: PlayerTransform, force?: boolean) => void;
  onPointerLockChange: (locked: boolean) => void;
}

export class WorldEngine {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: Renderer;
  readonly cubes: PlayerCubeManager;
  readonly playerController: PlayerController;

  private mode: GamePhase = 'lobby';
  private rafId = 0;
  private disposed = false;
  private worldHudRoot: HTMLElement;
  private orbitHint: HTMLElement;
  private orbit: ReturnType<typeof createOrbit>;

  constructor(
    worldEl: HTMLElement,
    worldUiEl: HTMLElement,
    private callbacks: WorldEngineCallbacks,
  ) {
    const loc = loadPlace(location as LocationConfig);

    installHeightFog();
    installCloudShadow();

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(52, 1, 0.05, 7000);
    this.camera.position.set(6, 2.6, 10);

    const savedQuality = (localStorage.getItem('threeworld.quality') as Quality) || 'balanced';
    this.renderer = new Renderer(worldEl, this.scene, this.camera, { quality: savedQuality, adaptive: true });

    const sky = new SkySystem(this.renderer.renderer, this.scene, loc.lat, loc.lon);
    this.renderer.setAerial(sky.aerial);
    sky.setShadowSize(this.renderer.shadowSize);
    this.renderer.onShadowSize = (s) => sky.setShadowSize(s);

    const terrain = createTerrain();
    this.scene.add(terrain);

    const clouds = new CloudSystem(this.renderer.renderer);
    clouds.setQuality(this.renderer.quality);
    this.scene.add(clouds.composite);
    sky.setCloudPanorama(clouds.panorama);

    const water = new WaterSim(this.renderer.renderer);
    const precip = new Precipitation();
    precip.setQuality(this.renderer.quality);
    this.scene.add(precip.group);

    const lightning = new Lightning();
    this.scene.add(lightning.group);
    const sound = new Ambience();
    lightning.onThunder = (distance, ground, strength) => sound.thunder(distance, ground, strength);
    const earWind = new THREE.Vector3();

    const airborne = new Airborne();
    airborne.setQuality(this.renderer.quality);
    this.scene.add(airborne.group);

    this.cubes = new PlayerCubeManager();
    this.scene.add(this.cubes.group);

    this.orbit = createOrbit(this.camera, this.renderer.canvas);
    this.playerController = new PlayerController(this.camera, this.renderer.canvas);
    this.playerController.onPointerLockChange = (locked) => callbacks.onPointerLockChange(locked);

    const puddleWind = new THREE.Vector2();
    const windTmp = new THREE.Vector3();
    const focus = new THREE.Vector3(0, 0.4, 0);

    const hud = new EnvHud(loc);
    function usePlace(p: Place) {
      savePlace(p);
      window.location.reload();
    }
    const picker = new PlacePicker(worldUiEl, loc, usePlace);
    hud.onPlaceClick = () => picker.open();
    if (shouldAskForDevicePlace(loc)) {
      void deviceCoords().then(async (c) => {
        if (!c) return;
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

    const weather = new WeatherSystem(loc.lat, loc.lon);
    water.reset(weather.ground);
    weather.onSettle = () => water.reset(weather.ground);
    weather.start();

    const air = new AirQuality(loc.lat, loc.lon);
    air.start();
    const weatherPanel = new WeatherPanel(weather);
    weatherPanel.air = () => sky.airInfo;
    hud.mountWeatherPanel(weatherPanel.el);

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

    const cycleQuality = (): Quality => {
      const order: Quality[] = ['balanced', 'high', 'low'];
      const next = order[(order.indexOf(this.renderer.quality) + 1) % order.length];
      this.renderer.setQuality(next);
      precip.setQuality(next);
      airborne.setQuality(next);
      clouds.setQuality(next);
      try {
        localStorage.setItem('threeworld.quality', next);
      } catch {
        /* private mode */
      }
      return next;
    };

    const perfHud = new PerfHud(() => this.renderer.renderer);
    const qualityDock = new QualityDock(this.renderer.quality, cycleQuality);
    const soundVal = h('span', { class: 'qd-val' });
    const soundBtn = h(
      'button',
      {
        class: 'qd-btn',
        type: 'button',
        title: 'Sound starts after your first click (a browser rule)',
        'aria-label': 'Turn sound on or off',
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

    this.orbitHint = h('div', { class: 'hint glass', 'aria-hidden': 'true' }, 'Drag to orbit · scroll to zoom');
    this.worldHudRoot = h(
      'div',
      { class: 'world-hud-layer' },
      hud.el,
      this.orbitHint,
      h('div', { class: 'ui-tl' }, perfHud.el, qualityDock.el, h('section', { class: 'qd glass', 'aria-label': 'Sound' }, soundBtn)),
    );
    worldUiEl.append(this.worldHudRoot);
    this.worldHudRoot.style.display = 'none';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'q') return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      qualityDock.set(cycleQuality());
    };
    window.addEventListener('keydown', onKeyDown);

    let frames = 0;
    let shownDate = skyDate();
    let month = localMonth();
    let skyState = skyAt(shownDate, loc.lat, loc.lon);
    let skyAtMs = 0;
    const timer = new THREE.Timer();
    timer.connect(document);

    const tick = () => {
      if (this.disposed) return;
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
      weather.update(dt, shownDate, skyState.sunAlt, {
        x: this.camera.position.x,
        z: this.camera.position.z,
        sunDir: skyState.sunDir,
      });

      if (this.mode === 'playing') {
        const { moved, jumpChanged } = this.playerController.update(dt);
        if (moved || jumpChanged) {
          this.callbacks.onLocalTransform(this.playerController.getTransform(), jumpChanged);
        }
        const livePose = this.playerController.getLivePose();
        this.cubes.update(dt, this.callbacks.getPlayersMap(), this.callbacks.getLocalPlayerId(), livePose);
        focus.set(livePose.x, livePose.y + 0.85, livePose.z);
      } else {
        this.orbit.update();
        focus.copy(this.orbit.target);
      }

      sky.setWeather(weather.current);
      sky.setSurroundings(seasons.settings.setting);
      sky.update(skyState, this.camera, focus, elapsed, { date: shownDate, dt, snap: frames === 0 || snapLight });
      this.renderer.setNightVision(sky.nightVision);
      lightning.gain = sky.displayGain;
      lightning.update(dt, this.camera, weather, weather.current.cloudBase, weather.current.visibility);
      clouds.setFlash(lightning.flash.pos, lightning.flash.intensity);
      clouds.update(dt, this.camera, weather, sky, skyState);
      precip.update(dt, this.camera, this.renderer.renderer, weather, sky);
      precip.renderImpacts(this.renderer.renderer, water.impacts, dt, water.grid);
      airborne.update(
        dt,
        this.camera,
        this.renderer.renderer,
        weather,
        sky,
        seasons.season(month),
        seasons.settings.setting,
        skyState.sunAlt,
      );
      sky.setDust(airborne.dustStorm);
      weather.wind.velocityAt(2, windTmp);
      puddleWind.x += windTmp.x * 0.04 * dt;
      puddleWind.y += windTmp.z * 0.04 * dt;
      const wx = weather.current;
      const here = weather.localPrecip;
      const rainOnGround = wx.precipType === 'snow' ? 0 : here * (wx.precipType === 'sleet' ? 0.5 : 1);
      setGroundWeather(weather.ground, rainOnGround, puddleWind, weather.wind.speed, dt);
      {
        const sun = smoothstep(-2, 25, skyState.sunAlt) * cloudShadow.params.value.w;
        const warm = wx.tempC > 0 ? 1 + wx.tempC / 25 : 0.3;
        const evaporation = (0.03 + 0.7 * sun) * (1 + wx.windSpeed / 5) * (1 - 0.85 * wx.humidity) * warm;
        const melt = wx.tempC > 0.5 ? 0.3 * (wx.tempC - 0.5) + 0.8 * sun : 0;
        const snowFalling = wx.precipType === 'snow' ? here : wx.precipType === 'sleet' ? here * 0.5 : 0;
        weather.wind.velocityAt(1.7, earWind, true, this.camera.position.x, this.camera.position.z);
        sound.update(dt, { rain: rainOnGround, snow: snowFalling, wind: Math.hypot(earWind.x, earWind.z) });
        const cover = precip.coverage;
        water.update(dt, {
          rain: rainOnGround,
          snow: snowFalling,
          evaporation,
          melt,
          cover: { x: this.camera.position.x, z: this.camera.position.z, rainHalf: cover.rainHalf, snowHalf: cover.snowHalf },
          now: groundWeather.uWxTime.value,
        });
      }

      if (frames === 0 || snapLight) this.renderer.snapExposure(sky.exposureFor(this.camera));
      else this.renderer.setExposure(sky.exposureFor(this.camera), dt);
      snapLight = false;

      const tRender = performance.now();
      this.renderer.render(dt);
      const renderMs = performance.now() - tRender;
      const workMs = performance.now() - t0;
      perfHud.record(dt, renderMs, workMs);
      frames++;
    };

    const frame = () => {
      if (this.disposed) return;
      tick();
      this.rafId = requestAnimationFrame(frame);
    };
    this.rafId = requestAnimationFrame(frame);

    if (import.meta.env.DEV) {
      Object.assign(window, {
        tw: { tick, weather, air, timeSlider, sky, precip, clouds, water, airborne, seasons, lightning, sound, camera: this.camera, orbit: this.orbit, renderer: this.renderer, scene: this.scene },
      });
    }

    this.cleanupExtra = () => {
      window.removeEventListener('keydown', onKeyDown);
      this.worldHudRoot.remove();
      this.renderer.composer.dispose();
      this.renderer.renderer.dispose();
      this.renderer.canvas.remove();
    };
  }

  setCallbacks(callbacks: WorldEngineCallbacks): void {
    this.callbacks = callbacks;
  }

  private cleanupExtra: () => void = () => {};

  setMode(mode: GamePhase, localSpawn?: PlayerTransform): void {
    this.mode = mode;
    if (mode === 'playing') {
      this.orbit.enabled = false;
      this.worldHudRoot.style.display = 'block';
      this.orbitHint.style.display = 'none';
      this.playerController.setActive(true, localSpawn);
    } else {
      this.playerController.setActive(false);
      this.cubes.clear();
      this.orbit.enabled = true;
      this.orbit.target.set(0, 0.4, 0);
      this.camera.position.set(6, 2.6, 10);
      this.worldHudRoot.style.display = 'none';
    }
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.cleanupExtra();
    this.playerController.dispose();
    this.cubes.dispose();
    this.orbit.dispose();
  }
}
