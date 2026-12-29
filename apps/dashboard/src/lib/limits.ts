import type { LimitValues } from '../components/forms.js';
import { inputToMicro, inputToNumber, microToInput } from './format.js';

interface Limits {
  rpmLimit: number | null;
  tpmLimit: number | null;
  dailyBudgetMicro: number | null;
  monthlyBudgetMicro: number | null;
}

export const toLimitValues = (limits?: Limits): LimitValues => ({
  rpm: String(limits?.rpmLimit ?? ''),
  tpm: String(limits?.tpmLimit ?? ''),
  daily: microToInput(limits?.dailyBudgetMicro ?? null),
  monthly: microToInput(limits?.monthlyBudgetMicro ?? null),
});

export const fromLimitValues = ({ rpm, tpm, daily, monthly }: LimitValues): Limits => ({
  rpmLimit: inputToNumber(rpm),
  tpmLimit: inputToNumber(tpm),
  dailyBudgetMicro: inputToMicro(daily),
  monthlyBudgetMicro: inputToMicro(monthly),
});
