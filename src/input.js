// Keyboard + mouse + Xbox pad -> fighter input. Punches are edge-triggered and buffered until read.
//
// Pad layout follows EA UFC / Fight Night conventions (standard Gamepad API mapping):
//   LS move · X lead hand (jab) · Y rear hand (cross)
//   LB + X/Y hooks · RB + X/Y uppercuts · RT hold guard (+ LT: low guard) · LT + LS left/right/back = slip / lean back
//   RS horizontal nudges the camera, RS vertical zooms · Menu pause / rematch · A rematch
const KEY_PUNCH = {
  KeyJ: 'jab', KeyK: 'cross',
  KeyQ: 'hook_l', KeyE: 'hook_r', KeyU: 'hook_l', KeyI: 'hook_r',
  KeyZ: 'upper_l', KeyC: 'upper_r', KeyN: 'upper_l', KeyM: 'upper_r',
};
const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, VIEW: 8, MENU: 9 };
const DEAD = 0.22;

const deadzone = (x, y) => {
  const m = Math.hypot(x, y);
  if (m < DEAD) return [0, 0];
  const k = Math.min(1, (m - DEAD) / (1 - DEAD)) / m;
  return [x * k, y * k];
};

export class Input {
  constructor() {
    this.keys = new Set();
    this.mouseBlock = false;
    this.pending = null;
    this.onAction = null; // 'confirm' | 'pause'
    this.pad = null;
    this.prev = [];
    this.stick = [0, 0];
    this.padBlock = false;
    this.padSlip = false;
    this.lastSlip = null;
    this.camYaw = 0;  // -1..1 from right stick
    this.camZoom = 0; // -1..1 from right stick
    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (KEY_PUNCH[e.code]) this.pending = KEY_PUNCH[e.code];
      if (e.code === 'Enter') this.onAction?.('confirm');
      if (e.code === 'Escape' || e.code === 'KeyP') this.onAction?.('pause');
      if (e.code === 'Space') e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.mouseBlock = false; });
    addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('mousedown', (e) => {
      if (e.button === 0) this.pending = 'jab';
      else if (e.button === 2) this.pending = 'cross';
      else if (e.button === 1) { this.mouseBlock = true; e.preventDefault(); }
    });
    addEventListener('mouseup', (e) => { if (e.button === 1) this.mouseBlock = false; });
  }

  get hasPad() { return !!this.pad; }

  // call once per frame: reads the pad, fires edge-triggered actions
  poll() {
    this.pad = [...(navigator.getGamepads?.() ?? [])].find((p) => p && p.connected) ?? null;
    const p = this.pad;
    if (!p) { this.stick = [0, 0]; this.padBlock = this.padSlip = false; this.camYaw = this.camZoom = 0; return; }
    const down = (i) => !!p.buttons[i] && (p.buttons[i].pressed || p.buttons[i].value > 0.3);
    const hit = (i) => down(i) && !this.prev[i];

    this.stick = deadzone(p.axes[0] ?? 0, p.axes[1] ?? 0);
    const [rx, ry] = deadzone(p.axes[2] ?? 0, p.axes[3] ?? 0);
    this.camYaw = rx; this.camZoom = ry;
    this.padBlock = down(BTN.RT);
    this.padSlip = down(BTN.LT);

    const mod = down(BTN.LB) ? 'hook' : down(BTN.RB) ? 'upper' : null;
    if (hit(BTN.X)) this.pending = mod ? `${mod}_l` : 'jab';
    if (hit(BTN.Y)) this.pending = mod ? `${mod}_r` : 'cross';
    if (hit(BTN.MENU)) this.onAction?.('pause');
    if (hit(BTN.A)) this.onAction?.('confirm');

    this.prev = p.buttons.map((_, i) => down(i));
  }

  apply(inp) {
    const k = this.keys;
    const kx = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    const ky = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const mx = kx || this.stick[0];
    const my = ky || -this.stick[1]; // stick up is negative
    const len = Math.hypot(mx, my);
    inp.mx = len > 1 ? mx / len : mx;
    inp.my = len > 1 ? my / len : my;
    const lowKey = k.has('ShiftLeft') || k.has('ShiftRight');
    inp.block = k.has('Space') || lowKey || this.mouseBlock || this.padBlock;
    inp.low = lowKey || (this.padBlock && this.padSlip);
    // head movement: hold F / LT and pick a direction; the stick then dodges instead of walking
    const slipHeld = k.has('KeyF') || (this.padSlip && !this.padBlock);
    const dir = !slipHeld ? null : inp.mx > 0.5 ? 'right' : inp.mx < -0.5 ? 'left' : inp.my < -0.5 ? 'back' : null;
    inp.slip = dir && dir !== this.lastSlip ? dir : null;
    this.lastSlip = dir;
    if (slipHeld) inp.mx = inp.my = 0;
    inp.punch = this.pending;
    this.pending = null;
  }

  clear(inp) {
    inp.mx = inp.my = 0; inp.block = false; inp.low = false; inp.punch = null; inp.slip = null;
    this.pending = null;
  }

  rumble(strong, weak, ms) {
    this.pad?.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: strong, weakMagnitude: weak })
      .catch(() => {});
  }
}
