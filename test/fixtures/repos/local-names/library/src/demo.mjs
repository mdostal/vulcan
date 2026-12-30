import http from 'node:http';
http.createServer((req, res) => res.end('demo')).listen(8080);
