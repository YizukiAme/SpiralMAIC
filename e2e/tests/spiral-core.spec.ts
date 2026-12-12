import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

import { test, expect } from '../fixtures/base';
import { seedV032SpiralScenario } from '../fixtures/spiral-scenario';
import { readServerDocument } from '../fixtures/server-seed';

const ACCESSIBILITY_VIEWPORTS = [
  { label: 'desktop', width: 1440, height: 900 },
  { label: 'mobile', width: 390, height: 844 },
] as const;

async function expectNoCriticalOrSeriousViolations(page: Page, surface: string) {
  const originalViewport = page.viewportSize();
  for (const viewport of ACCESSIBILITY_VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const results = await new AxeBuilder({ page })
      // Local `next dev` injects its own shadow-DOM toolbar; production builds do not ship it.
      .exclude('nextjs-portal')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    const blocking = results.violations.filter(
      (violation) => violation.impact === 'critical' || violation.impact === 'serious',
    );
    const blockingDetails = await Promise.all(
      blocking.flatMap((violation) =>
        violation.nodes.map(async (node) => {
          const target = node.target.join(' ');
          const locator = page.locator(target).first();
          const liveHtml = (await locator.count())
            ? await locator.evaluate((element) => element.outerHTML)
            : node.html;
          return `${violation.id} ${target} ${liveHtml.replace(/\s+/g, ' ')}`;
        }),
      ),
    );
    await test.info().attach(`a11y-${surface}-${viewport.label}`, {
      body: JSON.stringify(blocking, null, 2),
      contentType: 'application/json',
    });
    // Keep every violation fatal to the test, but inspect the remaining
    // surfaces in the same browser run so one contrast issue hides no others.
    expect
      .soft(
        blocking,
        `${surface} (${viewport.label}) has blocking accessibility violations:\n${blockingDetails.join('\n')}`,
      )
      .toEqual([]);
  }
  if (originalViewport) await page.setViewportSize(originalViewport);
}

test.describe('Spiral v0.4 core loop', () => {
  test.setTimeout(120_000);
  let scenario: Awaited<ReturnType<typeof seedV032SpiralScenario>>;

  test.beforeEach(async ({ page, mockApi }) => {
    await mockApi.mockRevisitChat();
    await mockApi.mockRevisitJudge();
    scenario = await seedV032SpiralScenario(page);
  });

  test('a short phone viewport keeps Spiral controls and review reachable', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 430 });
    const home = page.getByTestId('home-page');
    await expect(home).toHaveAttribute('data-mobile', 'true');
    const history = page.getByTestId('home-history-open');
    const mode = page.getByRole('switch', { name: 'Spiral mode' });
    await expect(mode).toBeChecked();
    const historyBounds = (await history.boundingBox())!;
    const controlsBounds = (await page.locator('.home-top-controls').boundingBox())!;
    expect(controlsBounds.x).toBeGreaterThanOrEqual(historyBounds.x + historyBounds.width);
    expect(controlsBounds.x + controlsBounds.width).toBeLessThanOrEqual(320);

    const hero = page.locator('.home-hero');
    await hero.hover();
    await page.mouse.wheel(0, 1000);
    const review = page.getByRole('button', { name: 'Review challenge' });
    await expect(review).toBeInViewport();
    await review.click();
    await expect(page.getByRole('button', { name: 'Reverse 1' })).toBeVisible();
    await page.keyboard.press('Escape');

    await history.click();
    await expect(page.getByTestId('home-library-drawer')).toBeVisible();
    await page.getByRole('link', { name: 'Photosynthesis review', exact: true }).click();
    await expect(page.getByTestId('home-library-drawer')).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Reverse 1' })).toBeVisible();
  });

  test('phone Spiral library keeps general settings reachable', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('home-history-open').click();
    const library = page.getByTestId('home-library-drawer');
    const settings = library.getByRole('button', { name: 'All settings', exact: true });
    await expect(settings).toBeInViewport();
    await settings.click();
    await expect(library).not.toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('switch', { name: 'Spiral mode' })).toBeChecked();
  });

  test('phone library can import another course after the first one', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('home-history-open').click();
    const library = page.getByTestId('home-library-drawer');
    await expect(
      library.getByRole('link', { name: 'Photosynthesis review', exact: true }),
    ).toBeVisible();
    const importCourse = library.getByRole('button', { name: 'Import Classroom', exact: true });
    await expect(importCourse).toBeInViewport();
    const chooser = page.waitForEvent('filechooser');
    await importCourse.click();
    const input = (await chooser).element();
    expect(await input.getAttribute('accept')).toBe('.zip');
  });

  test('reads v0.3.2 data and completes Reverse Challenge → report → Study Studio → overtime', async ({
    page,
    mockApi,
  }) => {
    const courseCard = page.getByRole('button', { name: 'Review challenge' });
    await expect(courseCard).toBeVisible();
    await expect(page.locator('[aria-label^="Memory "]')).toBeVisible();
    await expectNoCriticalOrSeriousViolations(page, 'home');

    await courseCard.focus();
    await courseCard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: 'Reverse 1' }).click();
    await page.waitForURL(
      new RegExp(`/classroom/${scenario.stageId}/revisit\\?attempt=${scenario.attemptId}`),
    );
    await expect(page.getByText('Explain photosynthesis', { exact: true }).first()).toBeVisible();
    await expectNoCriticalOrSeriousViolations(page, 'reverse-challenge');

    // Send the shortcut from the classroom after the accessibility scan changes focus.
    const textInputButton = page.getByRole('button', { name: 'Text input', exact: true });
    await textInputButton.press('T');
    const teacherInput = page.getByPlaceholder('Type your message...', { exact: true });
    await expect(teacherInput).toBeVisible();
    await teacherInput.fill(
      'Plants use light to turn water and carbon dioxide into sugar, storing energy chemically.',
    );
    await teacherInput.press('Enter');

    // Once the turn is handed back, the classroom intentionally hides the
    // finished speech bubble but keeps the student's question in the transcript.
    await expect(page.getByText('Could you give one real-world example?')).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(page.getByLabel('Has an unresolved question')).toBeVisible({ timeout: 15_000 });

    await textInputButton.press('T');
    await expect(teacherInput).toBeVisible();
    await teacherInput.fill(
      'For a houseplant, less light usually means less sugar is produced and growth slows.',
    );
    await teacherInput.press('Enter');
    await expect(page.getByText('Passed', { exact: true })).toBeVisible({ timeout: 15_000 });

    await page.getByText('Course complete', { exact: true }).first().click();
    await expect(page.getByRole('heading', { name: 'All challenge pages passed' })).toBeVisible();
    const completionViewport = page.viewportSize();
    await page.setViewportSize({ width: 1280, height: 480 });
    const scrollRegion = page.locator(
      'section[aria-label="Course complete"][tabindex="0"], section[aria-label="Course complete"] [tabindex="0"]',
    );
    await scrollRegion.focus();
    await page.keyboard.press('End');
    await expect(page.getByRole('button', { name: 'Complete challenge' })).toBeInViewport();
    if (completionViewport) await page.setViewportSize(completionViewport);
    await page.getByRole('button', { name: 'Complete challenge' }).click();
    await expect(
      page.getByText('You clearly connected light energy to stored chemical energy.'),
    ).toBeVisible({ timeout: 15_000 });
    await expectNoCriticalOrSeriousViolations(page, 'reverse-report');

    await page.goto('/');
    await expect(courseCard).toBeVisible();
    await expect(page.locator('[aria-label^="Memory "]')).toBeVisible();
    await courseCard.focus();
    await courseCard.press('Enter');
    await expect(
      page.getByText('You clearly connected light energy to stored chemical energy.'),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Study materials' }).click();
    await expect(page.getByRole('heading', { name: 'My study materials' })).toBeVisible();
    await expectNoCriticalOrSeriousViolations(page, 'study-studio');
    await page.getByRole('button', { name: /Photosynthesis study guide/ }).click();
    await page.waitForURL(
      new RegExp(`/classroom/${scenario.stageId}/study/${encodeURIComponent(scenario.artifactId)}`),
    );
    await expect(
      page.getByRole('article').getByRole('heading', { name: 'Photosynthesis study guide' }),
    ).toBeVisible();
    await expect(
      page.getByText('Light energy is stored as chemical energy in sugar.'),
    ).toBeVisible();

    await page.goto(`/classroom/${scenario.stageId}`);
    await expect(
      page.getByTestId('scene-title').filter({ hasText: 'Overtime: photosynthesis at home' }),
    ).toBeVisible();
    await expectNoCriticalOrSeriousViolations(page, 'classroom-with-overtime');

    const overtime = await mockApi.mockSpiralOvertime();
    await page
      .getByTestId('scene-title')
      .filter({ hasText: 'Overtime: photosynthesis at home' })
      .click();
    await page.getByRole('button', { name: 'Next scene', exact: true }).click();
    await expect(page.getByTestId('course-end')).toBeVisible();
    await page.getByRole('button', { name: 'Collapse the dock', exact: true }).click();
    await page.keyboard.press('T');
    const overtimeInput = page.getByPlaceholder('Type your message...', { exact: true });
    await expect(overtimeInput).toBeVisible();
    await expect(overtimeInput).toBeFocused();
    await overtimeInput.fill('Help me design a plant-light experiment.');
    await overtimeInput.press('Enter');
    await expect(page.getByTestId('scene-title').filter({ hasText: overtime.title })).toBeVisible({
      timeout: 30_000,
    });
    expect(overtime.requests.map((request) => request.step)).toEqual([
      'chat',
      'plan',
      'content',
      'actions',
    ]);
    const overtimeConfig = overtime.requests[0].body.config as Record<string, unknown>;
    expect(overtimeConfig.overtimeContext).toEqual({
      stageId: scenario.stageId,
      entry: 'course_complete',
      formal: true,
    });
    const document = await readServerDocument(page, scenario.stageId);
    expect(document?.scenes).toHaveLength(3);
    expect(document?.scenes[2]).toMatchObject({
      title: overtime.title,
      order: 2,
      overtime: {
        sequence: 2,
        teachingMove: 'apply',
        conceptIds: ['photosynthesis'],
        sourceSceneIds: ['source-scene-1'],
      },
    });
    await page.reload();
    await expect(page.getByTestId('scene-title').filter({ hasText: overtime.title })).toBeVisible();
    expect(overtime.requests.map((request) => request.step)).toEqual([
      'chat',
      'plan',
      'content',
      'actions',
    ]);
  });

  test('keeps Demo snapshots and clock local, and clearing them leaves formal challenges', async ({
    page,
  }) => {
    await page.getByRole('button', { name: 'Review challenge' }).click();
    await page.getByRole('button', { name: 'Demo box' }).click();
    await expect(page.getByText('No demo data yet')).toBeVisible();

    const formalDocument = await readServerDocument(page, scenario.stageId);
    expect(formalDocument?.stage.spiralAgentConfigs).toHaveLength(3);
    const snapshot = async () => {
      const response = await page.request.post('/api/spiral/revisit', {
        headers: { origin: new URL(page.url()).origin },
        data: { op: 'snapshotStage', args: { stageId: scenario.stageId } },
      });
      expect(response.ok()).toBe(true);
      return (await response.json()).result;
    };
    const formalRevisit = await snapshot();
    const writes: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'GET') return;
      if (path === '/api/spiral/revisit') {
        const op = request.postDataJSON()?.op as string;
        if (!op.startsWith('get') && !op.startsWith('list') && op !== 'snapshotStage')
          writes.push(op);
      } else if (path.startsWith('/api/persistence/') || path.startsWith('/api/spiral/overtime')) {
        writes.push(`${request.method()} ${path}`);
      }
    });

    await page.getByRole('button', { name: '+1h' }).click();
    await expect(page.getByText(/Reverse 1 · reports 0 · materials 1/)).toBeVisible();
    expect(
      await page.evaluate(async () =>
        (await indexedDB.databases()).some((database) =>
          database.name?.startsWith('SpiralMAIC-Revisit-Demo-'),
        ),
      ),
    ).toBe(true);

    await page.getByRole('button', { name: 'Clear demo data' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Clear demo data' }).click();
    await expect(page.getByText('No demo data yet')).toBeVisible();
    await page.getByRole('button', { name: 'Reverse Challenge' }).click();
    await expect(page.getByRole('button', { name: 'Reverse 1' })).toBeVisible();
    expect(await readServerDocument(page, scenario.stageId)).toEqual(formalDocument);
    expect(await snapshot()).toEqual(formalRevisit);
    expect(writes).toEqual([]);
  });
});
