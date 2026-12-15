// ---------------- sensor core (gyro + drift correction) ----------------
// Gyroscope + accelerometer fusion. Produces `phoneQuaternion` (live) and
// keeps a rolling history so the renderer can interpolate to a slightly-past
// orientation (smoother, slight lag).
//
// Note: app is portrait-only (Hugin expects portrait shots). No screen-rotation
// correction - landscape is blocked by a CSS overlay (see style.css / index.html).
//
// three.js axes (phone held upright, screen facing me):
//   +x = right, +y = up, +z = towards me, so -z = straight ahead
//   turning around x = pitch (look up/down), around y = yaw (turn left/right), around z = roll (tilt sideways)

import { DEGREES_TO_RADIANS, DISPLAY_LAG_MILLISECONDS } from './config.js';
import {
  state, phoneQuaternion, tempQuaternion,
  absoluteQuaternion, correctionQuaternion, correctionAxis,
  smoothedRotationRate, poseHistory,
} from './state.js';

const DEVICE_TO_CAMERA_ROTATION = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));

// timestamp = number (milliseconds from performance.now())
// appends current phone rotation + timestamp
export function recordPose(timestamp) {
  poseHistory.push({ timestamp: timestamp, quaternion: phoneQuaternion.clone() });
  // drop poses older than 800ms, keep at least 2 for interpolation
  while (poseHistory.length > 2 && poseHistory[1].timestamp < timestamp - 800) poseHistory.shift();
}

export function interpolateQuaternion(now) {
  // no history yet - can't interpolate, return live pose
  if (poseHistory.length === 0) return phoneQuaternion;

  // bigger number = newer event
  const targetTime = now - DISPLAY_LAG_MILLISECONDS;

  // requested time is older than oldest stored pose, return oldest available
  if (targetTime <= poseHistory[0].timestamp) return poseHistory[0].quaternion;

  // find the two stored poses targetTime falls between, blend them
  for (let i = poseHistory.length - 1; i >= 1; i--) {
    const newerPose = poseHistory[i];
    const olderPose = poseHistory[i - 1];
    if (targetTime >= olderPose.timestamp && targetTime <= newerPose.timestamp) {
      const ratio = (targetTime - olderPose.timestamp) / Math.max(1e-6, newerPose.timestamp - olderPose.timestamp);
      tempQuaternion.copy(olderPose.quaternion).slerp(newerPose.quaternion, ratio); // blend between the two rotations: ratio 0 = older pose, ratio 1 = newer pose
      return tempQuaternion;
    }
  }
  // requested time is newer than newest pose (sensor paused), return newest
  return poseHistory[poseHistory.length - 1].quaternion;
}

function convertSensorReadingToQuaternion(reading) {
  // browser angles describe a phone lying flat on a table: beta turns around x, alpha around y (compass), gamma around z
  // DEVICE_TO_CAMERA_ROTATION (-90 around x) then stands the phone up, so -z is where the back camera looks
  const eulerAngles = new THREE.Euler(reading.beta * DEGREES_TO_RADIANS, reading.alpha * DEGREES_TO_RADIANS, -reading.gamma * DEGREES_TO_RADIANS, 'YXZ');
  return new THREE.Quaternion().setFromEuler(eulerAngles).multiply(DEVICE_TO_CAMERA_ROTATION);
}

export function extractYawFromQuaternion(quaternion) {
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion);
  // yaw = turning left/right, so look from above (like a drone on the ceiling looking down at the floor):
  // height (y) can't be seen from there, only forward.x = how much it points right, -forward.z = how much it points ahead
  // atan2 turns these two into an angle: 0 = straight ahead, 90 = right, -90 = left
  return Math.atan2(forward.x, -forward.z) / DEGREES_TO_RADIANS;
}

function correctDriftTowardSensorReading() {
  if (!state.latestSensorReading) return;
  absoluteQuaternion.copy(convertSensorReadingToQuaternion(state.latestSensorReading));
  correctionQuaternion.copy(absoluteQuaternion).multiply(tempQuaternion.copy(phoneQuaternion).invert());
  if (correctionQuaternion.w < 0) { correctionQuaternion.x = -correctionQuaternion.x; correctionQuaternion.y = -correctionQuaternion.y; correctionQuaternion.z = -correctionQuaternion.z; correctionQuaternion.w = -correctionQuaternion.w; }
  const sinHalfAngle = Math.sqrt(Math.max(0, 1 - correctionQuaternion.w * correctionQuaternion.w));
  if (sinHalfAngle < 1e-5) return;
  correctionAxis.set(correctionQuaternion.x / sinHalfAngle, correctionQuaternion.y / sinHalfAngle, correctionQuaternion.z / sinHalfAngle);
  const angleRadians = 2 * Math.acos(Math.min(1, correctionQuaternion.w));
  const yawness = Math.min(1, Math.abs(correctionAxis.y));
  const stable = Math.abs(state.accelerationMagnitude - 9.81) < 2.0;
  const tiltGain = stable ? 0.06 : 0;
  const gain = tiltGain + (0.008 - tiltGain) * yawness * yawness;
  tempQuaternion.setFromAxisAngle(correctionAxis, angleRadians * gain);
  phoneQuaternion.premultiply(tempQuaternion).normalize();
}

window.addEventListener('deviceorientation', (event) => {
  if (event.alpha === null || event.beta === null || event.gamma === null) return;
  state.latestSensorReading = { alpha: event.alpha, beta: event.beta, gamma: event.gamma };
  state.hasOrientation = true;
  if (!state.gyroscopeActive) {
    phoneQuaternion.copy(convertSensorReadingToQuaternion(state.latestSensorReading));
    if (state.baseYaw === null) state.baseYaw = extractYawFromQuaternion(phoneQuaternion);
    recordPose(performance.now());
  } else {
    correctDriftTowardSensorReading();
  }
}, true);

window.addEventListener('devicemotion', (event) => {
  const rotationRate = event.rotationRate;
  if (!rotationRate || rotationRate.alpha === null || rotationRate.beta === null || rotationRate.gamma === null) return;
  const acceleration = event.accelerationIncludingGravity;
  if (acceleration && acceleration.x !== null && acceleration.x !== undefined) {
    state.accelerationMagnitude = Math.sqrt(acceleration.x * acceleration.x + acceleration.y * acceleration.y + acceleration.z * acceleration.z);
  }
  const now = performance.now();
  if (!smoothedRotationRate.initialized) { smoothedRotationRate.alpha = rotationRate.alpha; smoothedRotationRate.beta = rotationRate.beta; smoothedRotationRate.gamma = rotationRate.gamma; smoothedRotationRate.initialized = true; }
  smoothedRotationRate.alpha += 0.5 * (rotationRate.alpha - smoothedRotationRate.alpha);
  smoothedRotationRate.beta += 0.5 * (rotationRate.beta - smoothedRotationRate.beta);
  smoothedRotationRate.gamma += 0.5 * (rotationRate.gamma - smoothedRotationRate.gamma);
  if (!state.gyroscopeActive) {
    state.gyroscopeActive = true;
    state.lastMotionEventTime = now;
    if (state.baseYaw === null) state.baseYaw = extractYawFromQuaternion(phoneQuaternion);
    recordPose(now);
    return;
  }
  let secondsSinceLastFrame = (now - state.lastMotionEventTime) / 1000;
  state.lastMotionEventTime = now;
  if (!(secondsSinceLastFrame > 0.002) || secondsSinceLastFrame > 0.05) secondsSinceLastFrame = 0.016;
  const deltaQuaternion = new THREE.Quaternion(
    smoothedRotationRate.alpha * DEGREES_TO_RADIANS * secondsSinceLastFrame / 2,
    smoothedRotationRate.beta * DEGREES_TO_RADIANS * secondsSinceLastFrame / 2,
    smoothedRotationRate.gamma * DEGREES_TO_RADIANS * secondsSinceLastFrame / 2,
    1
  ).normalize();
  phoneQuaternion.multiply(deltaQuaternion).normalize();
  recordPose(now);
}, true);
