import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { signIn } from './sign-in.ts';

const PAGES = [
  'Overview',
  'Requests',
  'Playground',
  'Keys',
  'Teams',
  'Providers',
  'Routes',
  'Cache',
  'Settings',
];

for (const theme of ['Dark', 'Light']) {
  test(`no page has accessibility problems or scrolls sideways, ${theme}`, async ({ page }) => {
    await signIn(page);
    await page.goto('/settings');
    await page.getByRole('combobox', { name: 'Theme' }).selectOption(theme);
    for (const name of PAGES) {
      await page.getByRole('link', { name, exact: true }).click();
      await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => {
        // The overview keeps a connection open for live traffic.
      });
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map(({ id, nodes }) => [name, id, nodes[0]?.html])).toEqual([]);

      const size = page.viewportSize()!;
      await page.setViewportSize({ width: 390, height: 800 });
      // Charts are drawn again shortly after the size has changed.
      await expect
        .poll(() => page.evaluate('document.documentElement.scrollWidth - innerWidth'), {
          message: `${name} at 390 pixels`,
        })
        .toBeLessThanOrEqual(0);
      await page.setViewportSize(size);
    }
  });
}
