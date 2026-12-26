import http from 'node:http';
import zlib from 'node:zlib';

const HOST = '127.0.0.1';
const PORT = Number(process.env.MOCK_BACKEND_PORT || 18081);

let scenario = 'populated';

const ADMIN_ID = 'a0000000-0000-4000-8000-000000000001';
const CATEGORY_1 = '10000000-0000-4000-8000-000000000001';
const CATEGORY_2 = '10000000-0000-4000-8000-000000000002';
const TUTORIAL_1 = '20000000-0000-4000-8000-000000000001';
const TUTORIAL_2 = '20000000-0000-4000-8000-000000000002';
const MEDIA_1 = '30000000-0000-4000-8000-000000000001';
const MEDIA_2 = '30000000-0000-4000-8000-000000000002';
const MEDIA_3 = '30000000-0000-4000-8000-000000000003';
const MEDIA_4 = '30000000-0000-4000-8000-000000000004';
const CHANGESET_OPEN = '40000000-0000-4000-8000-000000000001';
const CHANGESET_APPLIED = '40000000-0000-4000-8000-000000000002';
const COMPLAINT_SCOPE = '22222222-2222-4222-8222-222222222222';
const COMPLAINT_REPORT_1 = '11111111-1111-4111-8111-111111111111';
const COMPLAINT_REPORT_2 = '44444444-4444-4444-8444-444444444444';
const COMPLAINT_NOTICE = '12345678-1234-3234-8234-123456789abc';
const GRANT_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const STAMP = '2026-09-20T10:15:00Z';

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crcBuffer]);
}

function createGradientPng(width, height, topRgb, bottomRgb, accentRgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0; // filter none
    const t = y / Math.max(1, height - 1);
    const inHeader = y < Math.floor(height * 0.18);
    const inCard = y > Math.floor(height * 0.28) && y < Math.floor(height * 0.82);
    for (let x = 0; x < width; x++) {
      const px = rowOffset + 1 + x * 3;
      const inCardX = x > Math.floor(width * 0.1) && x < Math.floor(width * 0.9);
      let r = Math.round(topRgb[0] + (bottomRgb[0] - topRgb[0]) * t);
      let g = Math.round(topRgb[1] + (bottomRgb[1] - topRgb[1]) * t);
      let b = Math.round(topRgb[2] + (bottomRgb[2] - topRgb[2]) * t);
      if (inHeader && x > Math.floor(width * 0.08) && x < Math.floor(width * 0.32) && y > Math.floor(height * 0.06)) {
        [r, g, b] = accentRgb;
      } else if (inCard && inCardX) {
        r = Math.min(255, r + 18);
        g = Math.min(255, g + 18);
        b = Math.min(255, b + 24);
      }
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const mediaPngs = new Map([
  [MEDIA_1, createGradientPng(640, 400, [26, 22, 42], [14, 15, 24], [255, 85, 112])],
  [MEDIA_2, createGradientPng(640, 400, [18, 32, 40], [12, 16, 22], [85, 214, 160])],
  [MEDIA_3, createGradientPng(640, 400, [38, 28, 20], [16, 15, 20], [244, 184, 102])],
  [MEDIA_4, createGradientPng(640, 400, [30, 20, 36], [13, 14, 22], [255, 138, 85])],
]);

const capabilities = {
  sourceSchemaVersion: 2,
  catalogSchemaVersion: 2,
  canonicalization: 'kcj-1',
  authorableEngines: ['generic'],
  serverLifecycleStates: ['draft', 'withheld', 'active', 'disabled', 'retired', 'removed'],
  transforms: ['trim', 'regex', 'absoluteUrl', 'relativeDate'],
  dateStrategies: ['iso8601', 'relative', 'unixSeconds'],
  imageStrategies: ['src', 'data-src', 'srcset'],
  paginationStrategies: ['queryParam', 'pathSegment', 'nextSelector'],
  endpointMethods: ['GET', 'POST'],
  endpointFormats: ['HTML', 'JSON'],
  editorDraftMaxBytes: 131072,
  optimisticLocking: 'etag',
  publicEnginePolicy: 'generic-only',
};

const sourcesList = [
  {
    api: 'Azora',
    displayName: 'Azora Moon',
    language: 'ar',
    engine: 'generic',
    status: 'active',
    siteState: 'WORKING',
    operationalMode: 'enabled',
    position: 0,
    baseUrl: 'https://azoramoon.example',
    adult: false,
    currentPublishedRevisionNumber: 14,
    latestRevisionNumber: 15,
    createdAt: '2026-06-01T08:00:00Z',
    updatedAt: STAMP,
    publishedAt: STAMP,
  },
  {
    api: 'Olympus',
    displayName: 'Olympus Staff',
    language: 'ar',
    engine: 'generic',
    status: 'active',
    siteState: 'UNDER_MAINTENANCE',
    operationalMode: 'under_maintenance',
    position: 1,
    baseUrl: 'https://olympusstaff.example',
    adult: false,
    currentPublishedRevisionNumber: 8,
    latestRevisionNumber: 9,
    createdAt: '2026-06-12T08:00:00Z',
    updatedAt: STAMP,
    publishedAt: STAMP,
  },
  {
    api: 'MangaVault',
    displayName: 'Manga Vault EN',
    language: 'en',
    engine: 'generic',
    status: 'disabled',
    siteState: 'STOPPED',
    operationalMode: 'disabled',
    position: 2,
    baseUrl: 'https://mangavault.example',
    adult: false,
    currentPublishedRevisionNumber: 5,
    latestRevisionNumber: 5,
    createdAt: '2026-07-02T08:00:00Z',
    updatedAt: STAMP,
    publishedAt: STAMP,
  },
  {
    api: 'KiraScans',
    displayName: 'Kira Scans AR',
    language: 'ar',
    engine: 'generic',
    status: 'active',
    siteState: 'WORKING',
    operationalMode: 'enabled',
    position: 3,
    baseUrl: 'https://kirascans.example',
    adult: false,
    currentPublishedRevisionNumber: 11,
    latestRevisionNumber: 11,
    createdAt: '2026-07-10T08:00:00Z',
    updatedAt: STAMP,
    publishedAt: STAMP,
  },
  {
    api: 'InkTower',
    displayName: 'Ink Tower Library',
    language: 'en',
    engine: 'generic',
    status: 'active',
    siteState: 'WORKING',
    operationalMode: 'enabled',
    position: 4,
    baseUrl: 'https://inktower.example',
    adult: false,
    currentPublishedRevisionNumber: 7,
    latestRevisionNumber: 8,
    createdAt: '2026-07-18T08:00:00Z',
    updatedAt: STAMP,
    publishedAt: STAMP,
  },
  {
    api: 'DesertPanels',
    displayName: 'Desert Panels AR',
    language: 'ar',
    engine: 'generic',
    status: 'active',
    siteState: 'WORKING',
    operationalMode: 'enabled',
    position: 5,
    baseUrl: 'https://desertpanels.example',
    adult: false,
    currentPublishedRevisionNumber: 6,
    latestRevisionNumber: 6,
    createdAt: '2026-07-24T08:00:00Z',
    updatedAt: STAMP,
    publishedAt: STAMP,
  },
  {
    api: 'NightOwlReader',
    displayName: 'Night Owl Reader',
    language: 'en',
    engine: 'generic',
    status: 'active',
    siteState: 'UNDER_MAINTENANCE',
    operationalMode: 'under_maintenance',
    position: 6,
    baseUrl: 'https://nightowl.example',
    adult: false,
    currentPublishedRevisionNumber: 4,
    latestRevisionNumber: 5,
    createdAt: '2026-08-03T08:00:00Z',
    updatedAt: STAMP,
    publishedAt: STAMP,
  },
  {
    api: 'ShonenAtlas',
    displayName: 'Shonen Atlas',
    language: 'en',
    engine: 'generic',
    status: 'active',
    siteState: 'WORKING',
    operationalMode: 'enabled',
    position: 7,
    baseUrl: 'https://shonenatlas.example',
    adult: false,
    currentPublishedRevisionNumber: 9,
    latestRevisionNumber: 10,
    createdAt: '2026-08-14T08:00:00Z',
    updatedAt: STAMP,
    publishedAt: STAMP,
  },
  {
    api: 'LegacyBridge',
    displayName: 'Legacy Bridge (Read-Only)',
    language: 'en',
    engine: 'bundled',
    status: 'withheld',
    siteState: null,
    operationalMode: null,
    position: 8,
    baseUrl: 'https://legacy.example',
    adult: false,
    currentPublishedRevisionNumber: null,
    latestRevisionNumber: 2,
    createdAt: '2026-05-01T08:00:00Z',
    updatedAt: STAMP,
    publishedAt: null,
  },
];

const sourceRevisions = [
  {
    revisionNumber: 15,
    status: 'draft',
    checksum: 'f51b7f4830c0d8d5e19a3420a1f77c504b8e21a6f3d0c9a2b7e1c4d8f2a90123',
    createdBy: 'operator@kiramanga.me',
    createdAt: STAMP,
    publishedAt: null,
    valid: true,
  },
  {
    revisionNumber: 14,
    status: 'published',
    checksum: 'e41a6e3729b9c7c4d089231990e66b493a7d1095e2c9b891a6d0b3c7e1989012',
    createdBy: 'operator@kiramanga.me',
    createdAt: '2026-09-18T14:22:00Z',
    publishedAt: '2026-09-18T14:25:00Z',
    valid: true,
  },
  {
    revisionNumber: 13,
    status: 'superseded',
    checksum: 'd3095d2618a8b6b3cf7812088fd55a38296c0f84d1b8a78095cf02b6d0878901',
    createdBy: 'operator@kiramanga.me',
    createdAt: '2026-09-10T09:05:00Z',
    publishedAt: '2026-09-10T09:10:00Z',
    valid: true,
  },
];

const changesetsList = [
  {
    id: CHANGESET_OPEN,
    name: 'September Arabic Sources Refresh',
    description: 'Publish Azora r15 and re-enable Olympus after CDN maintenance.',
    operations: [
      { type: 'publish', api: 'Azora', revisionNumber: 15 },
      { type: 'enable', api: 'Olympus' },
    ],
    status: 'open',
    version: 3,
    appliedDocumentRevision: null,
    createdBy: 'operator@kiramanga.me',
    updatedBy: 'operator@kiramanga.me',
    createdAt: '2026-09-19T12:00:00Z',
    updatedAt: STAMP,
    appliedAt: null,
  },
  {
    id: CHANGESET_APPLIED,
    name: 'Disable Unreachable English Mirror',
    description: 'Cleanly remove MangaVault from active catalog distribution.',
    operations: [
      { type: 'disable', api: 'MangaVault' },
    ],
    status: 'applied',
    version: 2,
    appliedDocumentRevision: 41,
    createdBy: 'operator@kiramanga.me',
    updatedBy: 'operator@kiramanga.me',
    createdAt: '2026-09-15T09:00:00Z',
    updatedAt: '2026-09-15T09:30:00Z',
    appliedAt: '2026-09-15T09:30:00Z',
  },
];

const auditEntries = [
  {
    id: 106,
    actorUserId: ADMIN_ID,
    action: 'SOURCE_OPERATIONAL_MODE_UPDATED',
    entityType: 'SOURCE',
    entityId: 'Olympus',
    detail: { mode: 'under_maintenance', documentRevision: 41 },
    createdAt: STAMP,
  },
  {
    id: 105,
    actorUserId: ADMIN_ID,
    action: 'CHANGESET_APPLIED',
    entityType: 'SOURCE_CHANGESET',
    entityId: CHANGESET_APPLIED,
    detail: { documentRevision: 41, operationCount: 1 },
    createdAt: '2026-09-15T09:30:00Z',
  },
  {
    id: 104,
    actorUserId: ADMIN_ID,
    action: 'TUTORIAL_REVISION_PUBLISHED',
    entityType: 'TUTORIAL',
    entityId: TUTORIAL_1,
    detail: { revision: 2, featured: true },
    createdAt: '2026-09-14T18:10:00Z',
  },
  {
    id: 103,
    actorUserId: ADMIN_ID,
    action: 'CATEGORY_REVISION_PUBLISHED',
    entityType: 'TUTORIAL_CATEGORY',
    entityId: CATEGORY_1,
    detail: { revision: 2, iconCode: 'book' },
    createdAt: '2026-09-13T11:45:00Z',
  },
];

const categoriesList = [
  {
    id: CATEGORY_1,
    slug: 'getting-started',
    status: 'PUBLISHED',
    position: 0,
    publishedRevision: 2,
    createdAt: '2026-08-01T08:00:00Z',
    updatedAt: STAMP,
  },
  {
    id: CATEGORY_2,
    slug: 'offline-reading',
    status: 'DRAFT',
    position: 1,
    publishedRevision: null,
    createdAt: '2026-09-01T08:00:00Z',
    updatedAt: STAMP,
  },
];

const categoryRevisionsMap = new Map([
  [CATEGORY_1, [
    { id: 'cat-rev-3', revision: 3, label: { en: 'Quick Start & Setup', ar: 'البدء السريع والإعداد' }, iconCode: 'book', createdBy: ADMIN_ID, createdAt: STAMP },
    { id: 'cat-rev-2', revision: 2, label: { en: 'Getting Started', ar: 'البدء السريع' }, iconCode: 'book', createdBy: ADMIN_ID, createdAt: '2026-09-13T11:45:00Z' },
    { id: 'cat-rev-1', revision: 1, label: { en: 'Basics', ar: 'الأساسيات' }, iconCode: 'search', createdBy: ADMIN_ID, createdAt: '2026-08-01T08:05:00Z' },
  ]],
  [CATEGORY_2, [
    { id: 'cat-rev-201', revision: 1, label: { en: 'Offline Downloads', ar: 'التحميل والقراءة دون اتصال' }, iconCode: 'download', createdBy: ADMIN_ID, createdAt: STAMP },
  ]],
]);

const tutorialsList = [
  {
    id: TUTORIAL_1,
    slug: 'organize-your-library',
    status: 'PUBLISHED',
    position: 0,
    featuredPosition: 0,
    publishedRevision: 2,
    createdAt: '2026-08-10T08:00:00Z',
    updatedAt: STAMP,
  },
  {
    id: TUTORIAL_2,
    slug: 'custom-reader-gestures',
    status: 'DRAFT',
    position: 1,
    featuredPosition: null,
    publishedRevision: null,
    createdAt: '2026-09-12T08:00:00Z',
    updatedAt: STAMP,
  },
];

function makeTutorialRevision(revision, titleEn, titleAr) {
  return {
    id: `tut-rev-${revision}`,
    revision,
    categoryId: CATEGORY_1,
    title: { en: titleEn, ar: titleAr },
    summary: {
      en: 'Group series into shelves, pin favorites, and keep chapters synced effortlessly.',
      ar: 'رتّب سلاسل المانغا في أرفف مخصصة وثبّت المفضلات لمزامنة الفصول بسهولة.',
    },
    introduction: {
      en: 'Your Kira library adapts to how you read. Follow these steps to build clean collections and filter unread chapters in seconds.',
      ar: 'تتكيف مكتبة كيرا مع أسلوب قراءتك. اتبع الخطوات التالية لإنشاء قوائم منظمة وتصفية الفصول غير المقروءة خلال ثوانٍ.',
    },
    duration: { en: '3 min', ar: '٣ دقائق' },
    level: { en: 'Beginner', ar: 'مبتدئ' },
    cover: {
      defaultMediaId: MEDIA_1,
      alt: { en: 'Kira library shelf overview', ar: 'نظرة عامة على أرفف مكتبة كيرا' },
      variants: { enLight: MEDIA_2, enDark: MEDIA_1, arLight: MEDIA_3, arDark: MEDIA_4 },
    },
    steps: [
      {
        id: 'create-first-shelf',
        title: { en: 'Create your first reading shelf', ar: 'أنشئ أول رف قراءة' },
        body: {
          en: 'Open the Library tab, tap the plus icon in the top bar, and give your collection a clear name.',
          ar: 'افتح تبويب المكتبة واضغط على زر الإضافة في الشريط العلوي ثم اختر اسماً واضحاً للمجموعة.',
        },
        tip: {
          en: 'You can assign the same manga to multiple shelves without duplicating downloads.',
          ar: 'يمكنك إضافة نفس المانغا إلى أكثر من رف دون تكرار التنزيلات.',
        },
        media: {
          defaultMediaId: MEDIA_2,
          alt: { en: 'Create reading shelf modal', ar: 'نافذة إنشاء رف قراءة جديد' },
          variants: { enLight: null, enDark: MEDIA_2, arLight: null, arDark: MEDIA_4 },
        },
      },
      {
        id: 'pin-unread-filter',
        title: { en: 'Enable the unread chapters filter', ar: 'فعّل تصفية الفصول غير المقروءة' },
        body: {
          en: 'Tap the filter button beside the search field and toggle Unread Only so new releases surface immediately.',
          ar: 'اضغط على زر التصفية بجانب حقل البحث وفعّل خيار غير المقروء فقط لإظهار الإصدارات الجديدة فوراً.',
        },
        tip: null,
        media: null,
      },
    ],
    createdBy: ADMIN_ID,
    createdAt: revision === 3 ? STAMP : '2026-09-14T18:10:00Z',
  };
}

const tutorialRevisionsMap = new Map([
  [TUTORIAL_1, [
    makeTutorialRevision(3, 'Organize Your Library Like a Pro (Draft)', 'نظّم مكتبتك باحترافية (مسودة)'),
    makeTutorialRevision(2, 'Organize Your Library', 'تنظيم مكتبتك في كيرا'),
    makeTutorialRevision(1, 'Library Basics', 'أساسيات المكتبة'),
  ]],
  [TUTORIAL_2, []],
]);

const mediaList = [
  { id: MEDIA_1, contentType: 'image/png', byteSize: mediaPngs.get(MEDIA_1).length, width: 640, height: 400, sha256: '1'.repeat(64), published: true, createdAt: STAMP },
  { id: MEDIA_2, contentType: 'image/png', byteSize: mediaPngs.get(MEDIA_2).length, width: 640, height: 400, sha256: '2'.repeat(64), published: true, createdAt: '2026-09-18T11:00:00Z' },
  { id: MEDIA_3, contentType: 'image/png', byteSize: mediaPngs.get(MEDIA_3).length, width: 640, height: 400, sha256: '3'.repeat(64), published: false, createdAt: '2026-09-16T09:00:00Z' },
  { id: MEDIA_4, contentType: 'image/png', byteSize: mediaPngs.get(MEDIA_4).length, width: 640, height: 400, sha256: '4'.repeat(64), published: false, createdAt: '2026-09-12T07:30:00Z' },
];

function rawComplaintObject(fields) {
  return `{${Object.entries(fields).map(([key, value]) => `${JSON.stringify(key)}:${key === 'version' ? value : JSON.stringify(value)}`).join(',')}}`;
}

const complaintItems = new Map([
  [COMPLAINT_REPORT_1, {
    etag: `"complaint-${COMPLAINT_REPORT_1}-v12"`,
    raw: rawComplaintObject({
      id: COMPLAINT_REPORT_1,
      kind: 'REPORT',
      status: 'OPEN',
      createdAt: '2026-09-19T16:40:00Z',
      updatedAt: STAMP,
      version: '12',
      ownership: 'INSTALLATION',
      ownerReference: COMPLAINT_SCOPE,
      type: 'TECHNICAL',
      subject: 'Chapter images stall on Arabic RTL chapters · توقف تحميل الصور',
      body: 'When opening chapter 142 in vertical scroll mode on Wi-Fi, images 4 through 9 remain blank until switching tabs.\nالتفاصيل: يحدث ذلك فقط بعد تفعيل وضع التمرير المستمر.',
      actionTag: `"complaint-${COMPLAINT_REPORT_1}-v12"`,
      appVersion: '2.4.1',
      platform: 'ANDROID',
      osVersion: '15',
      manufacturer: 'Samsung',
      deviceModel: 'Galaxy S24',
      closureReason: null,
      replyToId: null,
      closedAt: null,
      closureProvenance: null,
      closureActorId: null,
    }),
  }],
  [COMPLAINT_REPORT_2, {
    etag: `"complaint-${COMPLAINT_REPORT_2}-v7"`,
    raw: rawComplaintObject({
      id: COMPLAINT_REPORT_2,
      kind: 'REPORT',
      status: 'IN_PROGRESS',
      createdAt: '2026-09-18T09:15:00Z',
      updatedAt: '2026-09-19T14:00:00Z',
      version: '7',
      ownership: 'INSTALLATION',
      ownerReference: COMPLAINT_SCOPE,
      type: 'FEATURES',
      subject: 'Request batch export for reading progress backup',
      body: 'Would love a one-tap JSON backup export for reading history and bookmarks.',
      actionTag: `"complaint-${COMPLAINT_REPORT_2}-v7"`,
      appVersion: '2.4.1',
      platform: 'IOS',
      osVersion: '18.2',
      manufacturer: 'Apple',
      deviceModel: 'iPhone 16 Pro',
      closureReason: null,
      replyToId: null,
      closedAt: null,
      closureProvenance: null,
      closureActorId: null,
    }),
  }],
  [COMPLAINT_NOTICE, {
    etag: null,
    raw: rawComplaintObject({
      id: COMPLAINT_NOTICE,
      kind: 'NOTICE',
      status: 'PINNED',
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-09-01T00:00:00Z',
      version: '3',
      ownership: 'SYSTEM',
      ownerReference: null,
      noticeKey: 'privacy.retention.notice',
    }),
  }],
]);

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sendRawJson(res, status, raw, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json;charset=UTF-8',
    'Content-Length': Buffer.byteLength(raw),
    ...extraHeaders,
  });
  res.end(raw);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = url.pathname;
    const method = req.method || 'GET';

    if (pathname === '/__health') {
      sendJson(res, 200, { ok: true, scenario });
      return;
    }

    if (pathname === '/__scenario' && method === 'POST') {
      const parsed = JSON.parse((await readBody(req)) || '{}');
      if (['populated', 'empty', 'error'].includes(parsed.scenario)) {
        scenario = parsed.scenario;
      }
      sendJson(res, 200, { scenario });
      return;
    }

    if (pathname === '/api/v1/auth/login' && method === 'POST') {
      const parsed = JSON.parse((await readBody(req)) || '{}');
      if (parsed.password === 'wrong-password' || scenario === 'error') {
        sendJson(res, 401, { detail: 'Invalid email or password.' });
        return;
      }
      sendJson(res, 200, {
        accessToken: 'visual-audit-admin-jwt-token',
        expiresInSeconds: 3600,
        role: 'ADMIN',
      });
      return;
    }

    if (pathname === '/api/v1/auth/me' && method === 'GET') {
      sendJson(res, 200, {
        id: ADMIN_ID,
        email: 'operator@kiramanga.me',
        role: 'ADMIN',
        createdAt: '2026-01-15T09:00:00Z',
      });
      return;
    }

    if (pathname === '/api/v1/admin/step-up' && method === 'POST') {
      const parsed = JSON.parse((await readBody(req)) || '{}');
      if (parsed.password === 'wrong-password') {
        sendJson(res, 401, { detail: 'Incorrect password.' });
        return;
      }
      const scope = parsed.scope || 'source-admin-mutation';
      const extraHeaders = scope === 'complaint-moderation-mutation'
        ? { 'X-Kira-Admin-Step-Up-Grant-Id': GRANT_ID }
        : {};
      sendJson(res, 200, {
        token: 'A'.repeat(43),
        scope,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      }, extraHeaders);
      return;
    }

    if (pathname === '/api/v1/admin/documents/latest/manifest' && method === 'GET') {
      if (req.headers.authorization !== 'Bearer visual-audit-admin-jwt-token') {
        sendJson(res, 401, { detail: 'Administrator authentication required.' });
        return;
      }
      const manifestHeaders = {
        ETag: '"manifest-41"',
        'X-Config-Revision': '41',
        'X-Config-Checksum': 'a'.repeat(64),
      };
      if (req.headers['if-none-match'] === '"manifest-41"') {
        res.writeHead(304, manifestHeaders);
        res.end();
        return;
      }
      sendJson(res, 200, {
        schemaVersion: 2,
        revision: 41,
        generatedAt: STAMP,
        sources: sourcesList.filter((item) => item.operationalMode === 'enabled').map((item) => ({
          api: item.api,
          displayName: item.displayName,
          language: item.language,
          baseUrl: item.baseUrl,
        })),
      }, manifestHeaders);
      return;
    }

    // Media image streaming endpoint
    const mediaMatch = /^\/api\/v1\/tutorial-media\/([0-9a-f-]{36})$/.exec(pathname);
    if (mediaMatch && method === 'GET') {
      const png = mediaPngs.get(mediaMatch[1]);
      if (!png) {
        sendJson(res, 404, { detail: 'Media not found.' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': png.length,
        'Cache-Control': 'private, no-store',
        ETag: `"media-${mediaMatch[1].slice(0, 8)}"`,
      });
      res.end(png);
      return;
    }

    if (scenario === 'error' && pathname.startsWith('/api/v1/admin/')) {
      sendJson(res, 503, { detail: 'Backend service temporarily unavailable.' });
      return;
    }

    // Sources & Studio
    if (pathname === '/api/v1/admin/sources' && method === 'GET') {
      sendJson(res, 200, scenario === 'empty' ? [] : sourcesList);
      return;
    }

    if (pathname === '/api/v1/admin/source-studio/capabilities' && method === 'GET') {
      sendJson(res, 200, capabilities);
      return;
    }

    const sourceRevMatch = /^\/api\/v1\/admin\/sources\/([^/]+)\/revisions$/.exec(pathname);
    if (sourceRevMatch && method === 'GET') {
      sendJson(res, 200, scenario === 'empty' ? [] : sourceRevisions);
      return;
    }

    const editorDraftMatch = /^\/api\/v1\/admin\/sources\/([^/]+)\/editor-draft$/.exec(pathname);
    if (editorDraftMatch && (method === 'POST' || method === 'PUT' || method === 'GET')) {
      const apiName = decodeURIComponent(editorDraftMatch[1]);
      const source = sourcesList.find((item) => item.api === apiName) || sourcesList[0];
      const rawBody = method === 'PUT' ? await readBody(req) : '';
      const parsed = rawBody ? JSON.parse(rawBody) : {};
      const defaultContent = JSON.stringify({
        api: source.api,
        displayName: source.displayName,
        baseUrl: source.baseUrl,
        language: source.language,
        engine: 'generic',
        sourceRevision: source.latestRevisionNumber || 15,
        endpoints: {
          home: { method: 'GET', path: '/', format: 'HTML' },
          search: { method: 'GET', path: '/search?q={{query}}', format: 'HTML' },
        },
      }, null, 2);
      sendJson(res, 200, {
        id: `draft-${source.api}`,
        basedOnRevisionNumber: source.latestRevisionNumber || 15,
        content: parsed.content || defaultContent,
        version: method === 'PUT' ? 5 : 4,
        createdBy: 'operator@kiramanga.me',
        updatedBy: 'operator@kiramanga.me',
        createdAt: STAMP,
        updatedAt: STAMP,
      }, { ETag: method === 'PUT' ? '"draft-5"' : '"draft-4"' });
      return;
    }

    const editorValidateMatch = /^\/api\/v1\/admin\/sources\/([^/]+)\/editor-draft\/validate$/.exec(pathname);
    if (editorValidateMatch && method === 'POST') {
      await readBody(req);
      sendJson(res, 200, {
        valid: false,
        errors: [
          { code: 'SELECTOR_MISSING', path: 'endpoints.search.items', message: 'Define a CSS item selector before publishing.' },
        ],
        warnings: [
          { code: 'RATE_LIMIT_RECOMMENDED', path: 'rateLimit', message: 'Set requestsPerMinute to protect upstream stability.' },
        ],
      });
      return;
    }

    const editorFinalizeMatch = /^\/api\/v1\/admin\/sources\/([^/]+)\/editor-draft\/(finalize|publish)$/.exec(pathname);
    if (editorFinalizeMatch && method === 'POST') {
      await readBody(req);
      const draft = {
        id: 'draft-Azora',
        basedOnRevisionNumber: 16,
        content: JSON.stringify({ api: 'Azora', displayName: 'Azora Moon', baseUrl: 'https://azoramoon.example', language: 'ar', sourceRevision: 16 }, null, 2),
        version: 6,
        createdBy: 'operator@kiramanga.me',
        updatedBy: 'operator@kiramanga.me',
        createdAt: STAMP,
        updatedAt: STAMP,
      };
      sendJson(res, 200, editorFinalizeMatch[2] === 'publish'
        ? { draft, publication: { documentRevision: 42 } }
        : { draft }, { ETag: '"draft-6"' });
      return;
    }

    const opModeMatch = /^\/api\/v1\/admin\/sources\/([^/]+)\/operational-mode$/.exec(pathname);
    if (opModeMatch && method === 'PUT') {
      const parsed = JSON.parse((await readBody(req)) || '{}');
      sendJson(res, 200, {
        api: decodeURIComponent(opModeMatch[1]),
        mode: parsed.mode || 'enabled',
        sourceRevisionNumber: 15,
        documentRevision: 42,
        checksum: 'b'.repeat(64),
        noOp: false,
      });
      return;
    }

    if (pathname === '/api/v1/admin/source-preview' && method === 'POST') {
      await readBody(req);
      sendJson(res, 200, {
        success: true,
        output: {
          items: [
            { title: 'Solo Leveling · سولو ليفلينج', url: 'https://azoramoon.example/series/solo-leveling' },
            { title: 'Omniscient Reader', url: 'https://azoramoon.example/series/omniscient-reader' },
          ],
        },
        error: null,
        request: { method: 'GET', url: 'https://azoramoon.example/' },
      });
      return;
    }

    // Changesets
    if (pathname === '/api/v1/admin/source-changesets' && method === 'GET') {
      sendJson(res, 200, scenario === 'empty' ? [] : changesetsList);
      return;
    }

    const csMatch = /^\/api\/v1\/admin\/source-changesets\/([0-9a-f-]{36})$/.exec(pathname);
    if (csMatch && method === 'GET') {
      const found = changesetsList.find((item) => item.id === csMatch[1]);
      if (!found) {
        sendJson(res, 404, { detail: 'Changeset not found.' });
        return;
      }
      sendJson(res, 200, found, { ETag: `"cs-${found.version}"` });
      return;
    }

    if (csMatch && method === 'PUT') {
      const parsed = JSON.parse((await readBody(req)) || '{}');
      const found = changesetsList.find((item) => item.id === csMatch[1]) || changesetsList[0];
      sendJson(res, 200, {
        ...found,
        name: parsed.name ?? found.name,
        description: parsed.description ?? found.description,
        operations: parsed.operations ?? found.operations,
        version: found.version + 1,
      }, { ETag: `"cs-${found.version + 1}"` });
      return;
    }

    const csActionMatch = /^\/api\/v1\/admin\/source-changesets\/([0-9a-f-]{36})\/(validate|apply)$/.exec(pathname);
    if (csActionMatch && method === 'POST') {
      await readBody(req);
      sendJson(res, 200, csActionMatch[2] === 'validate'
        ? { operationCount: 2, affectedApis: ['Azora', 'Olympus'] }
        : { documentRevision: 43, affectedApis: ['Azora', 'Olympus'] });
      return;
    }

    // Audit
    if (pathname === '/api/v1/admin/audit' && method === 'GET') {
      const all = scenario === 'empty' ? [] : auditEntries;
      const pageNum = Math.max(0, Number.parseInt(url.searchParams.get('page') || '0', 10) || 0);
      const sizeNum = Math.max(1, Number.parseInt(url.searchParams.get('size') || '50', 10) || 50);
      const start = pageNum * sizeNum;
      sendJson(res, 200, { items: all.slice(start, start + sizeNum), page: pageNum, size: sizeNum, total: all.length });
      return;
    }

    // Categories
    if (pathname === '/api/v1/admin/tutorial-categories' && method === 'GET') {
      sendJson(res, 200, scenario === 'empty' ? [] : categoriesList);
      return;
    }

    const catRevMatch = /^\/api\/v1\/admin\/tutorial-categories\/([0-9a-f-]{36})\/revisions$/.exec(pathname);
    if (catRevMatch && method === 'GET') {
      sendJson(res, 200, scenario === 'empty' ? [] : (categoryRevisionsMap.get(catRevMatch[1]) || []));
      return;
    }

    // Tutorials
    if (pathname === '/api/v1/admin/tutorials' && method === 'GET') {
      sendJson(res, 200, scenario === 'empty' ? [] : tutorialsList);
      return;
    }

    const tutRevMatch = /^\/api\/v1\/admin\/tutorials\/([0-9a-f-]{36})\/revisions$/.exec(pathname);
    if (tutRevMatch && method === 'GET') {
      sendJson(res, 200, scenario === 'empty' ? [] : (tutorialRevisionsMap.get(tutRevMatch[1]) || []));
      return;
    }

    // Tutorial Media list
    if (pathname === '/api/v1/admin/tutorial-media' && method === 'GET') {
      sendJson(res, 200, scenario === 'empty' ? [] : mediaList);
      return;
    }

    // Complaints search
    if (pathname === '/api/v1/admin/complaints/search' && method === 'POST') {
      await readBody(req);
      const items = scenario === 'empty'
        ? []
        : [
          complaintItems.get(COMPLAINT_REPORT_1).raw,
          complaintItems.get(COMPLAINT_REPORT_2).raw,
          complaintItems.get(COMPLAINT_NOTICE).raw,
        ];
      sendRawJson(res, 200, `{"items":[${items.join(',')}],"nextCursor":null}`, {
        'X-Kira-Complaint-Contract': '1',
      });
      return;
    }

    // Complaints stats
    if (pathname === '/api/v1/admin/complaints/stats' && method === 'GET') {
      const scope = url.searchParams.get('dataScopeId') || COMPLAINT_SCOPE;
      const isEmpty = scenario === 'empty';
      const rawStats = isEmpty
        ? `{"dataScopeId":${JSON.stringify(scope)},"total":0,`
          + '"byStatus":[{"status":"OPEN","count":0},{"status":"IN_PROGRESS","count":0},{"status":"RESOLVED","count":0},{"status":"CLOSED","count":0},{"status":"PLANNED","count":0},{"status":"PINNED","count":0},{"status":"NOT_PLANNED","count":0}],'
          + '"byType":[{"type":"TECHNICAL","count":0},{"type":"LANGUAGES","count":0},{"type":"SITES_ADD","count":0},{"type":"SITE_ERROR","count":0},{"type":"FEATURES","count":0},{"type":"CUSTOM","count":0},{"type":null,"count":0}],'
          + '"byOwnership":[{"ownership":"INSTALLATION","count":0},{"ownership":"SYSTEM","count":0}],'
          + '"appVersions":{"buckets":[],"otherCount":0}}'
        : `{"dataScopeId":${JSON.stringify(scope)},"total":3,`
          + '"byStatus":[{"status":"OPEN","count":1},{"status":"IN_PROGRESS","count":1},{"status":"RESOLVED","count":0},{"status":"CLOSED","count":0},{"status":"PLANNED","count":0},{"status":"PINNED","count":1},{"status":"NOT_PLANNED","count":0}],'
          + '"byType":[{"type":"TECHNICAL","count":1},{"type":"LANGUAGES","count":0},{"type":"SITES_ADD","count":0},{"type":"SITE_ERROR","count":0},{"type":"FEATURES","count":1},{"type":"CUSTOM","count":0},{"type":null,"count":1}],'
          + '"byOwnership":[{"ownership":"INSTALLATION","count":2},{"ownership":"SYSTEM","count":1}],'
          + '"appVersions":{"buckets":[{"appVersion":"2.4.1","count":2},{"appVersion":null,"count":1}],"otherCount":0}}';
      sendRawJson(res, 200, rawStats, {
        'X-Kira-Complaint-Contract': '1',
      });
      return;
    }

    // Complaints batch
    if (pathname === '/api/v1/admin/complaints/batch' && method === 'POST') {
      const parsed = JSON.parse((await readBody(req)) || '{}');
      const targets = Array.isArray(parsed.targets) ? parsed.targets : [];
      const ack = parsed.action === 'DELETE'
        ? JSON.stringify({ items: targets.map((t) => ({ id: t.id })) })
        : `{"items":[${targets.map((t) => {
          const vMatch = /-v([0-9]+)"$/.exec(t.actionTag || '');
          const nextVersion = (BigInt(vMatch ? vMatch[1] : '1') + BigInt(1)).toString();
          return `{"id":${JSON.stringify(t.id)},"version":${nextVersion}}`;
        }).join(',')}]}`;
      sendRawJson(res, 200, ack, {
        'X-Kira-Complaint-Contract': '1',
        'X-Kira-Admin-Step-Up-Consumed': 'true',
        'X-Kira-Admin-Step-Up-Consumed-Grant-Id': GRANT_ID,
      });
      return;
    }

    // Complaints detail
    const complaintDetailMatch = /^\/api\/v1\/admin\/complaints\/([0-9a-f-]{36})$/.exec(pathname);
    if (complaintDetailMatch && method === 'GET') {
      const entry = complaintItems.get(complaintDetailMatch[1]);
      if (!entry) {
        sendJson(res, 404, { detail: 'Complaint not found.' });
        return;
      }
      sendRawJson(res, 200, entry.raw, {
        'X-Kira-Complaint-Contract': '1',
        ...(entry.etag ? { ETag: entry.etag } : {}),
      });
      return;
    }

    // Complaints single mutation
    const complaintMutMatch = /^\/api\/v1\/admin\/complaints\/([0-9a-f-]{36})\/(content|status|closure)$/.exec(pathname);
    if (complaintMutMatch && method === 'PATCH') {
      await readBody(req);
      const id = complaintMutMatch[1];
      const ifMatch = req.headers['if-match'] || '';
      const vMatch = /-v([0-9]+)"$/.exec(String(ifMatch));
      const nextVersion = (BigInt(vMatch ? vMatch[1] : '1') + BigInt(1)).toString();
      sendRawJson(res, 200, `{"id":${JSON.stringify(id)},"version":${nextVersion}}`, {
        'X-Kira-Complaint-Contract': '1',
        ETag: `"complaint-${id}-v${nextVersion}"`,
        'X-Kira-Admin-Step-Up-Consumed': 'true',
        'X-Kira-Admin-Step-Up-Consumed-Grant-Id': GRANT_ID,
      });
      return;
    }

    if (complaintDetailMatch && method === 'DELETE') {
      res.writeHead(204, {
        'X-Kira-Complaint-Contract': '1',
        'X-Kira-Admin-Step-Up-Consumed': 'true',
        'X-Kira-Admin-Step-Up-Consumed-Grant-Id': GRANT_ID,
      });
      res.end();
      return;
    }

    sendJson(res, 404, { detail: `Mock route not implemented: ${method} ${pathname}` });
  } catch (err) {
    sendJson(res, 500, { detail: err instanceof Error ? err.message : 'Mock server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Mock Kira backend listening on http://${HOST}:${PORT}`);
});
