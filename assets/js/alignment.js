// ---------------- alignment checks ----------------
// Aim checks and active-target management. Reads from state / scene;
// writes active-target state (state.activeIndex, hold state, DOM classes).

import {
  targets, wrapToPlusMinus180, getDirectionFromAngles,
  ANGLE_TOLERANCE_DEGREES, CENTER_TOLERANCE_FRACTION, ROLL_TOLERANCE_DEGREES,
  HOLD_RING_CIRCUMFERENCE, COLOR_PENDING, RADIANS_TO_DEGREES,
} from './config.js';
import { state, renderQuaternion } from './state.js';
import { camera, world, frames } from './scene.js';
import { stage, holdRing, holdProgress } from './elements.js';

// in which direction is phone currently pointing yaw and pitch
export function getCurrentYawAndPitch() { //xyz -> (+) right/up/backward (-)left/down/forward
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(renderQuaternion); //xyz->pitch(x),yaw(y),roll(z)
  // yaw: seen from above, right part (x) vs ahead part (-z); pitch: height of forward (y)
  return {
    yaw: wrapToPlusMinus180(Math.atan2(forward.x, -forward.z) * RADIANS_TO_DEGREES - (state.baseYaw || 0)),
    pitch: Math.asin(Math.max(-1, Math.min(1, forward.y))) * RADIANS_TO_DEGREES,
  };
}

export function checkIfAimedAtTarget(targetIndex) {
  const target = targets[targetIndex];
  const targetDirection = getDirectionFromAngles(target.yaw, target.pitch, 1).applyQuaternion(world.quaternion);
  const viewWidth = stage.clientWidth, viewHeight = stage.clientHeight;
  const projectedPoint = targetDirection.clone().multiplyScalar(5).project(camera);
  if (projectedPoint.z > 1) return { aligned: false, centerDist: 1e9, angle: 999, roll: 0 };
  const screenX = (projectedPoint.x * 0.5 + 0.5) * viewWidth;
  const screenY = (-projectedPoint.y * 0.5 + 0.5) * viewHeight;
  const deltaX = screenX - viewWidth / 2, deltaY = screenY - viewHeight / 2;
  const centerDist = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
  const centerIsWithinTolerance = centerDist < viewHeight * CENTER_TOLERANCE_FRACTION;
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(renderQuaternion);
  const angle = forward.angleTo(targetDirection) * RADIANS_TO_DEGREES;
  const angleIsWithinTolerance = angle < ANGLE_TOLERANCE_DEGREES;
  let roll = 0, rollIsWithinTolerance = true;
  if (!target.isPole) {
    // camera roll = tilt of the camera's up-vector, seen from the camera's own frame
    const upInCamera = new THREE.Vector3(0, 1, 0).applyQuaternion(renderQuaternion.clone().invert());
    roll = Math.atan2(upInCamera.x, upInCamera.y) * RADIANS_TO_DEGREES;
    rollIsWithinTolerance = Math.abs(roll) < ROLL_TOLERANCE_DEGREES;
  }
  return { aligned: centerIsWithinTolerance && angleIsWithinTolerance && rollIsWithinTolerance, centerDist, angle, roll };
}

// how many degrees phone rotated since last frame - used for "is phone still?" check
export function measureRotationSinceLastFrame() {
  const currentQuaternion = renderQuaternion.clone();
  if (!state.previousMotionQuaternion) { state.previousMotionQuaternion = currentQuaternion; return 0; }
  const rotationDegrees = currentQuaternion.angleTo(state.previousMotionQuaternion) * RADIANS_TO_DEGREES;
  state.previousMotionQuaternion = currentQuaternion;
  return rotationDegrees;
}

// returns index of first uncaptured target, or -1 if all 22 are done
export function nextUncapturedIndex() {
  for (let i = 0; i < targets.length; i++) if (!state.captured.has(i)) return i;
  return -1;
}

export function setActiveTarget(targetIndex) {
  state.activeIndex = targetIndex;
  state.holdStartedAt = 0;
  state.holdingTarget = -1;
  state.previousMotionQuaternion = null;
  holdRing.classList.remove('active');
  holdProgress.style.strokeDasharray = HOLD_RING_CIRCUMFERENCE;
  holdProgress.style.strokeDashoffset = HOLD_RING_CIRCUMFERENCE;
  if (targetIndex < 0) return;
  frames[targetIndex].userData.fillMaterial.color.copy(COLOR_PENDING);
  frames[targetIndex].userData.edgeMaterial.color.copy(COLOR_PENDING);
}
