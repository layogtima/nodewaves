// End-to-end smoke test: drives the built app in headless Chrome with real
// pointer gestures and checks the patch and the audio that results.
// Run `pnpm build` first, then `pnpm smoke`.

import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const W = 1280;
const H = 800;
const CX = W / 2;
const CY = H / 2;
const SHOTS = process.env.SMOKE_SHOTS ?? 'smoke-shots';

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
}

const server = await preview({ preview: { port: 4317, strictPort: false }, logLevel: 'silent' });
// ?debug attaches the window.__nodewaves handle the checks below rely on.
const url = `${server.resolvedUrls.local[0]}?debug`;
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required'],
});

try {
  mkdirSync(SHOTS, { recursive: true });
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);

  const state = () =>
    page.evaluate(() => {
      const { store, ui, engine } = window.__nodewaves;
      return {
        nodes: store.patch.nodes.length,
        wires: store.patch.wires.length,
        groups: store.patch.groups.length,
        picker: !!ui.picker,
        inspector: ui.inspector?.id ?? null,
        cam: { ...ui.cam },
        running: engine.running,
        level: engine.level('out'),
      };
    });
  const nodeAt = (i) => page.evaluate((i) => window.__nodewaves.store.patch.nodes[i], i);
  const settle = (ms = 350) => page.waitForTimeout(ms);
  const shot = (name) => page.screenshot({ path: `${SHOTS}/${name}.png` });

  async function stroke(points) {
    await page.mouse.move(points[0][0], points[0][1]);
    await page.mouse.down();
    for (const [x, y] of points.slice(1)) await page.mouse.move(x, y);
    await page.mouse.up();
  }
  function loop(cx, cy, rx, ry = rx, steps = 36) {
    return Array.from({ length: steps + 1 }, (_, i) => {
      const a = (i / steps) * Math.PI * 2;
      return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry];
    });
  }
  function line(x0, y0, x1, y1, steps = 14) {
    return Array.from({ length: steps + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps]);
  }
  async function spawn(type, x, y) {
    await page.mouse.click(x, y);
    const tile = await page.evaluate((t) => window.__nodewaves.tileCenter(t), type);
    if (!tile) throw new Error(`picker did not open for ${type}`);
    await page.mouse.click(tile.x, tile.y);
  }

  // 1. Empty canvas.
  let s = await state();
  check('starts with only the output node', s.nodes === 1 && s.wires === 0);
  await shot('1-empty');

  // 2. Tap empty canvas: the picker blooms. Pick sine.
  await page.mouse.click(CX - 260, CY);
  s = await state();
  check('tapping empty canvas opens the picker', s.picker);
  await settle(120);
  await shot('2-picker-unfurling');
  await settle(400);
  await shot('2-picker');
  await page.mouse.click(CX + 300, CY + 250);
  s = await state();
  check('tapping away closes the picker without adding a node', !s.picker && s.nodes === 1);
  await settle(300);
  await stroke(loop(CX - 260, CY, 38));
  s = await state();
  check('drawing a circle still opens it too', s.picker);
  const sineTile = await page.evaluate(() => window.__nodewaves.tileCenter('sine'));
  await page.mouse.click(sineTile.x, sineTile.y);
  s = await state();
  check('picking a petal creates a node', s.nodes === 2 && !s.picker);
  await settle(90);
  await shot('2-picked');
  await settle(300);
  const sine = await nodeAt(1);
  check('node lands where the circle was drawn', Math.hypot(sine.x + 260, sine.y) < 6, `${sine.x},${sine.y}`);
  check('audio context is running after a gesture', s.running);

  // 3. Drag from the rim to the output: connects, and sound comes out.
  await stroke(line(CX - 260 + 31, CY, CX - 20, CY));
  await settle();
  s = await state();
  check('dragging from the rim connects a wire', s.wires === 1);
  check('output is audible', s.level > 0.02, `level ${s.level.toFixed(4)}`);
  await shot('3-wired');

  // 4. Tap the node: inspector. Sweep freq upward.
  await page.mouse.click(CX - 260, CY);
  s = await state();
  check('tapping a node opens its inspector', s.inspector === sine.id);
  const row = await page.evaluate(() => window.__nodewaves.rowCenter(0));
  await stroke(line(row.x, row.y, row.x + 150, row.y));
  const swept = await nodeAt(1);
  check('dragging a parameter sweeps it', swept.params.freq > 800, `freq ${swept.params.freq.toFixed(1)}`);
  check('sweeping one parameter leaves the others alone', swept.params.gain === 0.5);
  const note = await page.evaluate((hz) => {
    const semis = 12 * Math.log2(hz / 440);
    return { off: Math.abs(semis - Math.round(semis)), pc: ((Math.round(semis) % 12) + 12) % 12 };
  }, swept.params.freq);
  check('a swept pitch lands on a note of the scale', note.off < 0.01 && [0, 3, 5, 7, 10].includes(note.pc), `${swept.params.freq.toFixed(2)} Hz`);
  await shot('4-inspector');
  await page.keyboard.press('Escape');

  // 5. FM: a second sine into the first one's freq port.
  await spawn('sine', CX - 260, CY - 190);
  const mod = await nodeAt(2);
  const fan = await page.evaluate(([from, to]) => window.__nodewaves.portCenter(from, to, 'freq'), [mod.id, sine.id]);
  await stroke(line(CX + mod.x, CY + mod.y + 31, fan.x, fan.y));
  const wires = await page.evaluate(() => window.__nodewaves.store.patch.wires);
  check('a wire can target a specific port', wires.length === 2 && wires[1].port === 'freq', JSON.stringify(wires[1]));

  // 6. Feedback loops are refused.
  const back = await page.evaluate(() => {
    const { store } = window.__nodewaves;
    const [, carrier, modulator] = store.patch.nodes;
    return { fx: carrier.x, fy: carrier.y - 31, tx: modulator.x + 40, ty: modulator.y + 40 };
  });
  await stroke(line(CX + back.fx, CY + back.fy, CX + back.tx, CY + back.ty));
  s = await state();
  check('a feedback loop is refused', s.wires === 2);
  await settle(120);
  await shot('5-fm');

  // 7. Slash the output wire: silence. Undo: sound again.
  await stroke(line(CX - 130, CY - 70, CX - 126, CY + 70));
  await settle();
  s = await state();
  check('slashing a wire cuts it', s.wires === 1);
  check('output is silent after the cut', s.level < 1e-3, `level ${s.level.toFixed(5)}`);
  await page.keyboard.press('Meta+z');
  await settle();
  s = await state();
  check('undo restores the wire and the sound', s.wires === 2 && s.level > 0.02, `level ${s.level.toFixed(4)}`);

  // 8. There is no draw mode any more: a stray scribble on empty canvas just fades.
  check('the pencil button is gone', (await page.locator('#mode').count()) === 0);
  await stroke(line(CX + 200, CY - 140, CX + 320, CY - 150));
  s = await state();
  check('a stray stroke changes nothing', !s.picker && s.nodes === 3 && s.wires === 2);

  // 9. Lasso both oscillators into a group; sound is unaffected.
  await stroke(loop(CX - 260, CY - 95, 95, 175, 48));
  await settle();
  s = await state();
  check('a loop around two nodes groups them', s.groups === 1);
  check('grouping leaves the audio intact', s.level > 0.02, `level ${s.level.toFixed(4)}`);
  await shot('6-grouped');

  // 10. Drag the group; expand it via its inspector.
  const g0 = await page.evaluate(() => window.__nodewaves.store.patch.groups[0]);
  await stroke(line(CX + g0.x, CY + g0.y, CX + g0.x - 60, CY + g0.y + 120));
  const g1 = await page.evaluate(() => window.__nodewaves.store.patch.groups[0]);
  check('a group can be moved', Math.abs(g1.x - (g0.x - 60)) < 2 && Math.abs(g1.y - (g0.y + 120)) < 2);
  await page.mouse.click(CX + g1.x, CY + g1.y);
  // A group lists its members one line each; tapping one folds its controls open.
  let kinds = await page.evaluate(() => window.__nodewaves.rowKinds());
  check('a group inspector starts as a short list of members', kinds.join() === 'member,member', kinds.join());
  const firstMember = await page.evaluate(() => window.__nodewaves.rowCenter(0));
  await page.mouse.click(firstMember.x, firstMember.y);
  kinds = await page.evaluate(() => window.__nodewaves.rowKinds());
  check('tapping a member folds its controls open', kinds.join() === 'member,param,param,member', kinds.join());
  const memberGain = await page.evaluate(() => window.__nodewaves.rowCenter(2));
  const gainBefore = (await nodeAt(1)).params.gain;
  await stroke(line(memberGain.x, memberGain.y, memberGain.x - 40, memberGain.y));
  const gainAfter = (await nodeAt(1)).params.gain;
  check('a member of a collapsed group can be adjusted from the group', gainAfter < gainBefore * 0.8, `gain ${gainBefore} to ${gainAfter.toFixed(3)}`);
  await shot('6-group-inspector');
  await page.keyboard.press('Meta+z');
  check('undoing that leaves the group inspector open', (await state()).inspector === g1.id);
  const expand = await page.evaluate(() => window.__nodewaves.expandCenter());
  await page.mouse.click(expand.x, expand.y);
  s = await state();
  check('expanding a group restores its nodes', s.groups === 0 && s.nodes === 3 && s.wires === 2);

  // 10b. Rhythm and space: a pulse into the carrier's gain makes it pluck; echo and space sit in line.
  await spawn('pulse', CX - 420, CY + 150);
  const pulse = await nodeAt(3);
  const gainPort = await page.evaluate(([from, to]) => window.__nodewaves.portCenter(from, to, 'gain'), [pulse.id, sine.id]);
  const carrier = await nodeAt(1);
  const ang = Math.atan2(CY + carrier.y - (CY + pulse.y), CX + carrier.x - (CX + pulse.x));
  await stroke(line(CX + pulse.x + Math.cos(ang) * 31, CY + pulse.y + Math.sin(ang) * 31, gainPort.x, gainPort.y));
  s = await state();
  check('a pulse can drive a gain port', s.wires === 3);
  const levels = [];
  for (let i = 0; i < 24; i++) {
    await page.waitForTimeout(45);
    levels.push(await page.evaluate((id) => window.__nodewaves.engine.level(id), sine.id));
  }
  const hi = Math.max(...levels);
  const lo = Math.min(...levels);
  check('the driven node now plucks instead of droning', hi > 0.1 && lo < hi * 0.6, `level ${lo.toFixed(3)} to ${hi.toFixed(3)}`);
  await shot('6b-pulse');
  await page.keyboard.press('Meta+z');

  // 10c. Melody: a steps node into the carrier's freq makes its pitch walk through notes.
  await spawn('steps', CX - 420, CY + 290);
  const steps = await nodeAt(4);
  check('a new steps node comes with a melody', Array.isArray(steps.steps) && steps.steps.length === 16);
  const freqPort = await page.evaluate(([from, to]) => window.__nodewaves.portCenter(from, to, 'freq'), [steps.id, sine.id]);
  const ang2 = Math.atan2(freqPort.y - (CY + steps.y), freqPort.x - (CX + steps.x));
  await stroke(line(CX + steps.x + Math.cos(ang2) * 31, CY + steps.y + Math.sin(ang2) * 31, freqPort.x, freqPort.y));
  const stepsWire = await page.evaluate(() => window.__nodewaves.store.patch.wires.at(-1));
  check('steps can drive a freq port', stepsWire.from === steps.id && stepsWire.port === 'freq', JSON.stringify(stepsWire));
  await page.mouse.click(CX + steps.x, CY + steps.y);
  // Paint steps 0..3 as a rising line in one stroke.
  const c0 = await page.evaluate(() => window.__nodewaves.stepCell(0, 0));
  const c3 = await page.evaluate(() => window.__nodewaves.stepCell(3, 9));
  await stroke(line(c0.x, c0.y, c3.x, c3.y, 6));
  const painted = (await nodeAt(4)).steps.slice(0, 4);
  // Each step takes the height of the stroke where it left that column.
  const rising = painted.every((d, i) => i === 0 || d > painted[i - 1]);
  check('one stroke across the editor draws a melody', rising && painted[0] <= 2 && painted[3] === 9, painted.join(' '));
  await settle(250);
  await shot('6d-steps');
  const heard = new Set();
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(110);
    heard.add(await page.evaluate((id) => {
      const { engine } = window.__nodewaves;
      const s = engine.scope(id);
      const tail = s.data.subarray(s.data.length - 1024); // the most recent ~23 ms
      let n = 0, first = -1, last = -1;
      for (let i = 1; i < tail.length; i++) if (tail[i - 1] < 0 && tail[i] >= 0) { n++; if (first < 0) first = i; last = i; }
      return n > 1 ? Math.round(((n - 1) / ((last - first) / engine.ctx.sampleRate)) / 40) * 40 : 0;
    }, sine.id));
  }
  heard.delete(0);
  check('the driven oscillator plays several different pitches', heard.size >= 3, [...heard].sort((a, b) => a - b).join(', ') + ' Hz');
  const beforeShuffle = (await nodeAt(4)).steps.join();
  const shuffle = await page.evaluate(() => window.__nodewaves.rowCenter(3));
  await page.mouse.click(shuffle.x, shuffle.y);
  check('shuffle writes a new melody', (await nodeAt(4)).steps.join() !== beforeShuffle);
  await page.keyboard.press('Meta+z');
  check('and undo brings the old one back', (await nodeAt(4)).steps.join() === beforeShuffle);
  await page.keyboard.press('Escape');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Meta+z');
  s = await state();
  check('undo removes the stroke, the wire and the steps node', s.nodes === 4 && s.wires === 2, `${s.nodes} nodes, ${s.wires} wires`);

  await spawn('echo', CX + 200, CY + 200);
  await spawn('space', CX + 330, CY + 200);
  await settle(300);
  const fx = await page.evaluate(() => window.__nodewaves.store.patch.nodes.slice(-2).map((n) => n.id));
  const wired = await page.evaluate(([src, echo, space]) => {
    const { store } = window.__nodewaves;
    return [store.connect(src, echo, 'input'), store.connect(echo, space, 'input'), store.connect(space, 'out', 'input')];
  }, [sine.id, ...fx]);
  await settle(500);
  const fxLevel = await page.evaluate((id) => window.__nodewaves.engine.level(id), fx[1]);
  check('sound passes through echo and space', wired.every((r) => r === 'ok') && fxLevel > 0.02, `level ${fxLevel.toFixed(3)}`);
  await shot('6c-effects');
  for (let i = 0; i < 6; i++) await page.keyboard.press('Meta+z');
  s = await state();
  check('undo unwinds back to the three-node patch', s.nodes === 3 && s.wires === 2, `${s.nodes} nodes, ${s.wires} wires`);

  // 11. Reload: the patch comes back from local storage.
  await settle(400);
  await page.reload();
  s = await state();
  check('the patch survives a reload', s.nodes === 3 && s.wires === 2);

  // 12. Drag a node to the trash.
  const victim = await nodeAt(2);
  await stroke(line(CX + victim.x, CY + victim.y, W - 40, H - 40, 20));
  s = await state();
  check('dragging a node onto the X deletes it and its wires', s.nodes === 2 && s.wires === 1);
  await page.keyboard.press('Meta+z');
  s = await state();
  check('undo brings the deleted node back', s.nodes === 3 && s.wires === 2);
  await settle();
  await shot('7-final');

  // 13. Camera: pan, zoom about the cursor, and everything still lands where it is aimed.
  const at = (x, y) => page.evaluate(([x, y]) => window.__nodewaves.at(x, y), [x, y]);
  await page.mouse.move(CX + 200, CY + 100);
  await page.mouse.wheel(120, -80);
  s = await state();
  check('two-finger scroll pans the canvas', s.cam.x === -120 && s.cam.y === 80 && s.cam.k === 1, JSON.stringify(s.cam));
  const underCursor = await page.evaluate(() => {
    const { ui } = window.__nodewaves;
    return { x: (200 - ui.cam.x) / ui.cam.k, y: (100 - ui.cam.y) / ui.cam.k };
  });
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 60);
  await page.keyboard.up('Control');
  s = await state();
  const still = await at(underCursor.x, underCursor.y);
  check('pinch zooms out', s.cam.k < 0.6 && s.cam.k > 0.5, `zoom ${s.cam.k.toFixed(3)}`);
  check('zoom keeps the point under the cursor in place', Math.hypot(still.x - (CX + 200), still.y - (CY + 100)) < 0.5);
  await page.mouse.click(CX + 320, CY - 250);
  const farTile = await page.evaluate(() => window.__nodewaves.tileCenter('triangle'));
  await page.mouse.click(farTile.x, farTile.y);
  const placed = await nodeAt(3);
  const placedAt = await at(placed.x, placed.y);
  check('a node picked while zoomed lands under the tap', Math.hypot(placedAt.x - (CX + 320), placedAt.y - (CY - 250)) < 1, `${placedAt.x.toFixed(1)}, ${placedAt.y.toFixed(1)}`);
  await settle(350);
  const outAt = await at(0, 0);
  const rim = 31 * s.cam.k;
  const ang3 = Math.atan2(outAt.y - placedAt.y, outAt.x - placedAt.x);
  await stroke(line(placedAt.x + Math.cos(ang3) * rim, placedAt.y + Math.sin(ang3) * rim, outAt.x, outAt.y));
  s = await state();
  check('wiring works while zoomed', s.wires === 3);
  await stroke(loop(placedAt.x, placedAt.y, 60, 60, 40));
  // Around one node a loop does nothing; were it misread as an open stroke it would cut the new wire.
  s = await state();
  check('a loop drawn while zoomed out is still read as a loop', s.wires === 3 && !s.picker && s.nodes === 4);
  await shot('8-zoomed');
  await page.evaluate(() => {
    const { store } = window.__nodewaves;
    store.moveEntity('node', store.patch.nodes[3].id, 2600, -1900);
  });
  await page.keyboard.press('f');
  s = await state();
  const farAt = await at(2600, -1900);
  check('F frames the whole patch', farAt.x > 0 && farAt.x < W && farAt.y > 0 && farAt.y < H && s.cam.k < 0.5, `zoom ${s.cam.k.toFixed(2)}`);

  // 14. A very large group: the list stays on screen and scrolls.
  const bigId = await page.evaluate(() => {
    const { store } = window.__nodewaves;
    const ids = [];
    for (let i = 0; i < 40; i++) ids.push(store.addNode(i % 2 ? 'sine' : 'steps', -300 + (i % 8) * 70, 300 + Math.floor(i / 8) * 70).id);
    return store.groupNodes(ids).id;
  });
  await page.keyboard.press('f');
  const big = await page.evaluate((id) => window.__nodewaves.store.patch.groups.find((g) => g.id === id), bigId);
  const bigAt = await at(big.x, big.y);
  await page.mouse.click(bigAt.x, bigAt.y);
  let box = await page.evaluate(() => window.__nodewaves.inspectorBox());
  check('a 40-member group inspector fits on screen', box && box.y >= 0 && box.y + box.h <= H && box.maxScroll > 0, box && `height ${box.h}, scrolls ${box.maxScroll}`);
  const camBefore = (await state()).cam;
  await page.mouse.move(box.x + box.w / 2, box.y + box.h / 2);
  await page.mouse.wheel(0, 200);
  const scrolled = await page.evaluate(() => window.__nodewaves.ui.inspector.scroll);
  s = await state();
  check('the wheel scrolls the list, not the canvas', scrolled === 200 && s.cam.y === camBefore.y, `scroll ${scrolled}`);
  await page.mouse.wheel(0, 5000);
  const atEnd = await page.evaluate(() => window.__nodewaves.ui.inspector.scroll);
  check('scrolling stops at the end of the list', atEnd === box.maxScroll, `scroll ${atEnd} of ${box.maxScroll}`);
  const visibleRow = await page.evaluate(() => {
    for (let i = 0; i < 40; i++) if (window.__nodewaves.rowCenter(i)) return i;
    return -1;
  });
  const member = await page.evaluate((i) => window.__nodewaves.rowCenter(i + 2), visibleRow);
  await page.mouse.click(member.x, member.y);
  kinds = await page.evaluate(() => window.__nodewaves.rowKinds());
  box = await page.evaluate(() => window.__nodewaves.inspectorBox());
  check('one member opens inside the long list', kinds.filter((k) => k === 'param').length === 2 && box.y + box.h <= H, `${kinds.length} rows`);
  await shot('9-big-group');
  await page.keyboard.press('Escape');

  // 15. Drive adds grit without errors.
  const driven = await page.evaluate(() => {
    const { store } = window.__nodewaves;
    const d = store.addNode('drive', -200, -200);
    const src = store.patch.nodes[1].id;
    return { id: d.id, a: store.connect(src, d.id, 'input'), b: store.connect(d.id, 'out', 'input') };
  });
  await settle(400);
  const driveLevel = await page.evaluate((id) => window.__nodewaves.engine.level(id), driven.id);
  check('sound passes through drive', driven.a === 'ok' && driven.b === 'ok' && driveLevel > 0.1, `level ${driveLevel.toFixed(3)}`);

  // 16. What visitors get: no debug handle, and assets that load from a subfolder.
  const plain = await browser.newPage({ viewport: { width: W, height: H } });
  const plainErrors = [];
  plain.on('pageerror', (e) => plainErrors.push(String(e)));
  plain.on('console', (m) => m.type() === 'error' && plainErrors.push(m.text()));
  await plain.goto(server.resolvedUrls.local[0]);
  await plain.waitForTimeout(300);
  const visitor = await plain.evaluate(() => ({
    handle: '__nodewaves' in window,
    canvas: document.getElementById('canvas')?.width > 0,
    assets: [...document.querySelectorAll('script[src], link[rel=stylesheet]')].map((el) => el.getAttribute('src') ?? el.getAttribute('href')),
  }));
  check('the production page runs without the debug handle', !visitor.handle && visitor.canvas && plainErrors.length === 0, plainErrors.join(' | '));
  // Link previews need absolute URLs on the real domain, and the files they point at must exist.
  const meta = await plain.evaluate(async () => {
    const get = (sel, attr = 'content') => document.querySelector(sel)?.getAttribute(attr) ?? null;
    const ok = async (path) => (await fetch(path)).ok;
    const manifest = await (await fetch(get('link[rel=manifest]', 'href'))).json();
    return {
      title: document.title,
      description: get('meta[name=description]'),
      canonical: get('link[rel=canonical]', 'href'),
      ogImage: get('meta[property="og:image"]'),
      ogUrl: get('meta[property="og:url"]'),
      card: get('meta[name="twitter:card"]'),
      ld: JSON.parse(document.querySelector('script[type="application/ld+json"]').textContent)['@type'],
      files: await Promise.all(['./og.png', './favicon.svg', './apple-touch-icon.png', './robots.txt', './sitemap.xml'].map(ok)),
      icons: await Promise.all(manifest.icons.map((i) => ok(`./${i.src}`))),
    };
  });
  const SITE = 'https://nodewaves.layogtima.com/';
  check('the page has a title and a description of sensible length', meta.title.includes('nodewaves') && meta.description.length > 70 && meta.description.length <= 160, `${meta.description.length} chars`);
  check('canonical and preview tags point at the live address', meta.canonical === SITE && meta.ogUrl === SITE && meta.ogImage === `${SITE}og.png` && meta.card === 'summary_large_image');
  check('structured data parses', meta.ld === 'WebApplication');
  const look = await plain.evaluate(async () => {
    await document.fonts.load('12px "Zen Dots"');
    return {
      font: document.fonts.check('12px "Zen Dots"'),
      theme: document.querySelector('meta[name=theme-color]').content.toLowerCase(),
      bg: getComputedStyle(document.body).backgroundColor,
      fontLicense: (await fetch('./licenses/ZenDots-OFL.txt')).ok,
    };
  });
  check('Zen Dots loads from the site itself, with its licence alongside', look.font && look.fontLicense);
  check('the page wears the night palette', look.theme === '#1e104e' && look.bg === 'rgb(30, 16, 78)', `${look.theme} ${look.bg}`);
  check('the preview image, icons, manifest icons, robots and sitemap are all served', meta.files.every(Boolean) && meta.icons.length === 4 && meta.icons.every(Boolean));
  check('built assets use relative paths', visitor.assets.length > 0 && visitor.assets.every((a) => a.startsWith('./')), visitor.assets.join(', '));
  await plain.close();

  check('no console or page errors', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
