// Form controls shared by the key behavior and macro editors.

export const element = (id) => document.getElementById(id);

export function displayOptions() {
  return { layout: element("character-layout").value, resolveShift: element("resolve-shift").checked };
}

let uniqueId = 0;
export const nextId = (prefix) => `${prefix}-${++uniqueId}`;

export function labeled(text, control, hint) {
  const wrap = document.createElement("div");
  wrap.className = "behavior-field";
  const label = Object.assign(document.createElement("label"), { htmlFor: control.id, textContent: text });
  wrap.append(label, control);
  if (hint) {
    const note = Object.assign(document.createElement("p"), { className: "hint", textContent: hint, id: nextId("hint") });
    control.setAttribute("aria-describedby", note.id);
    wrap.append(note);
  }
  return wrap;
}

export function numberInput(value, min, max) {
  return Object.assign(document.createElement("input"), {
    id: nextId("number"), type: "number", min, max, step: 1, value, required: true, inputMode: "numeric",
  });
}

export function checkbox(text, checked) {
  const label = document.createElement("label");
  label.className = "combo-toggle";
  const input = Object.assign(document.createElement("input"), { type: "checkbox", checked });
  label.append(input, text);
  return { label, input };
}
