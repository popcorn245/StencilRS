// Child process of bench.mjs: the example's Express app (both routes), listening on a port.
//   node server.mjs <dist> <port>
import { createApp } from '../server.mjs';

const [dir, port] = process.argv.slice(2);
const app = await createApp({ dir });
app.listen(Number(port), '127.0.0.1', () => console.log('listening'));
