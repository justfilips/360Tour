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
  // rotate the whole grid so box 0 faces the user's starting heading; then bake the matrix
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

  const { yaw: currentYaw, pitch: currentPitch } = getCurrentYawAndPitch();
  const target = targets[state.activeIndex];
  // shortest-angular distance to the target (yaw wraps to (-180, 180])
  const yawDifference = wrapToPlusMinus180(target.yaw - currentYaw);
  const pitchDifference = target.pitch - currentPitch;
  const viewWidth = stage.clientWidth, viewHeight = stage.clientHeight;
  if (Math.abs(yawDifference) < 6 && Math.abs(pitchDifference) < 6) arrowElement.style.display = 'none';
  else {
    const arrowAngle = Math.atan2(-pitchDifference, yawDifference);
    const arrowRadius = Math.min(viewWidth, viewHeight) * 0.38;
    arrowElement.style.left = (viewWidth / 2 + Math.cos(arrowAngle) * arrowRadius) + 'px';
    arrowElement.style.top = (viewHeight / 2 + Math.sin(arrowAngle) * arrowRadius) + 'px';
    arrowElement.style.transform = `rotate(${arrowAngle + Math.PI / 2}rad)`;
    arrowElement.style.display = 'block';
  }

  if (alignment.aligned && isStill) {
    if (state.holdingTarget !== state.activeIndex) {
      state.holdingTarget = state.activeIndex; state.holdStartedAt = now;
    }
    const progress = Math.min(1, (now - state.holdStartedAt) / HOLD_DURATION_MILLISECONDS);
    holdRing.classList.add('active');
    holdProgress.style.strokeDasharray = HOLD_RING_CIRCUMFERENCE;
    holdProgress.style.strokeDashoffset = HOLD_RING_CIRCUMFERENCE * (1 - progress);
    if (progress >= 1) {
      state.holdStartedAt = 0; state.holdingTarget = -1;
      state.previousMotionQuaternion = null;
      holdRing.classList.remove('active');
      capturePhoto(state.activeIndex);
    }
  } else {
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
