// Renders the icons and the social preview image into public/.
// The preview is a screenshot of the real app playing the example patch.
// Run `pnpm build` first, then `pnpm images`, then build again to include them.

import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const BG = '#0b1015';
const LINE = '#cfe0e6';
const AUDIO = '#5ef0c0';

const server = await preview({ preview: { port: 4319, strictPort: false }, logLevel: 'silent' });
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required'],
});

/** The mark: a node with a wave in it. `inset` shrinks it, for maskable icons' safe zone. */
const mark = (size, { radius, inset }) => `
  <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32">
    <rect width="32" height="32" rx="${radius}" fill="${BG}"/>
    <g transform="translate(16 16) scale(${inset}) translate(-16 -16)">
      <circle cx="16" cy="16" r="10" fill="none" stroke="${LINE}" stroke-width="1.6"/>
      <path d="M9 16c2.3-7 4.7-7 7 0s4.7 7 7 0" fill="none" stroke="${AUDIO}" stroke-width="1.6" stroke-linecap="round"/>
    </g>
  </svg>`;

try {
  // --- icons ---
  const icons = [
    ['icon-192.png', 192, { radius: 7, inset: 1 }, true],
    ['icon-512.png', 512, { radius: 7, inset: 1 }, true],
    // Full-bleed with the mark inside the safe zone, so any mask shape works.
    ['icon-maskable-512.png', 512, { radius: 0, inset: 0.72 }, false],
    // iOS rounds the corners itself and does not support transparency.
    ['apple-touch-icon.png', 180, { radius: 0, inset: 0.86 }, false],
  ];
  for (const [file, size, shape, transparent] of icons) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<body style="margin:0;background:${transparent ? 'transparent' : BG}">${mark(size, shape)}</body>`);
    await page.screenshot({ path: `public/${file}`, omitBackground: transparent });
    await page.close();
    console.log(`wrote public/${file}`);
  }

  // --- social preview, 1200 x 630 ---
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.goto(`${server.resolvedUrls.local[0]}?debug`);
  await page.mouse.click(600, 600); // wakes the audio so the wires move
  await page.keyboard.press('Escape');
  const patch = readFileSync('examples/pluck-garden.nodewaves.json', 'utf8');
  await page.evaluate((text) => {
    const dt = new DataTransfer();
    dt.items.add(new File([text], 'patch.json', { type: 'application/json' }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, patch);
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    // Frame the patch on the right, leaving the left for the title.
    window.__nodewaves.ui.cam = { k: 0.74, x: 250, y: 18 };
    window.__nodewaves.ui.toast = null;
    document.querySelectorAll('.chrome').forEach((el) => el.remove());
    const title = document.createElement('div');
    title.innerHTML = `
      <div style="font:600 76px ui-monospace,'SF Mono',Menlo,monospace;letter-spacing:-2px;color:#cfe0e6">nodewaves</div>
      <div style="font:400 27px ui-monospace,'SF Mono',Menlo,monospace;color:#5ef0c0;margin-top:14px">a synth you sketch</div>
      <div style="font:400 19px ui-monospace,'SF Mono',Menlo,monospace;color:rgba(207,224,230,.6);margin-top:26px;line-height:1.5">tap to add a sound<br>drag to wire it<br>listen</div>`;
    title.style.cssText = 'position:fixed;left:64px;top:50%;transform:translateY(-50%);z-index:2';
    const scrim = document.createElement('div');
    scrim.style.cssText =
      'position:fixed;inset:0;z-index:1;pointer-events:none;background:linear-gradient(90deg,#0b1015 0%,rgba(11,16,21,.92) 30%,rgba(11,16,21,0) 52%)';
    document.body.append(scrim, title);
  });
  // Let a few beats pass so pulses, melodies and echoes are all visibly alive.
  await page.waitForTimeout(2300);
  await page.screenshot({ path: 'public/og.png' });
  console.log('wrote public/og.png');
} finally {
  await browser.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
