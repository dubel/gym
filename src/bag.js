import * as THREE from 'three';
import { GLOVE_R } from './fighter.js';

// Heavy bag hanging from the wall beam: a physical pendulum (small angles, both horizontal axes) plus a
// twist about the chain. The gym build (tools/build_gym.py) exports each bag as Bag_<i> with its origin on
// the beam and these extras: bag_top / bag_bottom (local heights of the bag body), bag_radius, chain_bottom
// (where the bag's own straps end; the chain from there up to the beam is made here).
const MASS = 35;           // kg
const G = 9.81;
const SWING_DAMP = 0.35;   // 1/s
const TWIST_K = 9;         // 1/s^2, the chain winding back
const TWIST_DAMP = 1.6;
const MAX_TILT = 0.6;      // rad
const IMPULSE_PER_DMG = 3; // N*s of push per point of punch damage
const LINK = 0.055;        // m, chain link pitch

export class Bag {
  constructor(node) {
    this.node = node;
    const x = node.userData;
    this.top = x.bag_top; this.bottom = x.bag_bottom; this.radius = x.bag_radius;
    this.base = node.quaternion.clone();
    this.pivot = node.position.clone();
    // physical pendulum: a cylinder whose centre hangs d below the pivot
    const d = -(this.top + this.bottom) / 2, len = this.top - this.bottom;
    this.inertia = MASS * (d * d + (len * len) / 12 + (this.radius * this.radius) / 4);
    this.w0sq = (MASS * G * d) / this.inertia;
    this.twistInertia = (MASS * this.radius * this.radius) / 2;
    this.tilt = new THREE.Vector2();    // world x/z direction the bottom swings toward, length = angle (rad)
    this.tiltVel = new THREE.Vector2();
    this.twist = 0; this.twistVel = 0;
    this.onSfx = null; // (name, bag, data)
    this.rattleT = 0;
    this.addChain(x.chain_bottom);
    // what a fighter squares up to: the bag's resting spot on the floor
    this.pos = new THREE.Vector3(this.pivot.x, 0, this.pivot.z);
  }

  // straight chain of alternating links from the bag's straps up to the beam
  addChain(bottom) {
    const geo = new THREE.TorusGeometry(LINK * 0.42, 0.006, 4, 10).scale(1, 1.45, 1);
    const mat = new THREE.MeshStandardMaterial({ color: 0x9a9da3, metalness: 1, roughness: 0.35 });
    const n = Math.round(-bottom / LINK);
    const links = new THREE.InstancedMesh(geo, mat, n);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    const inv = this.base.clone().invert(); // the chain hangs straight down in the world
    for (let i = 0; i < n; i++) {
      q.copy(inv); if (i % 2) q.multiply(turn);
      m.compose(new THREE.Vector3(0, -(i + 0.5) * LINK, 0).applyQuaternion(inv), q, new THREE.Vector3(1, 1, 1));
      links.setMatrixAt(i, m);
    }
    links.castShadow = true;
    this.node.add(links);
  }

  // world point at local height h on the bag's axis
  axisPoint(h, out) { return out.set(0, h, 0).applyQuaternion(this.node.quaternion).add(this.node.position); }

  headPos(out = new THREE.Vector3()) { return this.axisPoint(this.top - 0.25, out); }

  isDown() { return false; }

  // a glove at g touches the bag body?
  hitZone(g) {
    _seg.set(this.axisPoint(this.top, _seg.start), this.axisPoint(this.bottom, _seg.end));
    return _seg.closestPointToPoint(g, true, _c).distanceTo(g) < this.radius + GLOVE_R ? 'bag' : null;
  }

  // a landed punch: push along dir (horizontal) at the glove point p
  punch(p, dir, dmg) {
    const J = dmg * IMPULSE_PER_DMG;
    const depth = this.pivot.y - p.y; // lever arm under the pivot
    this.tiltVel.x += (dir.x * J * depth) / this.inertia;
    this.tiltVel.y += (dir.z * J * depth) / this.inertia;
    // off-centre contact spins the bag: torque about the chain = (r x J).y
    _seg.set(this.axisPoint(this.top, _seg.start), this.axisPoint(this.bottom, _seg.end));
    const r = _c.subVectors(p, _seg.closestPointToPoint(p, true, _d));
    this.twistVel += ((r.z * dir.x - r.x * dir.z) * J * 0.15) / this.twistInertia;
    this.onSfx?.('hit', this, { dmg, p });
  }

  update(dt) {
    const steps = Math.ceil(dt / (1 / 120));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      this.tiltVel.addScaledVector(this.tilt, -this.w0sq * h).multiplyScalar(1 - SWING_DAMP * h);
      this.tilt.addScaledVector(this.tiltVel, h);
      this.twistVel += (-TWIST_K * this.twist - TWIST_DAMP * this.twistVel) * h;
      this.twist += this.twistVel * h;
    }
    if (this.tilt.length() > MAX_TILT) { this.tilt.setLength(MAX_TILT); this.tiltVel.multiplyScalar(0.5); }
    // tilt toward d rotates the hanging axis about (-d.z, 0, d.x)
    const a = this.tilt.length();
    _q.identity();
    if (a > 1e-6) _q.setFromAxisAngle(_ax.set(-this.tilt.y / a, 0, this.tilt.x / a), a);
    this.node.quaternion.copy(_q).multiply(_tw.setFromAxisAngle(_up, this.twist)).multiply(this.base);
    // the chain clinks now and then while the bag swings hard
    const speed = this.tiltVel.length();
    this.rattleT -= dt;
    if (speed > 0.12 && this.rattleT <= 0) {
      this.rattleT = 0.25 + Math.random() * 0.5;
      this.onSfx?.('rattle', this, { k: Math.min(1, speed / 0.5) });
    }
  }

  // keep a fighter (footprint radius r) out of the bag; a bag swinging into them pushes them away
  // (see Fighter.shoved) and bounces off, losing most of its speed along the push
  collide(f, r) {
    const p = f.pos;
    const h = Math.max(this.bottom, Math.min(this.top, p.y + 1.1 - this.pivot.y)); // chest height on the bag
    this.axisPoint(h, _c);
    const dx = p.x - _c.x, dz = p.z - _c.z, dist = Math.hypot(dx, dz), min = this.radius + r;
    if (dist >= min || dist < 1e-4) return;
    const nx = dx / dist, nz = dz / dist;
    p.x += nx * (min - dist);
    p.z += nz * (min - dist);
    // the bag's speed at that height toward the fighter: tilt rate times the lever under the pivot
    const wn = this.tiltVel.x * nx + this.tiltVel.y * nz; // rad/s
    const v = wn * -h;
    if (v <= 0.15) return;
    this.tiltVel.x -= nx * wn * 1.35; this.tiltVel.y -= nz * wn * 1.35;
    f.shoved(_d.set(nx, 0, nz), v);
    this.onSfx?.('bump', this, { p: _c, v });
  }
}

const _seg = new THREE.Line3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const _q = new THREE.Quaternion(), _tw = new THREE.Quaternion(), _ax = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
