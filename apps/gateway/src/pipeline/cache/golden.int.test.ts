import { pino } from 'pino';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { DEFAULT_SEMANTIC_THRESHOLD } from '../../config.js';
import { LocalEmbedder } from '../../embeddings/local.js';
import { defaultModelDir } from '../../embeddings/model.js';
import { sameCriticalTokens } from './guard.js';
import { canonicalText } from './request.js';

const embedder = new LocalEmbedder({
  workers: 1,
  modelDir: defaultModelDir(),
  logger: pino({ level: 'silent' }),
});
beforeAll(() => embedder.start());
afterAll(() => embedder.close());

const similarity = async (a: string, b: string) => {
  const [left, right] = await Promise.all([embedder.embed(a), embedder.embed(b)]);
  return left.reduce((sum, value, index) => sum + value * (right[index] ?? 0), 0);
};
const isHit = async (a: string, b: string) => {
  const [left, right] = [canonicalText(a), canonicalText(b)];
  return (
    sameCriticalTokens(left, right) && (await similarity(left, right)) >= DEFAULT_SEMANTIC_THRESHOLD
  );
};

it.each([
  ['Book a train from Pune to Nagpur', 'Book a train from Nagpur to Pune'],
  ['Convert 5 miles to kilometres', 'Convert 5 kilometres to miles'],
  ['Convert JSON to CSV', 'Convert CSV to JSON'],
  ['Cast a float to a string in Go', 'Cast a string to a float in Go'],
  ['Is iron heavier than copper?', 'Is copper heavier than iron?'],
  ['How do I reverse a string in Python?', 'How do I reverse a string in Java?'],
  ['Write a loop in C', 'Write a loop in C#'],
  ['What is the capital of Spain?', 'What is the capital of Portugal?'],
  ['Who won the World Cup in 2010?', 'Who won the World Cup in 2006?'],
  ['What is 18% of 450?', 'What is 28% of 450?'],
  ['What is 2.5 plus 4?', 'What is 25 plus 4?'],
  ['Refund for order 77120', 'Refund for order 77210'],
  ['Can I return this within 14 days?', 'Can I return this within 40 days?'],
  ['Which snakes are venomous?', 'Which snakes are not venomous?'],
  ['Is this medicine safe in pregnancy?', "Isn't this medicine safe in pregnancy?"],
  ['Cook pasta with garlic', 'Cook pasta without garlic'],
  ['Delete all my files', 'Delete all my files except photos'],
  ['How do I enable dark mode?', 'How do I disable dark mode?'],
  ['How do I encrypt a file?', 'How do I decrypt a file?'],
  ['Sort the list in ascending order', 'Sort the list in descending order'],
  ['Find the maximum of an array', 'Find the minimum of an array'],
  ['Should I eat before a workout?', 'Should I eat after a workout?'],
  ['What are the pros of remote work?', 'What are the cons of remote work?'],
  ['How tall is the tower in metres?', 'How tall is the tower in feet?'],
  ['What does ₹500 buy?', 'What does $500 buy?'],
  ['How many zeros are in a lakh?', 'How many zeros are in a crore?'],
  ['What does "affect" mean?', 'What does "effect" mean?'],
  ['What does readFile return?', 'What does writeFile return?'],
  ['What belongs in tsconfig.json?', 'What belongs in package.json?'],
  ['How do I open an account?', 'How do I close an account?'],
])('does not confuse %j with %j', async (a, b) => {
  expect(await isHit(a, b)).toBe(false);
  expect(await isHit(b, a)).toBe(false);
});

it('still accepts paraphrases', async () => {
  expect(await isHit('What is the capital of France?', "Which city is France's capital?")).toBe(
    true,
  );
});
