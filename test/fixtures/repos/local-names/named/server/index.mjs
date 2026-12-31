import http from 'node:http';
import { register } from 'vulcan/lib/local-names/app.mjs';

const server = http.createServer((req, res) => res.end('ok'));
// A fixed port is a setting, never the default: PORT unset means port 0.
const port = process.env.PORT ? Number(process.env.PORT) : 0;
server.listen(port, '127.0.0.1', () => register('widget', server, { tailnet: 'identity' }));
