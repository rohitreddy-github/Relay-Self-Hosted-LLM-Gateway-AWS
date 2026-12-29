import { fileURLToPath } from 'node:url';
import {
  AutoModel,
  AutoTokenizer,
  env,
  mean_pooling,
  type Tensor,
} from '@huggingface/transformers';

const MODEL = 'Xenova/all-MiniLM-L6-v2';
/** Pinned, because a changed model would not match the embeddings that are already stored. */
const REVISION = '751bff37182d3f1213fa05d7196b954e230abad9';
/** The model was trained on texts of up to this length. The rest of a longer text is ignored. */
const MAX_TOKENS = 256;

/** `.models` in the repository, unless the environment names another folder. */
export const defaultModelDir = () =>
  process.env.EMBED_MODEL_DIR || fileURLToPath(new URL('../../../../.models', import.meta.url));

/** Loads the model from disk. Only the build step may download it. */
export async function loadModel(
  modelDir: string,
  options: { allowDownload?: boolean } = {},
): Promise<(text: string) => Promise<Float32Array>> {
  env.cacheDir = modelDir;
  env.allowRemoteModels = options.allowDownload ?? false;
  const [tokenizer, model] = await Promise.all([
    AutoTokenizer.from_pretrained(MODEL, { revision: REVISION }),
    AutoModel.from_pretrained(MODEL, {
      dtype: 'q8',
      revision: REVISION,
      // The worker pool provides the parallelism. More threads per model only compete for cores.
      session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
    }),
  ]);
  return async (text) => {
    const input = tokenizer(text, { truncation: true, max_length: MAX_TOKENS }) as ModelInput;
    const { last_hidden_state: hidden } = (await model(input)) as { last_hidden_state: Tensor };
    const embedding = mean_pooling(hidden, input.attention_mask).normalize(2, -1);
    return Float32Array.from(embedding.data as Float32Array);
  };
}

interface ModelInput {
  input_ids: Tensor;
  attention_mask: Tensor;
}
