import { describe, expect, it } from 'vitest';
import { sameCriticalTokens } from './guard.js';

describe('sameCriticalTokens', () => {
  it.each([
    ['What is the capital of France?', "Which city is France's capital?"],
    ['Paris weather today', 'What is the weather in Paris today?'],
    ['How do I reverse a list in python?', 'Reverse a list in Python'],
    ['Is ₹1,000 enough?', 'Would 1000 rupees be enough?'],
    ['Return an item within five days', 'Can I return it after up to 5 days?'],
    ['Meals without sugar', 'Meals with no sugar'],
    ["Why doesn't my card work?", 'Why does my card not work?'],
    ['What does "idempotent" mean?', 'Explain the word idempotent'],
    ['Fix `user_id` in config.json', 'config.json: how to fix user_id?'],
    ['I want to know what C++ is', 'What is C++?'],
    ["I'm locked out, what now?", 'I am locked out. What should I do?'],
    ['No change here. Thanks', 'Thanks, there is no change here'],
    ['भारत की राजधानी क्या है?', 'भारत की राजधानी क्या है'],
    ['one more question', 'another question'],
    ['Convert 10 km to miles', 'How many miles are 10 kilometres?'],
    ['Is 5kg too heavy?', 'Is 5 kilograms too heavy?'],
    ['What does $20 buy?', 'What can 20 dollars buy?'],
    ['Get to Mysuru from Bengaluru', 'How to get from Bengaluru to Mysuru'],
    ['Delete a file', 'Remove a file'],
    ['Convert text to a number', 'Turn text into a number'],
    ['Turn on the enabled feature', 'Turn on the feature'],
  ])('accepts %j and %j', (a, b) => {
    expect(sameCriticalTokens(a, b)).toBe(true);
    expect(sameCriticalTokens(b, a)).toBe(true);
  });

  it.each([
    ['another country', 'What is the capital of France?', 'What is the capital of Germany?'],
    ['another name first', 'Paris weather today', 'What is the weather in Rome today?'],
    ['another year', 'Who won the election in 2019?', 'Who won the election in 2020?'],
    ['another amount', 'Convert 1,500 rupees', 'Convert 15,000 rupees'],
    ['a decimal', 'What is 2.5 times 4?', 'What is 25 times 4?'],
    ['a number word', 'Refund within five days?', 'Refund within seven days?'],
    ['an extra number', 'Top movies', 'Top 10 movies'],
    ['a negation', 'Is it safe to eat raw eggs?', 'Is it not safe to eat raw eggs?'],
    ['a contraction', 'Why does it start?', "Why doesn't it start?"],
    ['an exclusion', 'Delete all files', 'Delete all files except logs'],
    ['another language', 'Sort a list in Python', 'Sort a list in Java'],
    ['similar languages', 'Read a file in C', 'Read a file in C++'],
    ['C and C#', 'Read a file in C#', 'Read a file in C'],
    ['another quoted word', 'What does "affect" mean?', 'What does "effect" mean?'],
    ['another variable', 'What is user_id for?', 'What is user_name for?'],
    ['another function', 'How does parseInt work?', 'How does parseFloat work?'],
    ['another file', 'What is in package.json?', 'What is in tsconfig.json?'],
    ['another call', 'What does open() do?', 'What does close() do?'],
    ['another placeholder', 'Write to ⟦EMAIL_1⟧', 'Write to ⟦EMAIL_2⟧'],
    ['other Hindi words', 'भारत की राजधानी क्या है?', 'नेपाल की राजधानी क्या है?'],
    ['the opposite direction', 'Fly from Delhi to Mumbai', 'Fly from Mumbai to Delhi'],
    ['swapped types', 'Convert a string to an integer', 'Convert an integer to a string'],
    ['a swapped comparison', 'Is gold heavier than lead?', 'Is lead heavier than gold?'],
    ['the opposite action', 'How do I enable dark mode?', 'How do I disable dark mode?'],
    ['the opposite end', 'Find the largest value', 'Find the smallest value'],
    ['another unit', 'Is 5 km far?', 'Is 5 miles far?'],
    ['a missing unit', 'How tall is it in feet?', 'How tall is it?'],
    ['another currency', 'What does $20 buy?', 'What does €20 buy?'],
    ['an extra name', 'Trains to Pune', 'Trains to Pune from Mumbai'],
  ])('rejects %s', (_name, a, b) => {
    expect(sameCriticalTokens(a, b)).toBe(false);
    expect(sameCriticalTokens(b, a)).toBe(false);
  });

  it('stays fast for long texts', () => {
    const text = `${'Some Name, 12.5 and user_id "quoted" '.repeat(3000)}`;
    const startedAt = performance.now();
    expect(sameCriticalTokens(text, `${text} x`)).toBe(true);
    expect(performance.now() - startedAt).toBeLessThan(500);
  });
});
