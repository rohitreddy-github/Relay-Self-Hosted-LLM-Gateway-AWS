import { defaultModelDir, loadModel } from './model.js';

const directory = defaultModelDir();
const embed = await loadModel(directory, { allowDownload: true });
await embed('warm up');
console.log(`Embedding model is ready in ${directory}`);
