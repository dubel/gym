import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

// Punch table. reach: max centre-to-centre distance (m) at impact; pierce: share of damage that gets through a guard.
export const MOVES = {
  jab:     { clip: 'jab',     dmg: 5,  cost: 7,  reach: 1.35, speed: 1.5,  pierce: 0.15, react: 'hit_head', label: 'lewy prosty' },
  cross:   { clip: 'cross',   dmg: 9,  cost: 12, reach: 1.35, speed: 1.35, pierce: 0.15, react: 'hit_head', label: 'prawy prosty' },
  hook_l:  { clip: 'hook_l',  dmg: 11, cost: 15, reach: 1.1,  speed: 1.3,  pierce: 0.35, react: 'hit_head', label: 'lewy sierpowy' },
  hook_r:  { clip: 'hook_r',  dmg: 12, cost: 16, reach: 1.1,  speed: 1.25, pierce: 0.35, react: 'hit_head', label: 'prawy sierpowy' },
  upper_l: { clip: 'upper_l', dmg: 12, cost: 17, reach: 1.0,  speed: 1.3,  pierce: 0.5,  react: 'hit_body', label: 'lewy hak' },
  upper_r: { clip: 'upper_r', dmg: 14, cost: 18, reach: 1.0,  speed: 1.25, pierce: 0.5,  react: 'hit_body', label: 'prawy hak' },
};

const RECOVERY = 0.22;      // s after impact before the next action
const COMBO_WINDOW = 0.08;  // s after impact from which a queued punch fires
const LAYER_FADE = 0.12;    // s overlay cross-fade
const HIT_STUN = 0.5;
const WALK_SPEED = 1.5;     // m/s
const STRAFE_SPEED = 1.25;
const SIDE_CLIP = { right: 'walk_side_a', left: 'walk_side_b' };
const KEEP_ROOT_MOTION = new Set(['ko', 'victory']);

// Mixamo clips carry hip travel; the game moves the fighter root itself, so flatten it.
function stripRootTravel(clip) {
  for (const tr of clip.tracks) {
    if (!tr.name.endsWith('Hips.position')) continue;
    const v = tr.values;
    const up = [0, 1, 2].reduce((m, i) => (Math.abs(v[i]) > Math.abs(v[m]) ? i : m), 0);
    for (let k = 0; k < v.length; k += 3)
      for (let i = 0; i < 3; i++) if (i !== up) v[k + i] = v[i];
  }
}

// Sample each clip once on a throwaway rig: impact = max hand extension, guard = hands highest.
function analyze(scene, clips) {
  const rig = SkeletonUtils.clone(scene);
  const mixer = new THREE.AnimationMixer(rig);
  const lh = rig.getObjectByName('mixamorigLeftHand');
  const rh = rig.getObjectByName('mixamorigRightHand');
  const chest = rig.getObjectByName('mixamorigSpine2');
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const info = {};
  for (const clip of clips) {
    const act = mixer.clipAction(clip).play();
    let ext = -1, impact = 0, hy = -1e9, handsUp = 0;
    for (let t = 0; t <= clip.duration * 0.7; t += 1 / 60) {
      mixer.setTime(t);
      rig.updateMatrixWorld(true);
      lh.getWorldPosition(a); rh.getWorldPosition(b); chest.getWorldPosition(c);
      const e = Math.max(a.distanceTo(c), b.distanceTo(c));
      if (e > ext) { ext = e; impact = t; }
      const y = (a.y + b.y) / 2 - c.y;
      if (y > hy) { hy = y; handsUp = t; }
    }
    act.stop();
    info[clip.name] = { impact, handsUp };
  }
  return info;
}

const dampAngle = (a, b, k, dt) => {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * (1 - Math.exp(-k * dt));
};

export class Fighter {
  constructor(gltf, name) {
    this.name = name;
    this.root = new THREE.Group();
    this.model = gltf.scene;
    this.root.add(this.model);
    this.model.traverse((o) => {
      if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; }
    });

    this.clips = {};
    for (const clip of gltf.animations) {
      if (!KEEP_ROOT_MOTION.has(clip.name)) stripRootTravel(clip);
      this.clips[clip.name] = clip;
    }
    this.info = analyze(gltf.scene, gltf.animations);
    this.mixer = new THREE.AnimationMixer(this.model);
    this.actions = {};
    for (const [n, clip] of Object.entries(this.clips)) this.actions[n] = this.mixer.clipAction(clip);

    this.base = ['idle', 'walk_fwd', SIDE_CLIP.right, SIDE_CLIP.left].map((n) => this.actions[n]);
    for (const a of this.base) a.play().setEffectiveWeight(0);
    this.layers = new Map(); // overlay action -> { w, target }

    this.head = this.model.getObjectByName('mixamorigHead');
    this.input = { mx: 0, my: 0, block: false, punch: null };
    this.onSfx = null; // (name, fighter, data) -> plays a positioned sound
    this.stepDist = 0;
    this.reset(new THREE.Vector3(), 0);
  }

  reset(pos, yaw) {
    this.root.position.copy(pos);
    this.yaw = yaw;
    this.root.rotation.y = yaw;
    this.hp = 100; this.st = 100;
    this.vel = new THREE.Vector3();
    this.knock = new THREE.Vector3();
    this.localVel = new THREE.Vector2();
    this.state = 'free';
    this.stateTime = 0;
    this.move = null; this.queued = null; this.impactDone = false; this.punchId = 0;
    for (const a of this.layers.keys()) a.stop();
    this.layers.clear();
    this.input.punch = null;
  }

  get pos() { return this.root.position; }

  forward(out = new THREE.Vector3()) { return out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }

  headPos(out = new THREE.Vector3()) { return this.head.getWorldPosition(out); }

  isGuarding() { return this.state === 'block' && this.st > 0 && this.stateTime > 0.06; }

  canAct() { return this.state === 'free' || this.state === 'block'; }

  // ---- overlay layers (punch, block, reactions) blended over locomotion ----
  playLayer(name, { speed = 1, once = true, time = 0 } = {}) {
    const act = this.actions[name];
    for (const l of this.layers.values()) l.target = 0;
    act.reset();
    act.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
    act.clampWhenFinished = true;
    act.time = time;
    act.setEffectiveTimeScale(speed).play();
    const l = this.layers.get(act) ?? { w: 0, target: 1 };
    l.target = 1;
    this.layers.set(act, l);
    return act;
  }

  releaseLayers() { for (const l of this.layers.values()) l.target = 0; }

  setState(s) { this.state = s; this.stateTime = 0; }

  startPunch(key) {
    const m = MOVES[key];
    if (this.st < m.cost * 0.5) return false; // too gassed to throw
    const tired = 0.55 + 0.45 * (this.st / 100);
    this.st = Math.max(0, this.st - m.cost);
    this.move = m;
    this.moveKey = key;
    this.power = tired;
    this.speed = m.speed * (0.75 + 0.25 * tired);
    this.impactT = this.info[m.clip].impact / this.speed;
    this.impactDone = false;
    this.queued = null;
    this.punchId++;
    this.playLayer(m.clip, { speed: this.speed });
    this.setState('punch');
    this.onSfx?.('swing', this, { power: m.dmg / 10 });
    return true;
  }

  takeHit(dmg, move, from) {
    this.hp = Math.max(0, this.hp - dmg);
    this.onSfx?.('hurt', this, { dmg });
    if (this.hp <= 0) return this.knockout(from);
    this.move = null; this.queued = null;
    this.playLayer(move.react, { speed: 1.25 });
    this.setState('hit');
    from.forward(this.knock).multiplyScalar(1.2 + dmg * 0.08);
  }

  blockImpact(from, move) {
    from.forward(this.knock).multiplyScalar(0.5 + move.dmg * 0.03);
  }

  knockout(from) {
    this.move = null; this.queued = null;
    this.playLayer('ko', { speed: 1 });
    this.setState('ko');
    if (from) from.forward(this.knock).multiplyScalar(1.0);
  }

  celebrate() {
    this.playLayer('victory', { once: false });
    this.setState('victory');
  }

  update(dt, opp, onImpact) {
    const inp = this.input;
    this.stateTime += dt;

    // always square up to the opponent
    if (this.state !== 'ko') {
      const dx = opp.pos.x - this.pos.x, dz = opp.pos.z - this.pos.z;
      this.yaw = dampAngle(this.yaw, Math.atan2(dx, dz), 10, dt);
    }

    switch (this.state) {
      case 'free':
      case 'block':
        if (inp.punch && this.startPunch(inp.punch)) break;
        if (inp.block && this.state === 'free') { this.setState('block'); this.playLayer('block', { speed: 1.6 }); }
        else if (!inp.block && this.state === 'block') { this.setState('free'); this.releaseLayers(); }
        break;
      case 'punch':
        if (inp.punch) this.queued = inp.punch;
        if (!this.impactDone && this.stateTime >= this.impactT) {
          this.impactDone = true;
          onImpact(this, opp, this.move);
        }
        if (this.impactDone && this.queued && this.stateTime >= this.impactT + COMBO_WINDOW) {
          const q = this.queued; this.queued = null;
          if (this.startPunch(q)) break;
        }
        if (this.stateTime >= this.impactT + RECOVERY) {
          this.move = null;
          this.setState('free');
          this.releaseLayers();
        }
        break;
      case 'hit':
        if (this.stateTime >= HIT_STUN) { this.setState('free'); this.releaseLayers(); }
        break;
    }
    inp.punch = null;

    // hold the guard pose at its highest frame
    const blockAct = this.actions.block;
    if (this.state === 'block' && blockAct.time > this.info.block.handsUp) blockAct.time = this.info.block.handsUp;

    // locomotion in the opponent-facing frame (my = toward, mx = right)
    const f = this.forward(_f), r = _r.set(-f.z, 0, f.x);
    const mobile = this.state === 'free' || this.state === 'block';
    const slow = this.state === 'block' ? 0.5 : 1;
    const want = _v.set(0, 0, 0);
    if (mobile) {
      want.addScaledVector(f, inp.my * WALK_SPEED * slow).addScaledVector(r, inp.mx * STRAFE_SPEED * slow);
    }
    this.vel.lerp(want, 1 - Math.exp(-12 * dt));
    this.knock.multiplyScalar(Math.exp(-6 * dt));
    this.pos.addScaledVector(this.vel, dt).addScaledVector(this.knock, dt);
    this.stepDist += (this.vel.length() + this.knock.length()) * dt;
    if (this.stepDist > 0.32) { this.stepDist = 0; this.onSfx?.('step', this); }
    this.root.rotation.y = this.yaw;
    this.localVel.set(this.vel.dot(r), this.vel.dot(f)); // x: right, y: forward

    // stamina
    const regen = this.state === 'punch' ? 0 : this.state === 'block' ? 6 : 13 - this.vel.length() * 3;
    this.st = Math.min(100, this.st + regen * dt);

    this.blend(dt);
    this.mixer.update(dt);
  }

  blend(dt) {
    let sum = 0;
    for (const [act, l] of this.layers) {
      const step = dt / LAYER_FADE;
      l.w = l.target > l.w ? Math.min(l.target, l.w + step) : Math.max(l.target, l.w - step);
      if (l.w === 0 && l.target === 0) { act.stop(); this.layers.delete(act); continue; }
      sum += l.w;
    }
    const norm = sum > 1 ? 1 / sum : 1;
    for (const [act, l] of this.layers) act.setEffectiveWeight(l.w * norm);
    const baseW = Math.max(0, 1 - sum);

    const vf = this.localVel.y / WALK_SPEED, vs = this.localVel.x / STRAFE_SPEED;
    const mf = Math.min(1, Math.abs(vf)), ms = Math.min(1, Math.abs(vs));
    const moving = Math.min(1, mf + ms);
    const wF = moving > 0 ? (mf / (mf + ms)) * moving : 0;
    const wS = moving > 0 ? (ms / (mf + ms)) * moving : 0;
    const [idle, fwd, right, left] = this.base;
    idle.setEffectiveWeight((1 - moving) * baseW);
    fwd.setEffectiveWeight(wF * baseW);
    fwd.setEffectiveTimeScale(vf >= 0 ? 1 : -1);
    right.setEffectiveWeight(vs > 0 ? wS * baseW : 0);
    left.setEffectiveWeight(vs < 0 ? wS * baseW : 0);
  }
}

const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _v = new THREE.Vector3();
