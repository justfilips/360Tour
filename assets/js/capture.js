// ---------------- capture ----------------
// Takes the shot for the current target, then kicks off upload + stitching.

import { targets } from './config.js';
import { state } from './state.js';
import {
  video, progressElement, loadingScreenElement, progressBarElement, loadingStatusElement,
  retryUploadButton, threeCanvas, aimReticle, holdRing, arrowElement, topBar, introScreen,
} from './elements.js';
import { cameraState } from './camera.js';
import { nextUncapturedIndex, setActiveTarget } from './alignment.js';

const capturedShots = []; // the 22 photos {blob, name, orientation}, kept in memory until upload, lost on reload
let busy = false;
let uploadRequest = null; // kept here so uploadFinished can read the server's answer
let currentJobId = null;
let lastSuccessfulCheck = 0; // Date.now() of the last good answer, waitForJob sets it before the first check
const CONNECTION_WARNING_MILLISECONDS = 30000;

// hugin tool name from the job's step -> text for the user
const stepDescriptions = {
  pto_gen: 'Preparing the photos',
  pto_var: 'Preparing the photos',
  cpfind: 'Finding matching points',
  cpclean: 'Removing bad matches',
  linefind: 'Finding vertical lines',
  geocpset: 'Adding extra matches',
  autooptimiser: 'Aligning the photos',
  pano_modify: 'Setting the panorama size',
  nona: 'Projecting the photos',
  enblend: 'Blending the photos',
};

// called from animate() in main.js after holding still on the active box for 1s
async function capturePhoto(targetIndex) {
  if (busy) return; // still making the last photo
  busy = true;
  const target = targets[targetIndex]; // yaw and pitch of the box we aimed at
  const videoWidth = video.videoWidth, videoHeight = video.videoHeight;
  // copy the current camera frame onto a hidden canvas (never added to the page, so no target boxes in the photo)
  const captureCanvas = document.createElement('canvas');
  captureCanvas.width = videoWidth; captureCanvas.height = videoHeight;
  captureCanvas.getContext('2d').drawImage(video, 0, 0, videoWidth, videoHeight);
  // turn the canvas into a jpeg, await waits until the browser is done
  // toBlob only takes a callback, so we pass it resolve, which finishes the promise with the jpeg
  const blob = await new Promise(resolve => captureCanvas.toBlob(resolve, 'image/jpeg', 0.95));
  capturedShots[targetIndex] = {
    blob, name: 'img_' + targetIndex.toString().padStart(2, '0') + '.jpg',
    // target pose is exact (app only captures within 2.5°); raw sensor drifts badly
    orientation: { alpha: target.yaw, beta: target.pitch + 90, gamma: 0 },
  };
  state.captured.add(targetIndex);
  progressElement.textContent = state.captured.size + ' / ' + targets.length; // the "3 / 22" counter
  busy = false;
  // short white flash so you can see the photo was taken
  const flash = document.createElement('div');
  flash.style.cssText = 'position:fixed;inset:0;background:white;opacity:0.7;z-index:999;pointer-events:none;';
  document.body.appendChild(flash);
  setTimeout(() => flash.remove(), 150);
  // all 22 done: stop aiming and upload after 200ms, so the flash still shows
  if (state.captured.size >= targets.length) { state.activeIndex = -1; setTimeout(uploadAndShowResult, 200); return; }
  setActiveTarget(nextUncapturedIndex()); // otherwise go to the next box without a photo
}
export { capturePhoto }; // main.js needs it, everything else here is only used in this file

// turns the camera off and hides the capture screen
function stopCamera() {
  cameraState.stream.getTracks().forEach(videoTrack => videoTrack.stop());
  video.srcObject = null;
  video.style.display = 'none';
  threeCanvas.style.display = 'none';
  aimReticle.style.display = 'none';
  holdRing.style.display = 'none'; arrowElement.style.display = 'none';
  topBar.style.display = 'none';
}

function showLoadingScreen(message) {
  retryUploadButton.style.display = 'none';
  loadingStatusElement.style.color = '';
  loadingStatusElement.textContent = message;
  progressBarElement.style.width = '0%';
  loadingScreenElement.style.display = 'flex';
}

function showError(message) {
  progressBarElement.style.width = '0%';
  loadingStatusElement.textContent = message;
  loadingStatusElement.style.color = '#ff5252';
}

// sends the 22 photos, runs after the last photo and when Retry upload is clicked
function uploadAndShowResult() {
  stopCamera();
  showLoadingScreen('Uploading 22 photos...');
  // formdata is a list of (name, value) pairs, the same name can be added many times
  // values can only be text or files, the server reads them by name in stitch_endpoint
  const formData = new FormData();
  const orientations = [];
  for (let index = 0; index < targets.length; index++) {
    const shot = capturedShots[index];
    formData.append('files', shot.blob, shot.name);
    orientations.push(shot.orientation);
  }
  formData.append('orientations', JSON.stringify(orientations)); // list -> text
  formData.append('fov', String(cameraState.videoHorizontalFieldOfView));
  formData.append('cam_label', cameraState.chosenCameraLabel);

  // XMLHttpRequest instead of fetch, because only it can report upload progress
  uploadRequest = new XMLHttpRequest();
  uploadRequest.open('POST', '/stitch/hugin');
  // the browser calls these later, after this function has already ended
  uploadRequest.upload.onprogress = showUploadProgress; // many times while sending
  uploadRequest.onload = uploadFinished; // once, when the server answers
  uploadRequest.onerror = uploadFailed; // once, if the server can't be reached
  uploadRequest.send(formData);
}

// the upload is the first 30% of the bar, stitching is the other 70%
function showUploadProgress(event) {
  const percent = Math.round(event.loaded / event.total * 100);
  progressBarElement.style.width = (percent * 0.3) + '%';
  loadingStatusElement.textContent = 'Uploading 22 photos (' + percent + '%)...';
}

function uploadFinished() {
  // 202 = server got the photos and put the job in line, anything else means the upload didn't work
  if (uploadRequest.status !== 202) {
    console.error('Upload failed:', uploadRequest.status, uploadRequest.responseText);
    showError('Upload failed. Please try again.');
    retryUploadButton.style.display = 'inline-block';
    return;
  }
  const response = JSON.parse(uploadRequest.responseText); // '{"job_id":"9f86..."}' text -> object
  // localStorage survives a reload, so after one we can still ask about this job
  localStorage.setItem('lastJobId', response.job_id);
  waitForJob(response.job_id);
}

function uploadFailed() {
  showError('Could not reach the server. Check your connection and try again.');
  retryUploadButton.style.display = 'inline-block';
}

// reached after the upload, or after a reload with a saved job id
function waitForJob(jobId) {
  currentJobId = jobId;
  lastSuccessfulCheck = Date.now(); // if this stayed 0, the first failed check would already show "Connection lost"
  loadingStatusElement.textContent = 'Building your panorama...';
  progressBarElement.style.width = '30%';
  checkJob();
}

// asks the server once, then plans the next check in 1s unless the job is over
async function checkJob() {
  let job = null; // stays null if there is no good answer
  try {
    const response = await fetch('/jobs/' + currentJobId);
    if (response.status === 404) {
      // server restarted and lost all jobs, asking again won't help
      localStorage.removeItem('lastJobId');
      showError('This panorama was lost because the server restarted. Reload the page to take new photos.');
      return;
    }
    if (response.ok) job = await response.json();
  } catch (error) {
    console.error('Job check failed:', error);
  }

  // no answer (wifi drop, screen lock): keep trying, only warn after 30s without a good answer
  // e.g. last good answer at 10:00:00, now 10:00:31 -> 31000 > 30000 -> warning
  if (job === null) {
    if (Date.now() - lastSuccessfulCheck > CONNECTION_WARNING_MILLISECONDS) {
      loadingStatusElement.textContent = 'Connection lost, still trying... Your panorama is still being built.';
    }
    setTimeout(checkJob, 1000);
    return;
  }
  lastSuccessfulCheck = Date.now();

  if (job.status === 'done') {
    localStorage.removeItem('lastJobId'); // before leaving the page
    progressBarElement.style.width = '100%';
    window.location.href = job.view_url; // open the viewer page, e.g. /view/panorama_20261214_101500_123
    return;
  }
  if (job.status === 'failed') {
    localStorage.removeItem('lastJobId');
    showError("Couldn't build the panorama. Reload the page and try again in a brighter room with more detail on the walls.");
    return;
  }
  showJobProgress(job);
  setTimeout(checkJob, 1000);
}

// job is {status, step, progress, view_url, panorama_url, error} from get_job() in jobs.py
// here status is only "queued" or "running", checkJob handles done and failed
function showJobProgress(job) {
  if (job.status === 'queued') {
    loadingStatusElement.textContent = 'Waiting for another panorama to finish...';
    return;
  }
  progressBarElement.style.width = (30 + job.progress * 0.7) + '%';
  if (job.step === null) { // running, but hugin's first tool hasn't started yet
    loadingStatusElement.textContent = 'Building your panorama...';
    return;
  }
  const toolName = job.step.split(' ')[1]; // "3/9 cpfind" -> ["3/9", "cpfind"] -> "cpfind"
  loadingStatusElement.textContent = stepDescriptions[toolName] + ' (' + job.progress + '%)...';
}

// the photos are still in capturedShots, so Retry sends the same ones again
retryUploadButton.addEventListener('click', uploadAndShowResult);

// runs once when the page opens
// if ios reloaded the page during stitching, the server is still stitching from its own copy of the photos,
// so we only need the job id to find the result
const savedJobId = localStorage.getItem('lastJobId');
if (savedJobId !== null) {
  introScreen.style.display = 'none';
  showLoadingScreen('Checking your panorama...');
  waitForJob(savedJobId);
}
