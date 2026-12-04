const RADIUS = 1000;
const MOUNTAIN_TILES = 12;
const radians = degrees => degrees * Math.PI / 180;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const portrait = window.matchMedia('(orientation: portrait)').matches;

const viewer = pannellum.viewer('hero-pano', {
  type: 'equirectangular',
  panorama: '/assets/images/sample-360.jpg',
  autoLoad: true,
  autoRotateInactivityDelay: 4000,
  showControls: false,
  mouseZoom: false,
  keyboardZoom: false,
  disableKeyboardCtrl: true,
  hfov: !portrait ? 100 : window.innerWidth < 600 ? 50 : 62,
  pitch: 4,
  yaw: 42,
});
if (!reducedMotion) setTimeout(() => viewer.startAutoRotate(-1.5), 5000);

const world = document.getElementById('hero-words');
const lines = world.querySelectorAll('p');

function hangLine(line) {
  const text = line.textContent;
  const { yaw, pitch } = line.dataset;
  const height = RADIUS * Math.tan(radians(pitch));
  line.style.setProperty('--sunk', `${height + 45}px`);
  const pen = document.createElement('canvas').getContext('2d');
  const style = getComputedStyle(line);
  pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const width = string => pen.measureText(string).width;

  line.replaceChildren(...[...text].map((letter, i) => {
    const x = width(text.slice(0, i + 1)) - width(letter) / 2 - width(text) / 2;
    const angle = Number(yaw) + x / RADIUS * 180 / Math.PI;
    const span = document.createElement('span');
    span.textContent = span.dataset.letter = letter;
    span.style.transform = `translate(-50%, -50%) rotateY(${-angle}deg) translate3d(0, ${-height}px, ${-RADIUS}px)`;
    return span;
  }));
}

function placeMountains() {
  for (let i = 0; i < MOUNTAIN_TILES; i++) {
    const tile = document.createElement('div');
    tile.className = 'mountain';
    tile.style.backgroundPositionX = `${i * 100 / (MOUNTAIN_TILES - 1)}%`;
    tile.style.transform = `translate(-50%, -50%) rotateY(${-i * 360 / MOUNTAIN_TILES}deg) translate3d(0, -27px, -900px)`;
    world.append(tile);
  }
}

function followView() {
  const focal = world.parentElement.clientWidth / 2 / Math.tan(radians(viewer.getHfov()) / 2);
  world.parentElement.style.perspective = `${focal}px`;
  world.style.transform = `translateZ(${focal}px) rotateX(${viewer.getPitch()}deg) rotateY(${viewer.getYaw()}deg)`;
  lines.forEach(line => {
    const facing = Math.cos(radians(line.dataset.yaw - viewer.getYaw()));
    if (facing > 0.5) line.classList.add('up');
    if (facing < -0.2) line.classList.remove('up');
  });
  requestAnimationFrame(followView);
}

viewer.on('load', async () => {
  const mountains = new Image();
  mountains.src = '/assets/images/sample-mountains.webp';
  await Promise.all([mountains.decode(), document.fonts.load('900 100px "Red Hat Display"')]);
  lines.forEach(hangLine);
  placeMountains();
  followView();
});
