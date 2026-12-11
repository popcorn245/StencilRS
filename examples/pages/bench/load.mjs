// A worker of the load generator (bench.mjs): keep-alive connections that each ask, read the answer and ask again, for `ms`.
// Records, per request, the time to the first byte of the body and to its end.
import { Agent, request } from 'node:http';
import { parentPort, workerData } from 'node:worker_threads';

const { port, path, headers, connections, ms } = workerData;
const agent = new Agent({ keepAlive: true, maxSockets: connections });
const ttfb = [];
const total = [];
let bytes = 0;
const end = performance.now() + ms;
const one = () =>
  new Promise((resolve) => {
    const t0 = performance.now();
    let first = 0;
    request({ agent, host: '127.0.0.1', port, path, headers }, (res) => {
      res.on('data', (c) => {
        if (!first) first = performance.now() - t0;
        bytes += c.length;
      });
      res.on('end', () => {
        ttfb.push(first);
        total.push(performance.now() - t0);
        resolve();
      });
    })
      .on('error', resolve)
      .end();
  });
const lane = async () => {
  while (performance.now() < end) await one();
};
await Promise.all(Array.from({ length: connections }, lane));
agent.destroy();
parentPort.postMessage({ ttfb, total, bytes });
