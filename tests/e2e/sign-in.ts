import type { Page } from '@playwright/test';
import { ADMIN, forgetSignIns } from '../lib/stack.ts';

export async function signIn(page: Page): Promise<void> {
  forgetSignIns();
  await page.goto('/');
  await page.getByLabel('Email').fill(ADMIN.email);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Overview' }).waitFor();
}
