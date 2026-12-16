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

import { DEGREES_TO_RADIANS, DISPLAY_LAG_MILLISECONDS, getAnglesFromQuaternion } from './config.js';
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
  // browser angles describe a phone lying flat on a table: beta turns around x, alpha around y, gamma around z
  // DEVICE_TO_CAMERA_ROTATION (-90 around x) then stands the phone up, so -z is where the back camera looks
  const eulerAngles = new THREE.Euler(reading.beta * DEGREES_TO_RADIANS, reading.alpha * DEGREES_TO_RADIANS, -reading.gamma * DEGREES_TO_RADIANS, 'YXZ');
  return new THREE.Quaternion().setFromEuler(eulerAngles).multiply(DEVICE_TO_CAMERA_ROTATION);
}

// gyroscope result slowly drifts, so every time the orientation sensor sends data,
// turn phoneQuaternion a small step towards what the orientation sensor says
// quaternion reminder: x, y, z = axis of the turn (scaled by its size: the bigger the turn, the longer this arrow),
// w = how small the turn is (1 = no turn, 0 = 180 deg turn)
function correctDriftTowardSensorReading() {
  if (!state.latestSensorReading) return;
  // absoluteQuaternion = where the orientation sensor says the phone points (no drift, but jumpy)
  absoluteQuaternion.copy(convertSensorReadingToQuaternion(state.latestSensorReading));
  // correctionQuaternion = the difference: the turn from where the gyroscope thinks to where the sensor says
  // invert() = the opposite turn (undo), multiply() = do one turn after the other
  correctionQuaternion.copy(absoluteQuaternion).multiply(tempQuaternion.copy(phoneQuaternion).invert());
  // every turn can be written two ways, e.g. 10 deg left or 350 deg right. w < 0 means the long way,
  // flipping all 4 signs gives the same end position the short way, so the correction moves 10 deg, not 350
  if (correctionQuaternion.w < 0) {
    correctionQuaternion.x = -correctionQuaternion.x; 
    correctionQuaternion.y = -correctionQuaternion.y; 
    correctionQuaternion.z = -correctionQuaternion.z; 
    correctionQuaternion.w = -correctionQuaternion.w; 
  }
  // split the difference into which way (correctionAxis) and how much (angleRadians):
  // sinHalfAngle = how big the x, y, z part is. almost 0 = no difference -> nothing to correct
  // (also dividing by almost 0 below would give huge wrong numbers)
  const sinHalfAngle = Math.sqrt(Math.max(0, 1 - correctionQuaternion.w * correctionQuaternion.w));
  if (sinHalfAngle < 1e-5) return;
  // correctionAxis = the axis of the difference, length 1 (x, y, z divided by their size)
  correctionAxis.set(correctionQuaternion.x / sinHalfAngle, correctionQuaternion.y / sinHalfAngle, correctionQuaternion.z / sinHalfAngle);
  // angleRadians = how big the difference is (w back to an angle)
  const angleRadians = 2 * Math.acos(Math.min(1, correctionQuaternion.w));
  // yawness = is the difference left/right? axis along y (up) -> 1 = left/right, 0 = tilt
  const yawness = Math.min(1, Math.abs(correctionAxis.y));
  //  within 2 of 9.81  = stable = phone is still (only gravity measured), so the sensor's tilt can be trusted
  const stable = Math.abs(state.accelerationMagnitude - 9.81) < 2.0;
  // tiltGain = step size for tilt: 6 % of the difference per update, 0 while the phone is being moved
  const tiltGain = stable ? 0.06 : 0;
  // gain = final step size: tiltGain for tilt (yawness 0), 0.008 = 0.8 % for left/right (yawness 1),
  // left/right is slow because the sensor can't measure it from gravity, so its left/right is less accurate
  const gain = tiltGain + (0.008 - tiltGain) * yawness * yawness;
  // tempQuaternion = only a small part of the difference: same axis, angle * gain
  tempQuaternion.setFromAxisAngle(correctionAxis, angleRadians * gain);
  // premultiply = add this small turn on top of phoneQuaternion, normalize = keep it a clean rotation
  phoneQuaternion.premultiply(tempQuaternion).normalize();
}

window.addEventListener('deviceorientation', (event) => {
  if (event.alpha === null || event.beta === null || event.gamma === null) return;
  state.latestSensorReading = { alpha: event.alpha, beta: event.beta, gamma: event.gamma };
  state.hasOrientation = true;
  if (!state.gyroscopeActive) {
    phoneQuaternion.copy(convertSensorReadingToQuaternion(state.latestSensorReading));
    if (state.baseYaw === null) state.baseYaw = getAnglesFromQuaternion(phoneQuaternion).yaw;
    recordPose(performance.now());
  } else {
    correctDriftTowardSensorReading();
  }
}, true);

// gyroscope gives only turning speed, not direction. so phoneQuaternion gets its direction by adding up
// small turns: every ~16 ms, small turn = speed * time, and it is added to phoneQuaternion
window.addEventListener('devicemotion', (event) => {
  // rotationRate = how fast the phone is turning right now, in degrees per second, around its 3 axes
  const rotationRate = event.rotationRate;
  if (!rotationRate || rotationRate.alpha === null || rotationRate.beta === null || rotationRate.gamma === null) return; // no gyroscope data in this event
  // acceleration = how fast the phone is speeding up or slowing down right now, in m/s², along its 3 axes, gravity included (still phone = 9.81)
  const acceleration = event.accelerationIncludingGravity;
  if (acceleration && acceleration.x !== null && acceleration.x !== undefined) {
    // about 9.81 = phone is still. used to decide if tilt can be corrected
    state.accelerationMagnitude = Math.sqrt(acceleration.x * acceleration.x + acceleration.y * acceleration.y + acceleration.z * acceleration.z);
  }
  const now = performance.now();
  // smoothing: move halfway towards the new speed, so one noisy reading counts only half
  if (!smoothedRotationRate.initialized) { 
    smoothedRotationRate.alpha = rotationRate.alpha; 
    smoothedRotationRate.beta = rotationRate.beta; 
    smoothedRotationRate.gamma = rotationRate.gamma; 
    smoothedRotationRate.initialized = true; 
  }
  smoothedRotationRate.alpha += 0.5 * (rotationRate.alpha - smoothedRotationRate.alpha);
  smoothedRotationRate.beta += 0.5 * (rotationRate.beta - smoothedRotationRate.beta);
  smoothedRotationRate.gamma += 0.5 * (rotationRate.gamma - smoothedRotationRate.gamma);
  
  // first event: no previous time yet, so no small turn can be computed. only remember the time
  if (!state.gyroscopeActive) {
    state.gyroscopeActive = true;
    state.lastMotionEventTime = now;
    if (state.baseYaw === null) state.baseYaw = getAnglesFromQuaternion(phoneQuaternion).yaw; // temporary, confirmLevel() sets the real start direction
    recordPose(now);
    return;
  }
  // time since the previous gyroscope event
  let secondsSinceLastFrame = (now - state.lastMotionEventTime) / 1000;
  state.lastMotionEventTime = now;
  // strange gap (e.g. tab was in the background for 3 s) would make a huge wrong turn, so use a normal 16 ms
  if (secondsSinceLastFrame <= 0.002 || secondsSinceLastFrame > 0.05) secondsSinceLastFrame = 0.016;
  // small turn = speed * time, for all 3 axes, written as a quaternion (/ 2, 1 and normalize() are the standard way to convert a small turn to a quaternion)
  const deltaQuaternion = new THREE.Quaternion(
    smoothedRotationRate.alpha * DEGREES_TO_RADIANS * secondsSinceLastFrame / 2,
    smoothedRotationRate.beta * DEGREES_TO_RADIANS * secondsSinceLastFrame / 2,
    smoothedRotationRate.gamma * DEGREES_TO_RADIANS * secondsSinceLastFrame / 2,
    1
  ).normalize();
  phoneQuaternion.multiply(deltaQuaternion).normalize(); // add the small turn to the phone orientation
  recordPose(now); // save it in the history for interpolateQuaternion()
}, true);
