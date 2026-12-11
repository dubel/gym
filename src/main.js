import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Fighter } from './fighter.js';
import { Bag } from './bag.js';
import { CameraRig } from './camera.js';
import { AIController, LEVELS } from './ai.js';
import { Replay } from './replay.js';
import { Input } from './input.js';
import { sfx } from './audio.js';

const ROUNDS = 3;
const ROUND_TIME = 60;
const BREAK_TIME = 8; // the corner: round stats and the judges' cards (Enter / A skips)
const REPLAY_SPEED = 0.4;
// Judges score each round 10-9 (10-10 if close) from what landed, each weighing it a little differently;
// a knockdown costs the fighter a point.
const JUDGES = [
  { name: 'A', dmg: 1, landed: 0.6, power: 2.4 },
  { name: 'B', dmg: 1.3, landed: 0.3, power: 1.6 },
  { name: 'C', dmg: 0.8, landed: 1, power: 1.2 },
];
const MIN_GAP = 0.8; // fighters' bodies never overlap closer than this (m)
// Ring interior from the corner posts in gym.glb (metres); fighters keep 0.4 m off the ropes.
const RING = { cx: -1.70, cz: 0.245, half: 2.31 - 0.4 };
// training: the gym floor around the ring
const BODY_R = 0.32;  // m, a fighter's footprint against walls, equipment and the ring
const LOCK_ON = 1.5;  // m from a bag: square up to it (strafe around it like an opponent)
const LOCK_OFF = 2.1; // m: back to roaming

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
const solids = [], fadeables = [], ringMeshes = [], floors = [], walls = [], bags = [];
const STRUCTURE = /Wall|Ground|Ceiling|Carpet|Glass/;
gym.traverse((o) => {
  if (!o.isMesh) return;
  o.receiveShadow = true;
  if (/^Bag_\d+$/.test(o.name)) { bags.push(new Bag(o)); o.castShadow = true; }
  const isRing = /^Ring_/.test(o.name) || /^Ring_/.test(o.parent?.name ?? '');
  const matName = (Array.isArray(o.material) ? o.material[0] : o.material).name;
  if (isRing) { ringMeshes.push(o); fadeables.push(o); o.castShadow = true; return; }
  if (/Ground|Carpet/.test(matName)) { floors.push(o); return; }
  solids.push(o);
  if (!STRUCTURE.test(matName)) fadeables.push(o);
  // what a walking body bumps into: anything standing in knee-to-chest height, except the bags (they swing)
  if (/Ceiling|Glass/.test(matName) || o.name.startsWith('Bag_')) return;
  const box = new THREE.Box3().setFromObject(o);
  if (box.min.y < 1.2 && box.max.y > 0.15) walls.push({ mesh: o, box });
});
const ringBox = new THREE.Box3(); // the raised ring is a block on the gym floor
for (const m of ringMeshes) ringBox.expandByObject(m);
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
function atPoint(p, gain = 1) {
  _camRight.setFromMatrixColumn(camera.matrixWorld, 0);
  _rel.subVectors(p, camera.position);
  return {
    pan: THREE.MathUtils.clamp(_rel.dot(_camRight) / 2.5, -0.8, 0.8),
    gain: gain / (1 + Math.max(0, _rel.length() - 2) * 0.25),
  };
}
const at = (f, gain = 1) => ({ ...atPoint(f.pos, gain), pitch: VOICE.get(f) });
function fighterSfx(name, f, data = {}) {
  if (name === 'swing') { sfx.swing({ ...at(f), power: data.power }); sfx.exhale(at(f)); }
  else if (name === 'hurt') sfx.hurt({ ...at(f), dmg: data.dmg });
  else if (name === 'step') sfx.step(at(f, 0.8));
  else if (name === 'slip') sfx.swing({ ...at(f, 0.6), power: 0.6 });
}
player.onSfx = opp.onSfx = fighterSfx;
for (const b of bags) {
  b.onSfx = (name, bag, d) => {
    if (name === 'hit') {
      sfx.bag({ ...atPoint(d.p), dmg: d.dmg });
      setTimeout(() => sfx.chain({ ...atPoint(bag.pivot, 0.8), k: Math.min(1, d.dmg / 12) }), 40);
    } else if (name === 'bump') {
      sfx.bag({ ...atPoint(d.p, 0.6), dmg: d.v * 6 });
      if (d.v > 0.55) sfx.hurt({ ...at(player, 0.7), dmg: 4 }); // staggered (see Fighter.shoved)
    } else sfx.chain({ ...atPoint(bag.pivot, 0.5), k: d.k * 0.6 });
  };
}
player.ring = opp.ring = RING; // falls are steered to land inside

// gassed fighters pant, faster the emptier the tank
function updateBreathing(dt) {
  for (const f of mode === 'train' ? [player] : [player, opp]) {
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
const newStats = () => ({ thrown: 0, landed: 0, power: 0, body: 0, blocked: 0, dmg: 0, kd: 0 });
const game = { phase: 'intro', t: 0, simT: 0, round: 1, time: ROUND_TIME, hitStop: 0, slowMo: 0, winner: null, log: [], paused: false,
  kd: { p: 0, o: 0 }, kdRound: { p: 0, o: 0 }, downed: null, count: 0, mash: 0, need: 0, aiRise: 0, how: 'KO',
  rs: { p: newStats(), o: newStats() }, ms: { p: newStats(), o: newStats() }, cards: JUDGES.map(() => []) };
const replay = new Replay([player, opp]);
let mode = 'menu'; // 'menu' (sparring scene idling behind the menu) | 'spar' | 'train'
const side = (f) => (f === player ? 'p' : 'o');
const msg = (m, s = '') => {
  $('msg').textContent = m; $('sub').textContent = s;
  $('msg').classList.toggle('long', m.length > 16); // decisions: one line, smaller
};

function placeFighters() {
  player.reset(new THREE.Vector3(RING.cx - 1.2, floorY, RING.cz), Math.PI / 2);
  opp.reset(new THREE.Vector3(RING.cx + 1.2, floorY, RING.cz), -Math.PI / 2);
}

function startRound() {
  const hp = [player.hp, opp.hp];
  game.kdRound = { p: 0, o: 0 };
  game.rs = { p: newStats(), o: newStats() };
  placeFighters();
  if (game.round > 1) { player.hp = Math.min(100, hp[0] + 15); opp.hp = Math.min(100, hp[1] + 15); }
  ai.reset();
  rig.flyover(2);
  corner(false);
  game.phase = 'intro'; game.t = 0; game.time = ROUND_TIME;
  msg(`RUNDA ${game.round}`);
}

function newMatch() {
  game.round = 1; game.winner = null; game.kd = { p: 0, o: 0 };
  game.ms = { p: newStats(), o: newStats() };
  game.cards = JUDGES.map(() => []);
  replay.clear(); replay.clip = null;
  startRound();
}

function finish(winner, how, detail = '') {
  game.phase = 'end'; game.t = 0; game.winner = winner;
  winner?.celebrate();
  const who = winner === player ? 'WYGRYWASZ' : winner ? 'PRZEGRYWASZ' : 'REMIS';
  const hint = input.hasPad ? 'A — rewanż · B — menu' : 'Enter — rewanż · Esc — menu';
  msg(`${how} — ${who}`, detail ? `${detail}   ·   ${hint}` : hint);
  corner(true);
}

// ---------- scoring: round stats, judges' cards, the corner panel ----------
function bump(s, key, v = 1) { game.rs[s][key] += v; game.ms[s][key] += v; }

function scoreRound() {
  const { p, o } = game.rs;
  JUDGES.forEach((j, i) => {
    const view = (st) => (st.dmg * j.dmg + st.landed * j.landed + st.power * j.power) * (0.92 + Math.random() * 0.16);
    const vp = view(p), vo = view(o);
    const card = [10, 10];
    if (Math.abs(vp - vo) > 2 + 0.04 * Math.max(vp, vo)) card[vp > vo ? 1 : 0] = 9;
    card[0] -= game.kdRound.p; card[1] -= game.kdRound.o;
    game.cards[i].push(card);
  });
}

function decision() {
  const totals = game.cards.map((c) => c.reduce((t, [a, b]) => [t[0] + a, t[1] + b], [0, 0]));
  const pw = totals.filter(([a, b]) => a > b).length, ow = totals.filter(([a, b]) => b > a).length;
  const winner = pw >= 2 ? player : ow >= 2 ? opp : null;
  const kind = !winner ? 'REMIS' : pw === 3 || ow === 3 ? 'JEDNOGŁOŚNA' : pw + ow === 3 ? 'NIEJEDNOGŁOŚNA' : 'WIĘKSZOŚCIOWA';
  finish(winner, winner ? `DECYZJA ${kind}` : 'DECYZJA', totals.map(([a, b]) => `${a}–${b}`).join(' · '));
}

// stats of this round (break) or the whole fight (end), with the cards so far
function corner(show) {
  const el = $('corner');
  el.hidden = !show;
  if (!show) return;
  const whole = game.phase === 'end';
  const { p, o } = whole ? game.ms : game.rs;
  const pct = (s) => (s.thrown ? Math.round((100 * s.landed) / s.thrown) : 0);
  const rows = [
    ['Trafione / zadane', (s) => `${s.landed} / ${s.thrown} (${pct(s)}%)`],
    ['Mocne ciosy', (s) => s.power],
    ['Na korpus', (s) => s.body],
    ['W gardę', (s) => s.blocked],
    ['Obrażenia', (s) => Math.round(s.dmg)],
    ['Nokdauny', (s) => s.kd],
  ];
  const cell = (t, cls = '') => `<td class="${cls}">${t}</td>`;
  let html = `<div class="ctitle">${whole ? 'PODSUMOWANIE WALKI' : `RUNDA ${game.round} — NAROŻNIK`}</div><table>`;
  html += `<tr>${cell('')}${cell('TY', 'blue')}${cell(opp.name, 'red')}</tr>`;
  for (const [label, f] of rows) html += `<tr>${cell(label, 'lab')}${cell(f(p))}${cell(f(o))}</tr>`;
  html += '</table>';
  if (game.cards[0].length) {
    html += '<div class="ctitle small">KARTY SĘDZIÓW</div><table>';
    JUDGES.forEach((j, i) => {
      const c = game.cards[i];
      const t = c.reduce((s, [a, b]) => [s[0] + a, s[1] + b], [0, 0]);
      html += `<tr>${cell(`Sędzia ${j.name}`, 'lab')}${c.map(([a, b]) => cell(`${a}–${b}`)).join('')}${cell(`${t[0]}–${t[1]}`, 'tot')}</tr>`;
    });
    html += '</table>';
  }
  if (!whole) html += `<div class="chint">${input.hasPad ? 'A' : 'Enter'} — dalej</div>`;
  el.innerHTML = html;
}

function nextRound() {
  if (game.round < ROUNDS) { game.round++; startRound(); }
  else decision();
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
  const s = side(att);
  bump(s, 'thrown');
  if (!zone) {
    sfx.whoosh(at(att)); att.st = Math.max(0, att.st - 3);
    if (def.slipping) {
      def.evadeT = 0.8;
      feed(def === player ? `UNIK — kontruj!` : `${label} — unik`, def === player ? '#7dffb0' : '#aaa');
    } else if (att === player) feed(`${label} — pudło`, '#aaa');
    return;
  }

  let dmg = move.dmg * att.power * (att === opp ? ai.level.dmg : 1);
  if (zone === 'guard') {
    bump(s, 'blocked');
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
    bump(s, 'landed');
    if (zone === 'body') bump(s, 'body');
    if (!move.clip.startsWith('jab') && move.clip !== 'cross') bump(s, 'power'); // hooks and uppercuts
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
  bump(s, 'dmg', dmg);
  if (def.state === 'down') knockdown(def);
}

// ---------- knockdowns: referee counts, the downed fighter mashes punch buttons to rise ----------
function knockdown(def) {
  const s = side(def);
  game.kd[s]++; game.kdRound[s]++;
  bump(s === 'p' ? 'o' : 'p', 'kd');
  replay.mark(game.simT, def === player ? opp : player, def); // keep this one for the knockout replay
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

// ---------- knockout replay: the decisive knockdown again, slowed, from the side ----------
const shot = { from: new THREE.Vector3(), to: new THREE.Vector3(), look: new THREE.Vector3(), keep: null, hitDone: false };
function startReplay() {
  const c = replay.clip;
  shot.keep = [player, opp].map((f) => [f.pos.clone(), f.yaw]);
  replay.apply(c.hit);
  const mid = c.att.pos.clone().add(c.def.pos).multiplyScalar(0.5);
  const axis = c.def.pos.clone().sub(c.att.pos).setY(0).normalize();
  const sideways = new THREE.Vector3(-axis.z, 0, axis.x);
  // stand on whichever side has more room inside the ropes
  const toCentre = new THREE.Vector3(RING.cx - mid.x, 0, RING.cz - mid.z);
  if (sideways.dot(toCentre) < 0) sideways.negate();
  const base = mid.clone().addScaledVector(sideways, 2.1).setY(floorY + 1.25);
  shot.from.copy(base).addScaledVector(axis, -0.35);
  shot.to.copy(base).addScaledVector(axis, 0.45).setY(floorY + 1.0);
  shot.look.copy(mid).setY(floorY + 1.1);
  shot.hitDone = false;
  game.phase = 'replay'; game.t = 0;
  msg('', ''); $('replay').hidden = false;
  document.body.classList.add('replaying');
}

function updateReplay(dt) {
  const c = replay.clip;
  const t = c.t0 + game.t * REPLAY_SPEED;
  replay.apply(Math.min(t, c.t1));
  if (!shot.hitDone && t >= c.hit) { shot.hitDone = true; sfx.hit({ dmg: 14 }); sfx.ko(); }
  const k = Math.min(1, (t - c.t0) / (c.t1 - c.t0));
  // follow the falling fighter's hips, the camera drifting along the punch
  const hips = c.def.hips.getWorldPosition(new THREE.Vector3());
  shot.look.lerp(hips.setY(Math.max(floorY + 0.5, hips.y)), 1 - Math.exp(-3 * dt));
  rig.shot(new THREE.Vector3().lerpVectors(shot.from, shot.to, k), shot.look, dt, c.att, c.def);
  if (t >= c.t1 + 0.4) endReplay();
}

function endReplay() {
  $('replay').hidden = true;
  document.body.classList.remove('replaying');
  [player, opp].forEach((f, i) => { f.pos.copy(shot.keep[i][0]); f.yaw = shot.keep[i][1]; f.root.rotation.y = f.yaw; });
  finish(player.state === 'ko' ? opp : player, game.how);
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
        scoreRound();
        msg('KONIEC RUNDY');
        corner(true);
      }
      break;
    case 'break':
      if (game.t > BREAK_TIME) nextRound();
      break;
    case 'count':
      updateCount();
      break;
    case 'ko':
      // wait for the fall to be on record (slow motion stretches it), then show it again
      if (game.t > 2.5 && (!replay.pending || game.t > 6)) {
        if (replay.clip) startReplay();
        else finish(player.state === 'ko' ? opp : player, game.how);
      }
      break;
    case 'replay':
      updateReplay(dt);
      break;
  }
}
// ---------- menus ----------
const menu = { items: null, sel: 0, back: null };
function openMenu(title, items, { sel = 0, back = null } = {}) {
  menu.items = items; menu.back = back;
  $('menu-title').textContent = title;
  const list = $('menu-items');
  list.replaceChildren(...items.map((it, i) => {
    const b = document.createElement('button');
    b.textContent = it.label;
    b.onmouseenter = () => selectItem(i);
    b.onclick = () => { selectItem(i); confirmItem(); };
    return b;
  }));
  $('menu').hidden = false;
  selectItem(sel);
}
function selectItem(i) {
  menu.sel = (i + menu.items.length) % menu.items.length;
  [...$('menu-items').children].forEach((b, k) => b.classList.toggle('sel', k === menu.sel));
}
function confirmItem() {
  const it = menu.items[menu.sel];
  closeMenu();
  it.run();
}
function closeMenu() { menu.items = null; menu.back = null; $('menu').hidden = true; }

function setMode(m) {
  mode = m;
  document.body.dataset.mode = m;
  opp.root.visible = m !== 'train';
  player.roam = false;
  player.ring = m === 'train' ? null : RING;
  if (m !== 'train') { key.position.set(RING.cx + 2, 7, RING.cz + 3); key.target.position.set(RING.cx, 0, RING.cz); }
  game.paused = false;
  input.clear(player.input);
  helpPad = null; // refresh the controls line
  msg('');
  corner(false);
  $('replay').hidden = true;
}
function mainMenu() {
  setMode('menu');
  placeFighters();
  ai.reset();
  game.phase = 'menu';
  rig.snap();
  openMenu('RING', [{ label: 'SPARING', run: levelMenu }, { label: 'TRENING', run: startTraining }]);
}
function levelMenu() {
  const keys = Object.keys(LEVELS);
  openMenu('POZIOM', keys.map((k) => ({ label: LEVELS[k].label, run: () => { ai.level = LEVELS[k]; startSpar(); } })),
    { sel: keys.indexOf(Object.keys(LEVELS).find((k) => LEVELS[k] === ai.level)), back: mainMenu });
}
function startSpar() {
  setMode('spar');
  $('o-name').textContent = `${opp.name} · ${ai.level.label}`;
  newMatch();
}
function pauseMenu() {
  game.paused = true;
  const resume = () => { game.paused = false; };
  openMenu('PAUZA', [{ label: 'WZNÓW', run: resume }, { label: 'MENU GŁÓWNE', run: mainMenu }], { back: resume });
}

input.onAction = (a) => {
  if (menu.items) {
    if (a === 'up') selectItem(menu.sel - 1);
    else if (a === 'down') selectItem(menu.sel + 1);
    else if (a === 'confirm') confirmItem();
    else if ((a === 'back' || a === 'pause') && menu.back) { const back = menu.back; closeMenu(); back(); }
    return;
  }
  if (mode === 'spar' && game.phase === 'break' && a === 'confirm') { nextRound(); return; }
  if (mode === 'spar' && game.phase === 'replay' && (a === 'confirm' || a === 'back')) { endReplay(); return; }
  if (mode === 'spar' && game.phase === 'end') {
    if (a === 'confirm') newMatch();
    else if (a === 'back' || a === 'pause') mainMenu();
    return;
  }
  if (a === 'pause' && mode !== 'menu' && game.phase !== 'replay') pauseMenu();
};

// ---------- training: roam the gym, work the bags ----------
const train = { target: null, camYaw: 0, hits: 0, best: 0 };
// what the fighter turns to while roaming: a point ahead in the direction it walks
const roam = { pos: new THREE.Vector3(), hitZone: () => null, isDown: () => false };
// what the camera frames while roaming: a point ahead of the player along the camera's own heading
const view = {
  pos: new THREE.Vector3(),
  headPos: (out) => out.copy(view.pos).setY(player.headPos(_tv).y),
};
const _tv = new THREE.Vector3(), _mv = new THREE.Vector3(), _tf = new THREE.Vector3(), _ray = new THREE.Raycaster();

function startTraining() {
  setMode('train');
  const b = bags[Math.floor(bags.length / 2)];
  player.reset(new THREE.Vector3(b.pos.x - 0.95, groundAt(b.pos.x - 0.95, b.pos.z), b.pos.z), Math.atan2(1, 0));
  Object.assign(train, { target: b, hits: 0, best: 0, camYaw: Math.atan2(-1, 0) });
  for (const bag of bags) { bag.tilt.set(0, 0); bag.tiltVel.set(0, 0); bag.twist = bag.twistVel = 0; }
  rig.snap();
  msg('TRENING', input.hasPad ? 'podejdź do worka · Menu — pauza' : 'podejdź do worka · Esc — pauza');
  setTimeout(() => { if (mode === 'train' && $('msg').textContent === 'TRENING') msg(''); }, 2500);
}

function groundAt(x, z) {
  _ray.set(_tv.set(x, 2, z), _mv.set(0, -1, 0));
  return _ray.intersectObjects(floors, false)[0]?.point.y ?? 0;
}

// punch landed on (or missed) a bag
function bagHit(att, bag, move, zone) {
  if (!zone) { sfx.whoosh(at(att)); return; }
  const dmg = move.dmg * att.power;
  const g = att.glove(att.info[move.clip].hand, new THREE.Vector3());
  // hooks sweep across (a left hook pushes to the puncher's right), uppercuts mostly lift
  const f = att.forward(new THREE.Vector3());
  const side = move.clip === 'hook_l' ? 0.8 : move.clip === 'hook_r' ? -0.8 : 0;
  const dir = f.addScaledVector(_tf.set(-f.z, 0, f.x), side).normalize().multiplyScalar(move.clip.startsWith('upper') ? 0.5 : 1);
  bag.punch(g, dir, dmg);
  train.hits++; train.best = Math.max(train.best, dmg);
  feed(`${move.label.toUpperCase()} — ${dmg.toFixed(0)}`, '#ffd24d');
  input.rumble(0.15 + dmg * 0.01, 0.35, 70);
  game.hitStop = 0.02 + dmg * 0.002;
  rig.shake(0.02);
}

function updateTraining(sim, dt) {
  let near = null, nd = Infinity;
  for (const b of bags) {
    const d = Math.hypot(b.pos.x - player.pos.x, b.pos.z - player.pos.z);
    if (d < nd) { nd = d; near = b; }
  }
  if (train.target !== roam && nd > LOCK_OFF) {
    train.target = roam; // let go: the camera keeps its heading
    train.camYaw = Math.atan2(player.pos.x - near.pos.x, player.pos.z - near.pos.z);
  } else if (train.target === roam && nd < LOCK_ON) train.target = near;

  input.apply(player.input);
  if (train.target === roam) {
    // stick / WASD are camera-relative; the fighter walks (an ordinary walk, see Fighter.roam) where the
    // stick points, turning to face it
    const camFwd = _tf.set(-Math.sin(train.camYaw), 0, -Math.cos(train.camYaw));
    const inp = player.input;
    const move = _mv.set(0, 0, 0).addScaledVector(camFwd, inp.my).add(_tv.set(-camFwd.z, 0, camFwd.x).multiplyScalar(inp.mx));
    const speed = move.length();
    const ahead = speed > 0.1 ? move.dot(camFwd) / speed : 0;
    if (speed > 0.1) roam.pos.copy(player.pos).addScaledVector(move.clone().normalize(), 3);
    else roam.pos.copy(player.pos).addScaledVector(player.forward(_tv), 3);
    const f = player.forward(_tv);
    inp.my = move.dot(f);
    inp.mx = move.z * f.x - move.x * f.z; // move . right, right = (-f.z, 0, f.x)
    // walking forward, the camera drifts in behind the player
    if (ahead > 0) {
      const behind = Math.atan2(-f.x, -f.z);
      train.camYaw += Math.atan2(Math.sin(behind - train.camYaw), Math.cos(behind - train.camYaw)) * (1 - Math.exp(-1.5 * ahead * dt));
    }
    view.pos.copy(player.pos).addScaledVector(_tf.set(Math.sin(train.camYaw), 0, Math.cos(train.camYaw)), -3);
  }
  player.update(sim, train.target, bagHit);
  for (const b of bags) { b.update(sim); b.collide(player, BODY_R); }
  player.roam = train.target === roam;
  collide(player.pos);
  player.pos.y = groundAt(player.pos.x, player.pos.z);
  // the key light and its shadows follow the player around the gym
  key.position.copy(player.pos).add(_tv.set(2, 7, 3)); key.target.position.copy(player.pos);
  return train.target === roam ? view : train.target;
}

// keep a body out of walls, equipment and the ring: short horizontal rays at shin and waist height
const COLLIDE_DIRS = Array.from({ length: 8 }, (_, i) => new THREE.Vector3(Math.sin(i * Math.PI / 4), 0, Math.cos(i * Math.PI / 4)));
function collide(p) {
  const near = [];
  for (const w of walls) if (w.box.distanceToPoint(_tv.set(p.x, THREE.MathUtils.clamp(p.y + 0.6, w.box.min.y, w.box.max.y), p.z)) < BODY_R + 0.1) near.push(w.mesh);
  if (near.length) {
    for (const h of [0.25, 0.9]) for (const d of COLLIDE_DIRS) {
      _ray.set(_tv.set(p.x, p.y + h, p.z), d); _ray.far = BODY_R;
      const hit = _ray.intersectObjects(near, false)[0];
      if (hit) p.addScaledVector(d, hit.distance - BODY_R);
    }
  }
  // the ring platform: push out through the nearest side
  const r = ringBox, x0 = r.min.x - BODY_R, x1 = r.max.x + BODY_R, z0 = r.min.z - BODY_R, z1 = r.max.z + BODY_R;
  if (p.x > x0 && p.x < x1 && p.z > z0 && p.z < z1) {
    const out = [[p.x - x0, 'x', x0], [x1 - p.x, 'x', x1], [p.z - z0, 'z', z0], [z1 - p.z, 'z', z1]].sort((a, b) => a[0] - b[0])[0];
    p[out[1]] = out[2];
  }
}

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
  if (helpPad !== input.hasPad) {
    helpPad = input.hasPad;
    $('help').textContent = helpPad ? HELP_PAD : HELP_KEYS;
  }
  if (mode === 'train') {
    $('round').textContent = 'TRAFIENIA';
    $('timer').textContent = String(train.hits);
    return;
  }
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

  let framed = opp;
  if (mode === 'train') framed = updateTraining(sim, dt);
  else if (game.phase === 'replay') updateGame(dt); // poses come from the recording, the camera is scripted
  else {
    if (game.phase === 'fight') { input.apply(player.input); ai.update(sim); }
    else {
      if (game.phase === 'count' && game.downed === player) { input.apply(mashInput); if (mashInput.punch) game.mash++; }
      input.clear(player.input); input.clear(opp.input);
    }
    player.update(sim, opp, resolveHit);
    opp.update(sim, player, resolveHit);
    for (const b of bags) b.update(sim); // still swinging from training
    constrain();
    game.simT += sim;
    if (mode === 'spar' && game.phase !== 'end') replay.record(game.simT);
    updateGame(dt);
  }
  updateBreathing(dt);
  if (game.phase !== 'replay' || mode !== 'spar') {
    rig.nudge(input.camYaw, input.camZoom, dt);
    rig.update(dt, player, framed);
  }
  updateHud();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

$('loading').remove();
mainMenu();
frame();
window.__game = { game, player, opp, ai, rig, camera, scene, renderer, bags, train, replay, startSpar, startTraining, mainMenu, nextRound }; // console debugging handle
