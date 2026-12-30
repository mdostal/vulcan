// Starts a named app, reports its name and port on stdout, then waits to be killed.
import http from 'node:http';
import { startLocalApp } from '../../../lib/local-names/app.mjs';

const server = http.createServer((req, res) => res.end('crashing-app\n'));
const app = await startLocalApp(server, {
  name: process.argv[2],
  dir: process.argv[3],
  frontDoor: false
});
process.stdout.write(`${JSON.stringify({ name: app.name, port: app.port })}\n`);
setInterval(() => {}, 1000);
