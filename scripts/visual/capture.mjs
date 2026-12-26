import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const APP_URL = process.env.VISUAL_APP_URL || 'http://localhost:3100';
const MOCK_URL = process.env.VISUAL_MOCK_URL || 'http://127.0.0.1:18081';
const OUT_DIR = path.resolve(process.cwd(), 'artifacts/visual-audit');

const COMPLAINT_SCOPE = '22222222-2222-4222-8222-222222222222';
const COMPLAINT_REPORT_1 = '11111111-1111-4111-8111-111111111111';
const COMPLAINT_REPORT_2 = '44444444-4444-4444-8444-444444444444';
const COMPLAINT_NOTICE = '12345678-1234-3234-8234-123456789abc';

async function loadPlaywright() {
  const nodePaths = (process.env.NODE_PATH || '/tmp/pw/node_modules').split(path.delimiter).filter(Boolean);
  for (const base of nodePaths) {
    for (const entry of ['index.mjs', 'index.js']) {
      const candidate = path.join(base, 'playwright', entry);
      if (fs.existsSync(candidate)) {
        const mod = await import(pathToFileURL(candidate).href);
        return mod.default ?? mod;
      }
    }
  }
  const mod = await import('playwright');
  return mod.default ?? mod;
}

async function setScenario(scenario) {
  const response = await fetch(`${MOCK_URL}/__scenario`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenario }),
  });
  if (!response.ok) {
    throw new Error(`Failed to switch mock scenario to ${scenario}: HTTP ${response.status}`);
  }
}

function assertNonceCsp(csp, label) {
  if (!csp) {
    throw new Error(`[${label}] Missing Content-Security-Policy header`);
  }
  const scriptDirectives = csp
    .split(';')
    .map((part) => part.trim().split(/\s+/).filter(Boolean))
    .filter((tokens) => tokens[0]?.toLowerCase() === 'script-src');
  if (scriptDirectives.length !== 1) {
    throw new Error(`[${label}] Expected exactly one script-src directive in CSP: ${csp}`);
  }
  const tokens = scriptDirectives[0].slice(1);
  const nonces = tokens.filter((token) => /^'nonce-[A-Za-z0-9+/=]+'$/.test(token));
  if (nonces.length !== 1) {
    throw new Error(`[${label}] Expected a single nonce in script-src: ${csp}`);
  }
  if (!tokens.includes("'strict-dynamic'")) {
    throw new Error(`[${label}] Missing 'strict-dynamic' in script-src: ${csp}`);
  }
  if (tokens.includes("'unsafe-inline'")) {
    throw new Error(`[${label}] Forbidden 'unsafe-inline' in script-src: ${csp}`);
  }
  return nonces[0];
}

async function waitUntil(page, predicate, timeoutMs = 15_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page.evaluate(predicate)) return;
    await page.waitForTimeout(50);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

async function waitForImages(page) {
  await page.evaluate(() => {
    for (const img of document.images) {
      if (img.loading === 'lazy') {
        img.loading = 'eager';
      }
    }
  });
  await waitUntil(page, () => [...document.images].every((img) => img.complete), 15_000, 'images to load');
}

async function assertVisualInvariants(page, name) {
  await waitForImages(page);
  const report = await page.evaluate(() => {
    const brokenImages = [...document.images]
      .filter((img) => img.naturalWidth === 0)
      .map((img) => img.getAttribute('src') || '(no src)');
    const doc = document.documentElement;
    return {
      brokenImages,
      imageCount: document.images.length,
      scrollWidth: doc.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  if (report.brokenImages.length > 0) {
    throw new Error(`[${name}] Broken images detected: ${report.brokenImages.join(', ')}`);
  }
  if (report.scrollWidth > report.innerWidth + 1) {
    throw new Error(`[${name}] Horizontal overflow detected: scrollWidth=${report.scrollWidth} > innerWidth=${report.innerWidth}`);
  }
  return report;
}

async function createAuditedContext(browser, viewport) {
  const context = await browser.newContext({
    viewport,
    colorScheme: 'dark',
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  let expectedStatusPrefix = null;

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (expectedStatusPrefix && text.includes(expectedStatusPrefix)) return;
    consoleErrors.push(text);
  });

  return {
    context,
    page,
    setExpectedHttpError(statusText) {
      expectedStatusPrefix = statusText;
    },
    assertNoErrors(label) {
      if (pageErrors.length > 0) {
        throw new Error(`[${label}] Uncaught pageerror(s): ${pageErrors.join(' | ')}`);
      }
      if (consoleErrors.length > 0) {
        throw new Error(`[${label}] Unexpected console.error(s): ${consoleErrors.join(' | ')}`);
      }
    },
  };
}

async function login(page) {
  await page.goto(APP_URL, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', 'operator@kiramanga.me');
  await page.fill('input[type="password"]', 'visual-audit-pass');
  await page.click('button:has-text("Open studio")');
  await page.waitForSelector('.admin-shell', { timeout: 15_000 });
  await page.waitForSelector('.welcome-panel', { timeout: 15_000 });
}

async function assertManagerListScrollable(page, name) {
  const report = await page.evaluate(() => {
    const manager = document.querySelector('.manager-list');
    const list = document.querySelector('.manager-list .entity-list');
    if (!manager || !list) return null;
    const managerStyle = getComputedStyle(manager);
    const listStyle = getComputedStyle(list);
    return {
      managerDisplay: managerStyle.display,
      managerDirection: managerStyle.flexDirection,
      listOverflowY: listStyle.overflowY,
      listClientHeight: list.clientHeight,
      listScrollHeight: list.scrollHeight,
      rowCount: list.querySelectorAll('.source-row, .entity-row').length,
    };
  });
  if (!report) {
    throw new Error(`[${name}] Expected .manager-list .entity-list to be rendered`);
  }
  if (report.rowCount < 8) {
    throw new Error(`[${name}] Expected >= 8 items in .manager-list, got ${report.rowCount}`);
  }
  if (report.managerDisplay !== 'flex' || report.managerDirection !== 'column') {
    throw new Error(`[${name}] Expected .manager-list flex column, got ${report.managerDisplay}/${report.managerDirection}`);
  }
  if (!['auto', 'scroll'].includes(report.listOverflowY) || report.listScrollHeight <= report.listClientHeight) {
    throw new Error(`[${name}] Expected .entity-list to scroll vertically (overflowY=${report.listOverflowY}, clientHeight=${report.listClientHeight}, scrollHeight=${report.listScrollHeight})`);
  }
}

async function navigate(page, label) {
  const menuButton = page.locator('button[aria-label="Open navigation"]');
  const useDrawer = await menuButton.isVisible();
  if (useDrawer) {
    await menuButton.click();
    await page.waitForSelector('.sidebar.sidebar-open', { timeout: 5_000 });
  }
  await page.locator('.sidebar nav button', { has: page.locator('strong', { hasText: label }) }).click();
  if (useDrawer) {
    await waitUntil(page, () => !document.querySelector('.sidebar.sidebar-open'), 5_000, 'sidebar closed');
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const pw = await loadPlaywright();
  const browser = await pw.chromium.launch({ headless: true });
  const manifest = [];

  async function capture(session, name, options = {}) {
    const { fullPage = true, viewport = '1440x900', route = '/' } = options;
    if (fullPage) {
      await session.page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
    }
    const metrics = await assertVisualInvariants(session.page, name);
    session.assertNoErrors(name);
    const filename = `${name}.png`;
    await session.page.screenshot({
      path: path.join(OUT_DIR, filename),
      fullPage,
      animations: 'disabled',
    });
    manifest.push({
      name,
      file: filename,
      viewport,
      route,
      fullPage,
      imageCount: metrics.imageCount,
      scrollWidth: metrics.scrollWidth,
      innerWidth: metrics.innerWidth,
    });
    console.log(`Captured ${filename} (${viewport}, imgs=${metrics.imageCount}, overflow=${metrics.scrollWidth}/${metrics.innerWidth})`);
  }

  try {
    await setScenario('populated');

    // 1. Desktop unauthenticated screens: Login default, Login error, 404 + CSP & manifest fail-closed checks
    {
      const desktop = await createAuditedContext(browser, { width: 1440, height: 900 });
      const { page } = desktop;
      const homeResponse = await page.goto(APP_URL, { waitUntil: 'networkidle' });
      const homeNonce = assertNonceCsp(homeResponse?.headers()['content-security-policy'], 'GET /');
      await page.waitForSelector('.login-card', { timeout: 15_000 });
      await capture(desktop, '01-login-default-desktop', { route: '/' });

      const unauthManifest = await fetch(`${APP_URL}/api/catalog/manifest`, { redirect: 'manual' });
      if (unauthManifest.status !== 401) {
        throw new Error(`Expected unauthenticated /api/catalog/manifest to return HTTP 401, got ${unauthManifest.status}`);
      }

      desktop.setExpectedHttpError('status of 401');
      await page.fill('input[type="email"]', 'operator@kiramanga.me');
      await page.fill('input[type="password"]', 'wrong-password');
      await page.click('button:has-text("Open studio")');
      await page.waitForSelector('.form-error', { timeout: 10_000 });
      await capture(desktop, '02-login-error-desktop', { route: '/' });
      desktop.setExpectedHttpError(null);

      desktop.setExpectedHttpError('status of 404');
      const notFoundResponse = await page.goto(`${APP_URL}/does-not-exist`, { waitUntil: 'networkidle' });
      const notFoundNonce = assertNonceCsp(notFoundResponse?.headers()['content-security-policy'], 'GET /does-not-exist');
      if (homeNonce === notFoundNonce) {
        throw new Error(`Expected distinct CSP nonces across / and /does-not-exist, got identical ${homeNonce}`);
      }
      await page.waitForSelector('.not-found-panel', { timeout: 10_000 });
      await capture(desktop, '03-not-found-desktop', { route: '/does-not-exist' });
      desktop.setExpectedHttpError(null);
      await desktop.context.close();
    }

    // 2. Desktop authenticated workspace: 100% of views, modals, sub-views, populated + empty
    {
      const desktop = await createAuditedContext(browser, { width: 1440, height: 900 });
      const { page } = desktop;
      await setScenario('populated');
      await login(page);

      const manifestHref = await page.locator('a[aria-label="View live catalog"]').getAttribute('href');
      if (!manifestHref || !manifestHref.startsWith('/api/catalog/manifest?sessionGeneration=')) {
        throw new Error(`Expected authenticated live catalog link with sessionGeneration, got ${manifestHref}`);
      }
      const authManifest = await desktop.context.request.get(`${APP_URL}${manifestHref}`);
      if (authManifest.status() !== 200) {
        throw new Error(`Expected authenticated ${manifestHref} to return HTTP 200, got ${authManifest.status()}`);
      }
      const authManifestType = authManifest.headers()['content-type'] || '';
      if (!authManifestType.toLowerCase().includes('application/json')) {
        throw new Error(`Expected authenticated ${manifestHref} JSON content-type, got ${authManifestType}`);
      }
      const authManifestBody = await authManifest.json();
      if (!authManifestBody || !Array.isArray(authManifestBody.sources)) {
        throw new Error(`Expected authenticated ${manifestHref} to return JSON with a sources array`);
      }

      // Overview (populated)
      await capture(desktop, '04-overview-populated-desktop', { route: '#overview' });

      // Sources (populated + Source Draft Editor w/ validation & preview + StepUpDialog)
      await navigate(page, 'Sources');
      await page.waitForSelector('.source-kpis', { timeout: 15_000 });
      await page.waitForSelector('.revision-list article', { timeout: 15_000 });
      await capture(desktop, '05-sources-populated-desktop', { route: '#sources' });

      await page.click('button:has-text("Edit selected source")');
      await page.waitForSelector('[role="dialog"][aria-label="Source draft editor"]', { timeout: 15_000 });
      await page.click('[role="dialog"] button:has-text("Validate")');
      await page.waitForSelector('.validation-panel', { timeout: 10_000 });
      await page.fill('.source-editor-grid aside textarea', '<div class="series"><a href="/series/solo-leveling">Solo Leveling</a></div>');
      await page.click('button:has-text("Run shared-engine preview")');
      await page.waitForSelector('.preview-output', { timeout: 10_000 });
      await capture(desktop, '06-sources-editor-validation-preview-desktop', { route: '#sources/editor', fullPage: false });
      await page.click('button[aria-label="Close editor"]');
      await waitUntil(page, () => !document.querySelector('[aria-label="Source draft editor"]'), 5_000, 'source editor closed');

      await page.click('.mode-switch button:has-text("Disabled")');
      await page.waitForSelector('[role="dialog"][aria-label="Confirm protected action"]', { timeout: 10_000 });
      await capture(desktop, '07-step-up-dialog-desktop', { route: '#sources/step-up', fullPage: false });
      await page.click('[role="dialog"] button:has-text("Cancel")');
      await waitUntil(page, () => !document.querySelector('[aria-label="Confirm protected action"]'), 5_000, 'step-up closed');

      // Changesets (open + applied)
      await navigate(page, 'Changesets');
      await page.waitForSelector('.source-row', { timeout: 15_000 });
      await page.click('.source-row:has-text("September Arabic Sources Refresh")');
      await page.waitForSelector('.changeset-form', { timeout: 10_000 });
      await capture(desktop, '08-changesets-open-desktop', { route: '#changesets/open' });

      await page.click('.source-row:has-text("Disable Unreachable English Mirror")');
      await page.waitForSelector('.detail-hero h3:has-text("Disable Unreachable English Mirror")', { timeout: 10_000 });
      await capture(desktop, '09-changesets-applied-desktop', { route: '#changesets/applied' });

      // Audit (populated)
      await navigate(page, 'Audit history');
      await page.waitForSelector('.audit-table article', { timeout: 15_000 });
      await capture(desktop, '10-audit-populated-desktop', { route: '#audit' });

      // Tutorials (populated w/ RTL Arabic + Create modal + full-screen Editor across 4 sections)
      await navigate(page, 'Tutorials');
      await page.waitForSelector('.tutorial-revisions article', { timeout: 15_000 });
      await capture(desktop, '11-tutorials-populated-desktop', { route: '#tutorials' });

      await page.click('button:has-text("New tutorial")');
      await page.waitForSelector('[role="dialog"][aria-label="Create a tutorial"]', { timeout: 10_000 });
      await capture(desktop, '12-tutorials-create-modal-desktop', { route: '#tutorials/create', fullPage: false });
      await page.click('[role="dialog"] .modal-card button[aria-label="Close dialog"]');
      await waitUntil(page, () => !document.querySelector('[aria-label="Create a tutorial"]'), 5_000, 'create tutorial closed');

      await page.click('button:has-text("Create revision")');
      await page.waitForSelector('[role="dialog"][aria-label^="Tutorial revision editor"]', { timeout: 15_000 });
      await capture(desktop, '13-tutorial-editor-01-essentials-desktop', { route: '#tutorials/editor/essentials', fullPage: false });

      await page.click('.editor-nav button:has-text("Summary")');
      await page.evaluate(() => {
        const target = document.querySelector('.editor-content #summary');
        target?.scrollIntoView({ behavior: 'instant', block: 'start' });
      });
      await capture(desktop, '14-tutorial-editor-02-summary-desktop', { route: '#tutorials/editor/summary', fullPage: false });

      await page.click('.editor-nav button:has-text("Cover media")');
      await page.evaluate(() => {
        const target = document.querySelector('.editor-content #cover');
        target?.scrollIntoView({ behavior: 'instant', block: 'start' });
      });
      await capture(desktop, '15-tutorial-editor-03-cover-desktop', { route: '#tutorials/editor/cover', fullPage: false });

      await page.click('.editor-nav button:has-text("Guide steps")');
      await page.evaluate(() => {
        const target = document.querySelector('.editor-content #steps');
        target?.scrollIntoView({ behavior: 'instant', block: 'start' });
      });
      await capture(desktop, '16-tutorial-editor-04-steps-desktop', { route: '#tutorials/editor/steps', fullPage: false });

      await page.click('button[aria-label="Close editor"]');
      await waitUntil(page, () => !document.querySelector('[aria-label^="Tutorial revision editor"]'), 5_000, 'tutorial editor closed');

      // Categories (populated w/ RTL Arabic + Create modal + New Revision modal)
      await navigate(page, 'Categories');
      await page.waitForSelector('.revision-list article', { timeout: 15_000 });
      await capture(desktop, '17-categories-populated-desktop', { route: '#categories' });

      await page.click('button:has-text("New category")');
      await page.waitForSelector('[role="dialog"][aria-label="Create a category"]', { timeout: 10_000 });
      await capture(desktop, '18-categories-create-modal-desktop', { route: '#categories/create', fullPage: false });
      await page.click('[role="dialog"] .modal-card button[aria-label="Close dialog"]');
      await waitUntil(page, () => !document.querySelector('[aria-label="Create a category"]'), 5_000, 'create category closed');

      await page.click('button:has-text("New revision")');
      await page.waitForSelector('[role="dialog"][aria-label^="New revision for"]', { timeout: 10_000 });
      await capture(desktop, '19-categories-revision-modal-desktop', { route: '#categories/revision', fullPage: false });
      await page.click('[role="dialog"] .modal-card button[aria-label="Close dialog"]');
      await waitUntil(page, () => !document.querySelector('[aria-label^="New revision for"]'), 5_000, 'category revision closed');

      // Media (populated 4-col grid with real PNGs)
      await navigate(page, 'Media');
      await page.waitForSelector('.media-grid .media-card img', { timeout: 15_000 });
      await capture(desktop, '20-media-populated-desktop', { route: '#media' });

      // Complaints (lookup + search results + stats + loaded REPORT detail + editors + NOTICE detail + retained batch panel)
      await navigate(page, 'Complaints');
      await page.waitForSelector('input[name="dataScopeId"]', { timeout: 15_000 });
      await page.fill('input[name="dataScopeId"]', COMPLAINT_SCOPE);
      await capture(desktop, '21-complaints-lookup-desktop', { route: '#complaints' });

      await page.click('button:has-text("Search complaints")');
      await page.waitForSelector('[aria-label="Complaint search results"]', { timeout: 15_000 });
      await page.click('button:has-text("Load scope statistics")');
      await page.waitForSelector('[aria-label="Complaint statistics result"]', { timeout: 15_000 });
      await capture(desktop, '22-complaints-search-and-stats-desktop', { route: '#complaints/search-stats' });

      await page.click(`button:has-text("Open detail for ${COMPLAINT_REPORT_1}")`);
      await page.waitForSelector('article[aria-label="Complaint detail result"]', { timeout: 15_000 });
      await page.waitForSelector('[aria-label="Complaint content editor"]', { timeout: 15_000 });
      await page.waitForSelector('[aria-label="Complaint moderation editor"]', { timeout: 15_000 });
      await capture(desktop, '23-complaints-report-detail-and-editors-desktop', { route: '#complaints/report-detail' });

      await page.fill('input[name="complaintId"]', COMPLAINT_NOTICE);
      await page.click('button:has-text("Load detail")');
      await page.waitForSelector('article[aria-label="Complaint detail result"]:has-text("privacy.retention.notice")', { timeout: 15_000 });
      await capture(desktop, '24-complaints-notice-detail-desktop', { route: '#complaints/notice-detail' });

      await page.click('button:has-text("Search complaints")');
      await page.waitForSelector(`input[aria-label="Select complaint ${COMPLAINT_REPORT_1} for atomic batch"]:not([disabled])`, { timeout: 15_000 });
      await waitUntil(page, () => !document.querySelector('.spinner-wrap'), 15_000, 'spinner finished');
      await page.check(`input[aria-label="Select complaint ${COMPLAINT_REPORT_1} for atomic batch"]`);
      await page.check(`input[aria-label="Select complaint ${COMPLAINT_REPORT_2} for atomic batch"]`);
      await page.click('button:has-text("Prepare permanent delete batch")');
      await page.waitForSelector('[aria-label="Retained complaint operation"]', { timeout: 15_000 });
      await capture(desktop, '25-complaints-retained-batch-desktop', { route: '#complaints/retained-batch' });
      await page.click('button:has-text("Cancel unsent delete batch")');
      await waitUntil(page, () => !document.querySelector('[aria-label="Retained complaint operation"]'), 5_000, 'retained op cleared');

      // Empty states across Overview, Changesets, Audit, Tutorials, Media
      await setScenario('empty');

      await navigate(page, 'Overview');
      await page.waitForSelector('.welcome-panel', { timeout: 15_000 });
      await capture(desktop, '26-overview-empty-desktop', { route: '#overview/empty' });

      await navigate(page, 'Changesets');
      await page.waitForSelector('.empty-state', { timeout: 15_000 });
      await capture(desktop, '27-changesets-empty-desktop', { route: '#changesets/empty' });

      await navigate(page, 'Audit history');
      await page.waitForSelector('.empty-state', { timeout: 15_000 });
      await capture(desktop, '28-audit-empty-desktop', { route: '#audit/empty' });

      await navigate(page, 'Tutorials');
      await page.waitForSelector('.empty-state', { timeout: 15_000 });
      await capture(desktop, '29-tutorials-empty-desktop', { route: '#tutorials/empty' });

      await navigate(page, 'Media');
      await page.waitForSelector('.empty-state', { timeout: 15_000 });
      await capture(desktop, '30-media-empty-desktop', { route: '#media/empty' });

      // Error scenario across Overview, Sources, Audit
      await setScenario('error');
      desktop.setExpectedHttpError('status of 503');

      await navigate(page, 'Overview');
      await page.waitForSelector('.notice-error', { timeout: 15_000 });
      await capture(desktop, '30a-overview-error-desktop', { route: '#overview/error' });

      await navigate(page, 'Sources');
      await page.waitForSelector('.notice-error', { timeout: 15_000 });
      await capture(desktop, '30b-sources-error-desktop', { route: '#sources/error' });

      await navigate(page, 'Audit history');
      await page.waitForSelector('.notice-error', { timeout: 15_000 });
      await capture(desktop, '30c-audit-error-desktop', { route: '#audit/error' });

      desktop.setExpectedHttpError(null);
      await setScenario('populated');

      await desktop.context.close();
    }

    // 2b. Tablet viewport (768x1024) coverage with >= 8 sources .manager-list overflow check
    {
      await setScenario('populated');
      const tablet = await createAuditedContext(browser, { width: 768, height: 1024 });
      const { page } = tablet;

      await login(page);
      await capture(tablet, '30d-overview-populated-tablet', { viewport: '768x1024', route: '#overview' });

      await navigate(page, 'Sources');
      await page.waitForSelector('.source-kpis', { timeout: 15_000 });
      await page.waitForSelector('.revision-list article', { timeout: 15_000 });
      await assertManagerListScrollable(page, '30e-sources-populated-tablet');
      await capture(tablet, '30e-sources-populated-tablet', { viewport: '768x1024', route: '#sources' });

      await navigate(page, 'Changesets');
      await page.waitForSelector('.source-row', { timeout: 15_000 });
      await page.click('.source-row:has-text("September Arabic Sources Refresh")');
      await page.waitForSelector('.changeset-form', { timeout: 10_000 });
      await capture(tablet, '30f-changesets-open-tablet', { viewport: '768x1024', route: '#changesets/open' });

      await navigate(page, 'Tutorials');
      await page.waitForSelector('.tutorial-revisions article', { timeout: 15_000 });
      await capture(tablet, '30g-tutorials-populated-tablet', { viewport: '768x1024', route: '#tutorials' });

      await navigate(page, 'Media');
      await page.waitForSelector('.media-grid .media-card img', { timeout: 15_000 });
      await capture(tablet, '30h-media-populated-tablet', { viewport: '768x1024', route: '#media' });

      await tablet.context.close();
    }

    // 3. Mobile viewport (390x844) coverage: full workspace + editors
    {
      await setScenario('populated');
      const mobile = await createAuditedContext(browser, { width: 390, height: 844 });
      const { page } = mobile;

      await page.goto(APP_URL, { waitUntil: 'networkidle' });
      await page.waitForSelector('.login-card', { timeout: 15_000 });
      await capture(mobile, '31-login-mobile', { viewport: '390x844', route: '/' });

      mobile.setExpectedHttpError('status of 404');
      await page.goto(`${APP_URL}/does-not-exist`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.not-found-panel', { timeout: 10_000 });
      await capture(mobile, '32-not-found-mobile', { viewport: '390x844', route: '/does-not-exist' });
      mobile.setExpectedHttpError(null);

      await login(page);
      await capture(mobile, '33-overview-populated-mobile', { viewport: '390x844', route: '#overview' });

      await page.click('button[aria-label="Open navigation"]');
      await page.waitForSelector('.sidebar.sidebar-open', { timeout: 5_000 });
      await capture(mobile, '34-overview-mobile-drawer-open', { viewport: '390x844', route: '#drawer', fullPage: false });
      await page.click('button[aria-label="Close navigation"]');
      await waitUntil(page, () => !document.querySelector('.sidebar.sidebar-open'), 5_000, 'sidebar closed');

      await navigate(page, 'Sources');
      await page.waitForSelector('.source-kpis', { timeout: 15_000 });
      await page.waitForSelector('.revision-list article', { timeout: 15_000 });
      await assertManagerListScrollable(page, '35-sources-populated-mobile');
      await capture(mobile, '35-sources-populated-mobile', { viewport: '390x844', route: '#sources' });

      await page.click('button:has-text("Edit selected source")');
      await page.waitForSelector('[role="dialog"][aria-label="Source draft editor"]', { timeout: 15_000 });
      await capture(mobile, '35a-sources-editor-mobile', { viewport: '390x844', route: '#sources/editor', fullPage: false });
      await page.click('button[aria-label="Close editor"]');
      await waitUntil(page, () => !document.querySelector('[aria-label="Source draft editor"]'), 5_000, 'source editor closed');

      await navigate(page, 'Audit history');
      await page.waitForSelector('.audit-table article', { timeout: 15_000 });
      await capture(mobile, '36-audit-populated-mobile', { viewport: '390x844', route: '#audit' });

      await navigate(page, 'Changesets');
      await page.waitForSelector('.source-row', { timeout: 15_000 });
      await page.click('.source-row:has-text("September Arabic Sources Refresh")');
      await page.waitForSelector('.changeset-form', { timeout: 10_000 });
      await capture(mobile, '37-changesets-open-mobile', { viewport: '390x844', route: '#changesets/open' });

      await navigate(page, 'Tutorials');
      await page.waitForSelector('.tutorial-revisions article', { timeout: 15_000 });
      await capture(mobile, '38-tutorials-populated-mobile', { viewport: '390x844', route: '#tutorials' });

      await page.click('button:has-text("Create revision")');
      await page.waitForSelector('[role="dialog"][aria-label^="Tutorial revision editor"]', { timeout: 15_000 });
      await capture(mobile, '39-tutorial-editor-mobile', { viewport: '390x844', route: '#tutorials/editor', fullPage: false });
      await page.click('button[aria-label="Close editor"]');
      await waitUntil(page, () => !document.querySelector('[aria-label^="Tutorial revision editor"]'), 5_000, 'tutorial editor closed');

      await navigate(page, 'Categories');
      await page.waitForSelector('.revision-list article', { timeout: 15_000 });
      await capture(mobile, '40-categories-populated-mobile', { viewport: '390x844', route: '#categories' });

      await navigate(page, 'Media');
      await page.waitForSelector('.media-grid .media-card img', { timeout: 15_000 });
      await capture(mobile, '41-media-populated-mobile', { viewport: '390x844', route: '#media' });

      await navigate(page, 'Complaints');
      await page.waitForSelector('input[name="dataScopeId"]', { timeout: 15_000 });
      await page.fill('input[name="dataScopeId"]', COMPLAINT_SCOPE);
      await page.click('button:has-text("Search complaints")');
      await page.waitForSelector('[aria-label="Complaint search results"]', { timeout: 15_000 });
      await capture(mobile, '42-complaints-search-mobile', { viewport: '390x844', route: '#complaints/search' });

      await mobile.context.close();
    }

    const manifestPath = path.join(OUT_DIR, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify({
      generatedAt: new Date().toISOString(),
      appUrl: APP_URL,
      totalScreenshots: manifest.length,
      screenshots: manifest,
    }, null, 2));
    console.log(`Visual audit complete: ${manifest.length} screenshots saved to ${OUT_DIR}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
