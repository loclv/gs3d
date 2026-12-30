// Input: browser events turned into the numbers the backend keeps.
//
// The engine never sees a DOM event. It reads key state, pointer state and
// pointer deltas from the backend once per frame (src/g3/platform.goose),
// and this is what fills them in: `g3_input_key(code, down)`,
// `g3_input_mouse(dx, dy)` and the `g3_input_pointer*` functions exported by
// platform/g3_input.c.

// Key codes as the engine names them (src/g3/engine.goose): the classic
// numbers, so the mapping stays in one obvious place.
export const KEY_CODES = {
  Escape: 27, Space: 32,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
  KeyA: 65, KeyD: 68, KeyE: 69, KeyQ: 81, KeyS: 83, KeyW: 87,
  ShiftLeft: 16, ShiftRight: 16,
};

// Every distinct engine key the page can set, for letting go of all of them.
const ALL_CODES = [...new Set(Object.values(KEY_CODES))];

// Keys the page handles itself, so the browser does not also scroll or type.
const HANDLED = new Set(Object.keys(KEY_CODES));

export function attachInput(canvas, engine) {
  attachKeyboard(engine);
  attachPointer(canvas, engine);
}

function attachKeyboard(engine) {
  const send = (event, down) => {
    if (!HANDLED.has(event.code)) return;
    engine._g3_input_key(KEY_CODES[event.code], down);
    event.preventDefault();
  };

  window.addEventListener('keydown', (event) => send(event, 1), { passive: false });
  window.addEventListener('keyup', (event) => send(event, 0), { passive: false });

  // Losing focus with a key held would leave it stuck down for good.
  window.addEventListener('blur', () => {
    for (const code of ALL_CODES) engine._g3_input_key(code, 0);
  });
}

const POINTER_BUTTONS = 8;

// Pointer position is reported in the engine's pixel units: CSS pixels
// scaled by the same device-pixel ratio that sizes the drawing buffer.
function pointerPosition(canvas, event) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
  const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
  return [(event.clientX - rect.left) * scaleX, (event.clientY - rect.top) * scaleY];
}

// Drag to look still works, and pointer lock (when the page requests it)
// feeds movement without a held button. Position, buttons, wheel and lock are
// always reported so games can use them without the demo's drag gesture.
function attachPointer(canvas, engine) {
  let buttons = 0;
  const sendPosition = (event) => {
    if (!engine._g3_input_pointer) return;
    const [x, y] = pointerPosition(canvas, event);
    engine._g3_input_pointer(x, y);
  };
  const sendButton = (button, down) => {
    if (button >= 0 && button < POINTER_BUTTONS && engine._g3_input_pointer_button)
      engine._g3_input_pointer_button(button, down);
  };
  const releaseAll = () => {
    for (let button = 0; button < POINTER_BUTTONS; button++) sendButton(button, 0);
    buttons = 0;
  };
  const pointerLocked = () => document.pointerLockElement === canvas;
  const sendLocked = () => {
    if (engine._g3_input_pointer_locked) engine._g3_input_pointer_locked(pointerLocked() ? 1 : 0);
  };

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button >= 0 && event.button < 32) buttons |= 1 << event.button;
    sendButton(event.button, 1);
    sendPosition(event);
    canvas.setPointerCapture(event.pointerId);
  });

  const pointerUp = (event) => {
    if (event.button >= 0 && event.button < 32) buttons &= ~(1 << event.button);
    sendButton(event.button, 0);
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  };
  canvas.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('pointercancel', pointerUp);

  canvas.addEventListener('pointermove', (event) => {
    sendPosition(event);
    if (buttons !== 0 || pointerLocked())
      engine._g3_input_mouse(event.movementX || 0, event.movementY || 0);
  });

  canvas.addEventListener('wheel', (event) => {
    if (engine._g3_input_pointer_wheel) engine._g3_input_pointer_wheel(event.deltaY);
    event.preventDefault();
  }, { passive: false });

  document.addEventListener('pointerlockchange', sendLocked);
  sendLocked();
  window.addEventListener('blur', () => {
    releaseAll();
    sendLocked();
  });
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
}
