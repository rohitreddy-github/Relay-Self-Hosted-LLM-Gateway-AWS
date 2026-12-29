import { mergeConfig } from 'vitest/config';
import shared from '../../vitest.shared.js';

/** One worker, because every in-process database takes several hundred megabytes. */
export default mergeConfig(shared, { test: { maxWorkers: 1 } });
