import * as THREE from 'three';

// Over-the-shoulder lock-on camera.
// - orbits behind the player on the opponent->player axis, damped so circling feels smooth
// - spring arm: pulls in when walls / gym equipment sit between the player and the camera
// - line-of-sight fading: ring ropes, posts and props crossing the view to either fighter turn see-through
// - the player's own body turns translucent when it covers the opponent's head or chest
// - flyover(): at the start of a round it swoops in from high over the ring to its place
const DIST = 2.5, HEIGHT = 0.7, SHOULDER = 0.7, MIN_DIST = 0.7, MAX_DIST = 4.0;
const SELF_FADED = 0.35;
const ORBIT_BIAS = 0.2; // rad, swings the camera toward the shoulder side so the opponent clears the player's body
const FADED = 0.12;
const SIGHT_RADIUS = 0.22; // m, half-width of the kept-clear view corridor

export class CameraRig {
  constructor(camera, { solids, fadeables }) {
    this.camera = camera;
    this.solids = solids;
    // static scenery: world AABBs once, padded so thin ropes still count as "in the way"
    this.fadeables = fadeables.map((mesh) => {
      mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld).expandByScalar(SIGHT_RADIUS);
      return { mesh, box };
    });
    this.fade = new Map(); // mesh -> { o: opacity, orig: material(s) }
    this.ray = new THREE.Raycaster();
    this.yaw = null;
    this.fly = 0; this.flyDur = 1;
    this.dist = DIST;
    this.zoom = DIST;
    this.arm = DIST;
    this.pos = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.shakeAmp = 0;
    this.userYaw = 0;
    addEventListener('wheel', (e) => {
      this.zoom = THREE.MathUtils.clamp(this.zoom + Math.sign(e.deltaY) * 0.25, 1.4, MAX_DIST);
    }, { passive: true });
  }

  shake(a) { this.shakeAmp = Math.max(this.shakeAmp, a); }

  // right-stick input: yaw swings the camera up to ~50 deg and springs back on release; vertical zooms
  nudge(yawAxis, zoomAxis, dt) {
    this.userYaw += (yawAxis * 0.9 - this.userYaw) * (1 - Math.exp(-6 * dt));
    if (zoomAxis) this.zoom = THREE.MathUtils.clamp(this.zoom + zoomAxis * 2 * dt, 1.4, MAX_DIST);
  }

  snap() { this.yaw = null; this.fly = 0; }

  // swoop in from above the far side of the ring over the next `dur` seconds
  flyover(dur) { this.snap(); this.fly = this.flyDur = dur; }

  update(dt, player, opp) {
    const pHead = player.headPos(_a);
    const oHead = opp.headPos(_b);
    const dx = player.pos.x - opp.pos.x, dz = player.pos.z - opp.pos.z;
    const targetYaw = Math.atan2(dx, dz) + ORBIT_BIAS + this.userYaw; // opponent -> player = "behind"
    const first = this.yaw === null;
    if (first) this.yaw = targetYaw;
    const d = Math.atan2(Math.sin(targetYaw - this.yaw), Math.cos(targetYaw - this.yaw));
    this.yaw += d * (1 - Math.exp(-5 * dt));

    const back = _back.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const right = _right.set(back.z, 0, -back.x); // camera's right when looking along -back
    const pivot = _pivot.copy(player.pos).setY(pHead.y + 0.05).addScaledVector(right, SHOULDER);

    // spring arm against solid geometry
    this.dist += (this.zoom - this.dist) * (1 - Math.exp(-8 * dt));
    const armDir = _dir.copy(back).multiplyScalar(this.dist).add(_up.set(0, HEIGHT, 0)).normalize();
    const armLen = Math.hypot(this.dist, HEIGHT);
    this.ray.set(pivot, armDir);
    this.ray.far = armLen + 0.3;
    const hit = this.ray.intersectObjects(this.solids, false)[0];
    const allowed = hit ? Math.max(MIN_DIST, hit.distance - 0.3) : armLen;
    // snap in immediately, ease back out
    this.arm = allowed < this.arm ? allowed : this.arm + (allowed - this.arm) * (1 - Math.exp(-3 * dt));
    const desired = _des.copy(pivot).addScaledVector(armDir, this.arm);

    // aim between the fighters, biased to the opponent, so both stay framed
    const lookTarget = _lt.copy(pHead).lerp(oHead, 0.55);
    lookTarget.y -= 0.15;
    if (this.fly > 0) {
      // orbit from the far side, high up, round to the usual place behind the player
      this.fly = Math.max(0, this.fly - dt);
      const t = 1 - this.fly / this.flyDur, k = t * t * (3 - 2 * t);
      const mid = _mid.copy(player.pos).add(opp.pos).multiplyScalar(0.5);
      const a = this.yaw + (1 - k) * 2.6, r = 5 - k * 2;
      const from = _from.set(mid.x + Math.sin(a) * r, mid.y + 3.4 - k * 2, mid.z + Math.cos(a) * r);
      desired.copy(from.lerp(desired, k));
      lookTarget.copy(mid.setY(lookTarget.y - 0.3).lerp(lookTarget, k));
      this.pos.copy(desired); this.look.copy(lookTarget);
    }
    if (first) { this.pos.copy(desired); this.look.copy(lookTarget); }
    this.pos.lerp(desired, 1 - Math.exp(-12 * dt));
    this.look.lerp(lookTarget, 1 - Math.exp(-14 * dt));

    this.camera.position.copy(this.pos);
    if (this.shakeAmp > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * this.shakeAmp;
      this.camera.position.y += (Math.random() - 0.5) * this.shakeAmp;
      this.shakeAmp *= Math.exp(-12 * dt);
    }
    this.camera.lookAt(this.look);

    const targets = sampleBodies(player, pHead, opp, oHead);
    this.updateFading(dt, targets);
    this.updateSelfFade(dt, player, targets[4], targets[5], pHead, targets[1]);
  }

  // a scripted shot (the knockout replay): camera placed by the caller, ropes in the way still fade,
  // nobody turns see-through. Gameplay framing starts afresh afterwards.
  shot(pos, look, dt, a, b) {
    this.camera.position.copy(pos);
    this.camera.lookAt(look);
    this.updateFading(dt, sampleBodies(a, a.headPos(_a), b, b.headPos(_b)));
    if (this.selfMats) for (const m of this.selfMats) { m.transparent = false; m.opacity = 1; }
    this.selfO = 1;
    this.snap();
  }

  // opponent head/chest hidden behind the player's head or chest (within body radius) -> see-through player
  updateSelfFade(dt, player, oHead, oChest, pHead, pChest) {
    if (!this.selfMats) {
      this.selfMats = [];
      player.model.traverse((o) => { if (o.isMesh) this.selfMats.push(...[o.material].flat()); });
      this.selfO = 1;
    }
    const from = this.camera.position;
    let covered = false;
    for (const t of [oHead, oChest]) {
      _seg.set(from, t);
      for (const p of [pHead, pChest]) {
        if (_seg.closestPointToPoint(p, true, _hit).distanceTo(p) < 0.24 && from.distanceTo(p) < from.distanceTo(t)) covered = true;
      }
    }
    this.selfO += ((covered ? SELF_FADED : 1) - this.selfO) * (1 - Math.exp(-12 * dt));
    const on = this.selfO < 0.99;
    for (const m of this.selfMats) {
      m.transparent = on;
      m.opacity = on ? this.selfO : 1;
    }
  }

  updateFading(dt, targets) {
    const blocking = new Set();
    const from = this.camera.position;
    for (const t of targets) {
      _dir.subVectors(t, from);
      const len = _dir.length() - SIGHT_RADIUS;
      _ray.set(from, _dir.normalize());
      for (const { mesh, box } of this.fadeables) {
        if (box.containsPoint(t)) continue; // object surrounds the fighter (floor, apron): not an occluder
        const p = _ray.intersectBox(box, _hit);
        if (p && p.distanceTo(from) < len) blocking.add(mesh);
      }
    }
    for (const m of blocking) if (!this.fade.has(m)) this.fade.set(m, this.makeFadeable(m));
    const k = 1 - Math.exp(-10 * dt);
    for (const [m, f] of this.fade) {
      const target = blocking.has(m) ? FADED : 1;
      f.o += (target - f.o) * k;
      if (f.o > 0.985 && target === 1) { m.material = f.orig; this.fade.delete(m); continue; }
      for (const mat of f.mats) mat.opacity = f.o;
    }
  }

  // per-mesh material copies so fading one rope does not fade every mesh sharing the material
  makeFadeable(mesh) {
    const orig = mesh.material;
    const mats = (Array.isArray(orig) ? orig : [orig]).map((m) => {
      const c = m.clone();
      c.transparent = true;
      c.depthWrite = false;
      return c;
    });
    mesh.material = Array.isArray(orig) ? mats : mats[0];
    return { o: 1, orig, mats };
  }
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3();
const _back = new THREE.Vector3(), _right = new THREE.Vector3(), _pivot = new THREE.Vector3();
const _dir = new THREE.Vector3(), _up = new THREE.Vector3(), _des = new THREE.Vector3(), _lt = new THREE.Vector3();
const _targets = Array.from({ length: 8 }, () => new THREE.Vector3());
// both bodies sampled head to knees: thin ropes can cross the view at any height
function sampleBodies(a, aHead, b, bHead) {
  let i = 0;
  for (const [f, head] of [[a, aHead], [b, bHead]]) {
    const floor = f.pos.y;
    _targets[i++].copy(head);
    _targets[i++].copy(f.pos).setY(floor + (head.y - floor) * 0.72);
    _targets[i++].copy(f.pos).setY(floor + (head.y - floor) * 0.5);
    _targets[i++].copy(f.pos).setY(floor + (head.y - floor) * 0.28);
  }
  return _targets;
}
const _ray = new THREE.Ray(), _hit = new THREE.Vector3();
const _mid = new THREE.Vector3(), _from = new THREE.Vector3();
const _seg = new THREE.Line3();
