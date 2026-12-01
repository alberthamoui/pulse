// The page around the device: draws the OLED, turns clicks, taps and keys into button
// presses, and runs the panel that controls the simulated Spotify.
(function () {
  'use strict';

  const L = window.LIBRARY;
  const cfg = window.cfg;
  const $ =(sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const prefs = {
    get(key, fallback) {
      try { return localStorage.getItem(`pulse-sim/${key}`) || fallback; } catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(`pulse-sim/${key}`, value); } catch (e) { /* not remembered */ }
    },
  };

  const cloud = new window.Cloud();
  const stage = $('#stage');

  // ---- OLED ------------------------------------------------------------------

  const SCALE = 4; // canvas pixels per OLED pixel
  const DOT = 3.4; // lit area of each pixel, the rest is the gap between pixels
  const frame = new Uint8Array(window.OLED_WIDTH * window.OLED_HEIGHT);
  const screens = $$('canvas.oled').map((c) => c.getContext('2d'));
  let framePending = false;

  function drawFrame() {
    framePending = false;
    for (const ctx of screens) {
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.fillStyle = '#5ee8ff';
      for (let y = 0; y < window.OLED_HEIGHT; y++) {
        for (let x = 0; x < window.OLED_WIDTH; x++) {
          if (frame[y * window.OLED_WIDTH + x]) ctx.fillRect(x * SCALE + 0.3, y * SCALE + 0.3, DOT, DOT);
        }
      }
    }
  }

  // ---- Serial monitor -----------------------------------------------------------

  const serial = $('#serial');
  const MAX_LINES = 600;

  function serialLine(line, ms) {
    const row = document.createElement('div');
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = `${(ms / 1000).toFixed(3).padStart(8)}  `;
    const text = document.createElement('span');
    text.textContent = line;
    if (line.startsWith('[sm]')) text.className = 'sm';
    if (/failed|error|refused|lost|giving up|interrupted|401|429/.test(line)) text.className = 'err';
    row.append(t, text);

    const atBottom = serial.scrollHeight - serial.scrollTop - serial.clientHeight < 24;
    serial.append(row);
    while (serial.childElementCount > MAX_LINES) serial.firstElementChild.remove();
    if (atBottom) serial.scrollTop = serial.scrollHeight;
  }

  $('#serial-clear').addEventListener('click', () => { serial.textContent = ''; });

  // ---- Device ------------------------------------------------------------------

  const device = new window.PulseDevice(cloud, {
    onFrame(buffer) {
      frame.set(buffer);
      if (!framePending) {
        framePending = true;
        requestAnimationFrame(drawFrame);
      }
    },
    onSerial(line, ms) {
      serialLine(line, ms);
      if (line.startsWith('[profiles]')) schedulePlaylists();
      guideSerial(line);
    },
    onState(state) {
      for (const li of $$('.states li')) li.classList.toggle('on', li.dataset.state === state);
      guideState(state);
    },
    onPower(on) {
      stage.classList.toggle('off', !on);
      if (!on) for (const li of $$('.states li')) li.classList.remove('on');
      guidePower(on);
    },
  });

  // ---- Guide: the steps, what's happening and what the screen shows --------------------

  // Plain-language help for each error the screen can show (backend.cpp errorMessage)
  const ERROR_HELP = {
    'No Wi-Fi': 'Wi-Fi is off. Turn it back on in Scenarios.',
    'Nothing playing': 'Spotify isn’t playing a song (a podcast doesn’t count). Pick one in the Song tab.',
    'Local file': 'Local files aren’t in Spotify’s catalog, so they can’t go in a playlist.',
    'No playlists': 'There’s no playlist to add it to.',
    'API busy': 'Spotify is rate limiting the device. Set the API back to OK in Scenarios.',
    'Reauthorize': 'The Spotify token was revoked. Set the API back to OK in Scenarios. On the real device you’d run get_refresh_token.py.',
    'API error': 'Spotify answered with an error.',
  };

  const statusLine = $('#status-line');
  const legend = $('#legend');
  const steps = $$('#steps li');
  const guide = {
    booting: true,
    state: null,
    prev: null,
    loadingFrom: null, // the state that started the current Loading
    resync: false,
    bootIssue: '', // error message seen while booting
    last: null, // what happened last time, kept on PULSE until the next press
    lastFailed: false,
  };

  const em = (text) => ({ em: text });

  function say(parts) {
    statusLine.textContent = '';
    for (const part of [].concat(parts)) {
      if (typeof part === 'string') {
        statusLine.append(part);
      } else {
        const b = document.createElement('b');
        b.textContent = part.em;
        statusLine.append(b);
      }
    }
  }

  function errorParts(message) {
    return [`The device shows “${message}”. `, ERROR_HELP[message] || ''];
  }

  function guideSerial(line) {
    if (line.startsWith('[sm] resyncing')) guide.resync = true;
    if (line.startsWith('[sm] cancelled')) guide.last = ['Cancelled: nothing added.'];
    if (line.startsWith('[sm] timeout')) {
      guide.last = [`Nothing pressed for ${cfg.SELECT_TIMEOUT_MS / 1000} s, so the device went back: nothing added.`];
    }
    if (guide.booting) {
      if (line.startsWith('[wifi] failed')) guide.bootIssue = 'No Wi-Fi';
      else if (line.startsWith('[auth] failed')) guide.bootIssue = 'Reauthorize';
      else if (line.includes('429')) guide.bootIssue = 'API busy';
    }
  }

  function guideState(state) {
    guide.prev = guide.state;
    guide.state = state;
    const m = device.machine;
    if (guide.booting) {
      // machine.begin() enters IDLE once setup() is over
      guide.booting = false;
      if (guide.bootIssue) {
        guide.last = ['Started without syncing. ', ...errorParts(guide.bootIssue).slice(1)];
        guide.lastFailed = true;
      }
    }
    if (state === 'Loading') {
      guide.loadingFrom = guide.prev;
      guide.last = null;
    } else {
      guide.resync = false;
    }
    if (state === 'Done') {
      if (m.line1 === 'Added to') guide.last = ['Added ', em(m.track.name), ' to ', em(m.line2), '.'];
      else if (m.line1 === 'Already in') guide.last = [em(m.track.name), ' was already in ', em(m.line2), ', so nothing changed.'];
      else guide.last = ['Every playlist re-synced.'];
    }
    if (state === 'Error') guide.last = errorParts(m.line1);
    if (state === 'Loading' || state === 'Done') guide.lastFailed = false;
    if (state === 'Error') guide.lastFailed = true;
    renderGuide();
  }

  function guidePower(on) {
    if (on) {
      Object.assign(guide, { booting: true, state: null, prev: null, resync: false, bootIssue: '', last: null, lastFailed: false });
    }
    renderGuide();
  }

  function selectParts(m) {
    const artist = em(m.track.artistName);
    const how = ' Navigate moves down the list, Confirm adds the song to the highlighted one.';
    if (m.manual) {
      const why = cloud.state.lastfm ? 'and Last.fm found nothing close' : 'and the Last.fm key is off';
      return [artist, ` isn’t in any of your playlists ${why}, so here they all are, A to Z.`, how];
    }
    if (m.candidates.some((c) => c.similar)) {
      return [artist, ' isn’t in any of your playlists yet, so these come from similar artists on Last.fm.', how];
    }
    return ['Playlists that already have ', artist, ', best match first.', how];
  }

  function pct(weight) {
    const p = Math.round(weight * 100);
    return p < 1 ? '<1%' : `${p}%`;
  }

  // Explains only the marks that are on the screen right now
  function renderLegend(m) {
    const items = [];
    const playlists = m.candidates.filter((c) => c.kind === 'Playlist');
    const direct = !m.manual && playlists.find((c) => !c.hasTrack && !c.similar);
    const similar = !m.manual && playlists.find((c) => !c.hasTrack && c.similar);
    if (direct) items.push([pct(direct.weight), `how much of that playlist is ${m.track.artistName}`]);
    if (similar) items.push([`~${pct(similar.weight)}`, 'this playlist’s share of the score from similar artists you already have']);
    if (m.candidates.some((c) => c.hasTrack)) items.push(['in', 'the song is already in that playlist']);
    if (m.candidates.some((c) => c.kind === 'Fallback')) items.push(['Fallback', 'your catch-all playlist, for when nothing fits']);
    items.push(['Cancel', 'back to PULSE without adding']);

    legend.textContent = '';
    for (const [mark, meaning] of items) {
      const dt = document.createElement('dt');
      dt.textContent = mark;
      const dd = document.createElement('dd');
      dd.textContent = meaning;
      legend.append(dt, dd);
    }
    legend.hidden = false;
  }

  function renderGuide() {
    const m = device.machine;
    let active = 0; // the step the user is on; 4 = all done
    let failed = false;
    legend.hidden = true;

    if (!device.on) {
      say('Restarting…');
    } else if (guide.booting) {
      say('Starting up: connecting to Wi-Fi, signing in to Spotify and syncing your playlists. The first boot reads every playlist, so it takes a few seconds.');
    } else {
      switch (guide.state) {
        case 'Idle':
          active = 2;
          if (guide.last && guide.lastFailed) say(guide.last);
          else if (guide.last) say([...guide.last, ' Pick another song or press a button again.']);
          else say(['Ready. Press ', em('Navigate'), ' or ', em('Confirm'), ' and the device looks up the song playing on Spotify.']);
          break;
        case 'Loading':
          active = guide.loadingFrom === 'Select' ? 3 : 2;
          if (guide.resync) say('Re-reading every playlist from Spotify…');
          else if (guide.loadingFrom === 'Select') say(['Adding ', em(m.track.name), ' on Spotify…']);
          else say('Asking Spotify what’s playing and ranking your playlists…');
          break;
        case 'Select':
          active = 3;
          say(selectParts(m));
          renderLegend(m);
          break;
        case 'Done':
          active = 4;
          say(guide.last);
          break;
        case 'Error':
          active = guide.loadingFrom === 'Select' ? 3 : 2;
          failed = true;
          say(guide.last);
          break;
        default:
          break;
      }
    }

    steps.forEach((li, i) => {
      const n = i + 1;
      li.classList.toggle('done', n < active);
      li.classList.toggle('on', n === active && !failed);
      li.classList.toggle('error', n === active && failed);
    });
  }

  // ---- Buttons ------------------------------------------------------------------

  // A click or tap can be shorter than the firmware's 30 ms debounce, which a real
  // button never is. Each pin replays the presses in order, down for at least
  // MIN_PRESS_MS and up for at least MIN_GAP_MS, so quick clicks all count.
  const MIN_PRESS_MS = 80;
  const MIN_GAP_MS = 50;
  const held = { nav: false, ok: false }; // what the user is doing right now
  const nextAt = {};
  const timers = new Set();

  function setPin(pin, pressed) {
    if (held[pin] === pressed) return;
    held[pin] = pressed;
    const now = performance.now();
    const at = Math.max(now, nextAt[pin] || 0);
    nextAt[pin] = at + (pressed ? MIN_PRESS_MS : MIN_GAP_MS);
    const apply = () => {
      device.press(pin, pressed);
      for (const el of $$(`[data-pin="${pin}"]`)) el.classList.toggle('down', pressed);
    };
    if (at <= now) {
      apply();
    } else {
      const t = setTimeout(() => { timers.delete(t); apply(); }, at - now);
      timers.add(t);
    }
  }

  function releaseAll() {
    for (const t of timers) clearTimeout(t);
    timers.clear();
    for (const pin of ['nav', 'ok']) {
      held[pin] = false;
      nextAt[pin] = 0;
      device.press(pin, false);
      for (const el of $$(`[data-pin="${pin}"]`)) el.classList.remove('down');
    }
  }

  for (const el of $$('[data-pin]')) {
    const pin = el.dataset.pin;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation(); // not a drag of the 3D case
      setPin(pin, true);
      try {
        el.setPointerCapture(e.pointerId); // keeps the release even if the pointer slides off
      } catch (err) {
        // pointer already gone: pointerup on the button still releases it
      }
    });
    const release = () => setPin(pin, false);
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', release);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    // Space/Enter on a focused button: the press lasts as long as the key is held
    el.addEventListener('keydown', (e) => {
      if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); e.stopPropagation(); setPin(pin, true); }
    });
    el.addEventListener('keyup', (e) => {
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); setPin(pin, false); }
    });
  }

  // N/O always work; arrows, Enter and Space only when no control of the page has focus
  function keyPin(e) {
    const key = e.key.toLowerCase();
    if (key === 'n') return 'nav';
    if (key === 'o') return 'ok';
    if (e.target.closest('input, button, select, textarea, summary, [role="radio"]')) return null;
    if (key === 'arrowdown' || key === 'arrowright') return 'nav';
    if (key === 'enter' || key === ' ') return 'ok';
    return null;
  }

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const pin = keyPin(e);
    if (!pin) return;
    e.preventDefault();
    if (!e.repeat) setPin(pin, true);
  });
  document.addEventListener('keyup', (e) => {
    const pin = keyPin(e);
    if (pin) setPin(pin, false);
  });
  window.addEventListener('blur', () => { setPin('nav', false); setPin('ok', false); });

  // ---- Model tabs -------------------------------------------------------------------

  function showModel(model) {
    for (const tab of $$('.models button')) tab.setAttribute('aria-selected', String(tab.dataset.model === model));
    $('#model-proto').classList.toggle('active', model === 'proto');
    $('#model-product').classList.toggle('active', model === 'product');
    stage.setAttribute('aria-labelledby', model === 'proto' ? 'tab-proto' : 'tab-product');
    prefs.set('model', model);
    if (location.hash !== `#${model}`) history.replaceState(null, '', `#${model}`);
    fitProduct();
  }

  for (const tab of $$('.models button')) tab.addEventListener('click', () => showModel(tab.dataset.model));

  // ---- Final product: size, finish and drag to turn ------------------------------------

  const product = $('#model-product');
  const scene = $('#scene');
  const box = $('#box');
  const DEFAULT_TURN = { rx: -16, ry: -26 };
  const turn = { ...DEFAULT_TURN };

  function fitProduct() {
    const width = stage.clientWidth;
    // Room for the case turned to either side, and short enough to keep the guide in view
    const byHeight = Math.max(0.6, (window.innerHeight * 0.52) / 520);
    if (width) product.style.setProperty('--s', Math.min(1.3, width / 720, byHeight).toFixed(3));
  }
  new ResizeObserver(fitProduct).observe(stage);
  window.addEventListener('resize', fitProduct);

  function applyTurn() {
    box.style.setProperty('--rx', `${turn.rx}deg`);
    box.style.setProperty('--ry', `${turn.ry}deg`);
  }

  let drag = null;
  scene.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, rx: turn.rx, ry: turn.ry };
    scene.setPointerCapture(e.pointerId);
    scene.classList.add('dragging');
  });
  scene.addEventListener('pointermove', (e) => {
    if (!drag) return;
    turn.ry = Math.max(-70, Math.min(70, drag.ry + (e.clientX - drag.x) * 0.35));
    turn.rx = Math.max(-40, Math.min(8, drag.rx - (e.clientY - drag.y) * 0.25));
    applyTurn();
  });
  const endDrag = () => { drag = null; scene.classList.remove('dragging'); };
  scene.addEventListener('pointerup', endDrag);
  scene.addEventListener('pointercancel', endDrag);
  scene.addEventListener('dblclick', () => { Object.assign(turn, DEFAULT_TURN); applyTurn(); });

  function setFinish(finish) {
    box.classList.remove('graphite', 'bone', 'sage');
    box.classList.add(finish);
    for (const b of $$('.finishes button')) b.setAttribute('aria-checked', String(b.dataset.finish === finish));
    prefs.set('finish', finish);
  }
  for (const b of $$('.finishes button')) b.addEventListener('click', () => setFinish(b.dataset.finish));

  // ---- Panel: tabs ----------------------------------------------------------------------

  const PANES = ['song', 'playlists', 'scenarios'];
  const playlistsDot = $('#ptab-playlists .dot');

  function showPane(name) {
    for (const tab of $$('.panel-tabs [role="tab"]')) {
      const on = tab.dataset.pane === name;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    for (const pane of PANES) $(`#pane-${pane}`).hidden = pane !== name;
    if (name === 'playlists') playlistsDot.classList.remove('on');
    prefs.set('pane', name);
  }

  for (const tab of $$('.panel-tabs [role="tab"]')) {
    tab.addEventListener('click', () => showPane(tab.dataset.pane));
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const i = PANES.indexOf(tab.dataset.pane);
      const next = PANES[(i + (e.key === 'ArrowRight' ? 1 : PANES.length - 1)) % PANES.length];
      showPane(next);
      $(`#ptab-${next}`).focus();
    });
  }

  // Step 1 points at the Song tab
  $('#step-song-btn').addEventListener('click', () => {
    showPane('song');
    if (window.matchMedia('(max-width: 1040px)').matches) {
      $('.panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  // ---- Panel: song ----------------------------------------------------------------------

  const songs = $('#songs');
  const songsEdge = $('#songs-edge');
  const edge = $('#edge');
  $('#edge-count').textContent = `(${L.SONGS.filter((s) => !s.main).length})`;
  for (const song of L.SONGS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'song';
    b.setAttribute('role', 'radio');
    b.dataset.id = song.id;
    const title = document.createElement('b');
    title.textContent = song.name;
    if (song.artist && !song.none) {
      const artist = document.createElement('em');
      artist.textContent = ` · ${song.artist}`;
      title.append(artist);
    }
    const hint = document.createElement('small');
    hint.textContent = song.hint;
    b.append(title, hint);
    b.addEventListener('click', () => cloud.set('playing', song.id));
    (song.main ? songs : songsEdge).append(b);
  }

  function renderSongs() {
    for (const b of $$('.song')) b.setAttribute('aria-checked', String(b.dataset.id === cloud.state.playing));
    const song = cloud.song(cloud.state.playing);
    if (song && !song.main) edge.open = true;
    $('#step-song').textContent = !song || song.none ? 'Nothing playing' : `${song.name} · ${song.artist}`;
  }

  // ---- Panel: conditions ----------------------------------------------------------------

  for (const key of ['wifi', 'lastfm', 'fallback']) {
    $(`#opt-${key}`).addEventListener('change', (e) => cloud.set(key, e.target.checked));
  }
  for (const b of $$('#opt-api button')) b.addEventListener('click', () => cloud.set('api', b.dataset.value));

  function renderConditions() {
    for (const key of ['wifi', 'lastfm', 'fallback']) $(`#opt-${key}`).checked = cloud.state[key];
    for (const b of $$('#opt-api button')) b.setAttribute('aria-checked', String(b.dataset.value === cloud.state.api));
  }

  // ---- Panel: playlists ---------------------------------------------------------------

  const list = $('#playlists');
  let playlistsPending = false;
  let highlight = null;

  function schedulePlaylists() {
    if (playlistsPending) return;
    playlistsPending = true;
    requestAnimationFrame(renderPlaylists);
  }

  function playlistStatus(p) {
    if (p.owner !== L.USER.id && !p.collaborative) return ['ignored', 'Ignored: followed, not yours'];
    const files = device.flash ? device.flash.files : {};
    const f = files[p.id];
    if (!f) return ['stale', 'Not on the device yet: read on the next sync'];
    if (f.snapshot !== cloud.snapshotOf(p)) return ['stale', 'Changed on Spotify: re-read on the next sync'];
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    return ['ok', `On the device · ${plural(f.artists.length, 'artist')}, ${plural(f.total, 'track')}`];
  }

  function renderPlaylists() {
    playlistsPending = false;
    list.textContent = '';
    for (const p of cloud.state.playlists) {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = p.name;
      if (p.id === L.FALLBACK_ID && cloud.state.fallback) name.append(badge('fallback'));
      if (p.collaborative) name.append(badge('collab'));
      const count = document.createElement('span');
      count.className = 'count';
      count.textContent = `${p.tracks.length} tracks`;
      const [kind, text] = playlistStatus(p);
      const status = document.createElement('span');
      status.className = `status ${kind}`;
      status.textContent = text;
      li.append(name, count, status);
      if (p.id === highlight) {
        li.classList.add('flash');
        requestAnimationFrame(() => requestAnimationFrame(() => li.classList.remove('flash')));
      }
      list.append(li);
    }
    highlight = null;
  }

  function badge(text) {
    const b = document.createElement('span');
    b.className = 'badge';
    b.textContent = text;
    return b;
  }

  // ---- Panel: actions -----------------------------------------------------------------

  function restart() {
    releaseAll();
    device.powerOff();
    setTimeout(() => device.powerOn(), 450);
  }

  const editNote = $('#edit-note');

  $('#act-restart').addEventListener('click', () => {
    editNote.textContent = '';
    restart();
  });
  $('#act-edit').addEventListener('click', () => {
    const p = cloud.editElsewhere();
    editNote.textContent = `Added a track to “${p.name}” on Spotify. Restart the device: only that playlist gets re-read.`;
  });
  $('#act-reset').addEventListener('click', () => {
    if (!window.confirm('Erase the device’s flash and restore the example playlists?')) return;
    window.PulseFlash.erase();
    cloud.reset();
    serial.textContent = '';
    editNote.textContent = '';
    restart();
  });

  // ---- Start -----------------------------------------------------------------------------

  cloud.onChange((detail) => {
    highlight = detail.added || detail.edited || highlight;
    if ((detail.added || detail.edited) && $('#pane-playlists').hidden) playlistsDot.classList.add('on');
    renderSongs();
    renderConditions();
    schedulePlaylists();
  });

  const fromHash = location.hash.replace('#', '');
  showModel(['proto', 'product'].includes(fromHash) ? fromHash : prefs.get('model', 'proto'));
  window.addEventListener('hashchange', () => {
    const model = location.hash.replace('#', '');
    if (['proto', 'product'].includes(model)) showModel(model);
  });
  setFinish(prefs.get('finish', 'graphite'));
  const savedPane = prefs.get('pane', 'song');
  showPane(PANES.includes(savedPane) ? savedPane : 'song');
  applyTurn();
  renderSongs();
  renderConditions();
  renderPlaylists();
  device.powerOn();
  requestAnimationFrame(() => requestAnimationFrame(() => scene.classList.add('ready')));
  window.pulseSim = { device, cloud }; // for poking at it from the console
})();
