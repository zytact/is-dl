#!/usr/bin/env node
import { connect, createServer } from 'node:net';

const [target, listen = '0'] = process.argv.slice(2);
if (!target) {
  process.stderr.write('Usage: relay.mjs <target port> [listen port]\n');
  process.exit(2);
}

const server = createServer((client) => {
  const upstream = connect(Number(target), '127.0.0.1');
  client.pipe(upstream).pipe(client);
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
});

server.listen(Number(listen), '127.0.0.1', () => {
  process.stdout.write(`${server.address().port}\n`);
});

process.on('SIGTERM', () => process.exit(0));
