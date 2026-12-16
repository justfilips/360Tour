// ---------------- alignment checks ----------------
// Aim checks and active-target management. Reads from state / scene;
// writes active-target state (state.activeIndex, hold state, DOM classes).

import {
  targets, wrapToPlusMinus180, getDirectionFromAngles, getAnglesFromQuaternion,
  ANGLE_TOLERANCE_DEGREES, ROLL_TOLERANCE_DEGREES,
  HOLD_RING_CIRCUMFERENCE, COLOR_PENDING, RADIANS_TO_DEGREES,
} from './config.js';
import { state, renderQuaternion } from './state.js';
import { world, frames } from './scene.js';
import { holdRing, holdProgress } from './elements.js';

// in which direction is phone currently pointing yaw and pitch
export function getCurrentYawAndPitch() {
  const angles = getAnglesFromQuaternion(renderQuaternion);
  // yaw is measured from the start direction
  return {
    yaw: wrapToPlusMinus180(angles.yaw - (state.baseYaw || 0)),
    pitch: angles.pitch,
  };
}

export function checkIfAimedAtTarget(targetIndex) {
  const target = targets[targetIndex];
  // turns targets yaw and pitch into 3d arrow and then adds the start direction on top
  const targetDirection = getDirectionFromAngles(target.yaw, target.pitch, 1).applyQuaternion(world.quaternion);

  // is the camera pointing at the target? angle between where the camera looks and where the target is
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(renderQuaternion);
  const angle = forward.angleTo(targetDirection) * RADIANS_TO_DEGREES;
  const angleIsWithinTolerance = angle < ANGLE_TOLERANCE_DEGREES;
  // is the phone tilted sideways? (a tilted phone = a crooked photo)
  // ceiling and floor skip this check, so they start as ok
  let rollIsWithinTolerance = true;
  if (!target.isPole) {
    const roll = getAnglesFromQuaternion(renderQuaternion).roll;
    // abs removes the minus, so left and right tilt are checked the same way
    rollIsWithinTolerance = Math.abs(roll) < ROLL_TOLERANCE_DEGREES;
  }
  // aimed = both checks pass
  return angleIsWithinTolerance && rollIsWithinTolerance;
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
