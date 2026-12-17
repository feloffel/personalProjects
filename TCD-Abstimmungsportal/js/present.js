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
  if (p.config.christmas) list.push({ type: 'xmas' });
  if (p.config.finale === 'collage') list.push({ type: 'collage' });
  if (p.config.finale === 'grid') list.push({ type: 'grid' });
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

/* ---------- Weihnachtsfolie ---------- */

function renderChristmas() {
  const rand = (a, b) => a + Math.random() * (b - a);

  // Schneeflocken: fallen endlos, jede mit eigener Größe, Geschwindigkeit und Schaukeln
  const flakes = Array.from({ length: 70 }, () => {
    const size = rand(0.5, 1.6);
    const fall = rand(9, 20);
    return `<span class="flake" style="left:${rand(0, 100).toFixed(1)}%;font-size:${size.toFixed(2)}em;opacity:${rand(0.35, 0.95).toFixed(2)};
      animation-duration:${fall.toFixed(1)}s;animation-delay:-${rand(0, fall).toFixed(1)}s"><span style="animation-duration:${rand(2.5, 5).toFixed(1)}s">❄</span></span>`;
  }).join('');

  // Stern: 5 Zacken
  const star = Array.from({ length: 10 }, (_, k) => {
    const a = (-90 + k * 36) * (Math.PI / 180);
    const r = k % 2 ? 7.5 : 17;
    return `${(120 + r * Math.cos(a)).toFixed(1)},${(22 + r * Math.sin(a)).toFixed(1)}`;
  }).join(' ');

  // Lichter: [x, y, Farbe]
  const lights = [
    [96, 84, '#ff5a5a'], [140, 76, '#ffd166'], [118, 100, '#7fe3f4'],
    [82, 132, '#ffd166'], [150, 126, '#ff5a5a'], [112, 142, '#ffffff'], [168, 146, '#7fe3f4'], [70, 148, '#7fe3f4'],
    [60, 196, '#ff5a5a'], [100, 186, '#7fe3f4'], [140, 192, '#ffd166'], [182, 196, '#ffffff'], [122, 172, '#ff5a5a'],
    [44, 244, '#ffd166'], [84, 236, '#ffffff'], [126, 246, '#7fe3f4'], [166, 236, '#ff5a5a'], [200, 244, '#ffd166'], [148, 214, '#ffffff'],
  ].map(([x, y, c], i) => `<circle class="light" cx="${x}" cy="${y}" r="5.2" fill="${c}"
      style="--c:${c};animation-delay:${(2.2 + i * 0.09).toFixed(2)}s, ${(3 + rand(0, 2)).toFixed(2)}s;animation-duration:.5s, ${rand(1.2, 2.4).toFixed(2)}s"/>`).join('');

  return `
    <div class="slide slide-xmas">
      <div class="snow" aria-hidden="true">${flakes}</div>
      <svg class="xmas-tree" viewBox="0 0 240 300" role="img" aria-label="Geschmückter Weihnachtsbaum">
        <defs>
          <linearGradient id="treeGreen" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#3fbf73"/><stop offset="1" stop-color="#17663c"/>
          </linearGradient>
          <radialGradient id="starGlow"><stop offset="0" stop-color="#fff6c2" stop-opacity=".9"/><stop offset="1" stop-color="#ffd166" stop-opacity="0"/></radialGradient>
        </defs>
        <ellipse class="ground" cx="120" cy="286" rx="108" ry="12"/>
        <rect class="trunk" x="108" y="250" width="24" height="36" rx="3"/>
        <path class="tier" style="animation-delay:.2s" d="M120 140 L222 252 Q171 268 120 257 Q69 268 18 252 Z"/>
        <path class="tier" style="animation-delay:.55s" d="M120 96 L202 202 Q161 216 120 206 Q79 216 38 202 Z"/>
        <path class="tier" style="animation-delay:.9s" d="M120 56 L182 152 Q151 164 120 156 Q89 164 58 152 Z"/>
        <path class="tier" style="animation-delay:1.25s" d="M120 26 L162 104 Q141 114 120 108 Q99 114 78 104 Z"/>
        <path class="garland" style="animation-delay:1.7s" pathLength="1" d="M40 232 Q120 262 206 222"/>
        <path class="garland" style="animation-delay:1.95s" pathLength="1" d="M58 182 Q120 206 184 174"/>
        <path class="garland" style="animation-delay:2.2s" pathLength="1" d="M78 134 Q120 152 164 128"/>
        ${lights}
        <circle class="star-glow" cx="120" cy="22" r="34" fill="url(#starGlow)"/>
        <polygon class="star" points="${star}"/>
      </svg>
      <div class="xmas-text">
        <img class="xmas-logo" src="assets/tcd-logo.jpg" alt="Logo Tauchclub Delphin e.V. Karlsruhe">
        <p class="xmas-kicker">TCD wünscht allen</p>
        <h1 class="xmas-title">Frohe Weihnachten!</h1>
      </div>
    </div>`;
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
