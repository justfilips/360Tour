// ---------------- camera management ----------------
// Picks the widest back camera, opens it, computes the real FOV, and keeps
// the video stage + virtual camera in sync with the phone camera.

import { DEGREES_TO_RADIANS } from './config.js';
import { video, stage } from './elements.js';
import { camera, renderer } from './scene.js';

// placeholders, real values set in openCamera() / updateVideoProjection()
export const cameraState = {
  stream: null,
  track: null,
  chosenCameraLabel: '',
  videoHorizontalFieldOfView: 1,
  videoVerticalFieldOfView: 1,
  videoAspect: 1,
  lastVideoWidth: 0,
  lastVideoHeight: 0,
};

// the label is the only signal browser gives about which lenses available
function rateCameraLabel(label) {
  const lowercaseLabel = (label || '').toLowerCase();
  if (lowercaseLabel.includes('ultra wide') || lowercaseLabel.includes('ultra-wide') || lowercaseLabel.includes('ultrawide') || lowercaseLabel.includes('ultra_wide')) return 100;
  if (lowercaseLabel.includes('0.5')) return 90;
  if (lowercaseLabel.includes('wide angle') || lowercaseLabel.includes('wide-angle')) return 60;
  if (lowercaseLabel.includes('wide')) return 20;
  if (lowercaseLabel.includes('telephoto') || lowercaseLabel.includes('tele')) return 5;
  if (lowercaseLabel.includes('back') || lowercaseLabel.includes('rear') || lowercaseLabel.includes('environment')) return 10;
  if (lowercaseLabel.includes('front') || lowercaseLabel.includes('user')) return -100;
  return 0;
}

// estimate the landscape horizontal FOV for a given camera.
function estimateLandscapeHorizontalFieldOfView(videoTrack, label) {
  // zoom capability
  if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
    const capabilities = videoTrack.getCapabilities();
    if (capabilities.zoom && typeof capabilities.zoom.min === 'number' && capabilities.zoom.min < 1.0) {
      return 105.0;  // ultra-wide confirmed
    }
  }

  // if getCapabilities() is missing or typeof capabilities.zoom.min === 'number' failed
  // try to get horizontal FOV by label
  const lowercaseLabel = (label || '').toLowerCase();
  if (lowercaseLabel.includes('ultra wide') || lowercaseLabel.includes('ultra-wide') || lowercaseLabel.includes('ultrawide') || lowercaseLabel.includes('ultra_wide') || lowercaseLabel.includes('0.5')) return 105.0;
  if (lowercaseLabel.includes('telephoto') || lowercaseLabel.includes('tele') || lowercaseLabel.includes('2x') || lowercaseLabel.includes('3x')) return 30.0;
  if (lowercaseLabel.includes('wide')) return 75.0;
  return 75.0;  // unknown -> assume main wide (safer than assuming ultra-wide)
}

// Convert landscape-sensor horizontal FOV to the actual frame's horizontal FOV.
// In portrait, the frame's horizontal axis = sensor's vertical axis.
// For a 4:3 landscape sensor:  verticalFOV_landscape = 2*atan(tan(horizontalFOV/2) * 3/4)
function calculateFrameHorizontalFieldOfView(videoTrack, label, frameWidth, frameHeight) {
  const landscapeHorizontalFieldOfView = estimateLandscapeHorizontalFieldOfView(videoTrack, label);
  if (!frameWidth || !frameHeight) return landscapeHorizontalFieldOfView;  // frame size unknown  -> no conversion
  if (frameWidth >= frameHeight) return landscapeHorizontalFieldOfView;  // landscape frame -> frame width is the long side, no conversion needed
  // portrait frame -> frame's horizontal FOV = sensor's vertical FOV
  const landscapeVerticalFieldOfView = 2 * Math.atan(Math.tan(landscapeHorizontalFieldOfView * DEGREES_TO_RADIANS / 2) * (3/4)) / DEGREES_TO_RADIANS;
  return landscapeVerticalFieldOfView;
}

// finds all available cameras, filtered(by the one which will have highest fov) and sorted
async function findAndRankCameras() {
  try {
    //ask camera permission
    const temporaryStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    temporaryStream.getTracks().forEach(temporaryTrack => temporaryTrack.stop()); // fills in label attribute
  } catch {} // if denied, keep going: openCamera() fails later and shows 'Failed to open camera'
  const devices = await navigator.mediaDevices.enumerateDevices(); // returns every camera
  const filtered = devices.filter(device => device.kind === 'videoinput' && rateCameraLabel(device.label) >= 0);
  // positive return -> second camera goes first
  filtered.sort((cameraA, cameraB) => rateCameraLabel(cameraB.label) - rateCameraLabel(cameraA.label));
  return filtered;
}

async function openCamera(deviceId) {
  try {
    cameraState.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        deviceId: { exact: deviceId },
        width: { ideal: 4032 }, height: { ideal: 3024 }, // 4:3
      }
    });
  } catch {
    return false;
  }
  video.srcObject = cameraState.stream;
  cameraState.track = cameraState.stream.getVideoTracks()[0]; // opens best camera video stream
  // settings used only to lock exposure/white balance/focus at current auto values
  const settings = cameraState.track.getSettings();

  // wait for video first - we need videoWidth/videoHeight to know aspect
  await new Promise(resolve => {
    if (video.readyState >= 2) resolve(); // at least 1 frame has loaded
    else { video.addEventListener('loadeddata', resolve, { once: true }); setTimeout(resolve, 1500); }
  });

  cameraState.videoHorizontalFieldOfView = calculateFrameHorizontalFieldOfView(cameraState.track, cameraState.chosenCameraLabel, video.videoWidth, video.videoHeight);

  try {
    const capabilities = cameraState.track.getCapabilities();
    const advancedConstraints = []; // camera settings to lock
    // exposure: keep the current brightness, so all photos are equally bright
    if (capabilities.exposureMode && capabilities.exposureMode.includes('manual') && settings.exposureTime)
      advancedConstraints.push({ exposureMode: 'manual', exposureTime: settings.exposureTime, iso: settings.iso });
    // white balance: keep the current colors, so all photos have the same color tone
    if (capabilities.whiteBalanceMode && capabilities.whiteBalanceMode.includes('manual') && settings.colorTemperature)
      advancedConstraints.push({ whiteBalanceMode: 'manual', colorTemperature: settings.colorTemperature });
    // focus: keep the current focus distance, so the camera doesnt refocus between photos
    if (capabilities.focusMode && capabilities.focusMode.includes('manual') && settings.focusDistance)
      advancedConstraints.push({ focusMode: 'manual', focusDistance: settings.focusDistance });
    if (advancedConstraints.length) await cameraState.track.applyConstraints({ advanced: advancedConstraints }); // lock all at once
  } catch {} // locking is optional: some browsers dont support it, photos still work without it
  updateVideoProjection();
  return true;
}

async function initializeCamera() {
  const devices = await findAndRankCameras();
  if (devices.length === 0) throw new Error('No camera');
  const bestCamera = devices[0];
  cameraState.chosenCameraLabel = bestCamera.label || 'Unknown';
  const cameraOpened = await openCamera(bestCamera.deviceId);
  if (!cameraOpened) throw new Error('Failed to open camera');
}
export { initializeCamera };

// fits video + 3D canvas to the screen (preserving aspect ratio) and configures the 3D camera to match the video's FOV
function updateVideoProjection() {
  const viewWidth = video.videoWidth;
  const viewHeight = video.videoHeight;
  if (!viewWidth || !viewHeight) return;
  cameraState.videoAspect = viewWidth / viewHeight;

  const windowWidth = innerWidth;
  const windowHeight = innerHeight;
  const screenAspect = windowWidth / windowHeight;
  let stageWidth, stageHeight;
  // get black bars to avoid distortion
  if (cameraState.videoAspect > screenAspect) { stageWidth = windowWidth; stageHeight = windowWidth / cameraState.videoAspect; }
  else { stageHeight = windowHeight; stageWidth = windowHeight * cameraState.videoAspect; }
  //give div stage a pixel area to show
  stage.style.width = stageWidth + 'px';
  stage.style.height = stageHeight + 'px';

  renderer.setSize(stageWidth, stageHeight);
  renderer.setPixelRatio(devicePixelRatio);
  cameraState.videoVerticalFieldOfView = 2 * Math.atan(Math.tan(cameraState.videoHorizontalFieldOfView * DEGREES_TO_RADIANS / 2) / cameraState.videoAspect) / DEGREES_TO_RADIANS;
  camera.aspect = cameraState.videoAspect;
  camera.fov = cameraState.videoVerticalFieldOfView;
  camera.updateProjectionMatrix(); //update with new aspect and fov
  cameraState.lastVideoWidth = viewWidth;
  cameraState.lastVideoHeight = viewHeight;
}
export { updateVideoProjection };
window.addEventListener('resize', updateVideoProjection); //whenever browser window resized, phone rotated or split screen toggled
