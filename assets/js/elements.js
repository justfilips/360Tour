// ---------------- elements ----------------
export const video = document.getElementById('video'); // live back-camera preview (fills the screen)
export const threeCanvas = document.getElementById('canvas3d'); // transparent WebGL layer on top of video where the 3D target boxes are drawn
export const stage = document.getElementById('stage');// black box wrapping video+canvas, sized to the camera's aspect ratio
export const progressElement = document.getElementById('progress');// "3 / 22" shot counter at the top of the screen
export const introScreen = document.getElementById('introScreen');// full-screen start screen with instructions + Start button
export const startButton = document.getElementById('start');// the "Start capture" button (also acts as the Retry button on failure)
export const loadingScreenElement = document.getElementById('load');// full-screen "Stitching your 360 panorama..." screen
export const progressBarElement = document.getElementById('bar');// the blue to green progress bar fill inside the loading screen
export const loadingStatusElement = document.getElementById('loadstatus');// status text under the progress bar ("Uploading...", "Hugin stitching...", errors)
export const retryUploadButton = document.getElementById('retry-upload');
export const arrowElement = document.getElementById('arrow');// green arrow floating around the screen, pointing toward the current target
export const holdRing = document.getElementById('hold-ring');// big circle around the screen that fills while you hold still (only visible while holding)
export const holdProgress = document.getElementById('hold-progress');// the green arc that fills the hold ring (0% to 100% over 1s)
export const aimReticle = document.getElementById('aim-reticle');// corner brackets + crosshair in screen center; turns green when aligned with target
export const levelOverlay = document.getElementById('level-overlay');// dark "Get ready / hold phone level" modal over the whole app
export const levelStatusElement = document.getElementById('level-status');// text inside that modal ("Waiting for motion sensor...", "Hold phone level", "Ready - starting...")
export const topBar = document.getElementById('top');// top bar holding the shot counter
