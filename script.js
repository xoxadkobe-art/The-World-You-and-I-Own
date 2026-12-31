'use strict';
const $ = id => document.getElementById(id);
let db, pins = [], current = null, editing = null, photos = [];

/* ---------- Place types ---------- */
const TYPES = {
  food:   ['🍽️', 'Food places & cafes', '#ff9500'],
  shop:   ['🛍️', 'Grocery & shopping malls', '#af52de'],
  hotel:  ['🏨', 'Hotels & accommodations', '#007aff'],
  park:   ['🌳', 'Parks & recreation', '#34c759'],
  school: ['🎓', 'Universities & schools', '#ff3b30'],
  area:   ['🏙️', 'Cities, districts & areas', '#5ac8fa'],
  other:  ['📍', 'Other', '#8e8e93']
};
// Types for the imported pins, by ID, so pins already saved in a browser get them too
const PRESET = {"sheet-1-2":"park","sheet-1-3":"food","sheet-1-4":"hotel","sheet-1-5":"food","sheet-1-6":"shop","sheet-1-7":"food","sheet-1-8":"food","sheet-1-9":"food","sheet-1-10":"food","sheet-1-11":"food","sheet-1-12":"park","sheet-3-2":"hotel","sheet-3-3":"hotel","sheet-3-4":"shop","sheet-3-5":"shop","sheet-3-6":"food","sheet-3-7":"food","sheet-3-8":"food","sheet-3-9":"school","sheet-3-10":"school","sheet-3-11":"school","sheet-3-12":"shop","sheet-3-13":"food","sheet-3-14":"area","sheet-3-15":"shop","sheet-3-16":"food","sheet-3-17":"hotel","sheet-3-18":"hotel","sheet-3-19":"shop","sheet-3-20":"area","sheet-3-21":"area","sheet-3-22":"area","sheet-3-23":"food","sheet-3-24":"area","sheet-5-2":"shop","sheet-7-2":"food","sheet-7-3":"park"};
const typeOf = p => Object.hasOwn(TYPES, p.category) ? p.category : PRESET[p.id] || 'other';

/* ---------- IndexedDB ---------- */
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('my-travel-map', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('pins', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
// Run one transaction; resolves only after it has committed
function tx(mode, work) {
  return new Promise((res, rej) => {
    const t = db.transaction('pins', mode);
    const req = work(t.objectStore('pins'));
    t.oncomplete = () => res(req && req.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
}

/* ---------- Helpers ---------- */
function el(tag, props = {}, parent) {
  const e = Object.assign(document.createElement(tag), props);
  if (parent) parent.append(e);
  return e;
}
let toastTimer;
function toast(msg) {
  $('toast').textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').textContent = '', 3500);
}
const prettyDate = d => new Date(d + 'T00:00').toLocaleDateString(undefined, { dateStyle: 'long' });
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

/* ---------- Map and theme ---------- */
const map = L.map('map', { zoomControl: false, worldCopyJump: true }).setView([12.5, 122], 6);
L.control.zoom({ position: 'topright' }).addTo(map);
const markers = L.layerGroup().addTo(map);
// OpenStreetMap tiles need no API key; dark mode is done with a CSS filter
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
}).addTo(map);
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('theme', theme); } catch (e) {}
}
let saved;
try { saved = localStorage.getItem('theme'); } catch (e) {}
setTheme(saved || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
$('themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
map.on('click', e => { $('geoResults').replaceChildren(); openEditor(null, e.latlng.wrap()); });

/* ---------- Country, region and city ---------- */
const PLACE = ['country', 'region', 'city'];
const ALL = { country: 'All countries', region: 'All regions', city: 'All cities' };
// Each dropdown lists only what exists under the choices above it
function fillPlaces() {
  let pool = pins;
  PLACE.forEach(k => {
    const chosen = $(k).value;
    const values = [...new Set(pool.map(p => p[k]).filter(Boolean))].sort();
    $(k).replaceChildren(new Option(ALL[k], ''), ...values.map(v => new Option(v, v)));
    $(k).value = values.includes(chosen) ? chosen : '';
    if ($(k).value) pool = pool.filter(p => p[k] === $(k).value);
  });
}
const inPlace = p => PLACE.every(k => !$(k).value || p[k] === $(k).value);

// Look up missing locations from coordinates, one per second (Nominatim's limit), and save them
let locating = false;
async function locate() {
  if (locating || !db) return;
  locating = true;
  const tried = new Set();
  let next;
  while ((next = pins.find(p => !p.located && !tried.has(p.id) && PLACE.some(k => !p[k])))) {
    tried.add(next.id);
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=10&accept-language=en&lat=${next.lat}&lon=${next.lng}`);
      if (!r.ok) throw new Error(r.status);
      const a = (await r.json()).address || {};
      const now = pins.find(p => p.id === next.id);   // may have been edited or deleted meanwhile
      if (now) {
        const updated = { ...now, located: true,
          country: now.country || a.country || '',
          region: now.region || a.region || a.state || '',
          city: now.city || a.city || a.town || a.municipality || a.county || '' };
        await tx('readwrite', st => st.put(updated));
        pins = pins.map(p => p.id === updated.id ? updated : p);
        if (current && current.id === updated.id) current = updated;
        render();
      }
    } catch (e) { toast('Could not look up some locations. Reload to try again.'); break; }
    await new Promise(done => setTimeout(done, 1100));
  }
  locating = false;
  fetchOutlines();
}
// Choosing a place filters the list and zooms the map to what's left
PLACE.forEach(k => $(k).onchange = () => {
  render();
  const found = pins.filter(inPlace);
  if (found.length) map.fitBounds(found.map(p => [p.lat, p.lng]), { padding: [40, 40], maxZoom: 15 });
});

/* ---------- Timeline and markers ---------- */
const typeOptions = () => Object.entries(TYPES).map(([k, [icon, name]]) => new Option(`${icon} ${name}`, k));
$('type').append(...typeOptions());
$('fType').append(...typeOptions());
function render() {
  fillPlaces();
  drawOutlines();
  const years = [...new Set(pins.map(p => p.date.slice(0, 4)))].sort().reverse();
  const chosen = $('year').value;
  $('year').replaceChildren(new Option('All years', ''), ...years.map(y => new Option(y, y)));
  $('year').value = years.includes(chosen) ? chosen : '';
  const q = $('filter').value.toLowerCase(), y = $('year').value, dir = Number($('sort').value);
  const shown = pins
    .filter(p => inPlace(p) && (p.title + ' ' + p.note).toLowerCase().includes(q) && p.date.startsWith(y) && (!$('type').value || typeOf(p) === $('type').value))
    .sort((a, b) => dir * a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  $('list').replaceChildren();
  markers.clearLayers();
  if (!shown.length) el('li', { textContent: pins.length ? 'No places match.' : 'No places yet. Tap the map to add one.', className: 'muted' }, $('list'));
  // One section per type in the sidebar, each with its own icon on the map
  Object.entries(TYPES).forEach(([key, [icon, name, color]]) => {
    const group = shown.filter(p => typeOf(p) === key);
    if (!group.length) return;
    el('li', { textContent: `${icon} ${name} (${group.length})`, className: 'group' }, $('list'));
    group.forEach(p => {
      const btn = el('button', { textContent: p.title }, el('li', {}, $('list')));
      el('small', { textContent: prettyDate(p.date) }, btn);
      btn.onclick = () => {
        if (phone.matches) collapse(true);
        showCard(p);
        map.flyTo([p.lat, p.lng], Math.max(map.getZoom(), 16));
      };
      const pinIcon = L.divIcon({ className: 'marker', html: `<span style="background:${color}">${icon}</span>`, iconSize: [36, 36] });
      L.marker([p.lat, p.lng], { icon: pinIcon, title: p.title }).on('click', () => showCard(p)).addTo(markers);
    });
  });
}
$('filter').oninput = $('type').onchange = $('year').onchange = $('sort').onchange = render;
// Floating boxes: collapsible, and draggable by their header
const phone = matchMedia('(max-width:760px), (max-width:1000px) and (max-height:500px)');
const store = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {} };
const read = key => { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } };

function collapse(min, id = 'side') {
  const box = $(id), btn = box.querySelector('.head button');
  box.classList.toggle('min', min);
  btn.textContent = min ? '▼' : '✕';
  btn.setAttribute('aria-label', min ? 'Open' : 'Close');
}

let top_ = 500;
function draggable(box) {
  const head = box.querySelector('.head');
  let pos = read('pos-' + box.id), start = null, moved = false;
  // Keep the whole box on screen
  const place = (x, y) => {
    box.style.left = Math.max(0, Math.min(x, innerWidth - box.offsetWidth)) + 'px';
    box.style.top = Math.max(0, Math.min(y, innerHeight - box.offsetHeight)) + 'px';
    box.style.right = 'auto';
  };
  const fit = () => { if (box.offsetWidth) place(pos ? pos.x : box.offsetLeft, pos ? pos.y : box.offsetTop); };
  head.onpointerdown = e => {
    moved = false;
    box.style.zIndex = ++top_;
    if (e.target.closest('button')) return;
    start = { x: e.clientX, y: e.clientY, left: box.offsetLeft, top: box.offsetTop };
    head.setPointerCapture(e.pointerId);
  };
  head.onpointermove = e => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!moved && Math.hypot(dx, dy) < 6) return;
    moved = true;
    place(start.left + dx, start.top + dy);
  };
  head.onpointerup = head.onpointercancel = () => {
    if (start && moved) { pos = { x: box.offsetLeft, y: box.offsetTop }; store('pos-' + box.id, pos); }
    start = null;
  };
  // A tap (not a drag) on a collapsed header opens it
  head.addEventListener('click', e => {
    if (e.target.closest('button') || moved || !box.classList.contains('min')) return;
    collapse(false, box.id);
  });
  new ResizeObserver(fit).observe(box);
  addEventListener('resize', fit);
}
['side', 'card', 'wish'].forEach(id => draggable($(id)));

['side', 'wish'].forEach(id => $(id).querySelector('.head button').onclick = () => collapse(!$(id).classList.contains('min'), id));
document.querySelector('[data-close="card"]').onclick = () => $('card').hidden = true;
$('listBtn').onclick = () => {
  const open = $('side').classList.contains('min');
  if (open && phone.matches) $('card').hidden = true;
  collapse(!open);
};
function layout() { $('side').hidden = false; collapse(phone.matches); collapse(true, 'wish'); }

/* ---------- Wishlist ---------- */
let wishes = read('wishlist') || [];
const wishLayer = L.layerGroup().addTo(map);
const spotOf = name => Object.hasOwn(WISH_PLACES, name) ? WISH_PLACES[name] : null;
// Question-mark markers for wishlist places with a known location
function drawWishMarkers() {
  wishLayer.clearLayers();
  wishes.filter(spotOf).forEach(name => {
    const box = el('div');
    el('strong', { textContent: name }, box);
    el('p', { textContent: 'On your wishlist' }, box);
    el('button', { textContent: 'Pin as visited', onclick: () => { map.closePopup(); openEditor(null, L.latLng(spotOf(name)), name); } }, box);
    const icon = L.divIcon({ className: 'marker', html: '<span class="wish">❓</span>', iconSize: [36, 36] });
    L.marker(spotOf(name), { icon, title: name }).bindPopup(box).addTo(wishLayer);
  });
}
// Types you pick for places you add yourself
let ownTypes = read('wishTypes') || {};
const wishType = name => {
  const t = ownTypes[name] || (Object.hasOwn(WISH_TYPES, name) && WISH_TYPES[name]);
  return Object.hasOwn(TYPES, t) ? t : 'other';
};
function wishRow(name) {
  const li = el('li');
  // Tap the name to see it on the map (or search for it if it has no location)
  el('button', { textContent: name + (spotOf(name) ? '' : ' (no map pin)'), onclick: () => {
    collapse(true, 'wish');
    if (spotOf(name)) return map.flyTo(spotOf(name), 15);
    $('geo').value = name; $('geoForm').requestSubmit();
  } }, li);
  el('button', { textContent: '✕', ariaLabel: `Remove ${name}`, onclick: () => { wishes = wishes.filter(w => w !== name); drawWishes(); } }, li);
  return li;
}
function drawWishes() {
  store('wishlist', wishes);
  drawWishMarkers();
  $('wTitle').textContent = `⭐ Wishlist (${wishes.length})`;
  // One heading per type, names in alphabetical order underneath
  const rows = [];
  Object.entries(TYPES).forEach(([key, [icon, label]]) => {
    const group = wishes.filter(w => wishType(w) === key).sort((a, b) => a.localeCompare(b));
    if (group.length) rows.push(el('li', { textContent: `${icon} ${label} (${group.length})`, className: 'group' }), ...group.map(wishRow));
  });
  $('wList').replaceChildren(...rows);
}
function addWishes(names) {
  wishes = [...new Set(wishes.concat(names.filter(n => typeof n === 'string' && n.trim()).map(n => n.trim())))];
  drawWishes();
}
$('wType').append(...typeOptions());
$('wType').value = 'other';
$('wForm').onsubmit = e => {
  e.preventDefault();
  const name = $('wInput').value.trim();
  if (!name) return;
  ownTypes[name] = $('wType').value;
  store('wishTypes', ownTypes);
  addWishes([name]);
  $('wInput').value = '';
};
drawWishes();
// Add the directory once, so places you remove stay removed
if (!read('wishSeed')) { addWishes(Object.keys(WISH_PLACES)); store('wishSeed', true); }

/* ---------- Pin card and lightbox ---------- */
function showCard(p) {
  current = p;
  $('cTitle').textContent = p.title;
  $('cDate').textContent = `${TYPES[typeOf(p)][0]} ${TYPES[typeOf(p)][1]}, ${prettyDate(p.date)}`;
  $('cNote').textContent = p.note;
  $('gallery').replaceChildren(...p.photos.map((src, i) => el('img', { src, alt: `${p.title}, photo ${i + 1}`, tabIndex: 0, onclick: () => openLightbox(i), onkeydown: e => e.key === 'Enter' && openLightbox(i) })));
  $('gallery').scrollLeft = 0;
  $('card').hidden = false;
  $('card').style.zIndex = ++top_;   // bring to the front
}
$('editBtn').onclick = () => openEditor(current);
$('delBtn').onclick = async () => {
  if (!confirm(`Delete "${current.title}" and its photos?`)) return;
  try {
    await tx('readwrite', s => s.delete(current.id));
    pins = pins.filter(p => p.id !== current.id);
    $('card').hidden = true;
    render();
  } catch (e) { toast('Could not delete the pin.'); }
};
const slides = $('slides');
function openLightbox(i) {
  slides.replaceChildren(...current.photos.map(src => el('img', { src, alt: current.title })));
  $('lightbox').showModal();
  slides.scrollLeft = i * slides.clientWidth;
}
const step = n => slides.scrollBy({ left: n * slides.clientWidth, behavior: 'smooth' });
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('lbClose').onclick = () => $('lightbox').close();
$('lightbox').onkeydown = e => { if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1); };

/* ---------- Editor and photo compression ---------- */
let session = 0, busy = 0;   // session discards photos that finish after the form closes
function openEditor(pin, latlng, title = '') {
  session++; busy = 0; $('saveBtn').disabled = false;
  editing = pin || { id: Date.now().toString(36) + Math.random().toString(36).slice(2), lat: latlng.lat, lng: latlng.lng };
  photos = pin ? [...pin.photos] : [];
  $('pinForm').reset();
  $('formTitle').textContent = pin ? 'Edit pin' : 'Add pin';
  $('fTitle').value = pin ? pin.title : title;
  $('fDate').value = pin ? pin.date : today();
  $('fNote').value = pin ? pin.note : '';
  $('fType').value = pin ? typeOf(pin) : 'other';
  PLACE.forEach(k => $(k + 'Input').value = (pin && pin[k]) || '');
  drawThumbs();
  $('editor').showModal();
}
function drawThumbs() {
  $('thumbs').replaceChildren(...photos.map((src, i) => {
    const box = el('div');
    el('img', { src, alt: `Photo ${i + 1}` }, box);
    el('button', { type: 'button', textContent: '✕', ariaLabel: `Remove photo ${i + 1}`, onclick: () => { photos.splice(i, 1); drawThumbs(); } }, box);
    return box;
  }));
}
// Resize to at most 1600px and re-encode as JPEG
function compress(file) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = el('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      res(c.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('unreadable')); };
    img.src = url;
  });
}
async function addFiles(files) {
  const mine = session;
  busy++; $('saveBtn').disabled = true;
  for (const f of files) {
    try {
      const data = await compress(f);
      if (mine !== session) return;
      photos.push(data); drawThumbs();
    } catch (e) { toast(`Couldn't read ${f.name}. Try a JPG or PNG.`); }
  }
  if (mine === session && --busy === 0) $('saveBtn').disabled = false;
}
$('fPhotos').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
const drop = $('drop');
drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); addFiles([...e.dataTransfer.files]); };
$('cancelBtn').onclick = () => $('editor').close();
$('editor').onclose = () => session++;
$('pinForm').onsubmit = async e => {
  e.preventDefault();
  const title = $('fTitle').value.trim();
  if (!title) return toast('Add a title first.');
  const pin = { ...editing, title, date: $('fDate').value, category: $('fType').value,
    country: $('countryInput').value.trim(), region: $('regionInput').value.trim(), city: $('cityInput').value.trim(), located: false, note: $('fNote').value.trim(), photos: [...photos] };
  try {
    await tx('readwrite', s => s.put(pin));
  } catch (err) { return toast('Could not save. Your device storage may be full.'); }
  pins = pins.filter(p => p.id !== pin.id).concat(pin);
  $('editor').close();
  render(); showCard(pin);
  locate();
};

/* ---------- Location search (Nominatim: on Enter only, per its usage policy) ---------- */
let lastSearch = 0;
$('geoForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('geo').value.trim();
  if (!q || Date.now() - lastSearch < 1100) return;
  lastSearch = Date.now();
  try {
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=5&q=' + encodeURIComponent(q));
    if (!r.ok) throw new Error(r.status);
    const found = await r.json();
    if (!found.length) toast('No places found.');
    $('geoResults').replaceChildren(...found.map(f => {
      const li = el('li');
      el('button', { textContent: f.display_name, onclick: () => {
        const ll = { lat: Number(f.lat), lng: Number(f.lon) };
        $('geoResults').replaceChildren();
        map.flyTo(ll, 15);
        openEditor(null, ll, f.display_name.split(',')[0]);
      } }, li);
      return li;
    }));
  } catch (err) { toast('Search failed. Check your connection.'); }
};
$('geo').oninput = () => $('geoResults').replaceChildren();

/* ---------- Backup ---------- */
$('exportBtn').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, pins, wishlist: wishes })], { type: 'application/json' }));
  el('a', { href: url, download: `travel-map-${today()}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
$('importBtn').onclick = () => $('importFile').click();
const valid = p => p && typeof p.id === 'string' && typeof p.title === 'string' && /^\d{4}-\d\d-\d\d$/.test(p.date) &&
  Number.isFinite(p.lat) && Number.isFinite(p.lng) && typeof p.note === 'string' &&
  Array.isArray(p.photos) && p.photos.every(s => typeof s === 'string' && s.startsWith('data:image/'));
$('importFile').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text()), list = data.pins;
    if (!Array.isArray(list) || !list.every(valid)) throw new Error('bad file');
    await tx('readwrite', s => { list.forEach(p => s.put(p)); });
    pins = await tx('readonly', s => s.getAll());
    $('card').hidden = true;
    render();
    if (Array.isArray(data.wishlist)) addWishes(data.wishlist);
    toast(`Imported ${list.length} pins.`);
    locate();
  } catch (err) { toast('Import failed. Choose a backup made by this app.'); }
};

/* ---------- Visited city outlines ---------- */
const outlineLayer = L.layerGroup().addTo(map);
let shapes = {}, outlining = false;
try { shapes = JSON.parse(localStorage.getItem('outlines')) || {}; } catch (e) {}
const cityKey = p => p.city ? [p.city, p.region, p.country].filter(Boolean).join(', ') : '';
const visitedCities = () => [...new Set(pins.map(cityKey).filter(Boolean))].sort();

// Middle of the city's largest piece, so island cities don't get their name out at sea
function middleOf(shape) {
  const rings = shape.type === 'Polygon' ? [shape.coordinates[0]] : shape.coordinates.map(c => c[0]);
  const boxes = rings.map(r => L.latLngBounds(r.map(([lng, lat]) => [lat, lng])));
  const size = b => (b.getEast() - b.getWest()) * (b.getNorth() - b.getSouth());
  return boxes.sort((a, b) => size(b) - size(a))[0].getCenter();
}

// Draws each visited city's boundary with its name highlighted in the middle
function drawOutlines() {
  outlineLayer.clearLayers();
  const shown = new Set(pins.filter(inPlace).map(cityKey));
  visitedCities().forEach((key, i) => {
    if (!shown.has(key)) return;
    const color = `hsl(${Math.round(i * 137.5) % 360}, 75%, 40%)`;   // well-spread hues
    const shape = shapes[key];
    // Not interactive, so tapping inside a city still adds a pin
    if (shape) L.geoJSON(shape, { interactive: false, style: { color, weight: 3, fillOpacity: 0.22 } }).addTo(outlineLayer);
    const label = el('span', { textContent: key.split(',')[0] });
    label.style.background = color;
    const at = shape ? middleOf(shape) : L.latLngBounds(pins.filter(p => cityKey(p) === key).map(p => [p.lat, p.lng])).getCenter();
    L.marker(at, { interactive: false, keyboard: false, zIndexOffset: -1000,
      icon: L.divIcon({ className: 'city-name', html: label, iconSize: [0, 0] }) }).addTo(outlineLayer);
  });
}

// Download any boundary not saved yet, one per second (Nominatim's limit)
async function fetchOutlines() {
  if (outlining) return;
  outlining = true;
  const tried = new Set();
  let key;
  while ((key = visitedCities().find(k => !(k in shapes) && !tried.has(k)))) {
    tried.add(key);
    await new Promise(done => setTimeout(done, 1100));
    try {
      const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=5&polygon_geojson=1&polygon_threshold=0.001&accept-language=en&q=' + encodeURIComponent(key));
      if (!r.ok) throw new Error(r.status);
      const hit = (await r.json()).find(f => f.geojson && f.geojson.type.endsWith('Polygon'));
      shapes[key] = hit ? hit.geojson : null;
      try { localStorage.setItem('outlines', JSON.stringify(shapes)); } catch (e) {}
      drawOutlines();
    } catch (e) { toast('Could not load some city outlines. Reload to try again.'); break; }
  }
  outlining = false;
}

/* ---------- Highlights on/off (remembered) ---------- */
function setHighlights(on) {
  if (on) outlineLayer.addTo(map); else outlineLayer.remove();
  $('hlBtn').setAttribute('aria-pressed', on);
  try { localStorage.setItem('highlights', on ? 'on' : 'off'); } catch (e) {}
}
let highlightsSaved;
try { highlightsSaved = localStorage.getItem('highlights'); } catch (e) {}
setHighlights(highlightsSaved !== 'off');
$('hlBtn').onclick = () => setHighlights(!map.hasLayer(outlineLayer));

/* ---------- Question marks on/off (remembered) ---------- */
function setWishMarks(on) {
  if (on) wishLayer.addTo(map); else wishLayer.remove();
  $('qBtn').setAttribute('aria-pressed', on);
  store('wishMarks', on);
}
setWishMarks(read('wishMarks') !== false);
$('qBtn').onclick = () => setWishMarks(!map.hasLayer(wishLayer));

/* ---------- Start ---------- */
layout();

(async () => {
  try {
    db = await openDB();
    pins = await tx('readonly', s => s.getAll());
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  } catch (e) { toast('Storage is unavailable. Pins cannot be saved in this browser mode.'); }
  render();
  await loadSharedPlaces();
  locate();
})();

// Add places from the repository file once each, so edited or deleted pins stay that way
async function loadSharedPlaces() {
  if (!db) return;
  try {
    const r = await fetch('my-places-import.json', { cache: 'no-cache' });
    if (!r.ok) return;
    const done = JSON.parse(localStorage.getItem('seeded') || '[]');
    const fresh = (await r.json()).pins.filter(p => valid(p) && !done.includes(p.id));
    if (!fresh.length) return;
    const add = fresh.filter(p => !pins.some(x => x.id === p.id));
    await tx('readwrite', s => { add.forEach(p => s.put(p)); });
    pins = pins.concat(add);
    localStorage.setItem('seeded', JSON.stringify(done.concat(fresh.map(p => p.id))));
    render();
  } catch (e) { toast('Could not load the shared places.'); }
}
