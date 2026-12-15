// ---------------- get-ready overlay (auto-proceeds when level) ----------------
// Shows the "hold phone level" modal, auto-proceeds when the phone is level
// for LEVEL_HOLD_DURATION_MILLISECONDS, or after LEVEL_TIMEOUT_MILLISECONDS.

import {
  LEVEL_TOLERANCE_DEGREES, LEVEL_HOLD_DURATION_MILLISECONDS, LEVEL_TIMEOUT_MILLISECONDS,
  RADIANS_TO_DEGREES,
} from './config.js';
import { state, phoneQuaternion } from './state.js';
import { levelOverlay, levelStatusElement } from './elements.js';
import { interpolateQuaternion, extractYawFromQuaternion } from './sensors.js';
import { nextUncapturedIndex, setActiveTarget } from './alignment.js';

// timestamp when the level overlay appeared (used for 5s timeout)
let levelPromptShownAt = 0;
// timestamp when phone first became level (used for 600ms hold check)
let levelSince = 0;

function showLevelOverlay() {
  levelPromptShownAt = performance.now();
  levelSince = 0;
  levelStatusElement.textContent = 'Waiting for motion sensor...';
  levelStatusElement.style.color = '#888';
  levelOverlay.classList.add('visible');
  document.body.classList.add('leveling');
}
export { showLevelOverlay };

function updateLevelOverlay() {
  if (!levelOverlay.classList.contains('visible')) return;

  if (!state.hasOrientation) {
    levelStatusElement.textContent = 'Waiting for motion sensor...';
    levelStatusElement.style.color = '#888';
    return;
  }
  // three.js axes (phone held upright, screen facing me):
  // +x = right, +y = up, +z = towards me, so -z = straight ahead
  // turning around x = pitch, around y = yaw, around z = roll
  // phoneQuaternion = how the phone is turned now (one axis + how many degrees, from the sensors)
  // arrows glued to the phone: start with the arrow of an unturned phone,
  // applyQuaternion turns it the same way the phone is turned
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(phoneQuaternion);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(phoneQuaternion);
  const pitch = Math.asin(Math.max(-1, Math.min(1, forward.y))) * RADIANS_TO_DEGREES;
  const roll = Math.atan2(up.x, Math.hypot(up.y, up.z)) * RADIANS_TO_DEGREES;
  const isLevel = Math.abs(pitch) < LEVEL_TOLERANCE_DEGREES && Math.abs(roll) < LEVEL_TOLERANCE_DEGREES;
  const elapsedMilliseconds = performance.now() - levelPromptShownAt;

  if (isLevel) {
    if (!levelSince) levelSince = performance.now(); // phone just became level -> start the 0.6 s count
    // held level long enough -> start capturing
    if (performance.now() - levelSince > LEVEL_HOLD_DURATION_MILLISECONDS) {
      confirmLevel(); // hides this overlay, so animate() stops calling this function
      return; // stop here, otherwise the text below would be set on the hidden overlay
    }
    levelStatusElement.textContent = 'Ready - starting...';
    levelStatusElement.style.color = '#4CAF50';
  } else if (elapsedMilliseconds > LEVEL_TIMEOUT_MILLISECONDS) {
    // not level, but 5 s passed -> start capturing anyway, so the user is never stuck here
    confirmLevel();
    return;
  } else {
    levelSince = 0; // not level -> the 0.6 s count starts again next time
    levelStatusElement.textContent = 'Hold phone level';
    levelStatusElement.style.color = '#ff9800';
  }
}
export { updateLevelOverlay };

function confirmLevel() {
  if (!state.hasOrientation) { alert('Waiting for motion sensor.'); return; }
  // first time only: lock the current yaw as reference "forward" direction
  if (state.captured.size === 0) {
    state.baseYaw = extractYawFromQuaternion(interpolateQuaternion(performance.now()));
  }
  levelSince = 0;
  // hide the level overlay, unhide capture UI
  levelOverlay.classList.remove('visible');
  document.body.classList.remove('leveling');
  // setActiveTarget below resets activeIndex and hold state
  const next = nextUncapturedIndex();
  if (next >= 0) setActiveTarget(next);
}
