// ---------------- config ----------------
// Pure constants and pure math helpers. No state, no DOM, no side effects.

export const DEGREES_TO_RADIANS = Math.PI / 180;
export const RADIANS_TO_DEGREES = 180 / Math.PI;
export function wrapToPlusMinus180(angle) { 
return ((angle % 360) + 540) % 360 - 180;
}

// ---------------- targets (22-shot Hugin grid) ----------------
const PITCH_DIAGONAL = 50;
export const targets = [];
for (let i = 0; i < 8; i++) targets.push({ yaw: i * 45, pitch: 0 });
for (let i = 0; i < 6; i++) targets.push({ yaw: i * 60, pitch: PITCH_DIAGONAL });
for (let i = 0; i < 6; i++) targets.push({ yaw: i * 60, pitch: -PITCH_DIAGONAL });
targets.push({ yaw: 0, pitch: 90, isPole: true });
targets.push({ yaw: 0, pitch: -90, isPole: true });

export const HOLD_RING_CIRCUMFERENCE = 2 * Math.PI * 43;
export const HOLD_DURATION_MILLISECONDS = 1000;
export const MOTION_STABILITY_THRESHOLD_DEGREES = 1.0;
export const ANGLE_TOLERANCE_DEGREES = 2.5;
export const CENTER_TOLERANCE_FRACTION = 0.01;
export const ROLL_TOLERANCE_DEGREES = 1.5;
export const LEVEL_TOLERANCE_DEGREES = 5;
export const LEVEL_HOLD_DURATION_MILLISECONDS = 600;
export const LEVEL_TIMEOUT_MILLISECONDS = 5000;
export const DISPLAY_LAG_MILLISECONDS = 80;

// ---------------- 3D target frames (upright, real perspective) ----------------
export const TARGET_WIDTH_DEGREES = 53, TARGET_HEIGHT_DEGREES = 67;
export const TARGET_DISTANCE = 2;
export const COLOR_PENDING = new THREE.Color(0xff3333);
export const COLOR_ALIGNED = new THREE.Color(0x35e06a);

// (x left right, y up/down, z ahead/backwards) (yaw, pitch) to 3D direction vector. Used for placing target boxes and checking aim.
export function getDirectionFromAngles(yawDegrees, pitchDegrees, radius) {
  // start with the straight-ahead arrow and turn it up by pitch and right by yaw
  const angles = new THREE.Euler(pitchDegrees * DEGREES_TO_RADIANS, -yawDegrees * DEGREES_TO_RADIANS, 0, 'YXZ');
  return new THREE.Vector3(0, 0, -1).applyEuler(angles).multiplyScalar(radius);
}

// phone turn (quaternion) to yaw, pitch and roll in degrees
// 'YXZ' = split the turn as yaw (around y) first, then pitch (around x), then roll (around z)
export function getAnglesFromQuaternion(quaternion) {
  const angles = new THREE.Euler().setFromQuaternion(quaternion, 'YXZ');
  return {
    yaw: -angles.y * RADIANS_TO_DEGREES, // minus: three.js turns left for +y, but our yaw is + to the right
    pitch: angles.x * RADIANS_TO_DEGREES, // + = up
    roll: angles.z * RADIANS_TO_DEGREES, // 0 = not tilted sideways
  };
}

// Y axis - used for yaw rotations of the world group
export const UP_Y = new THREE.Vector3(0, 1, 0);
