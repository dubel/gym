import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Fighter } from './fighter.js';
import { CameraRig } from './camera.js';
import { AIController } from './ai.js';
import { Input } from './input.js';
import { sfx } from './audio.js';

const ROUNDS = 3;
const ROUND_TIME = 60;
const BREAK_TIME = 4;
const MIN_GAP = 0.8; // fighters' bodies never overlap closer than this (m)
// Ring interior from the corner posts in gym.glb (metres); fighters keep 0.4 m off the ropes.
const RING = { cx: -1.70, cz: 0.245, half: 2.31 - 0.4 };

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0b0d);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.35;
const camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.05, 60);
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x302820, 0.8));
const key = new THREE.DirectionalLight(0xfff1dd, 1.5);
key.position.set(RING.cx + 2, 7, RING.cz + 3);
key.target.position.set(RING.cx, 0, RING.cz);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 15 });
key.shadow.bias = -0.0005;
key.shadow.normalBias = 0.02;
scene.add(key, key.target);
const spot = new THREE.SpotLight(0xffffff, 30, 12, 0.7, 0.5, 1.6);
spot.position.set(RING.cx, 5.5, RING.cz);
spot.target.position.set(RING.cx, 0, RING.cz);
scene.add(spot, spot.target);

// ---------- loading ----------
const manager = new THREE.LoadingManager();
manager.onProgress = (_u, done, total) => { $('pct').textContent = `${Math.round((done / total) * 100)}%`; };
const BASE = import.meta.env.BASE_URL; // '/' in dev, the site's sub-path when deployed (dubel.dev/gym/)
const draco = new DRACOLoader(manager).setDecoderPath(`${BASE}draco/`);
const loader = new GLTFLoader(manager).setDRACOLoader(draco);
const $ = (id) => document.getElementById(id);

const [gymGltf, blueGltf, redGltf] = await Promise.all(
  ['assets/gym.glb', 'assets/boxer_blue.glb', 'assets/boxer_red.glb'].map((u) => loader.loadAsync(BASE + u)),
);

// ---------- gym: collision + fade sets ----------
const gym = gymGltf.scene;
scene.add(gym);
gym.updateMatrixWorld(true);
const solids = [], fadeables = [], ringMeshes = [];
const STRUCTURE = /Wall|Ground|Ceiling|Carpet|Glass/;
gym.traverse((o) => {
  if (!o.isMesh) return;
  o.receiveShadow = true;
  const isRing = /^Ring_/.test(o.name) || /^Ring_/.test(o.parent?.name ?? '');
  const matName = (Array.isArray(o.material) ? o.material[0] : o.material).name;
  if (isRing) { ringMeshes.push(o); fadeables.push(o); o.castShadow = true; return; }
  if (/Ground|Carpet/.test(matName)) return;
  solids.push(o);
  if (!STRUCTURE.test(matName)) fadeables.push(o);
});
const down = new THREE.Raycaster(new THREE.Vector3(RING.cx, 4, RING.cz), new THREE.Vector3(0, -1, 0));
const floorY = down.intersectObjects(ringMeshes, false)[0]?.point.y ?? 0.34;

// ---------- fighters ----------
const player = new Fighter(blueGltf, 'NIEBIESKI');
const opp = new Fighter(redGltf, 'CZERWONY');
scene.add(player.root, opp.root);
const ai = new AIController(opp, player);
const input = new Input();
const rig = new CameraRig(camera, { solids, fadeables });

// ---------- positioned fighter sounds ----------
const VOICE = new Map([[player, 0.95], [opp, 1.12]]); // pitch per fighter
const _camRight = new THREE.Vector3(), _rel = new THREE.Vector3();
function at(f, gain = 1) {
  _camRight.setFromMatrixColumn(camera.matrixWorld, 0);
  _rel.subVectors(f.pos, camera.position);
  return {
    pan: THREE.MathUtils.clamp(_rel.dot(_camRight) / 2.5, -0.8, 0.8),
    gain: gain / (1 + Math.max(0, _rel.length() - 2) * 0.25),
    pitch: VOICE.get(f),
  };
}
function fighterSfx(name, f, data = {}) {
  if (name === 'swing') { sfx.swing({ ...at(f), power: data.power }); sfx.exhale(at(f)); }
  else if (name === 'hurt') sfx.hurt({ ...at(f), dmg: data.dmg });
  else if (name === 'step') sfx.step(at(f, 0.8));
  else if (name === 'slip') sfx.swing({ ...at(f, 0.6), power: 0.6 });
}
player.onSfx = opp.onSfx = fighterSfx;
player.ring = opp.ring = RING; // falls are steered to land inside

// gassed fighters pant, faster the emptier the tank
function updateBreathing(dt) {
  for (const f of [player, opp]) {
    const tired = 1 - f.st / 45;
    if (tired <= 0 || f.state === 'ko') { f.breathT = 0; continue; }
    f.breathT = (f.breathT ?? 0) - dt;
    if (f.breathT > 0) continue;
    f.inhale = !f.inhale;
    sfx.breath({ ...at(f, 0.6 + tired * 0.6), inhale: f.inhale });
    f.breathT = (f.inhale ? 0.35 : 0.45) * (1.4 - tired * 0.6);
  }
}

// ---------- match flow ----------
const game = { phase: 'intro', t: 0, round: 1, time: ROUND_TIME, score: { p: 0, o: 0 }, hitStop: 0, slowMo: 0, winner: null, log: [], paused: false,
  kd: { p: 0, o: 0 }, kdRound: { p: 0, o: 0 }, downed: null, count: 0, mash: 0, need: 0, aiRise: 0, how: 'KO' };
const side = (f) => (f === player ? 'p' : 'o');
const msg = (m, s = '') => { $('msg').textContent = m; $('sub').textContent = s; };

function placeFighters() {
  player.reset(new THREE.Vector3(RING.cx - 1.2, floorY, RING.cz), Math.PI / 2);
  opp.reset(new THREE.Vector3(RING.cx + 1.2, floorY, RING.cz), -Math.PI / 2);
}

function startRound() {
  const hp = [player.hp, opp.hp];
  game.kdRound = { p: 0, o: 0 };
  placeFighters();
  if (game.round > 1) { player.hp = Math.min(100, hp[0] + 15); opp.hp = Math.min(100, hp[1] + 15); }
  ai.reset();
  rig.snap();
  game.phase = 'intro'; game.t = 0; game.time = ROUND_TIME;
  msg(`RUNDA ${game.round}`);
}

function newMatch() {
  game.round = 1; game.score = { p: 0, o: 0 }; game.winner = null; game.kd = { p: 0, o: 0 };
  startRound();
}

function finish(winner, how) {
  game.phase = 'end'; game.t = 0; game.winner = winner;
  winner?.celebrate();
  const who = winner === player ? 'WYGRYWASZ' : winner ? 'PRZEGRYWASZ' : 'REMIS';
  msg(`${how} — ${who}`, input.hasPad ? 'A / Menu — rewanż' : 'Enter — rewanż');
}

let feedTimer = 0;
function feed(text, color) {
  const el = $('feed');
  el.textContent = text; el.style.color = color; el.style.opacity = 1;
  clearTimeout(feedTimer);
  feedTimer = setTimeout(() => (el.style.opacity = 0), 900);
  game.log.push(text);
  if (game.log.length > 20) game.log.shift();
}

// attacker's punch window resolved: zone is what the glove touched ('guard' | 'head' | 'body'), null = miss
function resolveHit(att, def, move, zone) {
  if (def.isDown() || game.phase !== 'fight') return;
  const label = move.label.toUpperCase();
  if (!zone) {
    sfx.whoosh(at(att)); att.st = Math.max(0, att.st - 3);
    if (def.slipping) {
      def.evadeT = 0.8;
      feed(def === player ? `UNIK — kontruj!` : `${label} — unik`, def === player ? '#7dffb0' : '#aaa');
    } else if (att === player) feed(`${label} — pudło`, '#aaa');
    return;
  }

  let dmg = move.dmg * att.power;
  if (zone === 'guard') {
    dmg *= move.pierce;
    def.st = Math.max(0, def.st - move.cost * 0.7);
    def.blockImpact(att, move);
    def.hp = Math.max(0, def.hp - dmg);
    sfx.block(at(def));
    if (def === player) { rig.shake(0.03); input.rumble(0.25, 0.2, 80); }
    feed(`${label} — blok`, '#9cf');
    if (def.hp <= 0) def.fall(att, move);
  } else {
    const counter = (def.state === 'punch' && !def.impactDone) || att.evadeT > 0;
    if (counter) dmg *= att.evadeT > 0 ? 1.5 : 1.3;
    if (def.state === 'stunned') dmg *= 1.3;
    att.evadeT = 0;
    if (zone === 'body') def.st = Math.max(0, def.st - dmg * 0.8); // body work drains the tank
    feed(`${label}${counter ? ' (kontra)' : ''} — ${dmg.toFixed(0)}`, att === player ? '#ffd24d' : '#ff6b6b');
    if (def.takeHit(dmg, zone, att, move)) {
      feed(def === player ? 'OSZOŁOMIONY — uciekaj!' : 'OSZOŁOMIONY — dobijaj!', def === player ? '#ff6b6b' : '#ffd24d');
      sfx.ko(); rig.shake(0.15);
    }
    sfx.hit({ ...at(def), dmg, body: zone === 'body' });
    if (def === player) input.rumble(0.5 + dmg * 0.03, 0.5, 160);
    else if (att === player) input.rumble(0.15, 0.35, 70);
    game.hitStop = 0.05 + dmg * 0.004;
    rig.shake(def === player ? 0.12 : 0.05);
    if (def === player) { $('flash').style.opacity = 1; setTimeout(() => ($('flash').style.opacity = 0), 120); }
  }
  game.score[side(att)] += dmg;
  if (def.state === 'down') knockdown(def);
}

// ---------- knockdowns: referee counts, the downed fighter mashes punch buttons to rise ----------
function knockdown(def) {
  const s = side(def);
  game.kd[s]++; game.kdRound[s]++;
  game.score[s === 'p' ? 'o' : 'p'] += 10;
  sfx.ko(); rig.shake(0.2);
  game.slowMo = 0.9; // let the fall land
  if (def === player) input.rumble(1, 1, 500);
  if (game.kdRound[s] >= 3) return endByKO(def, 'TKO');
  Object.assign(game, { phase: 'count', t: 0, count: 0, downed: def, mash: 0, need: 6 + 6 * game.kd[s] });
  // the AI rises at a random count, and stays down more often after each knockdown
  game.aiRise = Math.random() < [0, 0.1, 0.45][Math.min(2, game.kd[s] - 1)] ? 99 : 3 + Math.floor(Math.random() * 5);
  msg('NOKDAUN!');
}

function endByKO(def, how) {
  def.stayDown();
  game.phase = 'ko'; game.t = 0; game.how = how;
  msg(how === 'TKO' ? 'TKO!' : 'NOKAUT!');
}

function updateCount() {
  const d = game.downed;
  if (d.state === 'down') {
    const c = Math.floor((game.t - 1.5) / 0.9) + 1; // referee: one count every 0.9 s, once the body is down
    if (c > game.count && c >= 1) {
      game.count = c;
      sfx.count();
      if (c >= 10) return endByKO(d, 'KO');
    }
    const bar = Math.min(10, Math.round((game.mash / game.need) * 10));
    if (game.count >= 1) {
      msg(String(game.count), d === player
        ? `${input.hasPad ? 'przyciski ciosów' : 'J / K / LPM'} — wstawaj!  ${'▮'.repeat(bar)}${'▯'.repeat(10 - bar)}`
        : '');
    }
    const rise = d === player ? game.mash >= game.need : game.count >= game.aiRise;
    if (rise) {
      d.standUp(Math.max(15, 50 - 12 * game.kd[side(d)]));
      msg(String(game.count), 'wstaje…');
    }
  } else if (d.state === 'free') {
    game.phase = 'fight'; game.t = 0;
    msg('WALCZ!'); sfx.bell(1);
    setTimeout(() => { if (game.phase === 'fight' && $('msg').textContent === 'WALCZ!') msg(''); }, 900);
  }
}

function updateGame(dt) {
  game.t += dt;
  switch (game.phase) {
    case 'intro':
      if (game.t > 1.6 && $('msg').textContent !== 'WALCZ!') { msg('WALCZ!'); sfx.bell(1); }
      if (game.t > 2.2) { game.phase = 'fight'; game.t = 0; msg(''); }
      break;
    case 'fight':
      game.time -= dt;
      if (game.time <= 0) {
        game.time = 0; game.phase = 'break'; game.t = 0; sfx.bell(3);
        msg('KONIEC RUNDY', `punkty: ${game.score.p.toFixed(0)} : ${game.score.o.toFixed(0)}`);
      }
      break;
    case 'break':
      if (game.t > BREAK_TIME) {
        if (game.round < ROUNDS) { game.round++; startRound(); }
        else {
          const d = game.score.p - game.score.o;
          finish(Math.abs(d) < 1 ? null : d > 0 ? player : opp, 'DECYZJA SĘDZIÓW');
        }
      }
      break;
    case 'count':
      updateCount();
      break;
    case 'ko':
      if (game.t > 2.5) finish(player.state === 'ko' ? opp : player, game.how);
      break;
  }
}
input.onAction = (a) => {
  if (game.phase === 'end') { newMatch(); return; }
  if (a === 'pause' && game.phase === 'fight') {
    game.paused = !game.paused;
    msg(game.paused ? 'PAUZA' : '', game.paused ? (input.hasPad ? 'Menu — wznów' : 'Esc / P — wznów') : '');
  }
};

// keep fighters apart and inside the ropes
function constrain() {
  const d = new THREE.Vector3().subVectors(opp.pos, player.pos).setY(0);
  const len = d.length();
  if (len < MIN_GAP && len > 1e-4 && !player.isDown() && !opp.isDown()) {
    const push = d.multiplyScalar((MIN_GAP - len) / len / 2);
    opp.pos.add(push); player.pos.sub(push);
  }
  for (const f of [player, opp]) {
    if (f.isDown()) continue; // a falling fighter may land on the ropes
    f.pos.x = THREE.MathUtils.clamp(f.pos.x, RING.cx - RING.half, RING.cx + RING.half);
    f.pos.z = THREE.MathUtils.clamp(f.pos.z, RING.cz - RING.half, RING.cz + RING.half);
    f.pos.y = floorY;
  }
}

function updateHud() {
  $('p-hp').style.width = `${player.hp}%`; $('p-st').style.width = `${player.st}%`;
  $('o-hp').style.width = `${opp.hp}%`; $('o-st').style.width = `${opp.st}%`;
  for (const [f, k] of [[player, 'p'], [opp, 'o']]) {
    // stamina ceiling lost to body shots shows as a red end of the bar; stun meter below
    $(`${k}-st`).parentElement.style.setProperty('--lost', `${100 - f.stMax}%`);
    $(`${k}-stun`).style.width = `${Math.min(100, f.state === 'stunned' ? 100 : f.stun)}%`;
  }
  // stunned player: the picture swims
  const blur = player.state === 'stunned' ? 2.5 * Math.min(1, (2.4 - player.stateTime) / 0.5) : 0;
  renderer.domElement.style.filter = blur > 0.05 ? `blur(${blur.toFixed(2)}px) saturate(.7)` : '';
  $('round').textContent = `RUNDA ${game.round}/${ROUNDS}`;
  const s = Math.ceil(game.time);
  $('timer').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  if (helpPad !== input.hasPad) {
    helpPad = input.hasPad;
    $('help').textContent = helpPad ? HELP_PAD : HELP_KEYS;
  }
}
let helpPad = null;
const HELP_KEYS = 'WASD ruch · LPM / J lewy prosty · PPM / K prawy prosty · Q / E sierpowe · Z / C haki · Spacja garda · Shift garda nisko · F + A/D/S unik · kółko zoom · Esc pauza';
const HELP_PAD = 'LS ruch · LB / RB proste · LT / RT sierpowe · X / B haki · A garda · Y garda nisko · RS unik · krzyżak kamera · Menu pauza';

// ---------- loop ----------
const clock = new THREE.Clock();
const mashInput = {};
function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  input.poll();
  if (game.paused) { renderer.render(scene, camera); requestAnimationFrame(frame); return; }
  let sim = dt;
  if (game.hitStop > 0) { game.hitStop -= dt; sim = dt * 0.08; }
  else if (game.slowMo > 0) { game.slowMo -= dt; sim = dt * 0.35; }

  if (game.phase === 'fight') { input.apply(player.input); ai.update(sim); }
  else {
    if (game.phase === 'count' && game.downed === player) { input.apply(mashInput); if (mashInput.punch) game.mash++; }
    input.clear(player.input); input.clear(opp.input);
  }

  player.update(sim, opp, resolveHit);
  opp.update(sim, player, resolveHit);
  constrain();
  updateGame(dt);
  updateBreathing(dt);
  rig.nudge(input.camYaw, input.camZoom, dt);
  rig.update(dt, player, opp);
  updateHud();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

$('loading').remove();
newMatch();
frame();
window.__game = { game, player, opp, ai, rig, camera, scene, renderer }; // console debugging handle
