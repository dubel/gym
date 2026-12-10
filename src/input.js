// Keyboard + mouse -> fighter input. Punches are edge-triggered and buffered until read.
const KEY_PUNCH = {
  KeyJ: 'jab', KeyK: 'cross',
  KeyQ: 'hook_l', KeyE: 'hook_r', KeyU: 'hook_l', KeyI: 'hook_r',
  KeyZ: 'upper_l', KeyC: 'upper_r', KeyN: 'upper_l', KeyM: 'upper_r',
};

export class Input {
  constructor() {
    this.keys = new Set();
    this.mouseBlock = false;
    this.pending = null;
    this.onKey = null;
    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (KEY_PUNCH[e.code]) this.pending = KEY_PUNCH[e.code];
      this.onKey?.(e.code);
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

  apply(inp) {
    const k = this.keys;
    inp.my = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    inp.mx = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    inp.block = k.has('Space') || k.has('ShiftLeft') || this.mouseBlock;
    inp.punch = this.pending;
    this.pending = null;
  }

  clear(inp) {
    inp.mx = inp.my = 0; inp.block = false; inp.punch = null;
    this.pending = null;
  }
}
