import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  timeout: 30000,
  use: {
    ...devices[process.env.TRIPSPLIT_IPHONE ? 'iPhone 13' : 'Pixel 7'],
    browserName: process.env.TRIPSPLIT_WEBKIT ? 'webkit' : 'chromium',
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:3000',
    proxy: process.env.PLAYWRIGHT_PROXY ? { server: process.env.PLAYWRIGHT_PROXY } : undefined,
    launchOptions: process.env.CHROMIUM_PATH && !process.env.TRIPSPLIT_WEBKIT ? { executablePath: process.env.CHROMIUM_PATH } : {}
  },
  webServer: process.env.PLAYWRIGHT_BASE_URL ? undefined : {
    command: 'npm run start -- --hostname 127.0.0.1',
    url: 'http://127.0.0.1:3000',
    reuseExistingServer: !process.env.CI
  }
});
