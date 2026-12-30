import http from 'node:http';
import { register } from 'vulcan/lib/local-names/app.mjs';

const server = http.createServer((req, res) => res.end('ok'));
// listens on 127.0.0.1, not 127 or any other number
server.listen(process.env.PORT || 3000, '127.0.0.1', () => register('widget', server));
