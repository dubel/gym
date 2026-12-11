// Keyboard + mouse + Xbox pad -> fighter input. Punches are edge-triggered and buffered until read.
//
// Pad layout (standard Gamepad API mapping): one button per punch, left side of the pad = left hand.
//   LS move · LB / RB jab / cross · LT / RT left / right hook · X / B left / right uppercut
//   A hold guard · Y hold low guard · RS flick left / right / down = slip / slip / lean back
//   D-pad left/right nudges the camera, up/down zooms · Menu pause / rematch · A rematch
// Menus: d-pad or left stick up/down, A / Enter confirm, B back (keyboard: arrows or W/S, Enter, Esc).
const KEY_PUNCH = {
  KeyJ: 'jab', KeyK: 'cross',
  KeyQ: 'hook_l', KeyE: 'hook_r', KeyU: 'hook_l', KeyI: 'hook_r',
  KeyZ: 'upper_l', KeyC: 'upper_r', KeyN: 'upper_l', KeyM: 'upper_r',
};
const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, VIEW: 8, MENU: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };
const PAD_PUNCH = [[BTN.LB, 'jab'], [BTN.RB, 'cross'], [BTN.LT, 'hook_l'], [BTN.RT, 'hook_r'], [BTN.X, 'upper_l'], [BTN.B, 'upper_r']];
const SLIP_FLICK = 0.6; // right stick deflection that counts as a slip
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
    this.onAction = null; // 'confirm' | 'pause' | 'up' | 'down' | 'back'
    this.stickNav = 0;
    this.pad = null;
    this.prev = [];
    this.stick = [0, 0];
    this.padBlock = false;
    this.padLow = false;
    this.padSlip = null;
    this.lastSlip = null;
    this.camYaw = 0;  // -1..1 from the d-pad
    this.camZoom = 0; // -1..1 from the d-pad
    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (KEY_PUNCH[e.code]) this.pending = KEY_PUNCH[e.code];
      if (e.code === 'Enter') this.onAction?.('confirm');
      if (e.code === 'Escape' || e.code === 'KeyP') this.onAction?.('pause');
      if (e.code === 'ArrowUp' || e.code === 'KeyW') this.onAction?.('up');
      if (e.code === 'ArrowDown' || e.code === 'KeyS') this.onAction?.('down');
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
    if (!p) { this.stick = [0, 0]; this.padBlock = this.padLow = false; this.padSlip = null; this.camYaw = this.camZoom = 0; return; }
    const down = (i) => !!p.buttons[i] && (p.buttons[i].pressed || p.buttons[i].value > 0.3);
    const hit = (i) => down(i) && !this.prev[i];

    this.stick = deadzone(p.axes[0] ?? 0, p.axes[1] ?? 0);
    const [rx, ry] = deadzone(p.axes[2] ?? 0, p.axes[3] ?? 0);
    this.padSlip = rx > SLIP_FLICK ? 'right' : rx < -SLIP_FLICK ? 'left' : ry > SLIP_FLICK ? 'back' : null;
    this.camYaw = (down(BTN.RIGHT) ? 1 : 0) - (down(BTN.LEFT) ? 1 : 0);
    this.camZoom = (down(BTN.DOWN) ? 1 : 0) - (down(BTN.UP) ? 1 : 0);
    this.padLow = down(BTN.Y);
    this.padBlock = down(BTN.A) || this.padLow;

    for (const [b, punch] of PAD_PUNCH) if (hit(b)) this.pending = punch;
    if (hit(BTN.MENU)) this.onAction?.('pause');
    if (hit(BTN.A)) this.onAction?.('confirm');
    if (hit(BTN.B)) this.onAction?.('back');
    if (hit(BTN.UP)) this.onAction?.('up');
    if (hit(BTN.DOWN)) this.onAction?.('down');
    const nav = this.stick[1] < -0.6 ? -1 : this.stick[1] > 0.6 ? 1 : 0; // left stick as menu arrows
    if (nav && nav !== this.stickNav) this.onAction?.(nav < 0 ? 'up' : 'down');
    this.stickNav = nav;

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
    inp.low = lowKey || this.padLow;
    // head movement: keyboard holds F and picks a direction (movement keys then dodge instead of walking);
    // the pad flicks the right stick
    const slipKey = k.has('KeyF');
    const keyDir = !slipKey ? null : inp.mx > 0.5 ? 'right' : inp.mx < -0.5 ? 'left' : inp.my < -0.5 ? 'back' : null;
    const dir = keyDir ?? this.padSlip;
    inp.slip = dir && dir !== this.lastSlip ? dir : null;
    this.lastSlip = dir;
    if (slipKey) inp.mx = inp.my = 0;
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
