import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./tests/setup.js'],
    testTimeout: 30000,
    hookTimeout: 120000,
    fileParallelism: false,
    env: { JWT_SECRET: 'test-secret', NODE_ENV: 'test', ML_URL: '' },
  },
});
