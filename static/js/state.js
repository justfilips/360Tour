// ---------------- state ----------------
// Shared mutable runtime state. Fields are mutated via `state.foo = ...`
// (imported `let` bindings are read-only, so everything mutable lives here).

// capture state: which shots are done, current target, hold-still tracking, last pose
export const state = {
  // sensor flags
  hasOrientation: false,
  gyroscopeActive: false,
  accelerationMagnitude: 9.81,
  latestSensorReading: null,
  lastMotionEventTime: 0,
  baseYaw: null,
  // capture state
  captured: new Set(),
  activeIndex: -1,
  holdStartedAt: 0,
  holdingTarget: -1,
  previousMotionQuaternion: null,
};

// quaternions, mutated in place via .copy() / .multiply(), never reassigned
export const phoneQuaternion = new THREE.Quaternion();     // fused, real-time phone orientation
export const renderQuaternion = new THREE.Quaternion();    // interpolated (lagged) copy used for rendering
export const tempQuaternion = new THREE.Quaternion();
export const absoluteQuaternion = new THREE.Quaternion();
export const correctionQuaternion = new THREE.Quaternion();
export const correctionAxis = new THREE.Vector3();

export const smoothedRotationRate = { alpha: 0, beta: 0, gamma: 0, initialized: false };
export const poseHistory = [];
