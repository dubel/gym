import * as THREE from 'three';

// Pose recorder for the knockout replay. Every frame stores, per fighter, the root position and yaw and
// every bone's local position and rotation in a ring buffer a few seconds long. mark() notes a knockdown
// punch; once enough of the fall is recorded the window around it is copied out as a clip, which play()
// later puts back on the skeletons frame by frame (interpolated), with the mixers left alone.
const SECONDS = 4.5;
const FPS = 60;
const BEFORE = 1.3, AFTER = 1.9; // s of clip around the punch

export class Replay {
  constructor(fighters) {
    this.fighters = fighters.map((f) => {
      const bones = [];
      f.model.traverse((o) => { if (o.isBone) bones.push(o); });
      return { f, bones };
    });
    this.stride = 1 + this.fighters.reduce((n, { bones }) => n + 4 + bones.length * 7, 0);
    this.size = Math.ceil(SECONDS * FPS);
    this.buf = new Float32Array(this.size * this.stride);
    this.count = 0; // frames written
    this.pending = null; // { t, att, def } waiting for the fall to be recorded
    this.clip = null;
  }

  clear() { this.count = 0; this.pending = null; }

  record(t) {
    const o = (this.count % this.size) * this.stride, b = this.buf;
    let i = o;
    b[i++] = t;
    for (const { f, bones } of this.fighters) {
      b[i++] = f.pos.x; b[i++] = f.pos.y; b[i++] = f.pos.z; b[i++] = f.yaw;
      for (const bone of bones) {
        const p = bone.position, q = bone.quaternion;
        b[i++] = p.x; b[i++] = p.y; b[i++] = p.z; b[i++] = q.x; b[i++] = q.y; b[i++] = q.z; b[i++] = q.w;
      }
    }
    this.count++;
    if (this.pending && t >= this.pending.t + AFTER) this.cut();
  }

  // a knockdown punch landed at time t
  mark(t, att, def) { this.pending = { t, att, def }; }

  // copy the frames around the marked punch out of the ring buffer
  cut() {
    const { t, att, def } = this.pending;
    this.pending = null;
    const n = Math.min(this.count, this.size), frames = [];
    for (let k = this.count - n; k < this.count; k++) {
      const o = (k % this.size) * this.stride;
      const ft = this.buf[o];
      if (ft >= t - BEFORE && ft <= t + AFTER) frames.push(this.buf.slice(o, o + this.stride));
    }
    if (frames.length > 10) this.clip = { frames, t0: frames[0][0], t1: frames[frames.length - 1][0], hit: t, att, def };
  }

  // pose both fighters as they were at clip time t
  apply(t) {
    const fr = this.clip.frames;
    let k = 0;
    while (k < fr.length - 2 && fr[k + 1][0] < t) k++;
    const a = fr[k], b = fr[k + 1] ?? a;
    const w = b[0] > a[0] ? THREE.MathUtils.clamp((t - a[0]) / (b[0] - a[0]), 0, 1) : 0;
    let i = 1;
    for (const { f, bones } of this.fighters) {
      f.pos.set(lerp(a, b, i, w), lerp(a, b, i + 1, w), lerp(a, b, i + 2, w));
      const yaw = a[i + 3] + Math.atan2(Math.sin(b[i + 3] - a[i + 3]), Math.cos(b[i + 3] - a[i + 3])) * w;
      f.root.rotation.y = yaw;
      i += 4;
      for (const bone of bones) {
        bone.position.set(lerp(a, b, i, w), lerp(a, b, i + 1, w), lerp(a, b, i + 2, w));
        _qa.set(a[i + 3], a[i + 4], a[i + 5], a[i + 6]);
        _qb.set(b[i + 3], b[i + 4], b[i + 5], b[i + 6]);
        bone.quaternion.slerpQuaternions(_qa, _qb, w);
        i += 7;
      }
      f.root.updateMatrixWorld(true);
    }
  }
}

const lerp = (a, b, i, w) => a[i] + (b[i] - a[i]) * w;
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();
