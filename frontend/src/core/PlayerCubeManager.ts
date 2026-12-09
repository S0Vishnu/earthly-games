import * as THREE from 'three';
import type { GamePlayer } from '../types/multiplayer';

const CUBE_SIZE = 1.0;

interface CubeEntry {
  root: THREE.Group;
  body: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  visor: THREE.Mesh;
  labelSprite: THREE.Sprite;
  labelTex: THREE.CanvasTexture;
  color: string;
  name: string;
  targetPos: THREE.Vector3;
  targetYaw: number;
}

function createNameTag(name: string, color: string): { sprite: THREE.Sprite; texture: THREE.CanvasTexture } {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Pill background
  ctx.font = '600 40px Inter, system-ui, sans-serif';
  const metrics = ctx.measureText(name);
  const textW = Math.min(430, metrics.width);
  const pillW = textW + 76;
  const pillH = 68;
  const x = (canvas.width - pillW) / 2;
  const y = (canvas.height - pillH) / 2;

  ctx.fillStyle = 'rgba(10, 14, 18, 0.78)';
  ctx.beginPath();
  ctx.roundRect(x, y, pillW, pillH, 22);
  ctx.fill();

  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  ctx.stroke();

  // Color dot
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x + 28, y + pillH / 2, 10, 0, Math.PI * 2);
  ctx.fill();

  // Player name text
  ctx.fillStyle = '#e8edf2';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, x + 48, y + pillH / 2 + 2, 400);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;

  const mat = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(2.4, 0.6, 1);
  sprite.position.set(0, CUBE_SIZE + 0.55, 0);
  return { sprite, texture };
}

export class PlayerCubeManager {
  readonly group = new THREE.Group();
  private entries = new Map<string, CubeEntry>();
  private sharedGeo = new THREE.BoxGeometry(CUBE_SIZE, CUBE_SIZE, CUBE_SIZE);
  private sharedVisorGeo = new THREE.BoxGeometry(CUBE_SIZE * 0.62, CUBE_SIZE * 0.18, 0.06);
  private sharedVisorMat = new THREE.MeshStandardMaterial({
    color: 0x0b1014,
    roughness: 0.25,
    metalness: 0.5,
  });

  constructor() {
    this.group.name = 'player-cubes';
  }

  private createEntry(player: GamePlayer): CubeEntry {
    const root = new THREE.Group();
    root.position.set(player.transform.x, player.transform.y, player.transform.z);
    root.rotation.y = player.transform.yaw;

    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(player.color),
      roughness: 0.42,
      metalness: 0.08,
    });

    const body = new THREE.Mesh(this.sharedGeo, material);
    body.position.y = CUBE_SIZE / 2;
    body.castShadow = true;
    body.receiveShadow = true;
    root.add(body);

    // Visor on the -Z front face so orientation is immediately readable
    const visor = new THREE.Mesh(this.sharedVisorGeo, this.sharedVisorMat);
    visor.position.set(0, CUBE_SIZE * 0.66, -CUBE_SIZE / 2 - 0.01);
    visor.castShadow = true;
    root.add(visor);

    const { sprite, texture } = createNameTag(player.name, player.color);
    root.add(sprite);

    this.group.add(root);

    return {
      root,
      body,
      material,
      visor,
      labelSprite: sprite,
      labelTex: texture,
      color: player.color,
      name: player.name,
      targetPos: new THREE.Vector3(player.transform.x, player.transform.y, player.transform.z),
      targetYaw: player.transform.yaw,
    };
  }

  private removeEntry(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.group.remove(entry.root);
    entry.material.dispose();
    (entry.labelSprite.material as THREE.SpriteMaterial).dispose();
    entry.labelTex.dispose();
    this.entries.delete(id);
  }

  clear(): void {
    for (const id of Array.from(this.entries.keys())) {
      this.removeEntry(id);
    }
  }

  update(
    dt: number,
    players: Map<string, GamePlayer>,
    localPlayerId: string | null,
    localLiveTransform?: { x: number; y: number; z: number; yaw: number },
  ): void {
    // Remove players no longer present
    for (const existingId of Array.from(this.entries.keys())) {
      if (!players.has(existingId)) {
        this.removeEntry(existingId);
      }
    }

    const alpha = 1 - Math.exp(-16 * dt);

    for (const [id, player] of players.entries()) {
      let entry = this.entries.get(id);
      if (!entry) {
        entry = this.createEntry(player);
        this.entries.set(id, entry);
      }

      // Update color or name if changed
      if (entry.color !== player.color || entry.name !== player.name) {
        entry.color = player.color;
        entry.name = player.name;
        entry.material.color.set(player.color);
        entry.root.remove(entry.labelSprite);
        (entry.labelSprite.material as THREE.SpriteMaterial).dispose();
        entry.labelTex.dispose();
        const nextTag = createNameTag(player.name, player.color);
        entry.labelSprite = nextTag.sprite;
        entry.labelTex = nextTag.texture;
        entry.root.add(entry.labelSprite);
      }

      if (id === localPlayerId && localLiveTransform) {
        entry.root.position.set(localLiveTransform.x, localLiveTransform.y, localLiveTransform.z);
        entry.root.rotation.y = localLiveTransform.yaw;
      } else {
        entry.targetPos.set(player.transform.x, player.transform.y, player.transform.z);
        entry.targetYaw = player.transform.yaw;
        entry.root.position.lerp(entry.targetPos, alpha);

        // Shortest-angle yaw interpolation
        const diff = Math.atan2(
          Math.sin(entry.targetYaw - entry.root.rotation.y),
          Math.cos(entry.targetYaw - entry.root.rotation.y),
        );
        entry.root.rotation.y += diff * alpha;
      }
    }
  }

  dispose(): void {
    this.clear();
    this.sharedGeo.dispose();
    this.sharedVisorGeo.dispose();
    this.sharedVisorMat.dispose();
  }
}
