// ---------------- three ----------------
// Builds the Three.js scene, camera, world group, and the 22 target boxes.

import {
  targets, getDirectionFromAngles, DEGREES_TO_RADIANS,
  TARGET_WIDTH_DEGREES, TARGET_HEIGHT_DEGREES, TARGET_DISTANCE,
} from './config.js';
import { threeCanvas } from './elements.js';

export const scene = new THREE.Scene();

// invisible group holding the 22 target boxes; rotated once at Start so box 0 faces the user's starting heading
export const world = new THREE.Object3D();
scene.add(world);

// fov and aspect are placeholders,  real values overwritten in updateVideoProjection() once the phone camera opens
export const camera = new THREE.PerspectiveCamera(1, 1, 0.1, 1000);
scene.add(camera);

export const renderer = new THREE.WebGLRenderer({ canvas: threeCanvas, alpha: true, antialias: true });

function createTargetFrameMesh(widthDegrees, heightDegrees, color, fillOpacity) {
  const width = 2 * TARGET_DISTANCE * Math.tan(widthDegrees * DEGREES_TO_RADIANS / 2);
  const height = 2 * TARGET_DISTANCE * Math.tan(heightDegrees * DEGREES_TO_RADIANS / 2);
  const geometry = new THREE.PlaneGeometry(width, height);
  const group = new THREE.Group();
  const fillMaterial = new THREE.MeshBasicMaterial({
    color: color, transparent: true, opacity: fillOpacity, depthWrite: false, side: THREE.DoubleSide
  });
  const edgeMaterial = new THREE.LineBasicMaterial({
    color: color, transparent: true, opacity: 1.0
  });
  // fill
  group.add(new THREE.Mesh(geometry, fillMaterial));
  // border
  group.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry), edgeMaterial));
  group.userData.fillMaterial = fillMaterial;
  group.userData.edgeMaterial = edgeMaterial;
  return group;
}

function createAndAddTargetFrame(yaw, pitch) {
  const group = createTargetFrameMesh(TARGET_WIDTH_DEGREES, TARGET_HEIGHT_DEGREES, 0xff3333, 0.35);
  // set target at right distance .position
  group.position.copy(getDirectionFromAngles(yaw, pitch, TARGET_DISTANCE));
  // euler angles: x = pitch, y = yaw, z = roll (0, frames are never tilted sideways)
  // turn target towards the camera .quaternion
  group.quaternion.setFromEuler(new THREE.Euler(pitch * DEGREES_TO_RADIANS, -yaw * DEGREES_TO_RADIANS, 0, 'YXZ'));
  world.add(group);
  return group;
}

export const frames = [];
for (let i = 0; i < targets.length; i++) {
  frames.push(createAndAddTargetFrame(targets[i].yaw, targets[i].pitch));
}
frames.forEach(frame => { frame.visible = false; });
