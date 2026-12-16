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

test('the Zigbee guide offers an opt-in network search that fills in the address', async ({ page }) => {
  await page.goto('/tests/app.html#setup/integration/zigbee2mqtt');
  await page.getByRole('button', { name: /Find it on your network/ }).click();
  await expect(page.getByLabel('This PC (localhost)')).toBeVisible();
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('button', { name: 'Use this' }).click();
  await expect(page.getByPlaceholder('http://192.168.1.30:8080')).toHaveValue('http://192.168.1.30:8081');
});

test('connected Zigbee without devices leads into Register device', async ({ page }) => {
  await page.goto('/tests/app.html?zigbee=connected#devices');
  await expect(page.getByText('Pair your first device')).toBeVisible();
  await page.goto('/tests/app.html?zigbee=connected#devices/register');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page).toHaveURL(/#devices$/);
});
