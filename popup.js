'use strict';
const byId = id => document.getElementById(id);
const speeds = document.querySelectorAll('#speeds button');
const toggles = document.querySelectorAll('input[type=checkbox]');
const delay = byId('delay');
function render(data) {
  for (const btn of speeds) btn.setAttribute('aria-pressed', Number(btn.value) === data.speed);
  for (const box of toggles) box.checked = data[box.id];
  delay.value = data.delay;
  byId('ms').value = data.delay + ' мс';
}
async function init() {
  const values = await chrome.storage.local.get(holdDefaults);
  render(values);
  function save(changes) {
    Object.assign(values, changes);
    render(values);
    chrome.storage.local.set(changes).catch(() => { byId('status').textContent = 'Ошибка сохранения'; });
  }
  for (const btn of speeds) btn.onclick = () => save({ speed: Number(btn.value) });
  for (const box of toggles) box.onchange = () => save({ [box.id]: box.checked });
  delay.oninput = () => { byId('ms').value = delay.value + ' мс'; };
  delay.onchange = () => save({ delay: Number(delay.value) });
  byId('reset').onclick = () => save(holdDefaults);
}
init();