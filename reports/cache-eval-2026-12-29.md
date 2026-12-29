# Semantic cache evaluation, 2026-12-29

Environment: local, Intel(R) Core(TM) Ultra 7 155H, Node 24.18.0. Model: all-MiniLM-L6-v2 (q8), running inside the gateway.

![Hit rates by threshold](./cache-eval-2026-12-29.svg)

## Result at the default threshold of 0.89

| Pairs            | Paraphrases found  | False hits on near-misses | Without the guard | False hits on unrelated pairs |
| ---------------- | ------------------ | ------------------------- | ----------------- | ----------------------------- |
| Development half | 72.0% (90 of 125)  | 0.8% (1 of 125)           | 12.8% (16 of 125) | 0.0% (0 of 50)                |
| Held-out half    | 72.0% (90 of 125)  | 0.8% (1 of 125)           | 16.0% (20 of 125) | 0.0% (0 of 50)                |
| All              | 72.0% (180 of 250) | 0.8% (2 of 250)           | 14.4% (36 of 250) | 0.0% (0 of 100)               |

The 95% confidence interval for the false-hit rate on held-out near-misses is 0.1% to 4.4%.

The lowest threshold with a false-hit rate of at most 1% is 0.88 on the development half, 0.89 on the held-out half and 0.89 on all pairs.

## Method

- The data set has 600 pairs of short questions, written for this evaluation. They are not real traffic.
- Near-misses differ in one detail that changes the answer, such as a name, a number or a negation. They are much more frequent here than in real traffic, so the false-hit rate is not the share of wrong answers that users would see.
- The guard was adjusted using only the development half. The threshold that this half suggested, 0.88, gave 1.6% false hits on the held-out half and missed the target of 1%. The default was therefore raised to 0.89. This means the held-out half had a say in the threshold, but not in the guard.
- The same author wrote the pairs and the guard, so new kinds of near-misses can behave worse than these numbers suggest.

## Held-out half, all thresholds

| Threshold      | Paraphrases, guard | Paraphrases, no guard | Near-misses, guard | Near-misses, no guard | Unrelated, guard | Unrelated, no guard |
| -------------- | ------------------ | --------------------- | ------------------ | --------------------- | ---------------- | ------------------- |
| 0.80           | 92.8%              | 94.4%                 | 7.2%               | 36.0%                 | 0.0%             | 0.0%                |
| 0.81           | 92.8%              | 94.4%                 | 5.6%               | 33.6%                 | 0.0%             | 0.0%                |
| 0.82           | 92.8%              | 94.4%                 | 4.8%               | 32.0%                 | 0.0%             | 0.0%                |
| 0.83           | 92.0%              | 93.6%                 | 4.8%               | 29.6%                 | 0.0%             | 0.0%                |
| 0.84           | 88.8%              | 90.4%                 | 3.2%               | 25.6%                 | 0.0%             | 0.0%                |
| 0.85           | 84.8%              | 86.4%                 | 2.4%               | 22.4%                 | 0.0%             | 0.0%                |
| 0.86           | 82.4%              | 84.0%                 | 1.6%               | 20.0%                 | 0.0%             | 0.0%                |
| 0.87           | 79.2%              | 80.0%                 | 1.6%               | 19.2%                 | 0.0%             | 0.0%                |
| 0.88           | 76.0%              | 76.8%                 | 1.6%               | 18.4%                 | 0.0%             | 0.0%                |
| 0.89 (default) | 72.0%              | 72.8%                 | 0.8%               | 16.0%                 | 0.0%             | 0.0%                |
| 0.90           | 65.6%              | 65.6%                 | 0.8%               | 13.6%                 | 0.0%             | 0.0%                |
| 0.91           | 56.8%              | 56.8%                 | 0.0%               | 12.0%                 | 0.0%             | 0.0%                |
| 0.92           | 49.6%              | 49.6%                 | 0.0%               | 10.4%                 | 0.0%             | 0.0%                |
| 0.93           | 42.4%              | 42.4%                 | 0.0%               | 7.2%                  | 0.0%             | 0.0%                |
| 0.94           | 35.2%              | 35.2%                 | 0.0%               | 5.6%                  | 0.0%             | 0.0%                |
| 0.95           | 26.4%              | 26.4%                 | 0.0%               | 5.6%                  | 0.0%             | 0.0%                |
| 0.96           | 15.2%              | 15.2%                 | 0.0%               | 3.2%                  | 0.0%             | 0.0%                |
| 0.97           | 9.6%               | 9.6%                  | 0.0%               | 3.2%                  | 0.0%             | 0.0%                |
| 0.98           | 3.2%               | 3.2%                  | 0.0%               | 2.4%                  | 0.0%             | 0.0%                |
| 0.99           | 0.0%               | 0.0%                  | 0.0%               | 1.6%                  | 0.0%             | 0.0%                |

## Development half, all thresholds

| Threshold      | Paraphrases, guard | Paraphrases, no guard | Near-misses, guard | Near-misses, no guard | Unrelated, guard | Unrelated, no guard |
| -------------- | ------------------ | --------------------- | ------------------ | --------------------- | ---------------- | ------------------- |
| 0.80           | 92.8%              | 94.4%                 | 5.6%               | 36.8%                 | 0.0%             | 0.0%                |
| 0.81           | 92.0%              | 93.6%                 | 4.8%               | 33.6%                 | 0.0%             | 0.0%                |
| 0.82           | 90.4%              | 92.0%                 | 4.0%               | 30.4%                 | 0.0%             | 0.0%                |
| 0.83           | 89.6%              | 91.2%                 | 3.2%               | 27.2%                 | 0.0%             | 0.0%                |
| 0.84           | 88.0%              | 89.6%                 | 3.2%               | 25.6%                 | 0.0%             | 0.0%                |
| 0.85           | 86.4%              | 87.2%                 | 2.4%               | 23.2%                 | 0.0%             | 0.0%                |
| 0.86           | 82.4%              | 83.2%                 | 2.4%               | 21.6%                 | 0.0%             | 0.0%                |
| 0.87           | 81.6%              | 82.4%                 | 1.6%               | 17.6%                 | 0.0%             | 0.0%                |
| 0.88           | 77.6%              | 78.4%                 | 0.8%               | 14.4%                 | 0.0%             | 0.0%                |
| 0.89 (default) | 72.0%              | 72.8%                 | 0.8%               | 12.8%                 | 0.0%             | 0.0%                |
| 0.90           | 68.0%              | 68.8%                 | 0.8%               | 12.0%                 | 0.0%             | 0.0%                |
| 0.91           | 63.2%              | 63.2%                 | 0.0%               | 8.0%                  | 0.0%             | 0.0%                |
| 0.92           | 58.4%              | 58.4%                 | 0.0%               | 8.0%                  | 0.0%             | 0.0%                |
| 0.93           | 47.2%              | 47.2%                 | 0.0%               | 8.0%                  | 0.0%             | 0.0%                |
| 0.94           | 37.6%              | 37.6%                 | 0.0%               | 7.2%                  | 0.0%             | 0.0%                |
| 0.95           | 28.8%              | 28.8%                 | 0.0%               | 6.4%                  | 0.0%             | 0.0%                |
| 0.96           | 19.2%              | 19.2%                 | 0.0%               | 4.0%                  | 0.0%             | 0.0%                |
| 0.97           | 8.0%               | 8.0%                  | 0.0%               | 4.0%                  | 0.0%             | 0.0%                |
| 0.98           | 2.4%               | 2.4%                  | 0.0%               | 2.4%                  | 0.0%             | 0.0%                |
| 0.99           | 0.0%               | 0.0%                  | 0.0%               | 1.6%                  | 0.0%             | 0.0%                |

## False hits at the default threshold

- 0.907: "Who wrote the Indian national anthem?" / "Who wrote the Indian national song?"
- 0.904: "How do I use a discount code?" / "How do I get a discount code?"

## Paraphrases that only the guard rejects

- 0.901: "Who wrote the Indian national anthem?" / "Who is the author of India's national anthem?"
- 0.900: "How do I multiply two matrices?" / "What is the way to multiply matrices?"
