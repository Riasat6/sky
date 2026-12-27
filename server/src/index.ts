import { loadConfig } from './config.js';
import { createSkyServer } from './app.js';

const config = loadConfig();
const app = createSkyServer(config);

app.listen(config.port).then((port) => {
  console.log(`Sky server listening on http://localhost:${port}`);
});

const shutdown = () => {
  void app.close().then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
