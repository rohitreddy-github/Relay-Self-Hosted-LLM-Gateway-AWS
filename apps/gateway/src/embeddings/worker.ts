import { parentPort, workerData } from 'node:worker_threads';
import type * as Model from './model.js';

export interface EmbedJob {
  id: number;
  text: string;
}
export type EmbedReply =
  | { type: 'ready' }
  | { type: 'result'; id: number; embedding: Float32Array<ArrayBuffer> }
  | { type: 'failed'; id: number; message: string };

const { modelDir, modelModule } = workerData as { modelDir: string; modelModule: string };
const { loadModel } = (await import(modelModule)) as typeof Model;
const embed = await loadModel(modelDir);
// The first run is several times slower than the following ones.
await embed('warm up');

const reply = (message: EmbedReply, transfer: ArrayBuffer[] = []) =>
  parentPort?.postMessage(message, transfer);

parentPort?.on('message', ({ id, text }: EmbedJob) => {
  embed(text).then(
    (result) => {
      const embedding = new Float32Array(result);
      reply({ type: 'result', id, embedding }, [embedding.buffer]);
    },
    (error: unknown) => reply({ type: 'failed', id, message: String(error) }),
  );
});
reply({ type: 'ready' });
