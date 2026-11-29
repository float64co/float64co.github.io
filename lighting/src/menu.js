import { EFFECTS } from './effects/list.js';

// A collapsible checklist of the optional effects.
export function createMenu(settings, isWebGPU, onChange) {
  const root = document.getElementById('menu');
  const toggle = document.createElement('button');
  toggle.textContent = 'Effects (M)';
  const panel = document.createElement('div');
  panel.hidden = true;
  toggle.disabled = true;

  const note = document.createElement('p');
  note.textContent = 'Raster mode only';
  panel.appendChild(note);

  for (const { group, items } of EFFECTS) {
    const set = document.createElement('fieldset');
    set.innerHTML = `<legend>${group}</legend>`;
    for (const item of items) {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = settings[item.key];
      box.disabled = item.webgpu && !isWebGPU;
      box.addEventListener('change', () => {
        box.blur(); // so Space goes back to pausing
        onChange(item.key, box.checked);
      });
      label.append(box, ` ${item.label}`);
      set.appendChild(label);
    }
    panel.appendChild(set);
  }

  const flip = () => {
    if (toggle.disabled) return;
    panel.hidden = !panel.hidden;
  };
  toggle.addEventListener('click', () => { toggle.blur(); flip(); });
  root.append(toggle, panel);

  return { flip, enable: () => { toggle.disabled = false; } };
}
