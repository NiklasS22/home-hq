import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/workflows.html');
  await expect(page.locator('.wf-step')).toHaveCount(12);
  await expect(page.locator('.react-flow__edge')).toHaveCount(14);
});

test('both outputs can be connected, undone and restored', async ({ page }) => {
  const edges = page.locator('.react-flow__edge');
  for (const [port, target] of [[1, 'ci'], [0, 'build']]) {
    const source = page.locator('[data-id="idea"] .source[data-handleid="' + port + '"]');
    const end = page.locator('[data-id="' + target + '"] .target');
    await source.dragTo(end, { steps: 15 });
  }
  await expect(edges).toHaveCount(16);
  await page.getByTitle('Undo', { exact: true }).click();
  await expect(edges).toHaveCount(15);
  await page.getByTitle('Redo', { exact: true }).click();
  await page.reload();
  await expect(edges).toHaveCount(16);
});

test('configuration survives resize, maximize and reload', async ({ page }) => {
  await page.getByText('Refine ticket', { exact: true }).click();
  await page.getByLabel('Step name').fill('Ticket planning');
  const bar = await page.locator('.wf-resize').boundingBox();
  await page.mouse.move(bar.x + 5, bar.y + 80);
  await page.mouse.down();
  await page.mouse.move(bar.x - 110, bar.y + 80, { steps: 8 });
  await page.mouse.up();
  expect((await page.locator('.wf-panel').boundingBox()).width).toBeGreaterThan(420);
  await page.getByTitle('Maximize panel').click();
  await expect(page.getByTitle('Restore panel')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Ticket planning', { exact: true })).toBeVisible();
});

test('zoom, fit and fullscreen', async ({ page }) => {
  await page.getByTitle('Reset zoom').click();
  await expect(page.getByTitle('Reset zoom')).toHaveText('100%');
  await page.getByTitle('Zoom in').click();
  await expect(page.getByTitle('Reset zoom')).not.toHaveText('100%');
  await page.getByTitle('Fit view').click();
  await page.getByTitle('Fullscreen', { exact: true }).click();
  await page.getByTitle('Exit fullscreen').click();
  await expect(page.getByTitle('Fullscreen', { exact: true })).toBeVisible();
});

test('deleting a step removes its links, undo restores them', async ({ page }) => {
  await page.getByText('Approve scope', { exact: true }).click();
  await page.getByTitle('Delete selected').click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(11);
  await page.getByTitle('Undo', { exact: true }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(14);
});

test('invalid import preserves the draft', async ({ page }) => {
  await page.locator('input[type=file]').setInputFiles({
    name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{"nodes":[null],"edges":[]}'),
  });
  await expect(page.locator('.wf-bar [role=status]')).toContainText('Draft unchanged');
  await expect(page.locator('.wf-step')).toHaveCount(12);
});
