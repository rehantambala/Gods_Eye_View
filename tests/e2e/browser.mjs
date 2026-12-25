// Shared browser launcher for the end-to-end tests.
// Order: CHROME_PATH, then the usual Chrome/Chromium locations, then @sparticuz/chromium if installed (Linux CI).
import { existsSync } from 'node:fs';
const SYSTEM = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'];
export async function launch() {
  const puppeteer = (await import('puppeteer-core')).default;
  let executablePath = process.env.CHROME_PATH || SYSTEM.find(existsSync);
  // GEV_GPU=metal (macOS), d3d11 or gl draws on the real graphics card: much faster than the software default used in CI
  const gpu = process.env.GEV_GPU;
  let args = [...(gpu ? ['--use-gl=angle', `--use-angle=${gpu}`, '--enable-gpu'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--no-sandbox', '--autoplay-policy=no-user-gesture-required'];
  if (!executablePath) {
    try { const c = (await import('@sparticuz/chromium')).default; executablePath = await c.executablePath(); args = [...c.args, ...args]; } catch { /* not installed */ }
  }
  if (!executablePath) throw new Error('No Chrome or Chromium found. Install Chrome or set CHROME_PATH to its executable.');
  return puppeteer.launch({ executablePath, args, headless: true, protocolTimeout: 300000 });
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(page, fn, timeout = 30000, arg) {
  const t = Date.now();
  while (Date.now() - t < timeout) { if (await page.evaluate(fn, arg)) return true; await sleep(200); }
  throw new Error('Timed out waiting for ' + fn.toString().slice(0, 120));
}
