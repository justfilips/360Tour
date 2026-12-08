// ---------------- capture ----------------
// Takes the shot for the current target, then kicks off upload + stitching.

import { targets } from './config.js';
import { state } from './state.js';
import {
  video, progressElement, loadingScreenElement, progressBarElement, loadingStatusElement,
  retryUploadButton, threeCanvas, aimReticle, holdRing, arrowElement, topBar,
} from './elements.js';
import { cameraState } from './camera.js';
import { nextUncapturedIndex, setActiveTarget } from './alignment.js';

const capturedShots = [];
let busy = false;

async function capturePhoto(targetIndex) {
  if (busy || state.captured.has(targetIndex)) return;
  busy = true;
  const target = targets[targetIndex];
  const videoWidth = video.videoWidth, videoHeight = video.videoHeight;
  const captureCanvas = document.createElement('canvas');
  captureCanvas.width = videoWidth; captureCanvas.height = videoHeight;
  captureCanvas.getContext('2d').drawImage(video, 0, 0, videoWidth, videoHeight);
  const blob = await new Promise(resolve => captureCanvas.toBlob(resolve, 'image/jpeg', 0.95));
  capturedShots[targetIndex] = {
    blob, name: 'img_' + targetIndex.toString().padStart(2, '0') + '.jpg',
    // target pose is exact (app only captures within 2.5°); raw sensor drifts badly
    orientation: { alpha: target.yaw, beta: target.pitch + 90, gamma: 0 },
  };
  state.captured.add(targetIndex);
  progressElement.textContent = state.captured.size + ' / ' + targets.length;
  busy = false;
  const flash = document.createElement('div');
  flash.style.cssText = 'position:fixed;inset:0;background:white;opacity:0.7;z-index:999;pointer-events:none;';
  document.body.appendChild(flash);
  setTimeout(() => flash.remove(), 150);
  if (state.captured.size >= targets.length) { state.activeIndex = -1; setTimeout(uploadAndShowResult, 200); return; }
  setActiveTarget(nextUncapturedIndex());
}
export { capturePhoto };

function stopCamera() {
  try {
    if (cameraState.stream) cameraState.stream.getTracks().forEach(videoTrack => videoTrack.stop());
    video.srcObject = null; video.style.display = 'none';
    threeCanvas.style.display = 'none';
    aimReticle.style.display = 'none';
    holdRing.style.display = 'none'; arrowElement.style.display = 'none';
    topBar.style.display = 'none';
  } catch (error) {}
}

function showUploadError(message) {
  progressBarElement.style.width = '0%';
  loadingStatusElement.textContent = message;
  loadingStatusElement.style.color = '#ff5252';
  retryUploadButton.style.display = 'inline-block';
}

function friendlyErrorMessage(status) {
  if (status === 400) return 'Upload failed. Please try again.';
  if (status === 500) return "Couldn't build the panorama. Try again in a brighter room with more detail on the walls.";
  return 'Something went wrong on the server. Please try again.';
}

async function uploadAndShowResult() {
  stopCamera();
  retryUploadButton.style.display = 'none';
  loadingStatusElement.style.color = '';
  loadingScreenElement.style.display = 'flex';
  loadingStatusElement.textContent = 'Preparing upload...';
  progressBarElement.style.width = '2%';
  let timer = null;
  try {
    const formData = new FormData();
    for (let i = 0; i < targets.length; i++) {
      const shot = capturedShots[i];
      if (shot) formData.append('files', shot.blob, shot.name);
    }
    const orientations = [];
    for (let i = 0; i < targets.length; i++) orientations.push(capturedShots[i] ? capturedShots[i].orientation : null);
    formData.append('orientations', JSON.stringify(orientations));
    formData.append('fov', String(cameraState.videoHorizontalFieldOfView));
    formData.append('cam_label', cameraState.chosenCameraLabel);
    let progressPercent = 2;
    timer = setInterval(() => {
      progressPercent = Math.min(90, progressPercent + 1.5); progressBarElement.style.width = progressPercent + '%';
      if (progressPercent < 30) loadingStatusElement.textContent = `Uploading 22 photos (${progressPercent}%)...`;
      else loadingStatusElement.textContent = `Hugin stitching on server... ${progressPercent}%`;
    }, 1200);
    const response = await fetch('/stitch/hugin', { method: 'POST', body: formData });
    clearInterval(timer);
    if (!response.ok) {
      console.error('Stitching failed:', response.status, await response.text());
      showUploadError(friendlyErrorMessage(response.status));
      return;
    }
    progressBarElement.style.width = '100%';
    // stitching done - hand off to the viewer page
    const { view_url } = await response.json();
    window.location.href = view_url;
  } catch (error) {
    if (timer) clearInterval(timer);
    console.error('Upload failed:', error);
    showUploadError('Could not reach the server. Check your connection and try again.');
  }
}

retryUploadButton.addEventListener('click', uploadAndShowResult);
