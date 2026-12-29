import type { ProviderView } from '@relay/shared';
import { expect, test, type Page } from '@playwright/test';
import { Admin, controlMock, GATEWAY_URL, resetMock, waitFor } from '../lib/stack.ts';
import { signIn } from './sign-in.ts';

const QUESTION = 'Why do earthquakes happen?';
const name = `e2e-${Date.now()}`;

let admin: Admin;

test.beforeAll(async () => {
  admin = await Admin.signIn();
});

test.afterAll(async () => {
  await resetMock('mock-a');
  const teams = await admin.call<{ id: string; name: string }[]>('/teams');
  const team = teams.find((item) => item.name === name);
  if (team) await admin.deleteTeam(team.id);
});

const open = (page: Page, link: string) =>
  page.getByRole('link', { name: link, exact: true }).click();

/** Sends the question and returns the newest answer, once it is complete. */
async function ask(page: Page) {
  const answers = page.getByRole('article');
  const before = await answers.count();
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(answers).toHaveCount(before + 1);
  const answer = answers.first();
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
  return answer;
}

const detail = (label: string, value: string | RegExp) => ({ label, value });
async function expectDetail(
  answer: Awaited<ReturnType<typeof ask>>,
  { label, value }: ReturnType<typeof detail>,
) {
  const term = answer
    .locator('div')
    .filter({ has: answer.page().getByText(label, { exact: true }) });
  await expect(term.locator('dd').first()).toHaveText(value);
}

test('a key is created, used, helped by the caches and a second provider, and revoked', async ({
  page,
}) => {
  await signIn(page);
  let secret = '';

  await test.step('create a team and a key', async () => {
    await open(page, 'Teams');
    await page.getByRole('button', { name: 'Create team' }).click();
    const team = page.getByRole('dialog');
    await team.getByLabel('Name').fill(name);
    await team.getByRole('button', { name: 'Create team' }).click();
    await expect(page.getByRole('row').filter({ hasText: name })).toBeVisible();

    await open(page, 'Keys');
    await page.getByRole('button', { name: 'Create key' }).click();
    const key = page.getByRole('dialog');
    await key.getByLabel('Name').fill(name);
    await key.getByLabel('Team').selectOption(name);
    await key.getByRole('button', { name: 'Create key' }).click();
    secret = await page.getByTestId('new-key').innerText();
    expect(secret).toMatch(/^rk_live_/);
    await page.getByRole('button', { name: 'Try it in the playground' }).click();
  });

  await test.step('the caches answer repeated and reworded questions', async () => {
    await page.getByLabel('Route').selectOption('relay/fast');
    await page.getByLabel('Question').fill(QUESTION);
    const first = await ask(page);
    await expectDetail(first, detail('Cache', 'none'));
    await expectDetail(first, detail('Answered by', /^mock-/));
    await expect(first.getByText('Wait for first token')).toBeVisible();

    await expectDetail(await ask(page), detail('Cache', 'exact'));

    await page.getByLabel('Paraphrase it').check();
    await expectDetail(await ask(page), detail('Cache', 'semantic'));
    await page.getByLabel('Paraphrase it').uncheck();
  });

  await test.step('the requests and the savings are shown', async () => {
    await open(page, 'Requests');
    await page.getByLabel('Team').selectOption(name);
    // The log is written in batches, so the last request may be missing at first.
    await expect(async () => {
      await page.getByRole('button', { name: 'Refresh' }).click();
      await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(3, {
        timeout: 1000,
      });
    }).toPass({ timeout: 15_000 });
    await open(page, 'Overview');
    await expect(page.getByText('Saved by cache')).toBeVisible();
    await expect(page.locator('div', { hasText: /^Saved by cache/ }).last()).not.toHaveText(/\$0$/);
  });

  await test.step('mock-b answers while mock-a is down', async () => {
    await controlMock('mock-a', { down: true });
    // The seed keeps these questions out of the caches.
    await waitFor(async () => {
      const response = await fetch(`${GATEWAY_URL}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` },
        body: JSON.stringify({
          model: 'relay/fast',
          seed: 1,
          max_tokens: 1,
          messages: [{ role: 'user', content: QUESTION }],
        }),
      });
      expect(response.status).toBe(200);
      const providers = await admin.call<ProviderView[]>('/providers');
      return providers.find((provider) => provider.name === 'mock-a')?.circuit === 'open';
    }, 30_000);

    await open(page, 'Playground');
    await page.getByLabel('Route').selectOption('relay/fast');
    await page.getByLabel('Question').fill('Which river is the longest in Peru?');
    await expectDetail(await ask(page), detail('Answered by', 'mock-b'));

    await open(page, 'Providers');
    const mockA = page.locator('section').filter({ hasText: /^mock-a/ });
    await expect(mockA.getByText('Paused').first()).toBeVisible();
  });

  await test.step('a revoked key is refused', async () => {
    await open(page, 'Keys');
    await page
      .getByRole('row')
      .filter({ hasText: name })
      .getByRole('button', { name: 'Revoke' })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Revoke key' }).click();
    await expect(page.getByText('Key revoked')).toBeVisible();

    await open(page, 'Playground');
    const answer = await ask(page);
    await expect(answer.getByRole('alert')).toHaveText(/unknown or has been revoked/);
  });
});
