import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative base so the build works on GitHub Pages and when opened from any path.
  base: './',
  test: { environment: 'jsdom' },
});
