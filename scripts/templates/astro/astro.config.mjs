// @ts-check
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';

// https://docs.astro.build/en/reference/configuration-reference/
export default defineConfig({
  // Production origin: canonical URLs, sitemap and robots.txt use it (ship/checklist).
  site: '{{site}}',
  integrations: [sitemap()],
  vite: { plugins: [tailwindcss()] },
});
