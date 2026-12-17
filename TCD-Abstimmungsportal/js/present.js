// Präsentation für den Beamer (16:9).
//   Start: Diashow aller Bilder, unten eine Leiste mit QR-Code, Stimmzettel-Zähler und "Abstimmung beenden".
//   Danach: Siegerehrung je Kategorie (Platz 3 → 1), Podest, Abschluss.
// Steuerung: → / Leertaste = weiter, ← = zurück, F = Vollbild.
import {
  db, collection, onSnapshot,
} from './firebase.js';
import {
  $, esc, showView, plural, modeUrl, toast,
} from './util.js';
import {
  CATEGORIES, activeCategories, watchConfig, watchPhotos, watchBallots, tally, podium, getFullImage, saveConfig,
} from './data.js';
import { qrSvg } from './qr.js';

const SLIDE_SECONDS = 7;

const p = {
  config: null, photos: null, ballots: [], authors: {}, round: null, stopBallots: null,
  step: 0, frozen: null, show: { index: -1, timer: null, busy: false },
};

const MEDALS = { 1: '🥇', 2: '🥈', 3: '🥉' };
const stimmen = (n) => plural(n, 'Stimme', 'Stimmen');

export function startPresentation() {
  showView('present');
  document.documentElement.classList.add('present-mode');
  $('#presentExit').href = modeUrl('admin');

  watchConfig((config) => {
    p.config = config;
    if (config && config.round !== p.round) {
      p.round = config.round;
      p.stopBallots?.();
      p.stopBallots = watchBallots(config.round, (b) => { p.ballots = b; liveUpdate(); }, console.error);
    }
    liveUpdate();
  }, console.error);
  watchPhotos((photos) => { p.photos = photos; liveUpdate(); }, console.error);
  onSnapshot(collection(db, 'authors'), (snap) => {
    p.authors = Object.fromEntries(snap.docs.map((d) => [d.id, d.data().name || '']));
  }, console.error);

  setupControls();
}

/** Liste aller Folien, basierend auf dem eingefrorenen Ergebnis. */
function slides() {
  const list = [{ type: 'intro' }];
  const r = p.frozen;
  if (!r) return list;
  for (const c of activeCategories(p.config)) {
    list.push({ type: 'category', cat: c });
    const groups = podium(r[c.key]);
    if (!groups.length) list.push({ type: 'empty', cat: c });
    groups.forEach((g) => list.push({ type: 'place', cat: c, group: g }));
    if (groups.length) list.push({ type: 'summary', cat: c, groups: [...groups].reverse() });
  }
  list.push({ type: 'end' });
  if (p.config.finale === 'collage') list.push({ type: 'collage' });
  if (p.config.finale === 'grid') list.push({ type: 'grid' });
  if (p.config.christmas) list.push({ type: 'xmas' });
  return list;
}

function liveUpdate() {
  if (!p.config || !p.photos) return;
  if (p.step !== 0) return;
  try {
    if ($('#presentStage [data-intro]')) updateIntro();
    else render();
  } catch (err) {
    console.error('Präsentation:', err);
  }
}

function go(delta) {
  if (!p.config || !p.photos) return;
  if (p.step === 0 && delta > 0) p.frozen = tally(p.ballots, p.photos); // Ergebnis für die Show festhalten
  const count = slides().length;
  const next = Math.max(0, Math.min(count - 1, p.step + delta));
  if (next === p.step) return;
  p.step = next;
  render();
}

function render() {
  const all = slides();
  const slide = all[p.step];
  const stage = $('#presentStage');
  stage.dataset.type = slide.type;
  stopSlideshow();
  stopCollage();
  stopSnow();
  stage.innerHTML = renderSlide(slide);
  stage.firstElementChild?.classList.add('enter');

  $('#presentProgress').innerHTML = p.step === 0 ? ''
    : all.map((_, i) => `<span class="${i === p.step ? 'on' : ''}"></span>`).join('');
  $('#presentPrev').disabled = p.step === 0;
  $('#presentNext').disabled = p.step > 0 && p.step === all.length - 1;

  if (slide.type === 'intro') {
    updateIntro();
    startSlideshow();
    return;
  }
  if (slide.type === 'collage') {
    startCollage();
    return;
  }
  if (slide.type === 'xmas') {
    startSnow();
    return;
  }
  if (slide.type === 'grid') {
    layoutGrid();
    return;
  }

  // Seitenverhältnis merken, damit das Bild beim Nachladen nicht die Größe ändert
  const setAspect = (img) => { if (img.naturalWidth) img.style.setProperty('--ar', img.naturalWidth / img.naturalHeight); };
  stage.querySelectorAll('.podium-photo.big img').forEach((img) => {
    if (img.complete) setAspect(img);
    else img.addEventListener('load', () => setAspect(img), { once: true });
  });

  // große Bilder nachladen
  stage.querySelectorAll('img[data-full]').forEach(async (img) => {
    const photo = p.photos.byId[img.dataset.full];
    if (photo) img.src = await getFullImage(photo);
  });
}

/* ---------- Start: Diashow + Leiste ---------- */

function renderIntro() {
  const url = modeUrl('');
  return `
    <div class="slide slide-intro" data-intro>
      <div class="slideshow" id="show"></div>
      <div class="show-caption" id="showCaption"></div>
      <div class="show-qr">${qrSvg(url)}</div>
      <div class="show-bar">
        <div class="bar-text">
          <strong>Jetzt abstimmen!</strong>
        </div>
        <div class="bar-count" aria-live="polite"><strong id="introCount">0</strong><span id="introCountLabel">Teilnehmer</span></div>
        <div class="bar-action" id="introAction"></div>
      </div>
    </div>`;
}

function updateIntro() {
  const { config } = p;
  const r = tally(p.ballots, p.photos);
  $('#introCount').textContent = r.ballots;
  $('#introCountLabel').textContent = 'Teilnehmer';

  const action = $('#introAction');
  const want = config.open ? 'open' : 'closed';
  if (action.dataset.state === want) return;
  action.dataset.state = want;
  if (config.open) {
    action.innerHTML = '<button class="present-btn" id="closeVoting" type="button">Abstimmung beenden</button>';
    $('#closeVoting').addEventListener('click', async (e) => {
      e.stopPropagation();
      e.currentTarget.disabled = true;
      try {
        await saveConfig(p.config, { open: false });
        toast('Abstimmung geschlossen.', 'ok');
      } catch (err) { toast('Fehler: ' + err.message, 'error'); }
    });
  } else {
    action.innerHTML = '<p class="closed-note">Abstimmung beendet</p>';
  }
}

function slideshowList() {
  return activeCategories(p.config).flatMap((c) => p.photos[c.key]);
}

function startSlideshow() {
  stopSlideshow();
  p.show.index = -1;
  nextShowPhoto();
}

/* ---------- Weihnachtsfolie ----------
   Gezeichnete Winterlandschaft im Stil einer Weihnachtskarte. Die Formen entstehen aus einem
   festen Zufallswert, sehen also jedes Mal gleich aus, aber nicht schablonenhaft. */

function seeded(seed) { // kleiner, reproduzierbarer Zufallsgenerator
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function christmasScene() {
  const rnd = seeded(1224);
  const r = (a, b) => a + rnd() * (b - a);
  const f = (n) => n.toFixed(1);

  // Himmel: kleine Sterne
  const stars = Array.from({ length: 46 }, () => {
    const x = r(30, 1570), y = r(20, 470), s = r(0.8, 2.1);
    return `<circle class="sky-star" cx="${f(x)}" cy="${f(y)}" r="${f(s)}" style="animation-delay:-${f(r(0, 6))}s;animation-duration:${f(r(3, 7))}s"/>`;
  }).join('');

  // kleine Tannen auf dem hinteren Hügel
  const pine = (x, y, h, color) => {
    const w = h * 0.36;
    return `<path fill="${color}" d="M${f(x)} ${f(y - h)} L${f(x + w * 0.55)} ${f(y - h * 0.55)} L${f(x + w * 0.3)} ${f(y - h * 0.55)}
      L${f(x + w * 0.8)} ${f(y - h * 0.15)} L${f(x + w * 0.45)} ${f(y - h * 0.15)} L${f(x + w)} ${f(y)} L${f(x - w)} ${f(y)}
      L${f(x - w * 0.45)} ${f(y - h * 0.15)} L${f(x - w * 0.8)} ${f(y - h * 0.15)} L${f(x - w * 0.3)} ${f(y - h * 0.55)}
      L${f(x - w * 0.55)} ${f(y - h * 0.55)} Z"/>`;
  };
  const farPines = [[90, 700, 70], [150, 694, 52], [990, 668, 60], [1040, 672, 82], [1100, 676, 56],
    [1380, 650, 74], [1440, 656, 54], [1520, 648, 66]].map(([x, y, h]) => pine(x, y, h, '#294863')).join('');
  const midPines = [[820, 760, 92], [880, 764, 64], [1500, 742, 96], [1555, 750, 70], [70, 790, 84]]
    .map(([x, y, h]) => pine(x, y, h, '#1f3a52')).join('');

  // Der große Baum: Etagen mit hängenden Zweigspitzen, links dunkler, rechts heller
  const cx = 470, top = 300, baseY = 742, tiers = 5;
  let tree = '', lights = '', snowCaps = '', baubles = '';
  for (let i = 0; i < tiers; i++) {
    const yt = top + i * 86 - (i ? 22 : 0);
    const yb = top + (i + 1) * 86 + 26;
    const w = 70 + i * 46 + r(-6, 6);
    const n = 4 + i;
    const tips = Array.from({ length: n + 1 }, (_, k) => [cx - w + (2 * w * k) / n + r(-6, 6), yb + r(-4, 8) - Math.sin((k / n) * Math.PI) * 10]);
    tips[0][0] = cx - w; tips[n][0] = cx + w;
    const scallops = (from, to, dir) => {
      let d = '';
      for (let k = from; dir > 0 ? k < to : k > to; k += dir) {
        const [x1, y1] = tips[k], [x2, y2] = tips[k + dir];
        d += ` Q${f((x1 + x2) / 2)} ${f(Math.min(y1, y2) - r(14, 22))} ${f(x2)} ${f(y2)}`;
      }
      return d;
    };
    const sideL = `Q${f(cx - w * 0.42)} ${f(yt + (yb - yt) * 0.5)} ${f(tips[0][0])} ${f(tips[0][1])}`;
    const mid = Math.round(n / 2);
    tree += `<path class="tier" fill="#1c5537" d="M${cx} ${yt} ${sideL}${scallops(0, n, 1)} Q${f(cx + w * 0.42)} ${f(yt + (yb - yt) * 0.5)} ${cx} ${yt} Z"/>`;
    tree += `<path class="tier" fill="#2a7247" d="M${cx + 2} ${yt + 6} Q${f(cx + w * 0.42)} ${f(yt + (yb - yt) * 0.5)} ${f(tips[n][0])} ${f(tips[n][1])}${scallops(n, mid, -1)}
      Q${f(cx + 14)} ${f(yb - (yb - yt) * 0.45)} ${cx + 2} ${yt + 6} Z"/>`;
    // Schnee auf einigen Zweigspitzen
    tips.forEach(([x, y], k) => {
      if (k === 0 || k === n || rnd() < 0.45) return;
      snowCaps += `<path fill="#eef4f8" d="M${f(x - 13)} ${f(y - 9)} q13 -9 26 0 q-4 5 -13 5 q-9 0 -13 -5z"/>`;
    });
    // Lichterkette: eine durchhängende Linie über die Etage
    if (i > 0) {
      const y0 = yt + (yb - yt) * 0.45, x0 = cx - w * 0.62, x1 = cx + w * 0.7, y1 = y0 + 22, sag = 26;
      const qx = (x0 + x1) / 2, qy = Math.max(y0, y1) + sag;
      lights += `<path class="wire" d="M${f(x0)} ${f(y0)} Q${f(qx)} ${f(qy)} ${f(x1)} ${f(y1)}"/>`;
      const bulbs = 5 + i;
      for (let b = 1; b < bulbs; b++) {
        const t = b / bulbs;
        const bx = (1 - t) ** 2 * x0 + 2 * (1 - t) * t * qx + t * t * x1;
        const by = (1 - t) ** 2 * y0 + 2 * (1 - t) * t * qy + t * t * y1;
        const c = ['#ffd98a', '#ff9a6b', '#fff3d6', '#ffbf5e'][(b + i) % 4];
        lights += `<g class="bulb" style="--c:${c};animation-delay:${f(0.6 + i * 0.25 + b * 0.07)}s, ${f(r(0, 3))}s;animation-duration:.6s, ${f(r(1.6, 3.2))}s">
          <circle cx="${f(bx)}" cy="${f(by + 7)}" r="13" fill="${c}" opacity=".22"/><circle cx="${f(bx)}" cy="${f(by + 7)}" r="5.2" fill="${c}"/></g>`;
      }
    }
    // ein paar Kugeln
    for (let b = 0; b < (i ? 2 : 0); b++) {
      const bx = cx + r(-w * 0.55, w * 0.55), by = r(yt + (yb - yt) * 0.55, yb - 18);
      const col = rnd() < 0.5 ? '#b8323b' : '#d9a441';
      baubles += `<line x1="${f(bx)}" y1="${f(by - 16)}" x2="${f(bx)}" y2="${f(by - 9)}" stroke="#d8c08a" stroke-width="1.5"/>
        <circle cx="${f(bx)}" cy="${f(by)}" r="10" fill="${col}"/><circle cx="${f(bx - 3.5)}" cy="${f(by - 3.5)}" r="2.6" fill="#fff" opacity=".55"/>`;
    }
  }

  // Stern
  const starPts = Array.from({ length: 10 }, (_, k) => {
    const a = (-90 + k * 36) * (Math.PI / 180);
    const rad = k % 2 ? 13 : 31;
    return `${f(cx + rad * Math.cos(a))},${f(top - 14 + rad * Math.sin(a))}`;
  }).join(' ');

  // Geschenke
  const gift = (x, y, w, h, body, ribbon) => `
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${body}"/>
    <rect x="${x + w / 2 - 5}" y="${y}" width="10" height="${h}" fill="${ribbon}"/>
    <rect x="${x}" y="${y + h * 0.32}" width="${w}" height="8" fill="${ribbon}"/>
    <path d="M${x + w / 2} ${y} q-18 -20 -22 -6 q-2 9 22 6 q18 -20 22 -6 q2 9 -22 6" fill="none" stroke="${ribbon}" stroke-width="4" stroke-linecap="round"/>`;

  return `
    <svg class="xmas-scene" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
      <defs>
        <linearGradient id="xSky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#0a1a2e"/><stop offset=".6" stop-color="#16304d"/><stop offset="1" stop-color="#25496b"/>
        </linearGradient>
        <radialGradient id="xStarHalo"><stop offset="0" stop-color="#ffe7a3" stop-opacity=".45"/><stop offset=".45" stop-color="#ffe7a3" stop-opacity=".12"/><stop offset="1" stop-color="#ffe7a3" stop-opacity="0"/></radialGradient>
        <radialGradient id="xMoonHalo"><stop offset="0" stop-color="#fff6dc" stop-opacity=".22"/><stop offset="1" stop-color="#fff6dc" stop-opacity="0"/></radialGradient>
        <filter id="xGrain"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .05 0"/></filter>
      </defs>
      <rect width="1600" height="900" fill="url(#xSky)"/>
      ${stars}
      <circle cx="285" cy="118" r="120" fill="url(#xMoonHalo)"/>
      <path d="M310 72 a50 50 0 1 0 22 86 a42 42 0 1 1 -22 -86z" fill="#f6ecd2"/>
      <path d="M0 700 C 220 640 420 690 640 664 S 1060 610 1280 640 S 1520 630 1600 620 L1600 900 L0 900 Z" fill="#9fb6c9"/>
      ${farPines}
      <path d="M0 770 C 260 724 520 780 760 752 S 1180 716 1420 738 S 1560 744 1600 736 L1600 900 L0 900 Z" fill="#cfdde8"/>
      ${midPines}
      <path d="M0 818 C 300 780 560 806 820 800 S 1300 776 1600 800 L1600 900 L0 900 Z" fill="#eef4f8"/>
      <ellipse cx="${cx}" cy="${baseY + 46}" rx="250" ry="20" fill="#dfe8ef"/>
      <rect x="${cx - 20}" y="${baseY - 40}" width="40" height="84" rx="4" fill="#5b3a26"/>
      <g class="tree">${tree}${snowCaps}${baubles}${lights}</g>
      <circle class="star-halo" cx="${cx}" cy="${top - 14}" r="70" fill="url(#xStarHalo)"/>
      <polygon class="xmas-star" points="${starPts}" fill="#f4c34f" stroke="#d99b2b" stroke-width="2" stroke-linejoin="round"/>
      ${gift(cx - 196, baseY + 10, 70, 52, '#b8323b', '#f1e3c2')}
      ${gift(cx + 118, baseY + 18, 58, 44, '#2c5d8f', '#f4c34f')}
      ${gift(cx + 186, baseY + 34, 40, 30, '#d9a441', '#b8323b')}
      <rect width="1600" height="900" filter="url(#xGrain)" opacity=".6"/>
    </svg>`;
}

function renderChristmas() {
  return `
    <div class="slide slide-xmas">
      ${christmasScene()}
      <canvas class="xmas-snow" id="xmasSnow" aria-hidden="true"></canvas>
      <div class="xmas-card">
        <img class="xmas-logo" src="assets/tcd-logo.jpg" alt="Logo Tauchclub Delphin e.V. Karlsruhe">
        <p class="xmas-kicker">Der TCD wünscht allen</p>
        <h1 class="xmas-title">Frohe Weihnachten</h1>
        <svg class="xmas-flourish" viewBox="0 0 320 40" aria-hidden="true">
          <path pathLength="1" d="M6 24 C 60 6, 110 36, 160 20 S 250 4, 290 22 c 10 5 18 2 22 -6"/>
        </svg>
      </div>
    </div>`;
}

/** Schnee: weiche Flocken in drei Tiefen, die leicht im Wind treiben. */
function startSnow() {
  stopSnow();
  const canvas = $('#xmasSnow');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  let W = 0, H = 0;
  const resize = () => {
    W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  const layers = [
    { count: 90, r: [0.7, 1.4], speed: [12, 22], alpha: 0.45 },
    { count: 60, r: [1.5, 2.4], speed: [24, 40], alpha: 0.7 },
    { count: 26, r: [2.6, 3.8], speed: [44, 66], alpha: 0.9 },
  ];
  const rand = (a, b) => a + Math.random() * (b - a);
  const flakes = layers.flatMap((L) => Array.from({ length: L.count }, () => ({
    x: Math.random(), y: Math.random(), r: rand(...L.r), v: rand(...L.speed), a: L.alpha * rand(0.7, 1),
    phase: Math.random() * Math.PI * 2, sway: rand(8, 26),
  })));
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let last = performance.now(), t = 0;
  const frame = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now; t += dt;
    if (canvas.clientWidth !== W || canvas.clientHeight !== H) resize();
    ctx.clearRect(0, 0, W, H);
    const wind = Math.sin(t * 0.15) * 10;
    for (const fl of flakes) {
      if (!reduced) {
        fl.y += (fl.v * dt) / H;
        fl.x += (wind * dt * (fl.r / 2)) / W;
        if (fl.y > 1.02) { fl.y = -0.02; fl.x = Math.random(); }
        if (fl.x > 1.02) fl.x = -0.02; else if (fl.x < -0.02) fl.x = 1.02;
      }
      const x = fl.x * W + Math.sin(t * 0.8 + fl.phase) * fl.sway;
      ctx.globalAlpha = fl.a;
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(x, fl.y * H, fl.r, 0, Math.PI * 2);
      ctx.fill();
    }
    if (!reduced) p.snow = requestAnimationFrame(frame);
  };
  p.snow = requestAnimationFrame(frame);
}

function stopSnow() {
  cancelAnimationFrame(p.snow);
  p.snow = null;
}

/* ---------- Abschluss-Collage ----------
   Alle Bilder fliegen nacheinander herein und landen schräg übereinander. Danach beginnt die
   nächste Runde mit neuer, zufälliger Reihenfolge und neuen Plätzen – endlos. Die untersten
   (längst verdeckten) Bilder werden dabei leise entfernt, damit es flüssig bleibt. */

function startCollage() {
  stopCollage();
  const box = $('#collage');
  const list = activeCategories(p.config).flatMap((c) => p.photos[c.key]);
  if (!box || !list.length) return;
  const n = list.length;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const stepMs = Math.max(400, Math.min(900, 20000 / n));
  const keep = n + 12; // so viele Bilder bleiben gleichzeitig liegen
  const state = { queue: [], z: 0 };
  p.collage = state;

  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const shuffle = (arr) => arr.map((v) => [Math.random(), v]).sort((x, y) => x[0] - y[0]).map(([, v]) => v);

  // Größe und Raster: zusammen bedecken die Bilder etwa die doppelte Bildschirmfläche
  const W = box.clientWidth || window.innerWidth;
  const H = box.clientHeight || window.innerHeight;
  const w = Math.min(0.36, Math.max(0.12, Math.sqrt((2 * W * H * 1.5) / n) / W)); // Anteil der Breite
  const h = (w * W) / 1.5 / H; // Anteil der Höhe
  const cols = Math.max(1, Math.round(Math.sqrt((n * h) / w)));
  const rows = Math.max(1, Math.ceil(n / cols));

  // Eine Runde: jedes Bild genau einmal, an einem eigenen Rasterplatz mit Zufallsversatz
  const refill = () => {
    const cells = shuffle(Array.from({ length: cols * rows }, (_, i) => i));
    state.queue = shuffle(list).map((ph, i) => ({ ph, cell: cells[i] }));
  };

  const addTile = ({ ph, cell }, animate) => {
    const cx = clamp(((cell % cols) + 0.5 + rand(-0.45, 0.45)) / cols, w / 2 - 0.04, 1 - w / 2 + 0.04);
    const cy = clamp((Math.floor(cell / cols) + 0.5 + rand(-0.45, 0.45)) / rows, h / 2 - 0.05, 1 - h / 2 + 0.05);
    const rot = rand(-22, 22);
    const angle = rand(0, Math.PI * 2); // Richtung, aus der das Bild hereinfliegt
    const tile = document.createElement('div');
    tile.className = 'collage-tile' + (animate ? '' : ' still');
    tile.style.cssText = [
      `left:${(cx * 100).toFixed(2)}%`, `top:${(cy * 100).toFixed(2)}%`, `width:${(w * 100).toFixed(2)}%`,
      `--r:${rot.toFixed(1)}deg`, `--r0:${(rot + rand(-200, 200)).toFixed(1)}deg`,
      `--fx:${Math.round(Math.cos(angle) * W * 1.1)}px`, `--fy:${Math.round(Math.sin(angle) * H * 1.1)}px`,
      `z-index:${++state.z}`,
    ].join(';');
    tile.innerHTML = `<img src="${ph.thumb}" alt="${esc(ph.label)}">`;
    box.appendChild(tile);

    // Unterste Bilder ausblenden und entfernen
    const tiles = box.querySelectorAll('.collage-tile:not(.leaving)');
    for (let i = 0; i < tiles.length - keep; i++) {
      tiles[i].classList.add('leaving');
      setTimeout(() => tiles[i].remove(), 1200);
    }
  };

  if (reduced) { // ohne Bewegung: einfach alle Bilder einmal hinlegen
    refill();
    state.queue.forEach((item) => addTile(item, false));
    return;
  }

  const next = () => {
    if (!state.queue.length) refill();
    addTile(state.queue.shift(), true);
    state.timer = setTimeout(next, stepMs);
  };
  state.timer = setTimeout(next, 500);
}

/** Raster so anlegen, dass alle Bilder (3:2) die Fläche möglichst groß ausfüllen. */
function layoutGrid() {
  const grid = $('#gridWall');
  if (!grid) return;
  const box = grid.parentElement;
  const W = box.clientWidth;
  const H = box.clientHeight;
  const n = grid.children.length;
  if (!n || !W || !H) return;
  const gap = Math.max(4, Math.round(Math.min(W, H) * 0.012));
  let best = { w: 0, cols: 1 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const w = Math.min((W - (cols - 1) * gap) / cols, ((H - (rows - 1) * gap) / rows) * 1.5);
    if (w > best.w) best = { w, cols };
  }
  grid.style.setProperty('--cols', best.cols);
  grid.style.setProperty('--tile-w', `${Math.floor(best.w)}px`);
  grid.style.setProperty('--tile-h', `${Math.floor(best.w / 1.5)}px`);
  grid.style.setProperty('--gap', `${gap}px`);
}
window.addEventListener('resize', layoutGrid);

function stopCollage() {
  clearTimeout(p.collage?.timer);
  p.collage = null;
}

function stopSlideshow() {
  clearTimeout(p.show.timer);
  p.show.timer = null;
}

async function nextShowPhoto() {
  const list = slideshowList();
  const show = $('#show');
  if (!show || p.step !== 0) return;
  if (!list.length) {
    $('#showCaption').innerHTML = '';
    show.innerHTML = '<p class="show-empty">Noch keine Bilder hochgeladen.</p>';
    p.show.timer = setTimeout(nextShowPhoto, 3000);
    return;
  }
  p.show.index = (p.show.index + 1) % list.length;
  const photo = list[p.show.index];
  const src = await getFullImage(photo);
  try {
    const pre = new Image();
    pre.src = src;
    await pre.decode();
  } catch { /* trotzdem zeigen */ }
  if (!$('#show') || p.step !== 0) return;

  const layer = document.createElement('div');
  layer.className = 'show-layer';
  layer.innerHTML = `<img class="show-bg" src="${src}" alt=""><img class="show-img" src="${src}" alt="${esc(photo.label)}">`;
  show.append(layer);
  requestAnimationFrame(() => layer.classList.add('in'));
  [...show.children].slice(0, -1).forEach((old) => setTimeout(() => old.remove(), 1500));

  const cat = CATEGORIES.find((c) => c.key === photo.category);
  $('#showCaption').innerHTML = `
    <span class="cap-cat">${cat.icon} ${esc(cat.label)}</span>
    <span class="cap-num">Bild ${photo.number}</span>
    ${photo.title?.trim() ? `<span class="cap-title">${esc(photo.title)}</span>` : ''}`;

  // nächstes Bild schon vorladen
  const upcoming = list[(p.show.index + 1) % list.length];
  if (upcoming) getFullImage(upcoming);

  p.show.timer = setTimeout(nextShowPhoto, SLIDE_SECONDS * 1000);
}

/* ---------- Siegerehrung ---------- */

function photoFigure(photo, place, { big = false } = {}) {
  const author = p.authors[photo.id];
  return `
    <figure class="podium-photo ${big ? 'big' : ''} place-${place}">
      <div class="frame"><img src="${photo.thumb}" data-full="${photo.id}" alt="${esc(photo.label)}"></div>
      <figcaption>
        <span class="photo-title">${esc(photo.label)}</span>
        ${author ? `<span class="photo-author">${esc(author)}</span>` : ''}
        <span class="photo-votes">${stimmen(photo.votes)} · ${plural(photo.voters, 'Person', 'Personen')}</span>
      </figcaption>
    </figure>`;
}

function renderSlide(slide) {
  switch (slide.type) {
    case 'intro':
      return renderIntro();
    case 'category':
      return `
        <div class="slide slide-category">
          <div class="cat-icon">${slide.cat.icon}</div>
          <h1>${esc(slide.cat.label)}</h1>
          <p class="kicker">Die Gewinner</p>
        </div>`;
    case 'empty':
      return `<div class="slide slide-category"><h1>${esc(slide.cat.label)}</h1><p class="kicker">Noch keine Stimmen</p></div>`;
    case 'place': {
      const { place, photos } = slide.group;
      return `
        <div class="slide slide-place">
          <header class="place-head">
            <span class="medal">${MEDALS[place]}</span>
            <span><span class="place-label">${place}. Platz${photos.length > 1 ? ' (geteilt)' : ''}</span>
            <span class="place-cat">${slide.cat.icon} ${esc(slide.cat.label)}</span></span>
          </header>
          <div class="place-photos count-${photos.length}">
            ${photos.map((ph) => photoFigure(ph, place, { big: true })).join('')}
          </div>
        </div>`;
    }
    case 'summary':
      return `
        <div class="slide slide-summary">
          <h1>${slide.cat.icon} ${esc(slide.cat.label)}</h1>
          <div class="podium">
            ${[2, 1, 3].map((place) => {
              const g = slide.groups.find((x) => x.place === place);
              if (!g) return `<div class="podium-col place-${place} empty"><div class="step"><span class="step-medal">${MEDALS[place]}</span></div></div>`;
              return `
                <div class="podium-col place-${place}">
                  <div class="podium-figs">${g.photos.map((ph) => photoFigure(ph, place)).join('')}</div>
                  <div class="step"><span class="step-medal">${MEDALS[place]}</span></div>
                </div>`;
            }).join('')}
          </div>
        </div>`;
    case 'end':
      return `
        <div class="slide slide-end">
          <p class="kicker">Herzlichen Glückwunsch</p>
          <h1>Danke fürs Mitmachen!</h1>
          <div class="end-winners">
            ${activeCategories(p.config).map((c) => {
              const winners = (p.frozen?.[c.key] || []).filter((x) => x.place === 1 && x.votes > 0);
              return winners.map((w) => `
                <figure>
                  <div class="end-photo">
                    <img src="${w.thumb}" data-full="${w.id}" alt="${esc(w.label)}">
                    <span class="end-medal" aria-hidden="true">${MEDALS[1]}</span>
                  </div>
                  <figcaption>${c.icon} ${esc(c.label)}<br><strong>${esc(p.authors[w.id] || w.label)}</strong></figcaption>
                </figure>`).join('');
            }).join('')}
          </div>
        </div>`;
    case 'collage':
      return '<div class="slide slide-collage" id="collage"></div>';
    case 'xmas':
      return renderChristmas();
    case 'grid': {
      const list = activeCategories(p.config).flatMap((c) => p.photos[c.key]);
      // Reihenfolge des Erscheinens zufällig, Platz im Raster bleibt geordnet
      const appear = list.map((_, i) => i).sort(() => Math.random() - 0.5);
      const stepMs = Math.max(250, Math.min(900, 20000 / Math.max(1, list.length)));
      const delay = new Map(appear.map((idx, i) => [idx, 600 + i * stepMs]));
      return `
        <div class="slide slide-grid">
          <div class="grid-wall" id="gridWall">
            ${list.map((ph, i) => `
              <div class="grid-tile" style="animation-delay:${delay.get(i)}ms">
                <img src="${ph.thumb}" alt="${esc(ph.label)}">
              </div>`).join('')}
          </div>
        </div>`;
    }
    default:
      return '';
  }
}


function setupControls() {
  $('#presentNext').addEventListener('click', (e) => { e.stopPropagation(); go(1); });
  $('#presentPrev').addEventListener('click', (e) => { e.stopPropagation(); go(-1); });
  $('#presentFull').addEventListener('click', (e) => { e.stopPropagation(); toggleFullscreen(); });
  // Klick aufs Bild = weiter (nicht auf der Start-Folie, damit man nicht aus Versehen die Ergebnisse zeigt)
  $('#presentStage').addEventListener('click', (e) => {
    if (p.step === 0 || e.target.closest('button, a')) return;
    go(1);
  });
  document.addEventListener('keydown', (e) => {
    if (['ArrowRight', 'PageDown', ' ', 'Enter'].includes(e.key)) { e.preventDefault(); go(1); }
    if (['ArrowLeft', 'PageUp', 'Backspace'].includes(e.key)) { e.preventDefault(); go(-1); }
    if (e.key === 'f' || e.key === 'F') toggleFullscreen();
  });

  // Steuerknöpfe ausblenden, wenn die Maus ruht
  let idle;
  const wake = () => {
    document.body.classList.remove('idle');
    clearTimeout(idle);
    idle = setTimeout(() => document.body.classList.add('idle'), 2500);
  };
  document.addEventListener('mousemove', wake);
  wake();
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}
