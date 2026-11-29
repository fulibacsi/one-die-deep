import * as N from './engine.js';
import { dieHtml, key, spin, store } from '../shared/dice.js';
import { mapSvg, neighbors } from '../shared/map-view.js';
import * as S from '../../../src/sound.js';

const SAVE = 'netdive:v3'; // v3 rolls dice pools; earlier saves don't carry over
const screen = document.getElementById('screen');
const soundBtn = document.getElementById('sound');

let profile = store.get(SAVE, null) ?? N.newProfile();
let dive = null;
let busy = false;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const range = (a, b) => (a > b ? 'never' : a === b ? `${a}` : `${a}–${b}`);
const dice = (n) => `${n} ${n === 1 ? 'die' : 'dice'}`;

// The single stat, drawn as the six faces of the die.
function strip(bias, zeroDays) {
  const cells = [1, 2, 3, 4, 5, 6]
    .map((f) => `<span class="${zeroDays.includes(f) ? 'zd' : f < bias ? 'brk' : 'spf'}">${f}</span>`)
    .join('');
  return `<div class="strip" aria-label="Bias ${bias}: Break wins on ${range(1, bias - 1)}, zero-day on ${zeroDays.join(' or ')}, Spoof wins on ${range(bias + 1, 6)}">${cells}</div>
    <div class="legend"><span>Break &lt; ${bias}</span><span>Zero-day ${zeroDays.join('/')}</span><span>Spoof &gt; ${bias}</span></div>`;
}

// ---------- between dives ----------

function hubHtml() {
  const [lo, hi] = N.biasRange(profile);
  const zeroDays = profile.levels.exploit ? [profile.bias, profile.bias + 1] : [profile.bias];
  const biasCtl =
    lo === hi
      ? '<p class="note">Buy the Bias tuner to change it.</p>'
      : `<div class="row">${Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
          .map((b) => `<button class="btn${b === profile.bias ? ' primary' : ''}" type="button" data-bias="${b}">${b}</button>`)
          .join('')}</div>`;
  const ups = Object.entries(N.UPGRADES)
    .map(([id, u]) => {
      const lv = profile.levels[id];
      const maxed = lv >= u.max;
      return `<div class="up"><b>${u.name} <span class="lv">${lv}/${u.max}</span></b><p class="note">${u.text}</p>
        <button class="btn" type="button" data-buy="${id}" ${N.canBuy(profile, id) ? '' : 'disabled'}>${maxed ? 'Maxed' : `${N.cost(id, lv)} data`}</button></div>`;
    })
    .join('');
  const intro = profile.dives
    ? `<p class="note">${profile.dives} dive${profile.dives > 1 ? 's' : ''}, ${profile.earned} data earned, deepest layer ${profile.deepest} of ${N.LAYERS}.</p>`
    : `<p class="note">Crack the Core on layer ${N.LAYERS}. Each dive lasts until your cycles run out: every roll costs one, and so does every move into a node you haven't been to. You keep every bit of data you pull out, and spend it here on your rig.</p>`;
  return `<section class="screen hub">
    <div class="box" style="display:grid;gap:12px;align-content:start">
      <h2>${profile.won ? 'Core cracked. The network is yours.' : 'Your rig'}</h2>
      ${intro}
      <div><span class="label">Bias</span> <span class="num" style="font-size:22px">${profile.bias}</span></div>
      <p class="note">One stat, two attacks, rolled as in Lasers &amp; Feelings. Pick one, then roll its dice: each die under your Bias is a hit for <b>Break</b>, each one over it a hit for <b>Spoof</b>, and your Bias exactly is a zero-day, a hit for either. 0 hits fail and the ICE hits back. 1 strips a layer, but it still hits back. 2 strip a layer clean, and 3 strip two. An attack that hits moves your Bias by one, so the next roll is never the same.</p>
      ${strip(profile.bias, zeroDays)}
      <p class="note">You roll <b>${dice(1 + profile.levels.breakExpert)}</b> to Break and <b>${dice(1 + profile.levels.spoofExpert)}</b> to Spoof. Expertise adds dice, up to ${N.MAX_DICE}.</p>
      <div><span class="label">When a hit lands, Bias moves</span></div>
      <div class="row">${Object.entries(N.SHIFTS)
        .map(([id, sh]) => `<button class="btn${profile.shift === id ? ' primary' : ''}" type="button" data-shift="${id}" aria-pressed="${profile.shift === id}">${sh.name}</button>`)
        .join('')}</div>
      <p class="note">${N.SHIFTS[profile.shift].text}</p>
      ${biasCtl}
      <div class="row"><button class="btn primary" type="button" data-act="dive">Dive · ${N.maxCycles(profile)} cycles from layer ${N.startLayer(profile)}</button></div>
      <div><span class="label">Data</span> <span class="num" style="font-size:22px">${profile.data}</span></div>
      <button class="btn ghost" type="button" data-act="wipe" style="justify-self:start">Wipe progress</button>
    </div>
    <div class="box" style="display:grid;gap:10px;align-content:start"><h2>Upgrades</h2><div class="ups">${ups}</div></div>
  </section>`;
}

// ---------- during a dive ----------

function hexagon(r, cls) {
  const pts = Array.from({ length: 6 }, (_, i) => `${(r * Math.cos((Math.PI / 3) * i)).toFixed(1)},${(r * Math.sin((Math.PI / 3) * i)).toFixed(1)}`).join(' ');
  return `<polygon class="${cls}" points="${pts}"/>`;
}

function glyph(node) {
  switch (node.kind) {
    case 'ice':
      // In the hexagon: layers left. Under it: how hard it hits back.
      return `${hexagon(node.ice.core ? 24 : 18, 'g-ice')}<text class="g-num" y="6" text-anchor="middle">${node.ice.layers}</text><text class="g-tag" y="34" text-anchor="middle">−${node.ice.counter}</text>`;
    case 'cache':
      return node.visited || node.seen ? '<rect class="g-ink" x="-11" y="-11" width="22" height="22"/><path class="g-ink" d="M-11 0H11"/>' : '';
    case 'trace':
      return ''; // hidden until it fires
    case 'tripped':
      return '<path class="g-soft" d="M-12 -12L12 12M12 -12L-12 12"/>';
    case 'backdoor':
      return '<path class="g-ink" d="M-8 -14H8V14H-8M-2 0H-16M-10 -6L-16 0L-10 6"/>';
    case 'uplink':
      return '<path class="g-ink" d="M-12 -8L0 6L12 -8M-12 4L0 18L12 4"/>';
    default:
      return '';
  }
}

const HERO = '<polygon class="g-hero" points="-10,-13 13,0 -10,13"/>';

const OUTCOME = {
  fail: ['bad', 'Fails', 'and it hits back'],
  scrape: ['ok', '1 hit', 'strips a layer, but it hits back'],
  clean: ['ok', '2 hits', 'strips a layer clean'],
  double: ['zero', '3 hits', 'double damage'],
};

function rollHtml() {
  const r = dive.roll;
  if (!r) return `<div class="result"><div class="dice">${dieHtml(0)}</div><span class="note">Every outcome is a roll of the die.</span></div>`;
  let what = '';
  let faces = dieHtml(r.die);
  if (r.kind === 'cache') what = `<span class="what ok">Cache · ${r.die} × layer</span>`;
  else if (r.kind === 'trace') what = r.ok ? '<span class="what ok">Unseen</span>' : '<span class="what bad">Traced −3</span>';
  else {
    // Hits stand out; a zero-day hit is marked as one.
    faces = r.dice.map((die, i) => dieHtml(die, r.hits[i] ? (r.zeroDays.includes(die) ? 'hit zd' : 'hit') : 'miss')).join('');
    const [tone, head, tail] = OUTCOME[r.outcome];
    what = `<span class="what ${tone}">${N.ATTACKS[r.kind]}: ${head}</span><span class="note">${tail}</span>`;
    const struck = r.struck ?? 0;
    const cost = r.spent === 1 + struck ? `1 for the roll${struck ? `, ${struck} hit back` : ''}` : 'all you had left';
    what += `<span class="note cost">−${r.spent} cycle${r.spent === 1 ? '' : 's'}: ${cost}</span>`;
    if (r.biasTo != null && r.biasTo !== r.bias) what += `<span class="note">Bias ${r.bias} → ${r.biasTo}</span>`;
  }
  return `<div class="result"><div class="dice">${faces}</div><div style="display:grid;gap:2px">${what}</div></div>`;
}

function panelHtml() {
  const m = N.mode(dive);
  const here = dive.rooms[dive.pos];
  let head;
  let actions;
  if (m === 'ice') {
    const { ice } = here;
    const pips = Array.from({ length: ice.max }, (_, i) => `<i class="${i < ice.layers ? '' : 'off'}"></i>`).join('');
    const button = (id, faces) =>
      `<button class="btn attack" type="button" data-act="${id}"><span>${N.ATTACKS[id]} · ${dice(dive.dice[id])}</span><small>a die hits on ${[faces, ...N.zeroDays(dive)].filter((f) => f !== 'never').join(' or ')}</small></button>`;
    head = `<h2>${esc(ice.name)}</h2><div class="layers" aria-label="${ice.layers} of ${ice.max} layers left">${pips}</div>
      <p class="note">Each roll costs 1 cycle. Hits: 0 fail, 1 strips a layer, and both mean it hits back for ${ice.counter} more. 2 strip a layer clean, 3 strip two.</p>`;
    actions = `<div class="row">${button('break', range(1, dive.bias - 1))}${button('spoof', range(dive.bias + 1, 6))}</div>`;
  } else if (m === 'explore') {
    head = `<h2>${here.kind === 'uplink' ? 'Uplink to the next layer' : 'Node clear'}</h2><p class="note">Tap a node to go there. Moving through nodes you've been to is free; a new node costs a cycle.</p>`;
    actions = `<div class="row">${here.kind === 'uplink' ? `<button class="btn primary" type="button" data-act="descend">Descend to layer ${dive.layer + 1}</button>` : ''}<button class="btn ghost" type="button" data-act="jackout">Jack out</button></div>`;
  } else {
    const title = { won: 'Core cracked', out: 'Disconnected', jacked: 'Jacked out' }[m];
    head = `<h2>${title}</h2><p class="note">You bring back <b>${dive.data}</b> data from layer ${dive.layer}.</p>`;
    actions = '<div class="row"><button class="btn primary" type="button" data-act="home">Back to the rig</button></div>';
  }
  const log = dive.log.slice(-5).reverse().map((l) => `<li>${esc(l)}</li>`).join('');
  return `<section class="panel box">${head}${rollHtml()}${actions}<ul class="log">${log}</ul></section>`;
}

function diveHtml() {
  const reachable = new Set(Object.keys(dive.rooms).filter((k) => N.route(dive, k)));
  const next = new Set(neighbors(dive.rooms, dive.pos).filter((k) => reachable.has(k)));
  return `<section class="screen dive">
    <div class="hud box">
      <div><span class="label">Layer</span> <b class="num">${dive.layer}/${N.LAYERS}</b> <span class="note">${N.LAYER_NAMES[dive.layer - 1]}</span></div>
      <div class="grow"><span class="label">Cycles ${dive.cycles}/${dive.max}</span><div class="bar"><b style="width:${(100 * dive.cycles) / dive.max}%"></b></div></div>
      <div><span class="label">Data</span> <b class="num">${dive.data}</b></div>
      <div style="min-width:180px">${strip(dive.bias, N.zeroDays(dive))}</div>
    </div>
    <div class="map">${mapSvg({ rooms: dive.rooms, pos: dive.pos, glyph, hero: HERO, reachable, next, shape: 'circle', label: `Layer ${dive.layer}` })}</div>
    ${panelHtml()}
  </section>`;
}

function render() {
  screen.innerHTML = dive ? diveHtml() : hubHtml();
}

// ---------- input ----------

const SOUNDS = { move: 'step', encounter: 'encounter', hit: 'hit', kill: 'kill', shift: 'skill', hurt: 'hurt', trace: null, backdoor: 'heal', descend: 'descend', data: 'chest', disconnected: 'hurt', won: 'crit', jackout: 'escape' };

async function act(fn) {
  if (busy || !dive) return;
  busy = true;
  await show(fn);
  busy = false;
}

// Runs one engine action and shows what it did.
async function show(fn) {
  const before = dive.roll?.n ?? 0;
  fn(dive);
  if ((dive.roll?.n ?? 0) !== before) {
    // Lay out a blank die for each one rolled, then tumble them together.
    const faces = dive.roll.dice ?? [dive.roll.die];
    const box = document.querySelector('.panel .result .dice');
    if (box) box.innerHTML = faces.map(() => dieHtml(0)).join('');
    const els = [...document.querySelectorAll('.panel .result .die')];
    await Promise.all(faces.map((face, i) => spin(els[i], face, i ? undefined : () => S.play('tick'))));
    S.play('land');
  }
  render();
  let at = 0;
  for (const e of dive.events) {
    const name = e.type === 'trace' ? (e.ok ? 'disarm' : 'sprung') : e.type === 'hit' && e.double ? 'crit' : SOUNDS[e.type];
    if (name) setTimeout(() => S.play(name), (at += 80));
  }
}

// Walks to a node one move at a time, and stops if a move leads into
// anything but more exploring.
async function travel(k) {
  const steps = dive && N.route(dive, k);
  if (busy || !steps) return;
  busy = true;
  for (const [i, step] of steps.entries()) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 160));
    await show((d) => N.move(d, step));
    if (dive.pos !== step || N.mode(dive) !== 'explore') break;
  }
  busy = false;
}

screen.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act],[data-room],[data-buy],[data-bias],[data-shift]');
  if (!el) return;
  const { act: name, room, buy, bias, shift } = el.dataset;
  if (buy) {
    N.buy(profile, buy);
    store.set(SAVE, profile);
    S.play('equip');
    render();
  } else if (shift) {
    N.setShift(profile, shift);
    store.set(SAVE, profile);
    render();
  } else if (bias) {
    N.setBias(profile, Number(bias));
    store.set(SAVE, profile);
    render();
  } else if (name === 'dive') {
    dive = N.startDive(profile, Date.now());
    S.play('descend');
    render();
  } else if (name === 'home') {
    N.settle(profile, dive);
    store.set(SAVE, profile);
    dive = null;
    render();
  } else if (name === 'wipe') {
    profile = N.newProfile();
    store.set(SAVE, profile);
    render();
  } else if (room) travel(room);
  else if (name === 'break' || name === 'spoof') act((d) => N.attempt(d, name));
  else if (name === 'descend') act(N.descend);
  else if (name === 'jackout') act(N.jackOut);
});

screen.addEventListener('keydown', (e) => {
  const room = e.target.closest?.('[data-room]');
  if (room && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    travel(room.dataset.room);
  }
});

// Arrow keys move to the next node that way, as in the main game.
const MOVES = { ArrowUp: [0, -1], ArrowRight: [1, 0], ArrowDown: [0, 1], ArrowLeft: [-1, 0] };
document.addEventListener('keydown', (e) => {
  const step = MOVES[e.key];
  if (!step || !dive || N.mode(dive) !== 'explore' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  e.preventDefault();
  const { x, y } = dive.rooms[dive.pos];
  travel(key(x + step[0], y + step[1]));
});

for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, () => S.unlock(), { capture: true });
function renderSound() {
  soundBtn.setAttribute('aria-pressed', String(!S.isMuted()));
  soundBtn.textContent = S.isMuted() ? 'Sound off' : 'Sound on';
}
soundBtn.addEventListener('click', () => {
  S.setMuted(!S.isMuted());
  renderSound();
});
renderSound();
render();
