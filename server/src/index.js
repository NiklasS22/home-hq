// Home HQ API entry point: reads the bootstrap configuration, builds the app (app.js) and listens.
import { createApp } from './app.js';
import { integrationEnv, loadBootstrap } from './config/bootstrap.js';

// Time and level on every line, so the Monitoring tab can sort and filter api.log / api.err.log.
for (const [method, level] of [['log', 'INFO'], ['info', 'INFO'], ['warn', 'WARN'], ['error', 'ERROR']]) {
  const original = console[method].bind(console);
  console[method] = (...args) => original(new Date().toISOString(), level, ...args);
}

const config = loadBootstrap();
const server = await createApp({ config, env: integrationEnv() });

const http = server.app.listen(config.port, config.host, () => {
  console.log(`api listening on ${config.host ?? ''}:${config.port}`);
  console.log(`  issuer    ${server.issuer}`);
  console.log(`  workspace ${config.workspaceDir}`);
  console.log(`  data      ${config.dataDir}`);
  server.start().catch((e) => console.error('[app] start failed:', e.message));
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    http.close();
    server.stop().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  });
}
