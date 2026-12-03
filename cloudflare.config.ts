import { defineConfig } from 'cf/config';

// nodewaves is a static site: `pnpm build` writes it to dist/, and
// `cf deploy ./dist` uploads that folder as an assets-only Worker.
export default defineConfig({
  worker: {
    name: 'nodewaves',
    compatibilityDate: '2026-12-01',
    // The public address. Its zone must be on the Cloudflare account that deploys.
    domains: ['nodewaves.layogtima.com'],
  },
});
