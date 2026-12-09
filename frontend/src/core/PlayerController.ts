import * as THREE from 'three';
import gameConfig from '../../../config/game.json';
import type { PlayerTransform } from '../types/multiplayer';
import { clampToWorld, heightAt } from '../world/terrain-height';

const { walkSpeed, sprintSpeed, jumpVelocity, gravity } = gameConfig.physics;

const ARROW_YAW_SPEED = 2.1; // rad/s
const ARROW_PITCH_SPEED = 1.45; // rad/s
const MOUSE_SENSITIVITY = 0.0026;
const MIN_PITCH = -0.25;
const MAX_PITCH = 1.25;
const MIN_DIST = 3.2;
const MAX_DIST = 18.0;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export class PlayerController {
  private active = false;
  private keys = new Set<string>();
  private dragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private camDistance = 6.8;

  private pos = new THREE.Vector3(0, 0, 0);
  private cubeYaw = 0;
  private camYaw = 0;
  private camPitch = 0.32;
  private vy = 0;
  private onGround = true;
  private isSprinting = false;

  onPointerLockChange: ((locked: boolean) => void) | null = null;

  constructor(
    private camera: THREE.PerspectiveCamera,
    private canvas: HTMLElement,
  ) {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    this.canvas.addEventListener('mousedown', this.handleMouseDown);
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('mouseup', this.handleMouseUp);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
  }

  get isPointerLocked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  setActive(active: boolean, spawn?: PlayerTransform): void {
    this.active = active;
    this.keys.clear();
    this.dragging = false;

    if (!active) {
      if (this.isPointerLocked) {
        document.exitPointerLock?.();
      }
      this.camera.fov = 52;
      this.camera.updateProjectionMatrix();
      return;
    }

    if (spawn) {
      const ground = heightAt(spawn.x, spawn.z);
      this.pos.set(spawn.x, Math.max(ground, spawn.y), spawn.z);
      this.cubeYaw = spawn.yaw;
      this.camYaw = spawn.yaw;
      this.camPitch = THREE.MathUtils.clamp(spawn.pitch || 0.32, MIN_PITCH, MAX_PITCH);
      this.vy = 0;
      this.onGround = true;
      this.isSprinting = false;
    }
    this.syncCamera(0.016);
  }

  getTransform(): PlayerTransform {
    return {
      x: Number(this.pos.x.toFixed(3)),
      y: Number(this.pos.y.toFixed(3)),
      z: Number(this.pos.z.toFixed(3)),
      yaw: Number(this.cubeYaw.toFixed(4)),
      pitch: Number(this.camPitch.toFixed(4)),
      vy: Number(this.vy.toFixed(3)),
      onGround: this.onGround,
      isSprinting: this.isSprinting,
    };
  }

  getLivePose(): { x: number; y: number; z: number; yaw: number } {
    return {
      x: this.pos.x,
      y: this.pos.y,
      z: this.pos.z,
      yaw: this.cubeYaw,
    };
  }

  update(dt: number): { moved: boolean; jumpChanged: boolean } {
    if (!this.active) return { moved: false, jumpChanged: false };

    const prevOnGround = this.onGround;
    const prevX = this.pos.x;
    const prevY = this.pos.y;
    const prevZ = this.pos.z;
    const prevYaw = this.cubeYaw;

    // Arrow keys camera rotation
    if (this.keys.has('ArrowLeft')) this.camYaw += ARROW_YAW_SPEED * dt;
    if (this.keys.has('ArrowRight')) this.camYaw -= ARROW_YAW_SPEED * dt;
    if (this.keys.has('ArrowUp')) this.camPitch -= ARROW_PITCH_SPEED * dt;
    if (this.keys.has('ArrowDown')) this.camPitch += ARROW_PITCH_SPEED * dt;
    this.camPitch = THREE.MathUtils.clamp(this.camPitch, MIN_PITCH, MAX_PITCH);

    // WASD movement relative to camera yaw
    const forwardInput = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const strafeInput = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    this.isSprinting = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');

    const forwardX = -Math.sin(this.camYaw);
    const forwardZ = -Math.cos(this.camYaw);
    const rightX = Math.cos(this.camYaw);
    const rightZ = -Math.sin(this.camYaw);

    let moveX = forwardX * forwardInput + rightX * strafeInput;
    let moveZ = forwardZ * forwardInput + rightZ * strafeInput;
    const moveLen = Math.hypot(moveX, moveZ);

    if (moveLen > 0.001) {
      moveX /= moveLen;
      moveZ /= moveLen;
      const speed = this.isSprinting ? sprintSpeed : walkSpeed;
      this.pos.x += moveX * speed * dt;
      this.pos.z += moveZ * speed * dt;

      // Smoothly turn cube toward movement direction
      const targetYaw = Math.atan2(-moveX, -moveZ);
      const diff = Math.atan2(Math.sin(targetYaw - this.cubeYaw), Math.cos(targetYaw - this.cubeYaw));
      this.cubeYaw += diff * (1 - Math.exp(-14 * dt));
    }

    // Clamp to walkable terrain radius
    const clamped = clampToWorld(this.pos.x, this.pos.z, 1.0);
    this.pos.x = clamped.x;
    this.pos.z = clamped.z;

    // Jump & gravity
    if (this.keys.has('Space') && this.onGround) {
      this.vy = jumpVelocity;
      this.onGround = false;
    }

    this.vy -= gravity * dt;
    this.pos.y += this.vy * dt;

    const groundY = heightAt(this.pos.x, this.pos.z);
    if (this.pos.y <= groundY) {
      this.pos.y = groundY;
      this.vy = 0;
      this.onGround = true;
    } else {
      this.onGround = false;
    }

    this.syncCamera(dt);

    const moved =
      Math.abs(this.pos.x - prevX) > 0.0005 ||
      Math.abs(this.pos.y - prevY) > 0.0005 ||
      Math.abs(this.pos.z - prevZ) > 0.0005 ||
      Math.abs(this.cubeYaw - prevYaw) > 0.001;

    return {
      moved,
      jumpChanged: prevOnGround !== this.onGround,
    };
  }

  private syncCamera(dt: number): void {
    const targetX = this.pos.x;
    const targetY = this.pos.y + 0.85;
    const targetZ = this.pos.z;

    const cosPitch = Math.cos(this.camPitch);
    const offX = Math.sin(this.camYaw) * cosPitch * this.camDistance;
    const offY = Math.sin(this.camPitch) * this.camDistance;
    const offZ = Math.cos(this.camYaw) * cosPitch * this.camDistance;

    const camX = targetX + offX;
    const camZ = targetZ + offZ;
    const minCamY = heightAt(camX, camZ) + 0.45;
    const camY = Math.max(minCamY, targetY + offY);

    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(targetX, targetY, targetZ);

    // Subtle sprint FOV feel
    const wantFov = this.isSprinting && (this.keys.has('KeyW') || this.keys.has('KeyA') || this.keys.has('KeyS') || this.keys.has('KeyD')) ? 58 : 52;
    if (Math.abs(this.camera.fov - wantFov) > 0.05) {
      this.camera.fov += (wantFov - this.camera.fov) * (1 - Math.exp(-10 * dt));
      this.camera.updateProjectionMatrix();
    }
  }

  private handleKeyDown = (e: KeyboardEvent) => {
    if (!this.active || isTypingTarget(e.target)) return;
    if (
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
    }
    this.keys.add(e.code);
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private handleBlur = () => {
    this.keys.clear();
    this.dragging = false;
  };

  private handleMouseDown = (e: MouseEvent) => {
    if (!this.active) return;
    if (e.button === 0 && !this.isPointerLocked) {
      // Request pointer lock for smooth mouse-look; drag fallback still works if denied
      try {
        const res = this.canvas.requestPointerLock?.() as unknown;
        if (res && typeof (res as Promise<void>).catch === 'function') {
          (res as Promise<void>).catch(() => {
            /* fallback to drag */
          });
        }
      } catch {
        /* fallback to drag */
      }
      this.dragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    }
  };

  private handleMouseMove = (e: MouseEvent) => {
    if (!this.active) return;

    let dx = 0;
    let dy = 0;
    if (this.isPointerLocked) {
      dx = e.movementX;
      dy = e.movementY;
    } else if (this.dragging) {
      dx = e.clientX - this.lastMouseX;
      dy = e.clientY - this.lastMouseY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    } else {
      return;
    }

    this.camYaw -= dx * MOUSE_SENSITIVITY;
    this.camPitch = THREE.MathUtils.clamp(this.camPitch + dy * MOUSE_SENSITIVITY, MIN_PITCH, MAX_PITCH);
  };

  private handleMouseUp = () => {
    this.dragging = false;
  };

  private handleWheel = (e: WheelEvent) => {
    if (!this.active) return;
    e.preventDefault();
    this.camDistance = THREE.MathUtils.clamp(this.camDistance + e.deltaY * 0.006, MIN_DIST, MAX_DIST);
  };

  private handlePointerLockChange = () => {
    this.onPointerLockChange?.(this.isPointerLocked);
  };

  dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    this.canvas.removeEventListener('mousedown', this.handleMouseDown);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('mouseup', this.handleMouseUp);
    this.canvas.removeEventListener('wheel', this.handleWheel);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
  }
}
