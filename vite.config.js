import { defineConfig } from 'vite';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url)), API = 'http://127.0.0.1:8787';
/** Starts the API server with the dev server, and restarts it when .env changes, so one command runs everything. */
function api() {
  let child = null, timer = null, closing = false;
  const up = () => fetch(API + '/api/health', { signal: AbortSignal.timeout(2500) }).then((r) => r.ok, () => false);
  const start = async (log) => {
    if (await up()) return log.info('  API server already running on :8787');
    if (closing) return;
    child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: '8787' }, stdio: ['ignore', 'inherit', 'inherit'] });
  };
  const stop = () => { if (child) child.kill(); child = null; };
  return {
    name: 'gev-api', apply: 'serve',
    configureServer(server) {
      const log = server.config.logger;
      start(log); process.once('exit', stop);
      server.httpServer?.once('close', () => { closing = true; stop(); });
      const env = [ROOT + '.env', ROOT + '.env.local']; server.watcher.add(env);
      const changed = (f) => { if (!env.includes(f) || !child) return; clearTimeout(timer); timer = setTimeout(() => { log.info('  .env changed: restarting the API server'); const old = child; child = null; old.once('exit', () => start(log)); old.kill(); }, 200); };
      server.watcher.on('add', changed); server.watcher.on('change', changed);
    },
  };
}
// relative addresses, so the built page also opens from a subfolder
export default defineConfig({ base: './', plugins: [api()], server: { proxy: { '/api': API } } });
