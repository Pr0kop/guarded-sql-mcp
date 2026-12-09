import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['eval/**/*.eval.ts'],
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['test/setup-parser.ts'],
    fileParallelism: false,
    testTimeout: 60000,
    ...(process.env.GITHUB_ACTIONS === 'true'
      ? { reporters: ['default', ['github-actions', { displayAnnotations: false }]] }
      : {}),
  },
});
