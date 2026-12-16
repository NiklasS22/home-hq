// Issues a new one-time setup code for the first-run page and prints it on stdout (nothing else goes there).
// Any earlier code stops working. Exit code 2 once Home HQ has an admin: codes are no longer issued then.
//   node src/cli/setup-code.js                                  (DATA_DIR as for the server)
//   docker compose exec api node src/cli/setup-code.js          (Docker)
import { loadBootstrap } from '../config/bootstrap.js';
import { FirstRunStore } from '../firstRun.js';

const store = new FirstRunStore({ dataDir: loadBootstrap().dataDir });
try {
  process.stdout.write(`${await store.issue()}\n`);
} catch (e) {
  process.stderr.write(`${e.message}\n`);
  process.exitCode = (await store.completed()) ? 2 : 1;
}
