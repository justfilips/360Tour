// ---------------- main (entry point) ----------------
// Wires the Start button, then runs the animate loop.

import {
  targets, DEGREES_TO_RADIANS, MOTION_STABILITY_THRESHOLD_DEGREES, HOLD_DURATION_MILLISECONDS,
  HOLD_RING_CIRCUMFERENCE, COLOR_PENDING, COLOR_ALIGNED, UP_Y, wrapToPlusMinus180,
} from './config.js';
import { state, renderQuaternion, poseHistory } from './state.js';
import {
  video, introScreen, startButton, levelOverlay, stage, aimReticle,
  arrowElement, holdRing, holdProgress,
} from './elements.js';
import { camera, world, frames, scene, renderer } from './scene.js';
import { recordPose, interpolateQuaternion } from './sensors.js';
import {
  checkIfAimedAtTarget, measureRotationSinceLastFrame, getCurrentYawAndPitch,
} from './alignment.js';
import { initializeCamera, updateVideoProjection, cameraState } from './camera.js';
import { showLevelOverlay, updateLevelOverlay } from './level-overlay.js';
import { capturePhoto } from './capture.js';

// ---------------- animate ----------------
function animate() {
  requestAnimationFrame(animate); // schedule next frame, runs once per screen refresh (~60×/sec on 60Hz)

  const now = performance.now();
  if (poseHistory.length === 0) recordPose(now);
  renderQuaternion.copy(interpolateQuaternion(now));

  camera.quaternion.copy(renderQuaternion);
  camera.updateMatrixWorld(true);
  // SET ONCE. rotate the whole grid so box 0 faces the user's starting heading; then bake the matrix
  if (state.baseYaw !== null) world.quaternion.setFromAxisAngle(UP_Y, -state.baseYaw * DEGREES_TO_RADIANS);
  world.updateMatrixWorld(true);

  if (video.videoWidth !== cameraState.lastVideoWidth || video.videoHeight !== cameraState.lastVideoHeight) updateVideoProjection();

  if (levelOverlay.classList.contains('visible')) {
    updateLevelOverlay();
    renderer.render(scene, camera);
    return;
  }

  const capturing = (state.activeIndex >= 0);
  frames.forEach((frame, index) => { frame.visible = capturing && index === state.activeIndex; });
  if (!capturing) { renderer.render(scene, camera); return; }

  const alignment = checkIfAimedAtTarget(state.activeIndex);
  const rotationSinceLastFrame = measureRotationSinceLastFrame();
  const isStill = rotationSinceLastFrame < MOTION_STABILITY_THRESHOLD_DEGREES;
  aimReticle.classList.toggle('aligned', alignment.aligned);
  const activeFrame = frames[state.activeIndex];
  const frameColor = alignment.aligned ? COLOR_ALIGNED : COLOR_PENDING;
  activeFrame.userData.fillMaterial.color.copy(frameColor);
  activeFrame.userData.edgeMaterial.color.copy(frameColor);

  const currentDirection = getCurrentYawAndPitch();
  const currentYaw = currentDirection.yaw;
  const currentPitch = currentDirection.pitch;
  const target = targets[state.activeIndex];
  // shortest-angular distance to the target (yaw wraps to (-180, 180])
  const yawDifference = wrapToPlusMinus180(target.yaw - currentYaw);
  const pitchDifference = target.pitch - currentPitch;
  const viewWidth = stage.clientWidth, viewHeight = stage.clientHeight;
  // if the target is within 6 degrees of center, hide the arrow; otherwise point it towards the target
  if (Math.abs(yawDifference) < 6 && Math.abs(pitchDifference) < 6) arrowElement.style.display = 'none';
  else {
    // direction to the target on screen (minus because screen y grows downwards) (trig aplis)
    const arrowAngle = Math.atan2(-pitchDifference, yawDifference);
    // the arrow moves on a circle around the center (where arrow will spawn on circle(thats in the middle))
    const arrowRadius = Math.min(viewWidth, viewHeight) * 0.38;
    // place the arrow on that circle, on the side where the target is
    arrowElement.style.left = (viewWidth / 2 + Math.cos(arrowAngle) * arrowRadius) + 'px';
    arrowElement.style.top = (viewHeight / 2 + Math.sin(arrowAngle) * arrowRadius) + 'px';
    // turn the arrow towards the target (+90 deg because the svg arrow points up)
    arrowElement.style.transform = `rotate(${arrowAngle + Math.PI / 2}rad)`;
    arrowElement.style.display = 'block';
  }

  // hold ring: fills in 1 s while aimed correctly and still, then the photo is taken
  if (alignment.aligned && isStill) {
    // first frame of holding this target -> remember when holding started
    if (state.holdingTarget !== state.activeIndex) {
      state.holdingTarget = state.activeIndex; state.holdStartedAt = now;
    }
    // progress: 0 = just started, 1 = held for 1 s
    const progress = Math.min(1, (now - state.holdStartedAt) / HOLD_DURATION_MILLISECONDS);
    holdRing.classList.add('active');
    // draw only the progress part of the circle line, the rest stays hidden
    holdProgress.style.strokeDasharray = HOLD_RING_CIRCUMFERENCE;
    holdProgress.style.strokeDashoffset = HOLD_RING_CIRCUMFERENCE * (1 - progress);
    // held long enough -> reset the hold and take the photo
    if (progress >= 1) {
      state.holdStartedAt = 0; state.holdingTarget = -1;
      state.previousMotionQuaternion = null; // next target starts its stillness check fresh
      holdRing.classList.remove('active');
      capturePhoto(state.activeIndex);
    }
  } else {
    // aim lost or phone moved -> hide the ring, holding starts from 0 again
    state.holdStartedAt = 0; state.holdingTarget = -1;
    holdRing.classList.remove('active');
    holdProgress.style.strokeDashoffset = HOLD_RING_CIRCUMFERENCE;
  }

  renderer.render(scene, camera);
}

// ---------------- start ----------------
startButton.addEventListener('click', async () => {
  startButton.disabled = true;
  startButton.innerHTML = '<span class="spinner"></span>Starting camera...';
  try { //DeviceOrientationEvent = alpha, beta, gamma
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const orientationPermission = await DeviceOrientationEvent.requestPermission();
      if (orientationPermission !== 'granted') throw new Error('Motion permission denied');
    } // DeviceMotionEvent = rotationRate, acceleration, accelerationIncludingGravity
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      const motionPermission = await DeviceMotionEvent.requestPermission();
      if (motionPermission !== 'granted') throw new Error('Motion permission denied');
    }
    await initializeCamera();
    introScreen.style.display = 'none';
    showLevelOverlay();
  } catch (error) {
    startButton.disabled = false; startButton.innerHTML = 'Retry';
    startButton.style.background = '#2196F3';
    alert('Could not start: ' + error.message);
  }
});

animate();
