// Opponent brain: keeps range, circles, throws combos, reacts to incoming punches.
const COMBOS = [
  ['jab'], ['jab'], ['jab', 'cross'], ['jab', 'cross', 'hook_l'], ['hook_l'],
  ['cross', 'hook_l'], ['upper_r', 'hook_l'], ['jab', 'upper_r'], ['hook_r'], ['jab', 'jab', 'cross'],
];

export class AIController {
  constructor(me, opp) {
    this.me = me;
    this.opp = opp;
    this.reset();
  }

  reset() {
    this.cooldown = 1.0;
    this.combo = [];
    this.strafe = 1;
    this.strafeT = 2;
    this.blockT = 0;
    this.low = false;
    this.seenPunch = -1;
  }

  update(dt) {
    const me = this.me, opp = this.opp, inp = me.input;
    const dist = Math.hypot(opp.pos.x - me.pos.x, opp.pos.z - me.pos.z);
    inp.punch = null;
    inp.slip = null;
    this.cooldown -= dt;
    this.blockT -= dt;
    this.strafeT -= dt;
    if (this.strafeT <= 0) { this.strafe = Math.random() < 0.5 ? -1 : 1; this.strafeT = 1.2 + Math.random() * 2; }

    // read the player's punch once, early in its wind-up
    if (opp.state === 'punch' && opp.punchId !== this.seenPunch && !opp.impactDone) {
      this.seenPunch = opp.punchId;
      const guardChance = me.st > 15 ? 0.4 : 0.15;
      const slipChance = me.st > 15 ? 0.2 : 0;
      const r = Math.random();
      if (me.canAct() && r < guardChance) {
        this.blockT = 0.45 + Math.random() * 0.3; this.combo = [];
        // reads the punch type most of the time: uppercuts go to the body, the rest to the head
        this.low = opp.moveKey.startsWith('upper') === (Math.random() < 0.75);
      }
      else if (me.canAct() && r < guardChance + slipChance) {
        inp.slip = ['left', 'right', 'back'][(Math.random() * 3) | 0];
        this.combo = [];
      }
    }

    const gassed = me.st < 22;
    if (gassed && dist < 1.4 && this.blockT <= 0 && Math.random() < dt * 2) { this.blockT = 0.8; this.low = false; }
    inp.block = this.blockT > 0;
    inp.low = this.low;

    // stunned: nothing to do but back off
    if (me.state === 'stunned') { inp.my = -1; inp.mx = this.strafe; return; }
    // stunned opponent: close in and unload
    if (opp.state === 'stunned') { this.cooldown = 0; inp.block = false; }

    // footwork
    const ideal = gassed ? 1.7 : 0.95;
    inp.my = dist > ideal + 0.15 ? 1 : dist < ideal - 0.2 ? -0.7 : 0;
    inp.mx = this.strafe * (gassed ? 0.8 : inp.my === 0 ? 0.7 : 0.35); // circle at range, close in straighter

    // a slipped punch leaves the player open: counter at once
    if (me.evadeT > 0 && me.canAct() && dist < 1.4) { inp.punch = Math.random() < 0.5 ? 'cross' : 'hook_r'; return; }

    // offense
    if (!inp.block && !gassed && dist < 1.2) {
      if (this.combo.length === 0 && this.cooldown <= 0) {
        // a high guard leaves the body open and a low one the head: pick a combo for that
        const pool = !opp.isGuarding() ? COMBOS
          : COMBOS.filter((c) => c.some((k) => k.startsWith('upper')) === !opp.guardLow);
        this.combo = [...pool[(Math.random() * pool.length) | 0]];
        this.cooldown = 0.9 + Math.random() * 1.4;
      }
      if (this.combo.length && (me.canAct() || (me.state === 'punch' && me.impactDone))) {
        inp.punch = this.combo.shift();
      }
    } else if (me.state !== 'punch') {
      this.combo = [];
    }
  }
}
