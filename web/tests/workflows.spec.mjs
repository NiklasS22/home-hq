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

test('switch provider, name outcomes and reload without losing the handoff', async ({ page }) => {
  const step = page.getByText('Refine ticket', { exact: true });
  await step.click();
  const model = page.getByRole('combobox', { name: 'Model' });
  await expect(model).toHaveValue('Sonnet');
  await page.getByLabel('Provider', { exact: true }).selectOption('Codex');
  await expect(model).toHaveValue('');
  await expect(model.locator('option')).not.toContainText(['Sonnet']);
  await model.selectOption('gpt-6.3-astra');
  await page.getByLabel('Output mode').selectOption('Decision');
  await page.getByLabel('Second output').fill('Clarify');
  await page.getByLabel('Decision question').fill('Is the scope complete?');
  await page.reload();
  await step.click();
  await expect(model).toHaveValue('gpt-6.3-astra');
  await expect(page.getByLabel('Second output')).toHaveValue('Clarify');
  await expect(page.getByLabel('Expected handoff')).toHaveValue(/refined ticket/);
  await page.getByText('Approve scope', { exact: true }).click();
  await expect(page.getByText('Product owner only')).toBeVisible();
});

test('deleting a single arrow keeps both nodes and supports undo', async ({ page }) => {
  const edge = page.locator('.react-flow__edge[data-id="idea-refine"] .react-flow__edge-interaction');
  await edge.click();
  await page.getByTitle('Delete selected').click();
  await expect(edge).toHaveCount(0);
  await expect(page.locator('.wf-step')).toHaveCount(12);
  await page.getByTitle('Undo', { exact: true }).click();
  await expect(edge).toHaveCount(1);
});

test('opening a port clears stale selection and supports keyboard navigation', async ({ page }) => {
  await page.getByText('Refine ticket', { exact: true }).click();
  const output = page.getByRole('button', { name: 'New ticket output 2: Error' });
  await output.press('Enter');
  await expect(page.getByTitle('Delete selected')).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: 'Disconnect' })).toBeDisabled();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menuitem', { name: 'Connect', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTitle('Delete selected')).toBeDisabled();
});

test('output-specific handoff and connections survive a reload', async ({ page }) => {
  await page.getByRole('button', { name: 'Refine ticket output 2: Error' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await page.getByLabel('Output mode').selectOption('Decision');
  await page.getByLabel('Output label').fill('Clarify');
  await page.getByLabel('Handoff for this output').fill('Ask for details');
  await page.getByLabel('Connect existing step').selectOption({ label: 'New ticket' });
  await page.getByLabel('Change destination from New ticket').selectOption({ label: 'Run checks' });
  await page.reload();
  await page.getByRole('button', { name: 'Refine ticket output 2: Clarify' }).click();
  await page.getByRole('menuitem', { name: 'Disconnect' }).click();
  await expect(page.getByLabel('Handoff for this output')).toHaveValue('Ask for details');
  await page.getByRole('button', { name: 'Disconnect Run checks' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(14);
  await page.getByTitle('Undo', { exact: true }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(15);
});

test('adding a destination is undone with its connection and owner gates remain fixed', async ({ page }) => {
  await page.getByRole('button', { name: 'Approve scope output 1: Approve' }).click();
  await page.getByRole('menuitem', { name: 'Add step' }).click();
  await expect(page.getByLabel('Output label')).toHaveCount(0);
  await page.getByRole('complementary').getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(page.locator('.wf-step')).toHaveCount(13);
  await expect(page.locator('.react-flow__edge')).toHaveCount(15);
  await page.getByTitle('Undo', { exact: true }).click();
  await expect(page.locator('.wf-step')).toHaveCount(12);
  await expect(page.locator('.react-flow__edge')).toHaveCount(14);
});
