const modifierMarks = new Map([["Ctrl", "⌃"], ["Shift", "⇧"], ["Alt", "⌥"], ["GUI", "GUI"]]);
const shortKeyNames = new Map([
  ["Backspace", "Bksp"], ["Print Screen", "PrtSc"], ["Scroll Lock", "ScrLk"],
  ["Caps Lock", "Caps"], ["Page Up", "PgUp"], ["Page Down", "PgDn"],
  ["左 Shift", "L⇧"], ["右 Shift", "R⇧"],
]);

export function renderKeyboard(keyboard, geometry, getKey) {
  keyboard.replaceChildren();
  const bounds = keyboardBounds(geometry);
  keyboard.style.setProperty("--board-width", bounds.width / 100);
  keyboard.style.setProperty("--board-height", bounds.height / 100);
  for (const [position, key] of geometry.entries()) {
    const entry = getKey(position);
    if (!entry) continue;
    const { primary, secondary, legend, modified, onClick } = entry;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "keycap";
    button.dataset.position = position;
    button.classList.toggle("modified", Boolean(modified));
    button.setAttribute("aria-label", `キー ${position + 1} ${primary}${secondary ? `、${secondary}` : ""}${modified ? "、未保存" : ""}`);
    button.title = secondary ? `${primary} / ${secondary}` : primary;
    button.style.setProperty("--x", (key.x - bounds.left) / 100);
    button.style.setProperty("--y", (key.y - bounds.top) / 100);
    button.style.setProperty("--w", key.width / 100);
    button.style.setProperty("--h", key.height / 100);
    button.style.setProperty("--rotation", `${key.rotation / 100}deg`);
    button.style.setProperty("--rx", (key.originX - key.x) / 100);
    button.style.setProperty("--ry", (key.originY - key.y) / 100);
    const cap = document.createElement("span");
    cap.className = "keycap-face";
    cap.setAttribute("aria-hidden", "true");
    if (legend) {
      const modifiers = document.createElement("span");
      modifiers.className = "keycap-modifiers";
      for (const modifier of legend.modifiers) {
        const mark = document.createElement("span");
        mark.textContent = modifierMarks.get(modifier) ?? modifier;
        modifiers.append(mark);
      }
      cap.append(modifiers);
    }
    const main = document.createElement("span");
    main.className = "keycap-primary";
    const caption = legend?.key ?? primary;
    main.textContent = shortKeyNames.get(caption) ?? caption;
    main.classList.toggle("keycap-long-label", main.textContent.length > 10);
    cap.append(main);
    if (secondary) {
      const detail = document.createElement("small");
      detail.textContent = shortKeyNames.get(secondary) ?? secondary;
      cap.append(detail);
    }
    button.append(cap);
    button.addEventListener("click", onClick);
    keyboard.append(button);
  }
}

function keyboardBounds(keys) {
  const points = keys.flatMap(({ x, y, width, height, rotation, originX, originY }) => {
    const angle = rotation * Math.PI / 18000;
    return [[x, y], [x + width, y], [x, y + height], [x + width, y + height]]
      .map(([pointX, pointY]) => {
        const dx = pointX - originX;
        const dy = pointY - originY;
        return [
          originX + dx * Math.cos(angle) - dy * Math.sin(angle),
          originY + dx * Math.sin(angle) + dy * Math.cos(angle),
        ];
      });
  });
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}
