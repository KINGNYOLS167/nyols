import { startServer } from './static';

const port = Number(process.env.PORT ?? 8787);
const server = await startServer({ port });
console.log(`Starmane is running at http://localhost:${server.port}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void server.close().then(() => process.exit(0)));
}
