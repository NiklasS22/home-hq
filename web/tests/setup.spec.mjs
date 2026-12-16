import { test, expect } from '@playwright/test';

test('an older server falls back to preview data in development', async ({ page }) => {
  await page.goto('/tests/app.html#setup');
  await expect(page.getByText('Setup checklist')).toBeVisible();
  await expect(page.getByText('Preview data').first()).toBeVisible();
});

test('a link by another id opens the matching integration', async ({ page }) => {
  await page.goto('/tests/app.html#setup/integration/zigbee');
  await expect(page).toHaveURL(/#setup\/integration\/zigbee2mqtt$/);
  await expect(page.getByRole('heading', { name: /Zigbee2MQTT/ })).toBeVisible();
});

test('unconfigured cards point to the integration that fixes them', async ({ page }) => {
  await page.goto('/tests/app.html?server=new#');
  await expect(page.getByText('GitHub is not connected')).toHaveCount(2);
  await page.getByRole('link', { name: 'Set up' }).first().click();
  await expect(page).toHaveURL(/#setup\/integration\/github$/);
});

test('validation explains the problem and a failed test shows the reason', async ({ page }) => {
  await page.goto('/tests/app.html?server=new#setup/integration/github');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Please fill this in.')).toHaveCount(2);
  await page.getByPlaceholder('owner/name').fill('example/home-hq');
  await page.getByLabel('Access token').fill('fixture-value');
  await page.getByRole('button', { name: /Test connection/ }).click();
  await expect(page.getByText('Connection failed')).toBeVisible();
});
