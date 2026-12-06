// End-to-end smoke test: drives the built app in headless Chrome with real
// pointer gestures and checks the patch and the audio that results.
// Run `pnpm build` first, then `pnpm smoke`.

import { mkdirSync, readFileSync } from 'node:fs';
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
  // The main run plays a returning visitor with everything unlocked; the tour gets its own page below.
  await page.addInitScript(() => {
    if (!localStorage.getItem('nodewaves.tour.v1')) localStorage.setItem('nodewaves.tour.v1', JSON.stringify({ step: 12, finished: true }));
  });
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

  // 4b. Quantize off: pitch sweeps freely, to fractions of a hertz; back on, it settles on a note.
  check('oscillators have a quantize switch, on by default', (await page.evaluate(() => window.__nodewaves.rowKinds())).join() === 'param,param,toggle');
  const quantize = await page.evaluate(() => window.__nodewaves.rowCenter(2));
  await page.mouse.click(quantize.x, quantize.y);
  check('tapping it turns quantize off', (await nodeAt(1)).free === true);
  await stroke(line(row.x, row.y, row.x + 7, row.y, 7));
  const freeHz = (await nodeAt(1)).params.freq;
  const freeSemis = 12 * Math.log2(freeHz / 440);
  check('unquantized, a sweep lands between notes', Math.abs(freeSemis - Math.round(freeSemis)) > 0.05, `${freeHz.toFixed(2)} Hz`);
  await shot('4b-free');
  await page.mouse.click(quantize.x, quantize.y);
  const backHz = (await nodeAt(1)).params.freq;
  const backSemis = 12 * Math.log2(backHz / 440);
  check('switching it back on settles the pitch on the scale', (await nodeAt(1)).free === undefined && Math.abs(backSemis - Math.round(backSemis)) < 0.01, `${backHz.toFixed(2)} Hz`);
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
  check('tapping a member folds its controls open', kinds.join() === 'member,param,param,toggle,member', kinds.join());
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
  const shuffle = await page.evaluate(() => window.__nodewaves.rowCenter(4));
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

  // 16. The corners: undo appears with history, the patch library, settings.
  const hidden = (sel) => page.locator(sel).evaluate((el) => el.classList.contains('gone') || el.hidden);
  check('the undo button shows once there is something to undo', !(await hidden('#undo')));
  const wiresBeforeUndo = (await state()).wires;
  await page.click('#undo');
  check('and pressing it undoes', (await state()).wires === wiresBeforeUndo - 1);
  check('the X stays away until a node is held or selected', await hidden('#trash'));

  await page.click('#patches');
  check('the patches modal opens from the top-left corner', await page.locator('#patches-modal').isVisible());
  await page.fill('#patches-modal .title-input', 'smoke garden');
  await page.press('#patches-modal .title-input', 'Enter');
  await settle(60); // the corners catch up on the next frame
  const named = await page.evaluate(() => window.__nodewaves.library.current.name);
  check('the open patch can be renamed', named === 'smoke garden' && (await page.textContent('#patch-name')) === 'smoke garden', named);
  check('the list shows the new name straight away', (await page.locator('#patches-modal .orb-item.current .orb-name').textContent()) === 'smoke garden');
  const firstId = await page.evaluate(() => window.__nodewaves.library.currentId);
  const busyNodes = (await state()).nodes;
  await page.click('#patches-modal .orb-new');
  await settle(260); // the modal eases away
  s = await state();
  const lib = () => page.evaluate(() => window.__nodewaves.library.list().map((p) => ({ id: p.id, name: p.name, size: p.size })));
  let listed = await lib();
  check('new patch clears the canvas and keeps the old one', s.nodes === 1 && s.wires === 0 && listed.length === 2 && listed.some((p) => p.id === firstId && p.size === busyNodes - 1), JSON.stringify(listed));
  await settle(60); // the corners catch up on the next frame
  check('a new patch starts with no undo history', await hidden('#undo'));
  check('the modal closes behind it', !(await page.locator('#patches-modal').isVisible()));
  await page.click('#patches');
  await page.locator('#patches-modal .orb-item', { hasText: 'smoke garden' }).locator('.orb').click();
  s = await state();
  listed = await lib();
  check('an older patch opens from the list', s.nodes === busyNodes, `${s.nodes} nodes`);
  check('the empty patch left behind is not kept', listed.length === 1, JSON.stringify(listed));
  await page.click('#patch-name');
  await page.locator('#patches-modal .orb-item', { hasText: 'pluck garden' }).locator('.orb').click();
  await settle(150);
  await shot('10b-transition');
  await settle(500);
  s = await state();
  listed = await lib();
  check('an example opens as its own copy', s.nodes === 13 && s.wires === 15 && listed.length === 2 && s.level > 0.01, `${s.nodes} nodes, level ${s.level.toFixed(3)}`);
  await page.click('#patches');
  await settle(300);
  await shot('10-patches');
  const del = page.locator('#patches-modal .orb-item', { hasText: 'smoke garden' }).locator('.orb-del');
  await del.click();
  check('deleting asks once more', (await lib()).length === 2 && (await del.textContent()) === 'sure?');
  await del.click();
  check('and then deletes', (await lib()).length === 1);
  await page.keyboard.press('Escape');
  await settle(260);
  check('Esc eases the modal shut', !(await page.locator('#patches-modal').isVisible()));

  check('frame-the-patch hides while everything is in view', await hidden('#fit'));
  await page.mouse.move(CX, CY);
  await page.mouse.wheel(1500, 0);
  check('it appears when some of the patch is off screen', !(await hidden('#fit')));
  await page.click('#fit');
  check('and brings it all back', await page.evaluate(() => {
    const { ui, store } = window.__nodewaves;
    return store.patch.nodes.every((n) => n.group || Math.abs(n.x * ui.cam.k + ui.cam.x) < innerWidth / 2);
  }));

  await page.click('#settings');
  check('settings open from the top-right corner', await page.locator('#settings-modal').isVisible());
  await settle(300);
  await shot('11-settings');
  await page.locator('#settings-modal .chip', { hasText: 'waveforms' }).click();
  await page.locator('#settings-modal .range').fill('0.3');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('nodewaves.settings.v1')));
  check('settings change and are remembered', saved.scopes === false && Math.abs(saved.volume - 0.3) < 1e-9, JSON.stringify(saved));
  // The guard: hover says what it is; switching it off asks first.
  await page.locator('#settings-modal .guard-wrap .s-row').hover();
  await settle(700); // the explanation waits a moment, so it does not flash as the mouse passes
  const tipShown = await page.locator('#guard-tip').evaluate((el) => getComputedStyle(el).opacity);
  check('hovering the guard explains it', tipShown === '1' && (await page.textContent('#guard-tip')).includes('normal song'));
  await page.locator('#settings-modal .guard-wrap .chip').click();
  check('switching the guard off warns first', (await page.locator('#settings-modal .warn').isVisible()) && (await page.evaluate(() => window.__nodewaves.engine.guardOn)));
  await settle(350);
  await shot('11c-guard-warning');
  check('the warning lands on keeping it on', await page.evaluate(() => document.activeElement?.textContent === 'keep it on'));
  await page.locator('#settings-modal .warn .btn', { hasText: 'turn off anyway' }).click();
  const guardOff = await page.evaluate(() => ({ on: window.__nodewaves.engine.guardOn, saved: JSON.parse(localStorage.getItem('nodewaves.settings.v1')).guard }));
  check('and then turns it off, remembered', !guardOff.on && guardOff.saved === false, JSON.stringify(guardOff));
  await page.locator('#settings-modal .guard-wrap .chip').click();
  check('switching it back on needs no warning', await page.evaluate(() => window.__nodewaves.engine.guardOn));
  check('the tour row shows no step dashes', (await page.locator('#settings-modal .dots').count()) === 0);
  await page.locator('#settings-modal summary', { hasText: 'credits' }).click();
  const credits = await page.textContent('#settings-modal .credits-body');
  check('credits fold open, naming what inspired it and what it is built with', ['Auraglyph', 'TouchDesigner', 'Pure Data', 'Vite', 'Zen Dots', 'GPL'].every((w) => credits.includes(w)));
  await page.mouse.click(CX - 300, CY + 250);
  await settle(260);
  s = await state();
  check('a press on the dimmed canvas only closes the modal', !(await page.locator('#settings-modal').isVisible()) && !s.picker);

  // 16a. The keyboard.
  await page.evaluate(() => {
    window.__nodewaves.store.load({ version: 1, nodes: [{ id: 'out', type: 'output', x: 0, y: 0, params: { gain: 0.5 } }], wires: [], groups: [] });
    window.__nodewaves.ui.cam = { x: 0, y: 0, k: 1 };
  });
  await page.mouse.move(CX + 250, CY - 200);
  const hold = async (key, ms) => {
    await page.keyboard.down(key);
    await page.waitForTimeout(ms);
    await page.keyboard.up(key);
    await settle(250);
  };
  const cam0 = (await state()).cam;
  await hold('d', 400);
  const cam1 = (await state()).cam;
  check('holding D glides the board', cam1.x < cam0.x - 120 && cam1.y === cam0.y, `${cam0.x} to ${cam1.x.toFixed(0)}`);
  await hold('w', 300);
  const cam2 = (await state()).cam;
  check('W glides it the other way', cam2.y > cam1.y + 80, `${cam1.y} to ${cam2.y.toFixed(0)}`);
  await hold('e', 300);
  const cam3 = (await state()).cam;
  check('E zooms in, Q out', cam3.k > 1.2, `zoom ${cam3.k.toFixed(2)}`);
  await page.evaluate(() => (window.__nodewaves.ui.cam = { x: 0, y: 0, k: 1 }));
  await page.keyboard.press('n');
  const pickerAt = await page.evaluate(() => window.__nodewaves.ui.picker && window.__nodewaves.at(window.__nodewaves.ui.picker.x, window.__nodewaves.ui.picker.y));
  check('N opens the picker under the mouse', pickerAt && Math.hypot(pickerAt.x - (CX + 250), pickerAt.y - (CY - 200)) < 1);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await settle(350);
  const keyed = await nodeAt(1);
  check('arrows choose a petal and Enter places it', keyed?.type === 'triangle' && !(await state()).picker, keyed?.type);
  await page.keyboard.press('Tab');
  check('Tab selects a node', (await state()).inspector === keyed.id);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  const upHz = (await nodeAt(1)).params.freq;
  check('up and down pick a control, right steps it to the next note', Math.abs(12 * Math.log2(upHz / 220) - 3) < 0.01, `${upHz.toFixed(2)} Hz`);
  await shot('16-keyboard');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  check('Enter flips the quantize switch', (await nodeAt(1)).free === true);
  await page.keyboard.press('Meta+d');
  s = await state();
  const twin = await nodeAt(2);
  check('Cmd+D duplicates the node with its settings, and selects the copy', s.nodes === 3 && twin.type === 'triangle' && twin.free === true && twin.params.freq === upHz && s.inspector === twin.id);
  await page.keyboard.press('Alt+ArrowRight');
  check('Alt+arrows nudge it', (await nodeAt(2)).x === twin.x + 16);
  await page.keyboard.press('Backspace');
  check('Backspace deletes it', (await state()).nodes === 2);
  await page.evaluate((id) => window.__nodewaves.store.connect(id, 'out', 'input'), keyed.id);
  await page.waitForTimeout(400);
  const loud = await page.evaluate(() => window.__nodewaves.engine.finalLevel().rms);
  await page.keyboard.press('m');
  await page.waitForTimeout(400);
  const hushed = await page.evaluate(() => window.__nodewaves.engine.finalLevel().rms);
  await page.keyboard.press('m');
  await page.waitForTimeout(400);
  const unmuted = await page.evaluate(() => window.__nodewaves.engine.finalLevel().rms);
  check('M mutes everything and brings it back', loud > 0.002 && hushed < 1e-4 && unmuted > 0.002, `${loud.toFixed(4)} / ${hushed.toFixed(5)} / ${unmuted.toFixed(4)}`);
  await page.keyboard.press('Escape');
  await page.keyboard.press('?');
  check('? opens settings on the list of keys', (await page.locator('#settings-modal').isVisible()) && (await page.locator('#settings-modal details:not(.credits)').getAttribute('open')) !== null);
  await settle(250);
  await shot('11b-keys');
  const camBefore2 = (await state()).cam;
  await hold('d', 200);
  check('the board stays put while a modal is open', (await state()).cam.x === camBefore2.x);
  await page.keyboard.press('Escape');
  await settle(260);
  check('Esc closes it', !(await page.locator('#settings-modal').isVisible()));

  // 16c. Folds inside folds, and wiring into and out of a fold without opening it.
  const folds = await page.evaluate(() => {
    const { store, ui } = window.__nodewaves;
    store.load({ version: 1, nodes: [{ id: 'out', type: 'output', x: 0, y: 0, params: { gain: 0.5 } }], wires: [], groups: [] });
    ui.cam = { x: 0, y: 0, k: 1 };
    const a = store.addNode('sine', -330, -90);
    const b = store.addNode('saw', -330, 60);
    const f = store.addNode('lowpass', -170, -20);
    const inner = store.groupNodes([a.id, b.id]);
    return { a: a.id, b: b.id, f: f.id, inner: inner.id };
  });
  await stroke(loop(CX - 250, CY - 10, 140, 110, 48));
  const outer = await page.evaluate(() => {
    const { store } = window.__nodewaves;
    const top = store.patch.groups.find((g) => !g.group);
    return top && { id: top.id, x: top.x, y: top.y, nested: store.patch.groups.filter((g) => g.group === top.id).length };
  });
  check('a loop around a fold and a node folds the fold inside a new one', outer && outer.nested === 1 && (await state()).groups === 2);
  await settle(200);
  await shot('17-nested-fold');
  // Out: press the fold's rim, pass out through the saw, and on to the speaker.
  const rimAt = { x: CX + outer.x + 31, y: CY + outer.y };
  const via = await page.evaluate(([g, n]) => window.__nodewaves.outletCenter(g, n), [outer.id, folds.b]);
  const speakerIn = await page.evaluate((from) => window.__nodewaves.portCenter(from, 'out', 'input'), folds.b);
  const awayX = via.x + (via.x - (CX + outer.x)) * 0.6;
  const awayY = via.y + (via.y - (CY + outer.y)) * 0.6;
  await page.mouse.move(rimAt.x, rimAt.y);
  await page.mouse.down();
  for (const [x, y] of line(rimAt.x, rimAt.y, via.x, via.y, 8)) await page.mouse.move(x, y);
  await shot('18-fold-out');
  for (const [x, y] of line(via.x, via.y, awayX, awayY, 4)) await page.mouse.move(x, y);
  for (const [x, y] of line(awayX, awayY, speakerIn.x, speakerIn.y, 12)) await page.mouse.move(x, y);
  await page.mouse.up();
  let foldWire = await page.evaluate(() => window.__nodewaves.store.patch.wires.at(-1));
  check('a wire can be pulled out of a fold, from the member you pass through', foldWire?.from === folds.b && foldWire?.to === 'out', JSON.stringify(foldWire));
  // In: a new sine wires straight onto the folded filter's freq.
  const lone = await page.evaluate(() => window.__nodewaves.store.addNode('square', 180, -220).id);
  await settle(200);
  const target = await page.evaluate(([from, g, to]) => window.__nodewaves.inletCenter(from, g, to, 'freq'), [lone, outer.id, folds.f]);
  await page.mouse.move(CX + 180 - 31, CY - 220);
  await page.mouse.down();
  for (const [x, y] of line(CX + 180 - 31, CY - 220, target.x, target.y, 16)) await page.mouse.move(x, y);
  await shot('19-fold-in');
  await page.mouse.up();
  foldWire = await page.evaluate(() => window.__nodewaves.store.patch.wires.at(-1));
  check('and into one: every port inside fans out to choose from', foldWire?.from === lone && foldWire?.to === folds.f && foldWire?.port === 'freq', JSON.stringify(foldWire));
  await page.evaluate(() => {
    const { store } = window.__nodewaves;
    store.expandGroup(store.patch.groups.find((g) => !g.group).id);
  });
  check('unfolding goes one level at a time', (await state()).groups === 1);

  // 16d. Themes.
  await page.click('#settings');
  await settle(250);
  check('settings offer a swatch for every theme', (await page.locator('#settings-modal .swatch').count()) === 18);
  await page.locator('#settings-modal .swatch[title="electric kiwi"]').click();
  const kiwi = await page.evaluate(() => ({
    bg: getComputedStyle(document.body).backgroundColor,
    canvas: window.__nodewaves && document.querySelector('meta[name=theme-color]').content,
    saved: JSON.parse(localStorage.getItem('nodewaves.settings.v1')).theme,
  }));
  check('choosing a theme repaints the page and is remembered', kiwi.bg === 'rgb(204, 255, 0)' && kiwi.canvas.toLowerCase() === '#ccff00' && kiwi.saved === 'electric-kiwi', JSON.stringify(kiwi));
  await settle(250);
  await shot('20-theme-kiwi');
  await page.locator('#settings-modal .swatch[title="burnt sienna"]').click();
  await page.keyboard.press('Escape');
  await page.evaluate((text) => window.__nodewaves.store.load(JSON.parse(text)), readFileSync('examples/pluck-garden.nodewaves.json', 'utf8'));
  await settle(400);
  await shot('21-theme-sienna');
  await page.click('#settings');
  await page.locator('#settings-modal .swatch[title="night"]').click();
  await page.keyboard.press('Escape');

  // 16e. Recording: what the patch makes, to an MP3 (or a WAV), whatever the volume or mute.
  await page.evaluate(() => {
    const { store, engine, settings } = window.__nodewaves;
    settings.volume = 1;
    engine.setVolume(1);
    store.load({ version: 1, nodes: [{ id: 'out', type: 'output', x: 0, y: 0, params: { gain: 0.5 } }], wires: [], groups: [] });
    const n = store.addNode('sine', -200, 0);
    store.connect(n.id, 'out', 'input');
  });
  await settle(300);
  const decodeFile = (bytes) =>
    page.evaluate(async (b64) => {
      const buf = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
      const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(buf);
      const d = audio.getChannelData(0);
      let sq = 0;
      for (const v of d) sq += v * v;
      return { seconds: audio.duration, rms: Math.sqrt(sq / d.length) };
    }, bytes.toString('base64'));
  await page.click('#record');
  await settle(60);
  check('the record button starts recording and shows the time', await page.locator('#record.recording').count() === 1 && (await page.locator('#record-time.on').count()) === 1);
  await page.waitForTimeout(2000);
  await shot('22-recording');
  const [mp3Download] = await Promise.all([page.waitForEvent('download'), page.click('#record')]);
  const mp3 = readFileSync(await mp3Download.path());
  const mp3Sync = (mp3[0] === 0xff && (mp3[1] & 0xe0) === 0xe0) || mp3.subarray(0, 3).toString() === 'ID3';
  const mp3Heard = await decodeFile(mp3);
  check('stopping saves an MP3 of what played', mp3Download.suggestedFilename().endsWith('.mp3') && mp3Sync && mp3Heard.seconds > 1.6 && mp3Heard.seconds < 2.8 && mp3Heard.rms > 0.02, `${mp3Download.suggestedFilename()}, ${mp3.length} bytes, ${mp3Heard.seconds.toFixed(2)}s, rms ${mp3Heard.rms.toFixed(3)}`);
  await page.click('#settings');
  await page.locator('#settings-modal').getByRole('button', { name: 'wav', exact: true }).click();
  await page.keyboard.press('Escape');
  await settle(260);
  await page.keyboard.press('m');
  await page.keyboard.press('r');
  await page.waitForTimeout(1500);
  const [wavDownload] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('r')]);
  const wav = readFileSync(await wavDownload.path());
  const wavHeard = await decodeFile(wav);
  await page.keyboard.press('m');
  check('R records too, as a WAV when chosen, and muting does not silence the recording', wavDownload.suggestedFilename().endsWith('.wav') && wav.subarray(0, 4).toString() === 'RIFF' && wavHeard.rms > 0.02, `${wavDownload.suggestedFilename()}, ${wavHeard.seconds.toFixed(2)}s, rms ${wavHeard.rms.toFixed(3)}`);
  await page.click('#settings');
  await page.locator('#settings-modal').getByRole('button', { name: 'mp3', exact: true }).click();
  await page.keyboard.press('Escape');
  await settle(260);

  // 16f. Tracing: drop a sound, get a sketch of it made from nodewaves parts.
  await page.evaluate(async () => {
    const sr = 44100;
    const secs = 8.5;
    const ctx = new OfflineAudioContext(1, sr * secs, sr);
    const notes = [57, 60, 62, 64, 67, 64, 62, 60]; // A C D E G E D C, two a second
    for (let b = 0; b < secs * 2; b++) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = 440 * 2 ** ((notes[b % 8] - 69) / 12);
      const g = ctx.createGain();
      const t = b / 2;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.4, t + 0.003);
      g.gain.setTargetAtTime(0, t + 0.003, 0.12);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.5);
    }
    const d = (await ctx.startRendering()).getChannelData(0);
    const ab = new ArrayBuffer(44 + d.length * 2);
    const v = new DataView(ab);
    const w = (o, str) => [...str].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + d.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true);
    v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, d.length * 2, true);
    d.forEach((x, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 32767, true));
    const dt = new DataTransfer();
    dt.items.add(new File([ab], 'test-tune.wav', { type: 'audio/wav' }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  check('dropping a sound starts tracing it', (await page.locator('#trace').isVisible()) && (await page.textContent('#trace')).includes('tracing'));
  await page.waitForFunction(() => window.__nodewaves.library.current?.name.startsWith('trace of'), null, { timeout: 20000 });
  await settle(700);
  const sketch = await page.evaluate(() => {
    const { store } = window.__nodewaves;
    const p = store.patch;
    const steps = p.nodes.find((n) => n.type === 'steps');
    const osc = steps && p.wires.find((w) => w.from === steps.id && w.port === 'freq');
    return { types: p.nodes.map((n) => n.type), rate: steps?.params.rate, wired: !!osc, oscType: osc && p.nodes.find((n) => n.id === osc.to)?.type };
  });
  check('it opens a sketch: a melody on steps driving an oscillator, at the right tempo', sketch.wired && sketch.rate === 2 && sketch.oscType === 'saw', JSON.stringify(sketch));
  check('the comparison card names the original', (await page.textContent('#trace h3')).includes('traced from test tune'));
  await shot('23-traced');
  await page.locator('#trace .chip', { hasText: 'original' }).click();
  await page.waitForTimeout(300);
  // The original is plucked notes; take the loudest of several readings, not one that may land between notes.
  const original = { playing: false, out: 0 };
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(70);
    const r = await page.evaluate(() => ({ playing: window.__nodewaves.engine.referencePlaying, out: window.__nodewaves.engine.finalLevel().rms }));
    original.playing = r.playing;
    original.out = Math.max(original.out, r.out);
  }
  check('original plays the dropped sound in place of the patch', original.playing && original.out > 0.01, JSON.stringify(original));
  await page.locator('#trace .chip', { hasText: 'sketch' }).click();
  check('sketch goes back to the patch', !(await page.evaluate(() => window.__nodewaves.engine.referencePlaying)));
  // Tuning by ear starts by itself; wait for it to finish and say how close it got.
  await page.waitForFunction(() => /tuned by ear|already about|left as you made it/.test(document.querySelector('#trace .trace-tune p')?.textContent ?? ''), null, { timeout: 120000 });
  const tuned = await page.evaluate(() => ({ line: document.querySelector('#trace .trace-tune p').textContent, report: window.__nodewaves.lastTune, canUndo: window.__nodewaves.store.canUndo }));
  check('the sketch is tuned by ear, never ending further away, and the tuning can be undone', tuned.report.after <= tuned.report.before && (!tuned.line.startsWith('tuned') || tuned.canUndo), `${tuned.line} · ${tuned.report.renders} renders`);
  await page.locator('#trace .sheet-x').click();
  check('and × closes the comparison', await page.locator('#trace').isHidden());

  // 16g. The noise recipes example sounds.
  await page.click('#patches');
  await settle(300);
  await page.locator('#patches-modal .orb-item', { hasText: 'noise garden' }).locator('.orb').click();
  await page.waitForTimeout(1200);
  const noisy = await page.evaluate(() => ({ nodes: window.__nodewaves.store.patch.nodes.length, level: window.__nodewaves.engine.level('out') }));
  check('noise garden opens and plays', noisy.nodes === 15 && noisy.level > 0.02, JSON.stringify(noisy));
  await shot('24-noise-garden');

  // 16g0. The speaker's face is the combined wave while there is sound, as tall as it is loud.
  await page.evaluate(() => {
    const { settings, engine, ui } = window.__nodewaves;
    settings.scopes = true;
    settings.volume = 1;
    engine.setVolume(1);
    ui.inspector = null;
  });
  await page.waitForTimeout(900);
  const face = () => page.evaluate(() => window.__nodewaves.speaker());
  const tall = [];
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(80);
    tall.push((await face()).height);
  }
  const loudFace = await face();
  check('with sound playing, the speaker shows the combined wave', loudFace.mix > 0.9 && Math.max(...tall) > 4, `mix ${loudFace.mix.toFixed(2)}, height ${Math.max(...tall).toFixed(1)}`);
  await shot('24a-speaker-wave');
  await page.evaluate(() => window.__nodewaves.engine.setVolume(0.2));
  await page.waitForTimeout(900);
  const quiet = [];
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(80);
    quiet.push((await face()).height);
  }
  check('turning the volume down makes the wave smaller', Math.max(...quiet) < Math.max(...tall) * 0.7, `${Math.max(...tall).toFixed(1)} to ${Math.max(...quiet).toFixed(1)}`);
  await page.evaluate(() => {
    const { engine } = window.__nodewaves;
    engine.setVolume(1);
    engine.setMuted(true);
  });
  await page.waitForTimeout(1500);
  check('muted, the speaker icon comes back', (await face()).mix < 0.1, `mix ${(await face()).mix.toFixed(2)}`);
  await page.evaluate(() => window.__nodewaves.engine.setMuted(false));

  // 16g00. The speaker holds the patch's key and scale.
  await page.evaluate(() => {
    window.__nodewaves.ui.inspector = { kind: 'node', id: 'out', open: null, scroll: 0, focus: null };
  });
  await settle(200);
  const outKinds = await page.evaluate(() => window.__nodewaves.rowKinds());
  check("the speaker's inspector has the patch's key and scale", outKinds.join() === 'param,key,scale', outKinds.join());
  const bassHz = () => page.evaluate(() => window.__nodewaves.store.patch.nodes.find((n) => n.id === 'bass').params.freq);
  const hzBefore = await bassHz();
  const keyRow = await page.evaluate(() => window.__nodewaves.rowCenter(1));
  await page.mouse.click(keyRow.x, keyRow.y);
  const keyed2 = await page.evaluate(() => window.__nodewaves.store.patch.key);
  check('tapping the key moves the whole patch up a semitone', keyed2 === 10 && Math.abs(12 * Math.log2((await bassHz()) / hzBefore) - 1) < 0.01, `key ${keyed2}, ${hzBefore} to ${await bassHz()}`);
  const scaleRow = await page.evaluate(() => window.__nodewaves.rowCenter(2));
  await page.mouse.click(scaleRow.x, scaleRow.y);
  const scaled = await page.evaluate(() => ({ scale: window.__nodewaves.store.patch.scale, steps: window.__nodewaves.store.patch.nodes.find((n) => n.type === 'steps').scale }));
  check('tapping the scale changes it, and the melodies following it', scaled.scale === 'minor' && scaled.steps === 'minor', JSON.stringify(scaled));
  await shot('24a-speaker-key');
  await page.keyboard.press('Meta+z');
  await page.keyboard.press('Meta+z');
  const restored = await page.evaluate(() => ({ key: window.__nodewaves.store.patch.key, scale: window.__nodewaves.store.patch.scale }));
  check('and both undo', restored.key === undefined && restored.scale === undefined && Math.abs((await bassHz()) - hzBefore) < 1e-6, JSON.stringify(restored));

  // 16g'. The instrument shelf: an instrument lands in the open patch as a fold, wired and playing.
  const beforeShelf = await state();
  await page.click('#shelf');
  await settle(500);
  check('the shelf slides out beside the canvas, not as a modal', (await page.locator('#shelf-list.open .shelf-item').count()) >= 12 && !(await page.locator('#patches-modal').isVisible()));
  await page.locator('#shelf-list .shelf-item', { hasText: 'kick' }).click();
  await page.waitForTimeout(900);
  const shelved = await state();
  const kickFold = await page.evaluate(() => {
    const { store, ui } = window.__nodewaves;
    return { id: ui.inspector?.id, name: store.patch.groups.find((g) => g.id === ui.inspector?.id)?.name };
  });
  check(
    'a shelf instrument arrives as a named fold, wired to the speaker, and plays',
    shelved.nodes === beforeShelf.nodes + 2 && shelved.groups === beforeShelf.groups + 1 && shelved.wires === beforeShelf.wires + 3 && kickFold.name === 'kick' && shelved.level > 0.02,
    JSON.stringify({ ...kickFold, nodes: shelved.nodes, level: shelved.level }),
  );
  await shot('24b-shelf');
  // Keeping the selected fold puts it on the shelf under "yours", saved in the browser.
  await page.click('#shelf-list .shelf-keep');
  await page.fill('#shelf-list .shelf-input', 'thud');
  await page.press('#shelf-list .shelf-input', 'Enter');
  await settle(300);
  const keptNow = await page.evaluate(() => ({
    saved: JSON.parse(localStorage.getItem('nodewaves.shelf') ?? '[]').map((k) => k.name),
    fold: window.__nodewaves.store.patch.groups.find((g) => g.id === window.__nodewaves.ui.inspector?.id)?.name,
  }));
  check('a fold can be kept on the shelf under a name', keptNow.saved.join() === 'thud' && keptNow.fold === 'thud' && (await page.locator('#shelf-list .shelf-row', { hasText: 'thud' }).count()) === 1, JSON.stringify(keptNow));
  await page.locator('#shelf-list .shelf-row', { hasText: 'thud' }).locator('.shelf-item').click();
  await settle(300);
  check('and added again from there', (await state()).groups === shelved.groups + 1);
  await page.keyboard.press('Meta+z');
  await shot('24c-shelf-yours');
  await page.keyboard.press('Escape');
  await settle(300);
  check('Esc puts the shelf away', (await page.locator('#shelf-list.open').count()) === 0);

  // 16g''. A fold copies whole, and pastes into another patch with its inside wired the same.
  await page.evaluate((id) => {
    window.__nodewaves.ui.inspector = { kind: 'group', id, open: null, scroll: 0, focus: null };
  }, kickFold.id);
  await page.keyboard.press('Meta+c');
  await page.click('#patches');
  await settle(300);
  await page.click('#patches-modal .orb-new');
  await settle(300);
  await page.mouse.move(CX + 120, CY);
  await page.keyboard.press('Meta+v');
  await page.waitForTimeout(250);
  let pasted = await state();
  check('a copied fold pastes into another patch, inside and all', pasted.nodes === 3 && pasted.groups === 1 && pasted.wires === 2, JSON.stringify(pasted));
  await page.keyboard.press('Meta+v');
  await page.waitForTimeout(250);
  pasted = await state();
  check('and again, as a fresh copy', pasted.nodes === 5 && pasted.groups === 2 && pasted.wires === 4, JSON.stringify(pasted));
  await page.keyboard.press('Meta+z');
  check('each paste is one undo step', (await state()).groups === 1);

  // 16h. Contour: a drawn shape, looping, opens a noise and closes it again.
  await page.evaluate(() => {
    const { store } = window.__nodewaves;
    store.load({ version: 1, nodes: [{ id: 'out', type: 'output', x: 0, y: 0, params: { gain: 0.5 } }], wires: [], groups: [] });
    const shape = store.addNode('contour', -200, 0);
    const noise = store.addNode('noise', -100, 120);
    store.setParam(shape.id, 'time', 1);
    store.setParam(noise.id, 'gain', 1);
    store.connect(shape.id, noise.id, 'gain');
    store.connect(noise.id, 'out', 'input');
  });
  const swell = [];
  for (let i = 0; i < 14; i++) {
    await page.waitForTimeout(90);
    swell.push(await page.evaluate(() => window.__nodewaves.engine.level('out')));
  }
  check('a contour swells a noise up and down over its loop', Math.max(...swell) > 0.2 && Math.min(...swell) < Math.max(...swell) * 0.4, swell.map((v) => v.toFixed(2)).join(' '));
  const contourAt = await page.evaluate(() => {
    const n = window.__nodewaves.store.patch.nodes.find((x) => x.type === 'contour');
    return window.__nodewaves.at(n.x, n.y);
  });
  await page.mouse.click(contourAt.x, contourAt.y);
  await settle(200);
  const from = await page.evaluate(() => window.__nodewaves.curvePoint(0.02, 0.2));
  const to = await page.evaluate(() => window.__nodewaves.curvePoint(0.98, 0.2));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / 12, from.y);
  await page.mouse.up();
  const drawn = await page.evaluate(() => window.__nodewaves.store.patch.nodes.find((x) => x.type === 'contour').curve);
  check('one stroke across a contour redraws its shape', drawn.every((v) => Math.abs(v - 0.2) < 0.06), drawn.slice(0, 6).join(' '));
  await shot('25-contour');
  await page.keyboard.press('Escape');

  // 16b. The speaker guard.
  const guardOn = (sel) => page.locator(sel).isVisible();
  const slam = await page.evaluate(() => {
    const { store, engine, settings } = window.__nodewaves;
    settings.volume = 1;
    engine.setVolume(1);
    engine.tuneGuard(1.5);
    store.load({ version: 1, nodes: [{ id: 'out', type: 'output', x: 0, y: 0, params: { gain: 1 } }], wires: [], groups: [] });
    for (const [i, hz] of [110, 165, 247].entries()) {
      const n = store.addNode('square', -200, -150 + i * 150);
      store.setParam(n.id, 'freq', hz);
      store.setParam(n.id, 'gain', 8);
      store.connect(n.id, 'out', 'input');
    }
  });
  await page.waitForTimeout(1000);
  const hot = await page.evaluate(() => {
    const { engine } = window.__nodewaves;
    return { into: engine.level('out'), out: engine.finalLevel(), reduction: engine.guard.reduction };
  });
  check('a slammed patch is turned down to the loudness cap', hot.into > 0.9 && hot.out.rms <= 0.29 && hot.out.peak <= 0.95 && hot.reduction > 6, `rms ${hot.out.rms.toFixed(3)}, peak ${hot.out.peak.toFixed(3)}, -${hot.reduction.toFixed(1)} dB`);
  await shot('14-redline');
  await page.waitForTimeout(1600);
  await settle(100);
  const cut = await page.evaluate(() => ({ tripped: window.__nodewaves.engine.guard.tripped, out: window.__nodewaves.engine.finalLevel() }));
  check('kept there, it is cut off, and says why', cut.tripped && cut.out.rms < 0.01 && (await guardOn('#guard')) && (await page.textContent('#guard')).includes('sound stopped'), `rms ${cut.out.rms.toFixed(4)}`);
  await shot('15-cut-off');
  const volBefore = await page.evaluate(() => window.__nodewaves.settings.volume);
  await page.locator('#guard .btn', { hasText: 'play quieter' }).click();
  await page.waitForTimeout(500);
  const resumed = await page.evaluate(() => ({ vol: window.__nodewaves.settings.volume, out: window.__nodewaves.engine.finalLevel() }));
  const bannerGone = !(await guardOn('#guard'));
  check('resume quieter brings the sound back at a lower volume', bannerGone && resumed.vol < volBefore && resumed.out.rms > 0.01, `volume ${volBefore} to ${resumed.vol}, banner gone ${bannerGone}, rms ${resumed.out.rms.toFixed(4)}`);

  // An offset (steps wired straight to the speaker) never reaches the speakers as a push on the cone.
  await page.evaluate(() => {
    const { store, engine } = window.__nodewaves;
    engine.tuneGuard(60);
    engine.setVolume(1);
    store.load({ version: 1, nodes: [{ id: 'out', type: 'output', x: 0, y: 0, params: { gain: 0.5 } }], wires: [], groups: [] });
    const st = store.addNode('steps', -200, 0);
    // Never degree 0, which sends exactly nothing: every step is a constant offset.
    for (let i = 0; i < 16; i++) store.setStep(st.id, i, 5);
    store.connect(st.id, 'out', 'input');
  });
  await page.waitForTimeout(1500);
  const dc = await page.evaluate(() => ({ into: window.__nodewaves.engine.level('out'), out: window.__nodewaves.engine.finalLevel() }));
  check('a constant offset is filtered out before the speakers', dc.into > 0.1 && Math.abs(dc.out.mean) < 0.02, `in ${dc.into.toFixed(3)}, out mean ${dc.out.mean.toFixed(4)}`);

  // An invalid signal (what an unstable filter produces) is silenced, the patch rebuilt, and the sound comes back.
  await page.evaluate(() => {
    const { store } = window.__nodewaves;
    store.load({ version: 1, nodes: [{ id: 'out', type: 'output', x: 0, y: 0, params: { gain: 0.5 } }], wires: [], groups: [] });
    const n = store.addNode('sine', -200, 0);
    store.connect(n.id, 'out', 'input');
  });
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const { engine } = window.__nodewaves;
    const poison = engine.ctx.createScriptProcessor(1024, 1, 1);
    poison.onaudioprocess = (e) => e.outputBuffer.getChannelData(0).fill(NaN);
    poison.connect(engine.volume);
    window.__poison = poison;
  });
  await page.waitForTimeout(400);
  const blown = await page.evaluate(() => ({ blowups: window.__nodewaves.engine.guard.blowups, out: window.__nodewaves.engine.finalLevel() }));
  await page.evaluate(() => window.__poison.disconnect());
  await page.waitForTimeout(900);
  const healed = await page.evaluate(() => window.__nodewaves.engine.finalLevel());
  check('an invalid signal is caught and silenced', blown.blowups > 0 && Number.isFinite(blown.out.rms) && blown.out.peak < 0.95, `blowups ${blown.blowups}`);
  check('and the sound comes back once it stops', healed.rms > 0.01, `rms ${healed.rms.toFixed(3)}`);

  // With the guard off, the same slammed patch is not turned down.
  await page.evaluate(() => {
    const { store, engine } = window.__nodewaves;
    engine.setGuard(false);
    store.load({ version: 1, nodes: [{ id: 'out', type: 'output', x: 0, y: 0, params: { gain: 1 } }], wires: [], groups: [] });
    for (const hz of [110, 165, 247]) {
      const n = store.addNode('square', -200, 0);
      store.setParam(n.id, 'freq', hz);
      store.setParam(n.id, 'gain', 8);
      store.connect(n.id, 'out', 'input');
    }
  });
  await page.waitForTimeout(700);
  const unguarded = await page.evaluate(() => window.__nodewaves.engine.finalLevel());
  check('with the guard off, nothing caps the loudness', unguarded.rms > 0.3, `rms ${unguarded.rms.toFixed(3)}`);
  await page.evaluate(() => window.__nodewaves.engine.setGuard(true));

  // 17. A first visit: the tour hands the instrument out a piece at a time.
  const fresh = await browser.newPage({ viewport: { width: W, height: H } });
  fresh.on('pageerror', (e) => errors.push(String(e)));
  fresh.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await fresh.goto(url);
  const tourState = () =>
    fresh.evaluate(() => {
      const { tour, ui, store } = window.__nodewaves;
      return { step: tour.step, finished: tour.finished, types: ui.picker?.types ?? null, nodes: store.patch.nodes.length, wires: store.patch.wires.length };
    });
  const card = () => fresh.locator('#lesson').innerText();
  check('a first visit opens on the first lesson', (await card()).includes('make a sound'));
  check('the card has no lesson counter', !/\d+\s*\/\s*12/.test(await card()));
  const frameA = await fresh.evaluate(() => document.querySelector('#lesson canvas').toDataURL());
  await fresh.waitForTimeout(400);
  const frameB = await fresh.evaluate(() => document.querySelector('#lesson canvas').toDataURL());
  check('a little looping scene plays above the lesson', frameA !== frameB && frameA.length > 2000);
  const gone = (sel) => fresh.locator(sel).evaluate((el) => el.classList.contains('gone'));
  await fresh.waitForTimeout(60);
  check('with the patches menu still locked', await gone('#patches'));
  await fresh.mouse.click(CX - 260, CY);
  let t = await tourState();
  check('the first picker offers only the sine', JSON.stringify(t.types) === '["sine"]', JSON.stringify(t.types));
  await fresh.waitForTimeout(350);
  await fresh.screenshot({ path: `${SHOTS}/12-tour-start.png` });
  const only = await fresh.evaluate(() => window.__nodewaves.tileCenter('sine'));
  await fresh.mouse.click(only.x, only.y);
  await fresh.waitForTimeout(350);
  t = await tourState();
  check('placing it finishes lesson one', t.step === 1 && (await card()).includes('nice'));
  await fresh.screenshot({ path: `${SHOTS}/12-tour-nice.png` });
  await fresh.mouse.move(CX - 260 + 31, CY);
  await fresh.mouse.down();
  for (const [x, y] of line(CX - 260 + 31, CY, CX - 20, CY)) await fresh.mouse.move(x, y);
  await fresh.mouse.up();
  t = await tourState();
  check('wiring it to the speaker finishes lesson two', t.step === 2 && t.wires === 1);
  const slash = line(CX - 130, CY - 70, CX - 126, CY + 70);
  await fresh.mouse.move(...slash[0]);
  await fresh.mouse.down();
  for (const [x, y] of slash.slice(1)) await fresh.mouse.move(x, y);
  await fresh.mouse.up();
  check('cutting works during the tour too', (await tourState()).wires === 0);
  await fresh.keyboard.press('Meta+z');
  check('and undo brings the wire back', (await tourState()).wires === 1);
  await fresh.mouse.click(CX - 260, CY);
  await fresh.keyboard.press('Backspace');
  t = await tourState();
  check('deleting a node works during the tour too', t.nodes === 1 && t.wires === 0);
  await fresh.keyboard.press('Meta+z');
  t = await tourState();
  check('and undo brings it back', t.nodes === 2 && t.wires === 1 && t.step === 2);
  await fresh.mouse.click(CX - 260, CY);
  const freqRow = await fresh.evaluate(() => window.__nodewaves.rowCenter(0));
  await fresh.mouse.move(freqRow.x, freqRow.y);
  await fresh.mouse.down();
  await fresh.mouse.move(freqRow.x + 60, freqRow.y, { steps: 6 });
  await fresh.mouse.up();
  await fresh.keyboard.press('Escape');
  t = await tourState();
  check('sweeping the pitch finishes lesson three', t.step === 3 && (await card()).includes('unlocked'));
  await fresh.waitForTimeout(2800);
  check('then the card moves on to the next lesson', (await card()).includes('wobble'));
  await fresh.mouse.click(CX + 260, CY - 100);
  t = await tourState();
  const marked = await fresh.evaluate(() => [...window.__nodewaves.ui.fresh]);
  check('the picker grows with what was unlocked, marked as new', t.types.join() === 'sine,triangle,saw,square' && marked.length === 3, `${t.types.join()} / new: ${marked.join()}`);
  await fresh.waitForTimeout(350);
  await fresh.screenshot({ path: `${SHOTS}/13-tour-unlocked.png` });
  await fresh.keyboard.press('Escape');
  await fresh.click('#lesson .skip');
  await fresh.waitForTimeout(60);
  t = await tourState();
  const skipped = { finished: t.finished, patches: !(await gone('#patches')), card: await fresh.locator('#lesson').isHidden() };
  check('skipping the tour unlocks everything', skipped.finished && skipped.patches && skipped.card, JSON.stringify(skipped));
  await fresh.click('#settings');
  await fresh.locator('#settings-modal .link', { hasText: 'again' }).click();
  t = await tourState();
  const kept = await fresh.evaluate(() => window.__nodewaves.library.list().length);
  check('the tour can be taken again, on a fresh patch, keeping the old one', t.step === 0 && !t.finished && t.nodes === 1 && kept === 2, `step ${t.step}, ${t.nodes} nodes, ${kept} patches`);
  await fresh.close();

  // 18. A visitor who already had a patch from before the library keeps it, and skips the tour.
  const old = await browser.newPage({ viewport: { width: W, height: H } });
  old.on('pageerror', (e) => errors.push(String(e)));
  // Plant the old-style save from another page on the same site, before the app ever runs.
  await old.goto(new URL('robots.txt', url).href);
  await old.evaluate((text) => localStorage.setItem('nodewaves.patch.v1', text), readFileSync('examples/pluck-garden.nodewaves.json', 'utf8'));
  await old.goto(url);
  const returning = await old.evaluate(() => {
    const { store, tour, library } = window.__nodewaves;
    return { nodes: store.patch.nodes.length, finished: tour.finished, name: library.current?.name };
  });
  check('an existing patch carries over into the library', returning.nodes === 13 && returning.name === 'first sketch' && returning.finished, JSON.stringify(returning));
  await old.close();

  // 19. What visitors get: no debug handle, and assets that load from a subfolder.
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
