import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://qr.pshashank.com.np',
  output: 'static',
  build: { format: 'directory' },
  compressHTML: true
});
