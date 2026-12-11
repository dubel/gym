import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

// Punch table. Hits are decided by glove contact (see contactWith): crosses and hooks only land on the head,
// jabs and uppercuts (body: true) on the torso or the head (a shorter boxer's jab lands on the chest). pierce: share of damage that gets through a guard.
export const MOVES = {
  jab:     { clip: 'jab',     body: true, dmg: 5,  cost: 7,  speed: 1.9,  pierce: 0.15, label: 'lewy prosty' },
  cross:   { clip: 'cross',   dmg: 9,  cost: 12, speed: 1.7,  pierce: 0.15, label: 'prawy prosty' },
  hook_l:  { clip: 'hook_l',  dmg: 11, cost: 15, speed: 1.5,  pierce: 0.35, label: 'lewy sierpowy' },
  hook_r:  { clip: 'hook_r',  dmg: 12, cost: 16, speed: 1.45, pierce: 0.35, label: 'prawy sierpowy' },
  upper_l: { clip: 'upper_l', body: true, dmg: 12, cost: 17, speed: 1.5,  pierce: 0.5,  label: 'lewy hak' },
  upper_r: { clip: 'upper_r', body: true, dmg: 14, cost: 18, speed: 1.45, pierce: 0.5,  label: 'prawy hak' },
};

const RECOVERY = 0.22;      // s after impact before the next action
const COMBO_WINDOW = 0.08;  // s after impact from which a queued punch fires
const LAYER_FADE = 0.12;    // s overlay cross-fade
const PUNCH_FADE_IN = 0.06;
const PUNCH_FADE_OUT = 0.4; // punches lunge the hips forward: ease back instead of snapping
const HIT_STUN = 0.5;
const WALK_SPEED = 1.5;     // m/s
const STRAFE_SPEED = 1.25;
const SIDE_CLIP = { right: 'walk_side_a', left: 'walk_side_b' };
// natural ground speed of each step clip (m/s, measured from Mixamo's root travel; walk_fwd is in place,
// estimated from its stride): playback is scaled so the feet keep up with the actual movement
const STEP_CLIP_SPEED = [0.6, 0.89, 0.89, 0.89]; // forward, back, right, left
// roaming the gym (training, away from the bags): an ordinary walk and a relaxed idle instead of the stance
const ROAM_WALK_SPEED = 1.2; // m/s the walk clip's stride covers (foot travel per cycle)
const KEEP_ROOT_MOTION = new Set(['ko', 'victory', 'getup', 'jab', 'cross', 'hook_l', 'hook_r', 'upper_l', 'upper_r']);
const SLIP_TIME = 0.5;      // s for a full slip / lean-back and return
const SLIP_COST = 5;
const SLIP_ANGLE = { left: -0.55, right: 0.55, back: 0.5 }; // rad of spine bend, spread over three bones
const GETUP_SPEED = 2;
// contact spheres (m)
export const GLOVE_R = 0.1;
const HEAD_R = 0.13, BODY_R = 0.17;
const DOWN_STATES = new Set(['down', 'ko', 'getup']);
const GUARD_HOLD = 0.12;       // s into the block clip
const LOW_GUARD_CRUNCH = 0.3;  // rad of forward spine bend that tucks the elbows over the body
const ST_MAX_FLOOR = 50;       // body shots lower the stamina ceiling down to this
const STUN_PER_DMG = 3.5;       // stun meter per point of clean head damage; 100 = stunned
const STUN_DECAY = 18;         // per second, from STUN_HOLD s after the last head shot
const STUN_HOLD = 1.2;
const STUN_TIME = 2.4;         // s of wobbling, defenceless
const RING_MARGIN = 0.35;      // m a falling body keeps from the ropes
// Leg turns (rad, about each leg's hip-ankle axis so the knee follows the toe; + turns toward the left).
// Mixamo's boxing stance points the rear (right) toe ~115 deg off the facing direction, nearly backwards;
// the victory clip splays both feet ~60 deg out. Knockdown and getting up keep the clips' legs.
const LEG_TURN = { fight: [0, 0.8], victory: [-0.6, 0.6], down: [0, 0], roam: [0, 0] }; // [left, right]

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

// Sample each clip once on a throwaway rig: punching hand = the one that extends most,
// impact = that glove furthest forward (hip lunge included), handStart = when it starts moving,
// travel = root motion of the hips.
function analyze(scene, clips) {
  const rig = SkeletonUtils.clone(scene);
  const mixer = new THREE.AnimationMixer(rig);
  const lh = rig.getObjectByName('mixamorigLeftHand');
  const rh = rig.getObjectByName('mixamorigRightHand');
  const chest = rig.getObjectByName('mixamorigSpine2');
  const hips = rig.getObjectByName('mixamorigHips');
  const head = rig.getObjectByName('mixamorigHead');
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const info = {};
  for (const clip of clips) {
    const act = mixer.clipAction(clip).play();
    let extL = 0, extR = 0, moveStart = -1;
    const samples = [];
    const head0 = new THREE.Vector3();
    for (let t = 0; t <= clip.duration * 0.7; t += 1 / 60) {
      mixer.setTime(t);
      rig.updateMatrixWorld(true);
      lh.getWorldPosition(a); rh.getWorldPosition(b); chest.getWorldPosition(c);
      extL = Math.max(extL, a.distanceTo(c)); extR = Math.max(extR, b.distanceTo(c));
      samples.push([t, a.z, b.z, a.clone(), b.clone()]); // the rig faces +Z
      // first moment the head really moves (the KO clip stands still for a while before falling)
      if (t === 0) head.getWorldPosition(head0);
      else if (moveStart < 0 && head.getWorldPosition(c).distanceTo(head0) > 0.05) moveStart = t;
    }
    // where root motion leaves the hips (model frame): lets a fall be steered away from the ropes
    mixer.setTime(clip.duration - 1e-3); rig.updateMatrixWorld(true); // at duration a looping action wraps to 0
    const end = hips.getWorldPosition(new THREE.Vector3());
    mixer.setTime(0); rig.updateMatrixWorld(true);
    const travel = end.sub(hips.getWorldPosition(a)).setY(0);
    act.stop();
    const hand = extL > extR ? 'Left' : 'Right';
    const k = hand === 'Left' ? 1 : 2;
    const impact = samples.reduce((m, s) => (s[k] > m[k] ? s : m))[0];
    // first moment the punching hand leaves the guard: punches skip the still lead-in before it
    const handStart = samples.find((s) => s[k + 2].distanceTo(samples[0][k + 2]) > 0.04)?.[0] ?? 0;
    info[clip.name] = { impact, hand, travel, moveStart: Math.max(0, moveStart), handStart };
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

    this.base = ['idle', 'walk_fwd', 'walk_back', SIDE_CLIP.right, SIDE_CLIP.left].map((n) => this.actions[n]);
    this.roamBase = ['idle_roam', 'walk_roam'].map((n) => this.actions[n]);
    for (const a of [...this.base, ...this.roamBase]) a.play().setEffectiveWeight(0);
    this.roam = false; // set by the game: walk like a person, not a boxer
    this.roamW = 0;
    this.layers = new Map(); // overlay action -> { w, target }

    const bone = (n) => this.model.getObjectByName(`mixamorig${n}`);
    this.head = bone('Head');
    this.neck = bone('Neck');
    this.hips = bone('Hips');
    this.chest = bone('Spine2');
    this.belly = bone('Spine');
    this.spine = ['Spine', 'Spine1', 'Spine2'].map(bone);
    this.legs = [[bone('LeftUpLeg'), bone('LeftFoot')], [bone('RightUpLeg'), bone('RightFoot')]];
    this.legTurn = [0, 0];
    this.arms = { Left: [bone('LeftHand'), bone('LeftForeArm')], Right: [bone('RightHand'), bone('RightForeArm')] };
    this.input = { mx: 0, my: 0, block: false, low: false, punch: null, slip: null };
    this.onSfx = null; // (name, fighter, data) -> plays a positioned sound
    this.stepDist = 0;
    this.reset(new THREE.Vector3(), 0);
  }

  reset(pos, yaw) {
    this.root.position.copy(pos);
    this.yaw = yaw;
    this.root.rotation.y = yaw;
    this.hp = 100; this.st = 100; this.stMax = 100;
    this.stun = 0; this.sinceHeadHit = 9;
    this.guardLow = false;
    this.fallShift = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.knock = new THREE.Vector3();
    this.localVel = new THREE.Vector2();
    this.state = 'free';
    this.stateTime = 0;
    this.move = null; this.queued = null; this.impactDone = false; this.punchId = 0;
    this.evadeT = 0; // > 0: just slipped a punch, the next one lands as a counter
    this.sinceSlip = 9;
    for (const a of this.layers.keys()) a.stop();
    this.layers.clear();
    this.input.punch = null;
  }

  get pos() { return this.root.position; }

  forward(out = new THREE.Vector3()) { return out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }

  headPos(out = new THREE.Vector3()) { return this.head.getWorldPosition(out); }

  // a punch that misses in this window counts as slipped
  get slipping() { return this.sinceSlip < SLIP_TIME + 0.3; }

  isDown() { return DOWN_STATES.has(this.state); }

  // glove centre: a little past the wrist along the forearm
  glove(side, out) {
    const [hand, fore] = this.arms[side];
    hand.getWorldPosition(out);
    return out.addScaledVector(_d.subVectors(out, fore.getWorldPosition(_d)).normalize(), 0.07);
  }

  headCenter(out) {
    this.head.getWorldPosition(out);
    return out.addScaledVector(_d.subVectors(out, this.neck.getWorldPosition(_d)).normalize(), 0.09);
  }

  // distance from p to the head hitbox: a capsule from the top of the chest to the crown, so shots
  // at the chin and a taller opponent's jaw count
  headDistance(p) {
    this.chest.getWorldPosition(_seg.start);
    this.headCenter(_seg.end);
    return _seg.closestPointToPoint(p, true, _o).distanceTo(p);
  }

  // what the punching glove touches right now; the target decides (a fighter: 'guard' | 'head' | 'body',
  // a bag: 'bag'), null = nothing yet
  contactWith(target) {
    return target.hitZone(this.glove(this.info[this.move.clip].hand, _g), this.move);
  }

  // a glove at g, thrown as move, touches this fighter where?
  hitZone(g, move) {
    if (this.isDown()) return null;
    const guard = this.isGuarding();
    if (guard && (this.glove('Left', _o).distanceTo(g) < GLOVE_R * 2.2 || this.glove('Right', _o).distanceTo(g) < GLOVE_R * 2.2)) return 'guard';
    if (this.headDistance(g) < GLOVE_R + HEAD_R) return guard && !this.guardLow ? 'guard' : 'head';
    if (!move.body) return null;
    for (const b of [this.chest, this.belly]) {
      if (b.getWorldPosition(_o).distanceTo(g) < GLOVE_R + BODY_R) return guard && this.guardLow ? 'guard' : 'body';
    }
    return null;
  }

  isGuarding() { return this.state === 'block' && this.st > 0 && this.stateTime > 0.06; }

  canAct() { return this.state === 'free' || this.state === 'block'; }

  // ---- overlay layers (punch, block, reactions) blended over locomotion ----
  playLayer(name, { speed = 1, once = true, time = 0, fadeIn = LAYER_FADE, fadeOut = LAYER_FADE } = {}) {
    const act = this.actions[name];
    for (const l of this.layers.values()) l.target = 0;
    act.reset();
    act.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
    act.clampWhenFinished = true;
    act.time = time;
    act.setEffectiveTimeScale(speed).play();
    const l = this.layers.get(act) ?? { w: 0, target: 1 };
    l.target = 1;
    l.fadeIn = fadeIn;
    l.fadeOut = fadeOut;
    this.layers.set(act, l);
    return act;
  }

  releaseLayers() { for (const l of this.layers.values()) l.target = 0; }

  setState(s) { this.state = s; this.stateTime = 0; }

  startSlip(dir) {
    if (this.st < SLIP_COST) return false;
    this.st -= SLIP_COST;
    this.slipDir = dir;
    this.sinceSlip = 0;
    this.releaseLayers();
    this.setState('slip');
    this.onSfx?.('slip', this);
    return true;
  }

  startPunch(key) {
    const m = MOVES[key];
    if (this.st < m.cost * 0.5) return false; // too gassed to throw
    const tired = 0.55 + 0.45 * (this.st / 100);
    this.st = Math.max(0, this.st - m.cost);
    this.move = m;
    this.moveKey = key;
    this.power = tired;
    this.speed = m.speed * (0.75 + 0.25 * tired);
    const info = this.info[m.clip];
    const start = Math.max(0, info.handStart - 0.04);
    this.impactT = (info.impact - start) / this.speed;
    this.impactDone = false;
    this.queued = null;
    this.punchId++;
    this.playLayer(m.clip, { speed: this.speed, time: start, fadeIn: PUNCH_FADE_IN, fadeOut: PUNCH_FADE_OUT });
    this.setState('punch');
    this.onSfx?.('swing', this, { power: m.dmg / 10 });
    return true;
  }

  // returns true when this hit left the fighter stunned
  takeHit(dmg, zone, from, move) {
    this.hp = Math.max(0, this.hp - dmg);
    this.onSfx?.('hurt', this, { dmg });
    if (zone === 'body') this.stMax = Math.max(ST_MAX_FLOOR, this.stMax - dmg * 0.6);
    else { this.stun += dmg * STUN_PER_DMG; this.sinceHeadHit = 0; }
    if (this.hp <= 0) { this.fall(from, move); return false; }
    this.move = null; this.queued = null;
    from.forward(this.knock).multiplyScalar(1.2 + dmg * 0.08);
    const react = zone === 'body' ? 'hit_body' : 'hit_head';
    if (this.state === 'stunned') { this.playLayer(react, { speed: 1.25 }); return false; }
    if (this.stun >= 100) {
      this.playLayer('hit_head', { speed: 0.4 });
      this.setState('stunned');
      return true;
    }
    this.playLayer(react, { speed: 1.25 });
    this.setState('hit');
    return false;
  }

  blockImpact(from, move) {
    from.forward(this.knock).multiplyScalar(0.5 + move.dmg * 0.03);
  }

  // knocked down: lies there while the count runs (state 'down'); stayDown() makes it final.
  // The fall starts where the KO clip starts moving and is turned to go the way the punch pushed:
  // straight back for straights and uppercuts, sideways along a hook's arc.
  fall(from, move) {
    this.move = null; this.queued = null;
    this.stun = 0;
    const ko = this.info.ko;
    this.playLayer('ko', { time: Math.max(0, ko.moveStart - 0.05) });
    this.setState('down');
    this.fallYaw = this.yaw;
    if (from) {
      const push = from.forward(this.knock);
      const side = move?.clip === 'hook_l' ? 0.8 : move?.clip === 'hook_r' ? -0.8 : 0; // left hook sweeps to the attacker's right
      push.addScaledVector(_r.set(-push.z, 0, push.x), side).setY(0).normalize();
      const travel = _a.copy(ko.travel).applyAxisAngle(_up, this.yaw);
      this.fallYaw = this.yaw + Math.atan2(Math.sin(Math.atan2(push.x, push.z) - Math.atan2(travel.x, travel.z)),
        Math.cos(Math.atan2(push.x, push.z) - Math.atan2(travel.x, travel.z)));
      push.multiplyScalar(1.4);
    }
    // predict where the body lands (clip root motion + knockback) and drift the root so it stays off the ropes
    if (this.ring) {
      const land = _a.copy(ko.travel).applyAxisAngle(_up, this.fallYaw).add(this.pos).addScaledVector(this.knock, 1 / 6);
      const r = this.ring, lim = r.half - RING_MARGIN;
      this.fallShift.set(
        THREE.MathUtils.clamp(land.x, r.cx - lim, r.cx + lim) - land.x, 0,
        THREE.MathUtils.clamp(land.z, r.cz - lim, r.cz + lim) - land.z);
    }
  }

  stayDown() { this.setState('ko'); }

  standUp(hp) {
    this.hp = hp;
    this.knock.set(0, 0, 0); this.vel.set(0, 0, 0);
    this.switchKeepingHips('getup', { speed: GETUP_SPEED });
    this.setState('getup');
  }

  // Instant layer switch that keeps the hips where they are: root-motion clips (ko, getup) leave
  // the body away from the root, so move the root by the difference instead of letting it pop.
  switchKeepingHips(name, opts) {
    const before = this.hips.getWorldPosition(_a);
    for (const act of this.layers.keys()) act.stop();
    this.layers.clear();
    if (name) this.layers.get(this.playLayer(name, opts)).w = 1;
    this.blend(0);
    this.mixer.update(0);
    const after = this.hips.getWorldPosition(_b);
    this.pos.x += before.x - after.x;
    this.pos.z += before.z - after.z;
  }

  celebrate() {
    this.playLayer('victory', { once: false });
    this.setState('victory');
  }

  // opp: what the fighter squares up to and punches at: another Fighter, or any target with pos and
  // hitZone(glove, move) (a punching bag, a point ahead while roaming the gym)
  update(dt, opp, onImpact) {
    const inp = this.input;
    this.stateTime += dt;

    this.evadeT = Math.max(0, this.evadeT - dt);
    this.sinceSlip += dt;
    this.sinceHeadHit += dt;
    if (this.sinceHeadHit > STUN_HOLD && this.state !== 'stunned') this.stun = Math.max(0, this.stun - STUN_DECAY * dt);
    if (this.state === 'down' && this.stateTime < 0.8) {
      this.pos.addScaledVector(this.fallShift, dt / 0.8);
      this.yaw = dampAngle(this.yaw, this.fallYaw, 12, dt); // twist with the punch while the hips are still over the feet
    }

    // always square up to the opponent, except once a punch is committed: it flies where it was aimed
    const committed = this.state === 'punch' && this.stateTime > 0.08;
    if (!this.isDown() && !committed) {
      const dx = opp.pos.x - this.pos.x, dz = opp.pos.z - this.pos.z;
      this.yaw = dampAngle(this.yaw, Math.atan2(dx, dz), 10, dt);
    }

    switch (this.state) {
      case 'free':
      case 'block':
        if (inp.punch && this.startPunch(inp.punch)) break;
        if (inp.slip && this.startSlip(inp.slip)) break;
        this.guardLow = !!inp.low;
        if (inp.block && this.state === 'free') { this.setState('block'); this.playLayer('block', { speed: 1.6 }); }
        else if (!inp.block && this.state === 'block') { this.setState('free'); this.releaseLayers(); }
        break;
      case 'punch':
        if (inp.punch) this.queued = inp.punch;
        // active window: from mid wind-up until just past full extension; first glove contact decides
        if (!this.impactDone && this.stateTime >= this.impactT * 0.5) {
          const zone = this.contactWith(opp);
          if (zone || this.stateTime >= this.impactT + 0.08) {
            this.impactDone = true;
            onImpact(this, opp, this.move, zone);
          }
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
      case 'slip':
        if (this.stateTime >= SLIP_TIME) this.setState('free');
        break;
      case 'stunned':
        if (this.stateTime >= STUN_TIME) { this.stun = 35; this.setState('free'); this.releaseLayers(); }
        break;
      case 'getup':
        if (this.stateTime >= this.clips.getup.duration / GETUP_SPEED) { this.switchKeepingHips(null); this.setState('free'); }
        break;
    }
    inp.punch = null; inp.slip = null;

    // hold the guard pose at its highest frame
    const blockAct = this.actions.block;
    // the block clip flinches with the arms over the head: freeze it early, gloves at the face;
    // the low guard adds a crunch on top (see applySpineBend)
    if (this.state === 'block' && blockAct.time > GUARD_HOLD) blockAct.time = GUARD_HOLD;

    // locomotion in the opponent-facing frame (my = toward, mx = right)
    const f = this.forward(_f), r = _r.set(-f.z, 0, f.x);
    const mobile = this.state === 'free' || this.state === 'block' || this.state === 'stunned';
    const slow = this.state === 'block' ? 0.5 : this.state === 'stunned' ? 0.3 : 1;
    const want = _v.set(0, 0, 0);
    if (mobile) {
      want.addScaledVector(f, inp.my * WALK_SPEED * slow).addScaledVector(r, inp.mx * STRAFE_SPEED * slow);
    } else if (this.state === 'slip' && this.stateTime < 0.25) {
      // the slip carries the whole body a short step off the punch line
      if (this.slipDir === 'back') want.addScaledVector(f, -2.2);
      else want.addScaledVector(r, this.slipDir === 'right' ? 1.4 : -1.4);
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
    this.st = Math.min(this.stMax, this.st + regen * dt);

    this.blend(dt);
    this.mixer.update(dt);
    this.applyStance(dt);
    this.applySpineBend();
  }

  // foot direction correction (see LEG_TURN), eased between states
  applyStance(dt) {
    const want = LEG_TURN[this.isDown() ? 'down' : this.state === 'victory' ? 'victory' : this.roam ? 'roam' : 'fight'];
    this.legs.forEach(([upLeg, foot], i) => {
      this.legTurn[i] += (want[i] - this.legTurn[i]) * (1 - Math.exp(-6 * dt));
      if (Math.abs(this.legTurn[i]) < 0.01) return;
      const axis = upLeg.getWorldPosition(_a).sub(foot.getWorldPosition(_b)).normalize();
      _q.setFromAxisAngle(axis, this.legTurn[i]);
      upLeg.parent.getWorldQuaternion(_pq);
      _lq.copy(_pq).invert().multiply(_q).multiply(_pq);
      upLeg.quaternion.premultiply(_lq);
      upLeg.updateMatrixWorld(true);
    });
  }

  // procedural spine bend on top of the clip: slips (sideways / back), the low guard's crunch, a stunned wobble
  applySpineBend() {
    const f = this.forward(_f), right = _r.set(-f.z, 0, f.x);
    let axis, angle;
    if (this.state === 'slip') {
      const t = this.stateTime / SLIP_TIME;
      const w = t < 0.25 ? t / 0.25 : t < 0.6 ? 1 : Math.max(0, 1 - (t - 0.6) / 0.4);
      axis = this.slipDir === 'back' ? right : f;
      angle = SLIP_ANGLE[this.slipDir] * w * w * (3 - 2 * w);
    } else if (this.state === 'block' && this.guardLow) {
      axis = right; angle = -LOW_GUARD_CRUNCH * Math.min(1, this.stateTime / 0.12);
    } else if (this.state === 'stunned') {
      axis = f; angle = 0.22 * Math.sin(this.stateTime * 7) * Math.min(1, (STUN_TIME - this.stateTime) / 0.4);
    } else return;
    _q.setFromAxisAngle(axis, angle / this.spine.length);
    for (const b of this.spine) {
      b.parent.getWorldQuaternion(_pq);
      // world-space rotation R applied to a bone: local' = P^-1 R P local
      _lq.copy(_pq).invert().multiply(_q).multiply(_pq);
      b.quaternion.premultiply(_lq);
      b.updateMatrixWorld(true);
    }
  }

  blend(dt) {
    let sum = 0;
    for (const [act, l] of this.layers) {
      const step = dt / (l.target > l.w ? l.fadeIn : l.fadeOut);
      l.w = l.target > l.w ? Math.min(l.target, l.w + step) : Math.max(l.target, l.w - step);
      if (l.w === 0 && l.target === 0) { act.stop(); this.layers.delete(act); continue; }
      sum += l.w;
    }
    const norm = sum > 1 ? 1 / sum : 1;
    for (const [act, l] of this.layers) act.setEffectiveWeight(l.w * norm);
    const baseW = Math.max(0, 1 - sum);

    // directional blend: each step clip by its share of the walking direction; full weight from a
    // slow shuffle up, playback rate following the speed
    const { x: vx, y: vy } = this.localVel;
    const speed = Math.hypot(vx, vy);
    const moving = Math.min(1, speed / 0.35);
    const total = Math.abs(vx) + Math.abs(vy) || 1;
    const share = [Math.max(0, vy), Math.max(0, -vy), Math.max(0, vx), Math.max(0, -vx)].map((v) => v / total);
    const nominal = share.reduce((n, w, i) => n + w * STEP_CLIP_SPEED[i], 0);
    // standing still: nominal is 0, and a NaN time scale would freeze the clips for good
    const rate = nominal > 0 ? THREE.MathUtils.clamp(speed / nominal, 0.7, 1.6) : 1;
    // boxing footwork and the roaming walk cross-fade
    this.roamW += ((this.roam ? 1 : 0) - this.roamW) * (1 - Math.exp(-5 * dt));
    const box = baseW * (1 - this.roamW), roam = baseW * this.roamW;
    const [idle, ...steps] = this.base; // walk_fwd, walk_back, side right, side left
    idle.setEffectiveWeight((1 - moving) * box);
    steps.forEach((a, i) => a.setEffectiveWeight(share[i] * moving * box).setEffectiveTimeScale(rate));
    const [still, walk] = this.roamBase;
    const walking = Math.min(1, speed / 0.3);
    still.setEffectiveWeight((1 - walking) * roam);
    walk.setEffectiveWeight(walking * roam).setEffectiveTimeScale(THREE.MathUtils.clamp(speed / ROAM_WALK_SPEED, 0.6, 1.5));
  }

  // a swinging bag barges into the fighter: pushed along dir at speed v (m/s); a hard one staggers, never floors
  shoved(dir, v) {
    this.knock.addScaledVector(dir, v * 2);
    if (v > 0.55 && this.canAct()) {
      this.move = null; this.queued = null;
      this.playLayer('hit_body', { speed: 1.6 });
      this.setState('hit');
    }
  }
}

const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _v = new THREE.Vector3(), _d = new THREE.Vector3();
const _g = new THREE.Vector3(), _o = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3();
const _seg = new THREE.Line3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion(), _pq = new THREE.Quaternion(), _lq = new THREE.Quaternion();
