import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express, { type Request, type Response } from 'express';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { createApp } from '../server.ts';
import {
  createRequireAuth,
  requireCapability,
  requireOfficialMember,
  requirePrimaryAdmin,
  type AuthenticatedRequest,
  type AuthDeps,
} from './authMiddleware.ts';
import {
  classifySupercellFailureDetailed,
  computeBattleDedupId,
  fetchBrawlApiWithRetry,
  getBrawlAutomationPipeline,
  getBrawlSyncStatus,
  getClubHubOverview,
  getPublicTeamBrawlStats,
  lookupBrawlPlayerByTag,
  normalizeBrawlToken,
  parseBattlelogItem,
  syncBrawlStarsStats,
  testBrawlStarsApiConnection,
} from './brawlStarsService.ts';
import {
  evaluateBattleForMatches,
  getMatchTrackerStatus,
  resolveMatchTrackerCandidate,
  runMatchTrackerCycle,
} from './matchTrackerService.ts';
import {
  advanceTournamentStage,
  computeGroupStandings,
  configureTournament,
  createConfiguredTournament,
  DEFAULT_NXF_TOURNAMENT_RULES,
  generateTournamentGroupStage,
  recordTournamentMatchResult,
  type TournamentActor,
} from './tournamentService.ts';
import {
  clearMediaCache,
  deleteMediaBlobIfAuthorized,
  detectImageMimeFromMagicBytes,
  extractMediaIdFromUrl,
  loadMediaBlob,
  MAX_IMAGE_BINARY_BYTES,
  parseAndValidateImageDataUrl,
  saveMediaBlob,
} from './mediaService.ts';
import { publishDueScheduledNews } from './newsSchedulerService.ts';
import {
  authenticateProfileByPassword,
  clearProfileAuthRateLimits,
} from './profileAuthService.ts';
import {
  getFirebaseWebApiKey,
  getFirestoreDatabaseId,
  hasExplicitAdminCredentials,
} from './firebaseAdmin.ts';
import { normalizePublicBaseUrl } from './routes.ts';
import { resolveServerCapabilities } from './permissions.ts';
import { endTeamMembership, upsertTeamMembership } from './rosterService.ts';
import {
  buildPanelNavigation,
  formatTeamRoleLabel,
  resolveActiveNavItem,
} from '../src/lib/panelNavigation.ts';
import { resolveUnifiedCapabilities } from '../src/lib/permissions.ts';
import {
  buildMemberDirectory,
  filterMemberDirectory,
  formatTeamVisibilityLabel,
  isTeamActive,
  resolveTeamVisibility,
  slugifyTeamId,
} from '../src/lib/organizationHelpers.ts';
import { assignUserRole, updatePrimaryAdminRole } from './adminGovernanceService.ts';
import { describeBrawlDiagnostic, resolveBrawlDiagnosticCategory } from '../src/lib/brawlDiagnostics.ts';
import {
  classifyMatchResultState,
  isDuplicateTrainingCandidate,
  resolveMatchNextAction,
} from '../src/lib/competitiveHelpers.ts';
import {
  extractManagedMediaId,
  isManagedProfileMediaUrl,
  resolveProfileAvatarUrl,
} from '../src/lib/profileMedia.ts';
import {
  archiveTeam,
  cancelPendingInvitation,
  createApprovedMember,
  deleteTeamSafely,
  inspectApplicationOnboarding,
  inspectTeamDeletionImpact,
  listApplicationOnboardings,
  onboardApprovedApplication,
  removeActiveMember,
} from './memberAdminService.ts';
import { submitRecruitmentApplication } from './recruitmentService.ts';
import {
  dispatchNotifications,
  listEligibleNotificationRecipients,
} from './notificationService.ts';
import {
  isAdminOnlyProfile,
  isEligibleSportingMember,
  validateBrawlTagFormat,
} from '../src/lib/memberEligibility.ts';
import {
  RECRUITMENT_FORM_FIELDS,
  readTagVerificationStatus,
} from '../src/lib/recruitmentHelpers.ts';
import {
  buildPublicMatchViewModel,
  getRecruitmentCtaLabel,
  isPubliclyVisibleMatch,
  isValidPublicHttpUrl,
  isValidatedPublicResult,
  PUBLIC_STATS_MIN_SAMPLE,
  selectLatestValidatedResult,
  selectMemberNextMatch,
  selectMemberNextTraining,
  selectNextPublicMatch,
} from '../src/lib/publicPortalHelpers.ts';

type PlainRecord = Record<string, unknown>;

function createMockFirestore(initialDocs: Record<string, PlainRecord> = {}) {
  const store = new Map<string, PlainRecord>(
    Object.entries(initialDocs).map(([k, v]) => [k, { ...v }])
  );
  let autoIdCounter = 1;

  const normalizeKey = (p: string) => p.replace(/^\/+/, '');

  const resolveFieldValues = (data: PlainRecord): PlainRecord => {
    const out: PlainRecord = {};
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === 'object' && v.constructor?.name === 'ServerTimestampTransform') {
        out[k] = Timestamp.now();
      } else {
        out[k] = v;
      }
    }
    return out;
  };

  const makeDocRef = (rawPath: string) => {
    const docPath = normalizeKey(rawPath);
    const parts = docPath.split('/');
    const id = parts[parts.length - 1];
    const ref = {
      id,
      path: docPath,
      async get() {
        const val = store.get(docPath);
        return {
          id,
          ref,
          exists: Boolean(val),
          data: () => (val ? { ...val } : undefined),
        };
      },
      async set(data: PlainRecord, opts?: { merge?: boolean }) {
        const resolved = resolveFieldValues(data);
        if (opts?.merge && store.has(docPath)) {
          store.set(docPath, { ...store.get(docPath)!, ...resolved });
        } else {
          store.set(docPath, resolved);
        }
      },
      async update(data: PlainRecord) {
        if (!store.has(docPath)) {
          throw new Error(`Document not found: ${docPath}`);
        }
        const resolved = resolveFieldValues(data);
        store.set(docPath, { ...store.get(docPath)!, ...resolved });
      },
      async delete() {
        store.delete(docPath);
      },
    };
    return ref;
  };

  const makeQuery = (
    colPath: string,
    filters: Array<{ field: string; op: string; value: unknown }> = [],
    maxLimit?: number
  ) => ({
    where(field: string, op: string, value: unknown) {
      return makeQuery(colPath, [...filters, { field, op, value }], maxLimit);
    },
    select() {
      return makeQuery(colPath, filters, maxLimit);
    },
    limit(n: number) {
      return makeQuery(colPath, filters, n);
    },
    async get() {
      const prefix = `${normalizeKey(colPath)}/`;
      const matched: Array<{
        id: string;
        ref: ReturnType<typeof makeDocRef>;
        data: () => PlainRecord;
      }> = [];

      for (const [k, v] of store.entries()) {
        if (!k.startsWith(prefix)) continue;
        const remainder = k.slice(prefix.length);
        if (remainder.includes('/')) continue;

        let ok = true;
        for (const f of filters) {
          const fv = v[f.field];
          if (f.op === '==') {
            if (fv !== f.value) ok = false;
          } else if (f.op === '<=') {
            const left =
              fv && typeof fv === 'object' && 'toMillis' in fv
                ? (fv as { toMillis: () => number }).toMillis()
                : Number(fv);
            const right =
              f.value && typeof f.value === 'object' && 'toMillis' in f.value
                ? (f.value as { toMillis: () => number }).toMillis()
                : Number(f.value);
            if (!(left <= right)) ok = false;
          }
          if (!ok) break;
        }
        if (ok) {
          matched.push({
            id: remainder,
            ref: makeDocRef(k),
            data: () => ({ ...v }),
          });
        }
      }

      const docs = typeof maxLimit === 'number' ? matched.slice(0, maxLimit) : matched;
      return {
        empty: docs.length === 0,
        size: docs.length,
        docs,
      };
    },
  });

  const db = {
    doc: (p: string) => makeDocRef(p),
    collection: (colPath: string) => ({
      ...makeQuery(colPath),
      doc(customId?: string) {
        const id = customId || `auto_${autoIdCounter++}`;
        return makeDocRef(`${colPath}/${id}`);
      },
      async add(data: PlainRecord) {
        const id = `auto_${autoIdCounter++}`;
        const ref = makeDocRef(`${colPath}/${id}`);
        await ref.set(data);
        return ref;
      },
    }),
    batch() {
      const ops: Array<() => Promise<void>> = [];
      return {
        set(ref: ReturnType<typeof makeDocRef>, data: PlainRecord, opts?: { merge?: boolean }) {
          ops.push(() => ref.set(data, opts));
        },
        update(ref: ReturnType<typeof makeDocRef>, data: PlainRecord) {
          ops.push(() => ref.update(data));
        },
        delete(ref: ReturnType<typeof makeDocRef>) {
          ops.push(() => ref.delete());
        },
        async commit() {
          for (const op of ops) {
            await op();
          }
        },
      };
    },
    async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const tx = {
        get: async (target: { get: () => Promise<unknown> }) => target.get(),
        set: (ref: ReturnType<typeof makeDocRef>, data: PlainRecord, opts?: { merge?: boolean }) =>
          ref.set(data, opts),
        update: (ref: ReturnType<typeof makeDocRef>, data: PlainRecord) => ref.update(data),
      };
      return fn(tx);
    },
  };

  return {
    db: db as unknown as Firestore,
    store,
  };
}

async function withServer(
  app: express.Express,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

test('Express app health, 404, CORS e bloqueio sem Admin SDK', async () => {
  const app = createApp();
  await withServer(app, async (baseUrl) => {
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);
    const body = (await health.json()) as {
      ok: boolean;
      service: string;
      adminSdkConfigured: boolean;
    };
    assert.equal(body.ok, true);
    assert.equal(body.service, 'nxf-esports-api');
    assert.equal(typeof body.adminSdkConfigured, 'boolean');

    const corsAllowed = await fetch(`${baseUrl}/api/health`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:3000' },
    });
    assert.equal(corsAllowed.status, 204);
    assert.equal(corsAllowed.headers.get('access-control-allow-origin'), 'http://localhost:3000');

    const corsDisallowed = await fetch(`${baseUrl}/api/health`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(corsDisallowed.status, 204);
    assert.equal(corsDisallowed.headers.get('access-control-allow-origin'), null);

    const notFound = await fetch(`${baseUrl}/api/nao-existe`);
    assert.equal(notFound.status, 404);

    const unauthAdminRoute = await fetch(`${baseUrl}/api/admin/users/u1/roles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'player' }),
    });
    assert.equal(
      unauthAdminRoute.status,
      body.adminSdkConfigured ? 401 : 503
    );
  });
});

test('Middleware RBAC rejeita anônimo (401), suspenso (403) e candidato (403), e libera primary_admin', async () => {
  const { db } = createMockFirestore({
    'users/cand1': {
      uid: 'cand1',
      fullName: 'Candidato Teste',
      displayName: 'Cand1',
      code: '#CAND1',
      roles: ['candidate'],
      status: 'active',
    },
    'users/susp1': {
      uid: 'susp1',
      fullName: 'Suspenso Teste',
      displayName: 'Susp1',
      code: '#SUSP1',
      roles: ['player'],
      status: 'suspended',
    },
    'users/admin1': {
      uid: 'admin1',
      fullName: 'Admin Teste',
      displayName: 'Admin1',
      code: '#ADM1',
      roles: ['primary_admin'],
      status: 'active',
    },
    'admins/admin1': {
      uid: 'admin1',
      role: 'primary_admin',
      permissions: ['*'],
      active: true,
      grantedBy: 'admin1',
    },
  });

  const mockDeps: AuthDeps = {
    db,
    verifyIdToken: async (token: string) => {
      if (token === 'token-cand') return { uid: 'cand1' } as never;
      if (token === 'token-susp') return { uid: 'susp1' } as never;
      if (token === 'token-admin') return { uid: 'admin1', primaryAdmin: true, cms: true } as never;
      throw new Error('invalid token');
    },
  };

  const authMw = createRequireAuth(() => mockDeps);
  const app = express();
  app.use(express.json());
  app.get('/official', authMw, requireOfficialMember, (_req: Request, res: Response) => {
    res.json({ ok: true });
  });
  app.get('/primary', authMw, requirePrimaryAdmin, (req: AuthenticatedRequest, res: Response) => {
    res.json({ ok: true, uid: req.authContext?.uid });
  });
  app.get(
    '/cms',
    authMw,
    requireCapability((c) => c.canManageCms),
    (_req: Request, res: Response) => {
      res.json({ ok: true });
    }
  );

  await withServer(app, async (baseUrl) => {
    const noToken = await fetch(`${baseUrl}/official`);
    assert.equal(noToken.status, 401);

    const badToken = await fetch(`${baseUrl}/official`, {
      headers: { Authorization: 'Bearer invalido' },
    });
    assert.equal(badToken.status, 401);

    const suspended = await fetch(`${baseUrl}/official`, {
      headers: { Authorization: 'Bearer token-susp' },
    });
    assert.equal(suspended.status, 403);

    const candidateOfficial = await fetch(`${baseUrl}/official`, {
      headers: { Authorization: 'Bearer token-cand' },
    });
    assert.equal(candidateOfficial.status, 403);

    const candidatePrimary = await fetch(`${baseUrl}/primary`, {
      headers: { Authorization: 'Bearer token-cand' },
    });
    assert.equal(candidatePrimary.status, 403);

    const candidateCms = await fetch(`${baseUrl}/cms`, {
      headers: { Authorization: 'Bearer token-cand' },
    });
    assert.equal(candidateCms.status, 403);

    const adminPrimary = await fetch(`${baseUrl}/primary`, {
      headers: { Authorization: 'Bearer token-admin' },
    });
    assert.equal(adminPrimary.status, 200);
    const data = (await adminPrimary.json()) as { ok: boolean; uid: string };
    assert.equal(data.uid, 'admin1');
  });
});

test('Brawl Stars Service trata token ausente, bloqueio de IP 403, sucesso 200 e lock distribuído', async () => {
  // 1. Token ausente
  {
    const { db, store } = createMockFirestore();
    const res = await syncBrawlStarsStats({ force: true }, { db, token: '' });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'missing_token');
    assert.equal(res.brawlApiConfigured, false);
    assert.equal(store.get('systemSettings/global')?.brawlApiConfigured, false);
  }

  // 2. HTTP 403 (IP não autorizado na Supercell / Render Starter dinâmico)
  {
    const { db, store } = createMockFirestore({
      'users/u1': {
        uid: 'u1',
        brawlTag: '#2PP',
        brawlTagStatus: 'approved',
        status: 'active',
      },
    });

    const mockFetch: typeof fetch = async () =>
      new globalThis.Response(JSON.stringify({ reason: 'accessDenied.invalidIp' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });

    const res = await syncBrawlStarsStats(
      { force: true, triggeredBy: 'admin1' },
      { db, token: 'supercell-secret', fetchImpl: mockFetch, sleepImpl: async () => {} }
    );
    assert.equal(res.ok, false);
    assert.equal(res.brawlApiConfigured, false);
    assert.equal(res.httpStatus, 403);
    assert.equal(res.errorCount, 1);
    assert.match(res.error || '', /HTTP 403/);
    assert.equal(store.get('systemSettings/global')?.brawlApiConfigured, false);
    assert.equal(store.get('systemJobs/brawlStarsSync')?.lastStatus, 'auth_or_ip_blocked');
  }

  // 3. HTTP 200 atualiza playerStats e playerStatsHistory
  {
    const { db, store } = createMockFirestore({
      'users/u1': {
        uid: 'u1',
        brawlTag: '2pp',
        brawlTagStatus: 'approved',
        status: 'active',
      },
    });

    const mockFetch: typeof fetch = async (url) => {
      assert.match(String(url), /\/players\/%232PP$/);
      return new globalThis.Response(
        JSON.stringify({
          name: 'NXF Player',
          trophies: 54200,
          highestTrophies: 56000,
          '3vs3Victories': 8400,
          soloVictories: 310,
          duoVictories: 490,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const res = await syncBrawlStarsStats(
      { force: true, triggeredBy: 'admin1' },
      { db, token: 'supercell-secret', fetchImpl: mockFetch, sleepImpl: async () => {} }
    );
    assert.equal(res.ok, true);
    assert.equal(res.brawlApiConfigured, true);
    assert.equal(res.syncedCount, 1);
    assert.equal(res.errorCount, 0);
    assert.equal(store.get('playerStats/u1')?.trophies, 54200);
    assert.equal(store.get('playerStats/u1')?.syncStatus, 'ok');
    assert.equal(store.get('systemSettings/global')?.brawlApiConfigured, true);

    const status = await getBrawlSyncStatus({ db, token: 'supercell-secret' });
    assert.equal(status.brawlApiConfigured, true);
    assert.equal(status.lastSuccessCount, 1);

    // 4. Intervalo mínimo (6h) evita execução duplicada quando force=false
    const skippedInterval = await syncBrawlStarsStats(
      { force: false, triggeredBy: 'scheduler' },
      {
        db,
        token: 'supercell-secret',
        fetchImpl: async () => {
          throw new Error('Não deveria chamar fetch antes de 6h');
        },
        nowMs: () => Date.now() + 60_000,
      }
    );
    assert.equal(skippedInterval.skipped, true);
    assert.equal(skippedInterval.reason, 'interval_not_elapsed');
  }

  // 5. Lock distribuído ativo bloqueia execução simultânea
  {
    const nowMs = 1_750_000_000_000;
    const { db } = createMockFirestore({
      'systemJobs/brawlStarsSync': {
        running: true,
        lockOwner: 'worker-a',
        leaseUntilMs: nowMs + 120_000,
      },
    });
    const res = await syncBrawlStarsStats(
      { force: true },
      {
        db,
        token: 'supercell-secret',
        nowMs: () => nowMs,
        fetchImpl: async () => {
          throw new Error('Não deveria executar com lease ativo');
        },
      }
    );
    assert.equal(res.skipped, true);
    assert.equal(res.reason, 'already_running');
  }

  // 6. testBrawlStarsApiConnection
  {
    const { db } = createMockFirestore();
    const okRes = await testBrawlStarsApiConnection('#2PP', {
      db,
      token: 'supercell-secret',
      fetchImpl: async () =>
        new globalThis.Response(JSON.stringify({ name: 'ProNXF', trophies: 61000 }), { status: 200 }),
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.brawlApiConfigured, true);
    assert.equal(okRes.playerName, 'ProNXF');

    const failRes = await testBrawlStarsApiConnection('#2PP', {
      db,
      token: 'supercell-secret',
      fetchImpl: async () =>
        new globalThis.Response(JSON.stringify({ reason: 'accessDenied.invalidIp' }), { status: 403 }),
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.brawlApiConfigured, false);
    assert.equal(failRes.httpStatus, 403);
  }
});

test('News Scheduler publica apenas matérias agendadas vencidas e respeita lock distribuído', async () => {
  const past = Timestamp.fromMillis(Date.now() - 60_000);
  const { db, store } = createMockFirestore({
    'news/n1': {
      slug: 'anuncio-1',
      title: 'Notícia Agendada',
      status: 'scheduled',
      publishedAt: past,
    },
  });

  const result = await publishDueScheduledNews('admin1', db);
  assert.equal(result.ok, true);
  assert.equal(result.publishedCount, 1);
  assert.equal(store.get('news/n1')?.status, 'published');

  // Lock ativo impede corrida
  await db.doc('systemJobs/publishScheduledNews').set({
    running: true,
    leaseUntilMs: Date.now() + 60_000,
  });
  const skipped = await publishDueScheduledNews('scheduler', db);
  assert.equal(skipped.skipped, true);
});

test('Media Service valida assinaturas binárias (magic bytes) e limite de tamanho', () => {
  const validPng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  ]);
  assert.equal(detectImageMimeFromMagicBytes(validPng), 'image/png');
  const parsedPng = parseAndValidateImageDataUrl(
    `data:image/png;base64,${validPng.toString('base64')}`
  );
  assert.equal(parsedPng.mimeType, 'image/png');

  const validJpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  ]);
  const parsedJpeg = parseAndValidateImageDataUrl(
    `data:image/jpeg;base64,${validJpeg.toString('base64')}`
  );
  assert.equal(parsedJpeg.mimeType, 'image/jpeg');

  const validWebp = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);
  assert.equal(detectImageMimeFromMagicBytes(validWebp), 'image/webp');

  // Rejeita MIME falsificado (header PNG com bytes JPEG)
  assert.throws(
    () =>
      parseAndValidateImageDataUrl(
        `data:image/png;base64,${validJpeg.toString('base64')}`
      ),
    /Conteúdo binário não corresponde/
  );

  // Rejeita SVG/HTML
  assert.throws(
    () =>
      parseAndValidateImageDataUrl(
        `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`
      ),
    /Tipo de mídia não permitido/
  );

  // Rejeita imagem acima do limite MAX_IMAGE_BINARY_BYTES
  const oversized = Buffer.concat([validPng, Buffer.alloc(MAX_IMAGE_BINARY_BYTES + 100)]);
  assert.throws(
    () =>
      parseAndValidateImageDataUrl(
        `data:image/png;base64,${oversized.toString('base64')}`
      ),
    /excede o limite/
  );
});

test('CORS em produção bloqueia localhost, aceita origem autorizada e libera DELETE no preflight', async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAllowed = process.env.ALLOWED_ORIGINS;
  process.env.NODE_ENV = 'production';
  process.env.ALLOWED_ORIGINS = 'https://nxf-esports.onrender.com';

  try {
    const app = createApp();
    await withServer(app, async (baseUrl) => {
      const localhostPreflight = await fetch(`${baseUrl}/api/health`, {
        method: 'OPTIONS',
        headers: { Origin: 'http://localhost:3000' },
      });
      assert.equal(localhostPreflight.status, 204);
      assert.equal(localhostPreflight.headers.get('access-control-allow-origin'), null);

      const prodPreflight = await fetch(`${baseUrl}/api/media/m_test`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://nxf-esports.onrender.com' },
      });
      assert.equal(prodPreflight.status, 204);
      assert.equal(
        prodPreflight.headers.get('access-control-allow-origin'),
        'https://nxf-esports.onrender.com'
      );
      assert.match(prodPreflight.headers.get('access-control-allow-methods') || '', /DELETE/);
    });
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    process.env.ALLOWED_ORIGINS = prevAllowed;
  }
});

test('Media LRU Cache, normalização HTTPS e limpeza autorizada de mediaBlobs', async () => {
  clearMediaCache();
  assert.equal(normalizePublicBaseUrl('http://nxf-esports-api.onrender.com/', true), 'https://nxf-esports-api.onrender.com');
  assert.equal(normalizePublicBaseUrl('nxf-esports-api.onrender.com', true), 'https://nxf-esports-api.onrender.com');
  assert.equal(normalizePublicBaseUrl('http://localhost:3000', true), 'http://localhost:3000');

  const validPng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  ]);
  const parsed = parseAndValidateImageDataUrl(
    `data:image/png;base64,${validPng.toString('base64')}`
  );

  const { db, store } = createMockFirestore();
  const saved = await saveMediaBlob(db, {
    scope: 'profile',
    folder: 'avatar',
    fileName: 'avatar.png',
    uploadedBy: 'user_1',
    parsed,
  });

  const mediaUrl = `https://nxf-esports-api.onrender.com/api/media/${saved.id}`;
  assert.equal(extractMediaIdFromUrl(mediaUrl), saved.id);

  // Remove manualmente do store simulado para provar que loadMediaBlob atende via LRU Cache (0 leituras no Firestore)
  const storedSnapshot = { ...store.get(`mediaBlobs/${saved.id}`)! };
  store.delete(`mediaBlobs/${saved.id}`);
  const fromCache = await loadMediaBlob(db, saved.id);
  assert(fromCache);
  assert.equal(fromCache.mimeType, 'image/png');
  assert.equal(Buffer.compare(fromCache.buffer, validPng), 0);

  // Restaura no store para testar controle de posse na exclusão
  store.set(`mediaBlobs/${saved.id}`, storedSnapshot);
  const forbiddenDel = await deleteMediaBlobIfAuthorized(db, saved.id, {
    uid: 'user_2',
    allowAny: false,
  });
  assert.equal(forbiddenDel.ok, false);
  assert.equal(forbiddenDel.status, 403);
  assert.equal(store.has(`mediaBlobs/${saved.id}`), true);

  const ownerDel = await deleteMediaBlobIfAuthorized(db, saved.id, {
    uid: 'user_1',
    allowAny: false,
  });
  assert.equal(ownerDel.ok, true);
  assert.equal(ownerDel.status, 200);
  assert.equal(store.has(`mediaBlobs/${saved.id}`), false);
});

test('Login por card de perfil autentica apenas com senha sem expor Code interno e aplica rate limit', async () => {
  clearProfileAuthRateLimits();
  const { db } = createMockFirestore({
    'users/u_active': {
      uid: 'u_active',
      status: 'active',
    },
    'publicProfiles/u_active': {
      uid: 'u_active',
      nickname: 'FuryAdmin',
      isActiveMember: true,
      showInEntrySelector: true,
      moderationStatus: 'approved',
    },
    'users/u_hidden': {
      uid: 'u_hidden',
      status: 'active',
    },
    'publicProfiles/u_hidden': {
      uid: 'u_hidden',
      nickname: 'HiddenMember',
      isActiveMember: true,
      showInEntrySelector: false,
      moderationStatus: 'approved',
    },
    'users/u_susp': {
      uid: 'u_susp',
      status: 'suspended',
    },
  });

  const mockAuth = {
    async getUser(uid: string) {
      return { uid, email: `${uid}@internal.nxf` };
    },
    async createCustomToken(uid: string) {
      return `custom-token-for-${uid}`;
    },
  } as never;

  const mockFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as { password?: string; email?: string };
    assert.equal(body.email, 'u_active@internal.nxf');
    if (body.password === 'correta123') {
      return new globalThis.Response(JSON.stringify({ registered: true }), { status: 200 });
    }
    return new globalThis.Response(
      JSON.stringify({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }),
      { status: 400 }
    );
  };

  // Perfil suspenso bloqueado
  const suspRes = await authenticateProfileByPassword(
    { uid: 'u_susp', password: 'abc', clientIp: '1.1.1.1' },
    { auth: mockAuth, db, apiKey: 'test-key', fetchImpl: mockFetch }
  );
  assert.equal(suspRes.ok, false);
  assert.equal(suspRes.status, 403);

  // Perfil oculto do seletor bloqueado
  const hiddenRes = await authenticateProfileByPassword(
    { uid: 'u_hidden', password: 'abc', clientIp: '1.1.1.1' },
    { auth: mockAuth, db, apiKey: 'test-key', fetchImpl: mockFetch }
  );
  assert.equal(hiddenRes.ok, false);
  assert.equal(hiddenRes.status, 403);

  // Senha inválida -> 401
  const wrongRes = await authenticateProfileByPassword(
    { uid: 'u_active', password: 'errada', clientIp: '2.2.2.2' },
    { auth: mockAuth, db, apiKey: 'test-key', fetchImpl: mockFetch }
  );
  assert.equal(wrongRes.ok, false);
  assert.equal(wrongRes.status, 401);

  // Senha válida -> 200 + customToken sem expor email/code
  const okRes = await authenticateProfileByPassword(
    { uid: 'u_active', password: 'correta123', clientIp: '2.2.2.2' },
    { auth: mockAuth, db, apiKey: 'test-key', fetchImpl: mockFetch }
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.customToken, 'custom-token-for-u_active');

  // 10 falhas disparam rate limit 429
  for (let i = 0; i < 10; i++) {
    await authenticateProfileByPassword(
      { uid: 'u_active', password: 'errada', clientIp: '3.3.3.3' },
      { auth: mockAuth, db, apiKey: 'test-key', fetchImpl: mockFetch }
    );
  }
  const blockedRes = await authenticateProfileByPassword(
    { uid: 'u_active', password: 'correta123', clientIp: '3.3.3.3' },
    { auth: mockAuth, db, apiKey: 'test-key', fetchImpl: mockFetch }
  );
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.status, 429);
});

test('Firebase Admin config usa exclusivamente variáveis de ambiente e banco padrão (default)', () => {
  const prevDbId = process.env.FIREBASE_FIRESTORE_DATABASE_ID;
  const prevWebKey = process.env.FIREBASE_WEB_API_KEY;
  const prevViteKey = process.env.VITE_FIREBASE_API_KEY;
  const prevSa = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const prevEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const prevPriv = process.env.FIREBASE_PRIVATE_KEY;
  const prevGac = process.env.GOOGLE_APPLICATION_CREDENTIALS;

  try {
    delete process.env.FIREBASE_FIRESTORE_DATABASE_ID;
    delete process.env.FIREBASE_WEB_API_KEY;
    delete process.env.VITE_FIREBASE_API_KEY;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    delete process.env.FIREBASE_CLIENT_EMAIL;
    delete process.env.FIREBASE_PRIVATE_KEY;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;

    assert.equal(getFirestoreDatabaseId(), '(default)');
    assert.equal(getFirebaseWebApiKey(), '');
    assert.equal(hasExplicitAdminCredentials(), false);

    process.env.FIREBASE_FIRESTORE_DATABASE_ID = 'custom-db';
    process.env.FIREBASE_WEB_API_KEY = 'web-api-key-env';
    assert.equal(getFirestoreDatabaseId(), 'custom-db');
    assert.equal(getFirebaseWebApiKey(), 'web-api-key-env');
  } finally {
    if (prevDbId === undefined) delete process.env.FIREBASE_FIRESTORE_DATABASE_ID;
    else process.env.FIREBASE_FIRESTORE_DATABASE_ID = prevDbId;
    if (prevWebKey === undefined) delete process.env.FIREBASE_WEB_API_KEY;
    else process.env.FIREBASE_WEB_API_KEY = prevWebKey;
    if (prevViteKey === undefined) delete process.env.VITE_FIREBASE_API_KEY;
    else process.env.VITE_FIREBASE_API_KEY = prevViteKey;
    if (prevSa === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevSa;
    if (prevEmail === undefined) delete process.env.FIREBASE_CLIENT_EMAIL;
    else process.env.FIREBASE_CLIENT_EMAIL = prevEmail;
    if (prevPriv === undefined) delete process.env.FIREBASE_PRIVATE_KEY;
    else process.env.FIREBASE_PRIVATE_KEY = prevPriv;
    if (prevGac === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    else process.env.GOOGLE_APPLICATION_CREDENTIALS = prevGac;
  }
});

test('Roster Service sincroniza users.teamIds e publicProfiles.teamIds atomicamente e bloqueia acesso cruzado', async () => {
  const { db, store } = createMockFirestore({
    'teams/team-a': { id: 'team-a', name: 'NXF Alpha', active: true },
    'teams/team-b': { id: 'team-b', name: 'NXF Beta', active: true },
    'users/mgrA': {
      uid: 'mgrA',
      fullName: 'Gestor A',
      displayName: 'MgrA',
      code: '#MGRA',
      roles: ['manager'],
      teamIds: ['team-a'],
      status: 'active',
    },
    'users/coachA': {
      uid: 'coachA',
      fullName: 'Coach A',
      displayName: 'CoachA',
      code: '#COACHA',
      roles: ['coach'],
      teamIds: ['team-a'],
      status: 'active',
    },
    'users/player1': {
      uid: 'player1',
      fullName: 'Jogador Um',
      displayName: 'Player1',
      code: '#PLY1',
      roles: ['player'],
      teamIds: ['team-b'],
      status: 'active',
    },
    'publicProfiles/player1': {
      uid: 'player1',
      nickname: 'Player1',
      teamIds: ['team-b'],
    },
    'users/susp1': {
      uid: 'susp1',
      fullName: 'Suspenso',
      displayName: 'Susp1',
      code: '#SUSP1',
      roles: ['player'],
      teamIds: [],
      status: 'suspended',
    },
    'teamMemberships/team-a_mgrA': {
      teamId: 'team-a',
      uid: 'mgrA',
      nickname: 'MgrA',
      roleInTeam: 'manager',
      status: 'active',
    },
    'teamMemberships/team-b_player1': {
      teamId: 'team-b',
      uid: 'player1',
      nickname: 'Player1',
      roleInTeam: 'starter',
      status: 'active',
    },
  });

  const mgrActor = {
    uid: 'mgrA',
    displayName: 'MgrA',
    capabilities: resolveServerCapabilities(store.get('users/mgrA') as never, null),
  };
  const coachActor = {
    uid: 'coachA',
    displayName: 'CoachA',
    capabilities: resolveServerCapabilities(store.get('users/coachA') as never, null),
  };
  const primaryActor = {
    uid: 'admin1',
    displayName: 'Admin1',
    capabilities: resolveServerCapabilities(
      {
        uid: 'admin1',
        fullName: 'Admin',
        displayName: 'Admin1',
        code: '#ADM1',
        roles: ['primary_admin'],
        status: 'active',
      },
      {
        uid: 'admin1',
        role: 'primary_admin',
        permissions: ['*'],
        active: true,
        grantedBy: 'admin1',
      }
    ),
  };

  // Coach não pode gerenciar vínculos de elenco
  const coachDenied = await upsertTeamMembership(db, coachActor, {
    teamId: 'team-a',
    targetUid: 'player1',
    nickname: 'Player1',
    roleInTeam: 'starter',
  });
  assert.equal(coachDenied.ok, false);
  assert.equal(coachDenied.status, 403);

  // Gestor de team-a NÃO pode alterar elenco de team-b
  const crossTeamDenied = await upsertTeamMembership(db, mgrActor, {
    teamId: 'team-b',
    targetUid: 'player1',
    nickname: 'Player1',
    roleInTeam: 'reserve',
  });
  assert.equal(crossTeamDenied.ok, false);
  assert.equal(crossTeamDenied.status, 403);

  // Usuário suspenso não pode ser vinculado
  const suspendedDenied = await upsertTeamMembership(db, mgrActor, {
    teamId: 'team-a',
    targetUid: 'susp1',
    nickname: 'Susp1',
    roleInTeam: 'starter',
  });
  assert.equal(suspendedDenied.ok, false);
  assert.equal(suspendedDenied.status, 400);

  // Gestor de team-a adiciona player1 em team-a -> users.teamIds e publicProfiles.teamIds incluem team-b e team-a
  const added = await upsertTeamMembership(db, mgrActor, {
    teamId: 'team-a',
    targetUid: 'player1',
    nickname: 'Player1',
    roleInTeam: 'starter',
  });
  assert.equal(added.ok, true);
  assert.deepEqual(new Set(added.teamIds), new Set(['team-b', 'team-a']));
  assert.equal(store.get('teamMemberships/team-a_player1')?.status, 'active');
  assert.deepEqual(
    new Set(store.get('users/player1')?.teamIds as string[]),
    new Set(['team-b', 'team-a'])
  );
  assert.deepEqual(
    new Set(store.get('publicProfiles/player1')?.teamIds as string[]),
    new Set(['team-b', 'team-a'])
  );

  // Gestor de team-a NÃO pode encerrar vínculo de team-b
  const crossEndDenied = await endTeamMembership(db, mgrActor, {
    teamId: 'team-b',
    targetUid: 'player1',
  });
  assert.equal(crossEndDenied.ok, false);
  assert.equal(crossEndDenied.status, 403);

  // Gestor de team-a encerra vínculo de team-a -> team-a sai de users.teamIds mantendo team-b ativo
  const ended = await endTeamMembership(db, mgrActor, {
    teamId: 'team-a',
    targetUid: 'player1',
  });
  assert.equal(ended.ok, true);
  assert.deepEqual(ended.teamIds, ['team-b']);
  assert.equal(store.get('teamMemberships/team-a_player1')?.status, 'transferred');
  assert.deepEqual(store.get('users/player1')?.teamIds, ['team-b']);
  assert.deepEqual(store.get('publicProfiles/player1')?.teamIds, ['team-b']);

  // Administrador Principal consegue encerrar vínculo de team-b -> teamIds fica vazio
  const adminEnded = await endTeamMembership(db, primaryActor, {
    teamId: 'team-b',
    targetUid: 'player1',
  });
  assert.equal(adminEnded.ok, true);
  assert.deepEqual(adminEnded.teamIds, []);
  assert.deepEqual(store.get('users/player1')?.teamIds, []);
  assert.deepEqual(store.get('publicProfiles/player1')?.teamIds, []);

  // Verifica trilha de auditoria gravada
  const auditEntries = Array.from(store.entries()).filter(([k]) => k.startsWith('auditLogs/'));
  assert.equal(auditEntries.length, 3);
});

test('Brawl Stars Intelligence: deduplicação de battlelog, retry controlado (429/500 vs 403), lookup e analytics reais', async () => {
  // 1. Deduplicação determinística entre perspectivas opostas da mesma batalha
  const rawBattlePerspectiveA = {
    battleTime: '20261127T180000.000Z',
    event: { id: 15000001, mode: 'gemGrab', map: 'Hard Rock Mine' },
    battle: {
      mode: 'gemGrab',
      type: 'friendly',
      result: 'victory',
      duration: 128,
      starPlayer: { tag: '#A1', name: 'AlphaOne', brawler: { id: 16000000, name: 'SHELLY', power: 11, trophies: 900 } },
      teams: [
        [
          { tag: '#A1', name: 'AlphaOne', brawler: { id: 16000000, name: 'SHELLY', power: 11, trophies: 900 } },
          { tag: '#A2', name: 'AlphaTwo', brawler: { id: 16000001, name: 'COLT', power: 11, trophies: 880 } },
          { tag: '#A3', name: 'AlphaThree', brawler: { id: 16000002, name: 'BULL', power: 11, trophies: 850 } },
        ],
        [
          { tag: '#B1', name: 'BetaOne', brawler: { id: 16000003, name: 'BROCK', power: 11, trophies: 890 } },
          { tag: '#B2', name: 'BetaTwo', brawler: { id: 16000004, name: 'RICO', power: 11, trophies: 870 } },
          { tag: '#B3', name: 'BetaThree', brawler: { id: 16000005, name: 'SPIKE', power: 11, trophies: 910 } },
        ],
      ],
    },
  };
  const rawBattlePerspectiveB = {
    ...rawBattlePerspectiveA,
    battle: {
      ...rawBattlePerspectiveA.battle,
      result: 'defeat',
      teams: [rawBattlePerspectiveA.battle.teams[1], rawBattlePerspectiveA.battle.teams[0]],
    },
  };

  const parsedA = parseBattlelogItem(rawBattlePerspectiveA, '#A1');
  const parsedB = parseBattlelogItem(rawBattlePerspectiveB, '#B1');
  assert(parsedA && parsedB);
  assert.equal(parsedA.battleId, parsedB.battleId);
  assert.equal(
    parsedA.battleId,
    computeBattleDedupId(parsedA.battleTime, parsedA.participantTags, parsedA.mode, parsedA.map)
  );

  // 2. Retry controlado: tenta novamente em 429 e 500, mas NÃO tenta novamente em 403/404
  {
    let attempts = 0;
    const flakyFetch: typeof fetch = async () => {
      attempts += 1;
      if (attempts === 1) return new globalThis.Response('rate limit', { status: 429 });
      if (attempts === 2) return new globalThis.Response('server error', { status: 500 });
      return new globalThis.Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const res = await fetchBrawlApiWithRetry('https://api.brawlstars.com/v1/players/%23A1', 'secret', {
      fetchImpl: flakyFetch,
      sleepImpl: async () => {},
      maxRetries: 3,
    });
    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(attempts, 3);
  }
  {
    let attempts = 0;
    const forbiddenFetch: typeof fetch = async () => {
      attempts += 1;
      return new globalThis.Response(JSON.stringify({ reason: 'accessDenied.invalidIp' }), { status: 403 });
    };
    const res = await fetchBrawlApiWithRetry('https://api.brawlstars.com/v1/players/%23A1', 'secret', {
      fetchImpl: forbiddenFetch,
      sleepImpl: async () => {},
      maxRetries: 3,
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
    assert.equal(attempts, 1);
  }

  // 3. Lookup oficial por Tag com topBrawlers
  {
    const lookup = await lookupBrawlPlayerByTag('2pp', {
      token: 'supercell-secret',
      fetchImpl: async (url) => {
        assert.match(String(url), /\/players\/%232PP$/);
        return new globalThis.Response(
          JSON.stringify({
            tag: '#2PP',
            name: 'AlphaOne',
            trophies: 62000,
            highestTrophies: 64500,
            '3vs3Victories': 9100,
            soloVictories: 210,
            duoVictories: 340,
            club: { tag: '#CLB1', name: 'NXF Fury' },
            brawlers: [
              { id: 16000000, name: 'SHELLY', power: 11, rank: 35, trophies: 1050, highestTrophies: 1100 },
              { id: 16000005, name: 'SPIKE', power: 11, rank: 34, trophies: 990, highestTrophies: 1020 },
            ],
          }),
          { status: 200 }
        );
      },
      sleepImpl: async () => {},
    });
    assert.equal(lookup.ok, true);
    assert.equal(lookup.player?.tag, '#2PP');
    assert.equal(lookup.player?.clubName, 'NXF Fury');
    assert.equal(lookup.player?.brawlersCount, 2);
    assert.equal(lookup.player?.topBrawlers[0]?.name, 'SHELLY');
  }

  // 4. Sync completo com includeBattlelogs=true persiste brawlBattles deduplicadas, playerAnalytics, teamAnalytics e brawlSyncLogs
  {
    const battleWithValidTags = {
      ...rawBattlePerspectiveA,
      battle: {
        ...rawBattlePerspectiveA.battle,
        teams: [
          [
            { tag: '#A101', name: 'AlphaOne', brawler: { id: 16000000, name: 'SHELLY', power: 11, trophies: 900 } },
            { tag: '#A102', name: 'AlphaTwo', brawler: { id: 16000001, name: 'COLT', power: 11, trophies: 880 } },
            { tag: '#A103', name: 'AlphaThree', brawler: { id: 16000002, name: 'BULL', power: 11, trophies: 850 } },
          ],
          [
            { tag: '#B101', name: 'BetaOne', brawler: { id: 16000003, name: 'BROCK', power: 11, trophies: 890 } },
            { tag: '#B102', name: 'BetaTwo', brawler: { id: 16000004, name: 'RICO', power: 11, trophies: 870 } },
            { tag: '#B103', name: 'BetaThree', brawler: { id: 16000005, name: 'SPIKE', power: 11, trophies: 910 } },
          ],
        ],
      },
    };

    const { db, store } = createMockFirestore({
      'teams/team-alpha': { id: 'team-alpha', name: 'NXF Alpha', active: true },
      'users/uA1': {
        uid: 'uA1',
        displayName: 'AlphaOne',
        brawlTag: '#A101',
        brawlTagStatus: 'approved',
        status: 'active',
        teamIds: ['team-alpha'],
      },
      'users/uA2': {
        uid: 'uA2',
        displayName: 'AlphaTwo',
        brawlTag: '#A102',
        brawlTagStatus: 'approved',
        status: 'active',
        teamIds: ['team-alpha'],
      },
      'teamMemberships/team-alpha_uA1': {
        teamId: 'team-alpha',
        uid: 'uA1',
        nickname: 'AlphaOne',
        roleInTeam: 'starter',
        status: 'active',
      },
      'teamMemberships/team-alpha_uA2': {
        teamId: 'team-alpha',
        uid: 'uA2',
        nickname: 'AlphaTwo',
        roleInTeam: 'starter',
        status: 'active',
      },
    });

    const mockFetch: typeof fetch = async (url) => {
      const s = String(url);
      if (s.endsWith('/battlelog')) {
        return new globalThis.Response(
          JSON.stringify({ items: [battleWithValidTags] }),
          { status: 200 }
        );
      }
      return new globalThis.Response(
        JSON.stringify({
          name: s.includes('%23A101') ? 'AlphaOne' : 'AlphaTwo',
          trophies: 60000,
          highestTrophies: 61000,
          '3vs3Victories': 8000,
          soloVictories: 100,
          duoVictories: 200,
        }),
        { status: 200 }
      );
    };

    const res = await syncBrawlStarsStats(
      { force: true, triggeredBy: 'admin1', includeBattlelogs: true },
      { db, token: 'supercell-secret', fetchImpl: mockFetch, sleepImpl: async () => {} }
    );
    assert.equal(res.ok, true);
    assert.equal(res.syncedCount, 2);
    assert.equal(res.newBattlesCount, 1);
    assert.equal(res.duplicateBattlesCount, 1);

    // Exatamente 1 batalha deduplicada gravada em brawlBattles
    const storedBattles = Array.from(store.entries()).filter(([k]) => k.startsWith('brawlBattles/'));
    assert.equal(storedBattles.length, 1);

    // playerAnalytics real gerado para uA1 e uA2
    const analyticsA1 = store.get('playerAnalytics/uA1') as Record<string, unknown>;
    assert(analyticsA1);
    assert.equal(analyticsA1.totalBattles, 1);
    assert.equal(analyticsA1.wins, 1);
    assert.equal(analyticsA1.winRate, 100);
    assert.equal((analyticsA1.brawlerStats as Array<{ brawlerName: string }>)[0]?.brawlerName, 'SHELLY');

    // teamAnalytics real gerado para team-alpha
    const teamAnalytics = store.get('teamAnalytics/team-alpha') as Record<string, unknown>;
    assert(teamAnalytics);
    assert.equal(teamAnalytics.totalBattles, 1);
    assert.equal(teamAnalytics.wins, 1);
    assert.equal(teamAnalytics.winRate, 100);

    // Log de sincronização registrado em brawlSyncLogs
    const syncLogs = Array.from(store.entries()).filter(([k]) => k.startsWith('brawlSyncLogs/'));
    assert.equal(syncLogs.length, 1);
    assert.equal(syncLogs[0][1].status, 'ok');
  }
});

test('NXF Match Tracker: confirma batalha inequívoca, deduplica leituras, envia ambíguas para fila e atualiza classificação', async () => {
  const actor: TournamentActor = { uid: 'admin1', displayName: 'AdminNXF' };
  const scheduledAtMs = Date.parse('2026-11-27T18:00:00.000Z');

  const { db, store } = createMockFirestore({
    'teams/team-a': { id: 'team-a', name: 'NXF Alpha', active: true },
    'teams/team-b': { id: 'team-b', name: 'NXF Beta', active: true },
    'users/uA1': { uid: 'uA1', displayName: 'A1', brawlTag: '#A101', brawlTagStatus: 'approved', status: 'active' },
    'users/uA2': { uid: 'uA2', displayName: 'A2', brawlTag: '#A102', brawlTagStatus: 'approved', status: 'active' },
    'users/uA3': { uid: 'uA3', displayName: 'A3', brawlTag: '#A103', brawlTagStatus: 'approved', status: 'active' },
    'users/uB1': { uid: 'uB1', displayName: 'B1', brawlTag: '#B101', brawlTagStatus: 'approved', status: 'active' },
    'users/uB2': { uid: 'uB2', displayName: 'B2', brawlTag: '#B102', brawlTagStatus: 'approved', status: 'active' },
    'users/uB3': { uid: 'uB3', displayName: 'B3', brawlTag: '#B103', brawlTagStatus: 'approved', status: 'active' },
    'tournaments/t1': {
      name: 'Copa NXF Tracker',
      status: 'ongoing',
      currentStage: 'groups',
      rules: DEFAULT_NXF_TOURNAMENT_RULES,
      participants: [
        { teamId: 'team-a', teamName: 'NXF Alpha', playerTags: ['#A101', '#A102', '#A103'] },
        { teamId: 'team-b', teamName: 'NXF Beta', playerTags: ['#B101', '#B102', '#B103'] },
      ],
      groups: [
        { name: 'A', teamIds: ['team-a', 'team-b'], standings: [], unresolvedTieTeamIds: [] },
      ],
    },
    'matches/m1': {
      tournamentId: 't1',
      tournamentName: 'Copa NXF Tracker',
      stage: 'groups',
      groupName: 'A',
      round: 1,
      format: 'MD3',
      seriesBestOf: 3,
      teamId: 'team-a',
      teamName: 'NXF Alpha',
      teamAId: 'team-a',
      teamBId: 'team-b',
      opponentName: 'NXF Beta',
      scheduledAt: Timestamp.fromMillis(scheduledAtMs),
      status: 'scheduled',
      nxfScore: 0,
      opponentScore: 0,
      games: [],
      locked: false,
      isPublic: true,
    },
  });

  // 1. Batalha inequívoca #1 (3v3 completo, todos os 6 jogadores verificados em lados opostos -> auto_confirm)
  const cleanGame1 = {
    battleTime: '20261127T180500.000Z',
    event: { id: 1, mode: 'gemGrab', map: 'Hard Rock Mine' },
    battle: {
      mode: 'gemGrab',
      type: 'friendly',
      result: 'victory',
      teams: [
        [
          { tag: '#A101', name: 'A1', brawler: { name: 'SHELLY' } },
          { tag: '#A102', name: 'A2', brawler: { name: 'COLT' } },
          { tag: '#A103', name: 'A3', brawler: { name: 'SPIKE' } },
        ],
        [
          { tag: '#B101', name: 'B1', brawler: { name: 'BROCK' } },
          { tag: '#B102', name: 'B2', brawler: { name: 'RICO' } },
          { tag: '#B103', name: 'B3', brawler: { name: 'PIPER' } },
        ],
      ],
    },
  };

  // 2. Batalha ambígua #2 (cobertura parcial de elenco: apenas 1 jogador conhecido do lado B -> pending_review)
  const ambiguousGame2 = {
    battleTime: '20261127T181200.000Z',
    event: { id: 2, mode: 'brawlBall', map: 'Backyard Bowl' },
    battle: {
      mode: 'brawlBall',
      type: 'friendly',
      result: 'victory',
      teams: [
        [
          { tag: '#A101', name: 'A1', brawler: { name: 'MAX' } },
          { tag: '#A102', name: 'A2', brawler: { name: 'GENE' } },
          { tag: '#A103', name: 'A3', brawler: { name: 'SANDY' } },
        ],
        [
          { tag: '#B101', name: 'B1', brawler: { name: 'BYRON' } },
          { tag: '#RAND1', name: 'Sub1', brawler: { name: 'GUS' } },
          { tag: '#RAND2', name: 'Sub2', brawler: { name: 'MELODIE' } },
        ],
      ],
    },
  };

  // Também testa evaluateBattleForMatches diretamente em empate (draw -> pending_review, nunca auto_confirm)
  const drawBattle = parseBattlelogItem(
    {
      ...cleanGame1,
      battleTime: '20261127T182000.000Z',
      battle: { ...cleanGame1.battle, result: 'draw' },
    },
    '#A101'
  );
  assert(drawBattle);
  const drawEval = evaluateBattleForMatches(drawBattle, [
    {
      matchId: 'm1',
      tournamentId: 't1',
      tournamentName: 'Copa NXF Tracker',
      match: store.get('matches/m1') as never,
      scheduledAtMs,
      teamAId: 'team-a',
      teamAName: 'NXF Alpha',
      teamBId: 'team-b',
      teamBName: 'NXF Beta',
      teamATags: ['#A101', '#A102', '#A103'],
      teamBTags: ['#B101', '#B102', '#B103'],
    },
  ]);
  assert.equal(drawEval.disposition, 'pending_review');
  assert(drawEval.reasons.some((r) => /empatada|draw/i.test(r)));

  // Executa ciclo do Match Tracker (lê battlelog de vários jogadores com as mesmas batalhas para testar deduplicação)
  const trackerMockFetch: typeof fetch = async (url) => {
    const u = String(url);
    if (u.includes('%23A101') || u.includes('%23A102')) {
      return new globalThis.Response(
        JSON.stringify({ items: [cleanGame1, ambiguousGame2] }),
        { status: 200 }
      );
    }
    return new globalThis.Response(JSON.stringify({ items: [] }), { status: 200 });
  };

  const cycleRes = await runMatchTrackerCycle(
    { force: true, triggeredBy: 'admin1' },
    {
      db,
      token: 'supercell-secret',
      fetchImpl: trackerMockFetch,
      sleepImpl: async () => {},
      nowMs: () => scheduledAtMs + 20 * 60_000,
    }
  );
  assert.equal(cycleRes.ok, true);
  assert.equal(cycleRes.autoRegisteredGames, 1);
  assert.equal(cycleRes.pendingConfirmations, 1);

  // Partida m1 avançou exatamente para 1 x 0 (não duplicou ao ler A2!) e ainda está live_manual (MD3 precisa de 2)
  const matchAfterCycle = store.get('matches/m1') as Record<string, unknown>;
  assert.equal(matchAfterCycle.nxfScore, 1);
  assert.equal(matchAfterCycle.opponentScore, 0);
  assert.equal(matchAfterCycle.status, 'live_manual');

  // Fila de confirmação administrativa contém exatamente 1 candidato pendente (a batalha ambígua)
  const candidates = Array.from(store.entries()).filter(([k]) =>
    k.startsWith('matchTrackerCandidates/')
  );
  assert.equal(candidates.length, 1);
  const [candKey, candData] = candidates[0];
  const candidateId = candKey.split('/')[1];
  assert.equal(candData.status, 'pending_review');
  assert.equal(candData.matchId, 'm1');
  assert((candData.reasons as string[]).length > 0);

  // Admin aprova a batalha ambígua -> placar vai para 2 x 0 -> série MD3 encerra -> tabela de grupos atualiza com 3 pts para NXF Alpha!
  const approveRes = await resolveMatchTrackerCandidate(db, actor, {
    candidateId,
    decision: 'approve',
    notes: 'Substitutos autorizados pela organização.',
  });
  assert.equal(approveRes.ok, true);
  assert.equal(store.get('matches/m1')?.nxfScore, 2);
  assert.equal(store.get('matches/m1')?.opponentScore, 0);
  assert.equal(store.get('matches/m1')?.status, 'completed');
  assert.equal(store.get('matches/m1')?.winnerTeamId, 'team-a');
  assert.equal(store.get('matches/m1')?.resultSource, 'hybrid');

  // Verifica recálculo automático da classificação do Grupo A
  const groups = (store.get('tournaments/t1')?.groups || []) as Array<{
    name: string;
    standings: Array<{ teamId: string; points: number; wins: number; losses: number }>;
  }>;
  assert.equal(groups[0].standings[0].teamId, 'team-a');
  assert.equal(groups[0].standings[0].points, 3);
  assert.equal(groups[0].standings[0].wins, 1);
  assert.equal(groups[0].standings[1].teamId, 'team-b');
  assert.equal(groups[0].standings[1].points, 0);
});

test('Tournament Engine: grupos MD3, desempate (Pts -> H2H -> Vitórias -> Empate persistente), bloqueio de fase, playoffs MD5 e >2 grupos', async () => {
  const actor: TournamentActor = { uid: 'admin1', displayName: 'AdminNXF' };
  const sampleTs = Timestamp.now();

  // 1. Teste unitário puro de computeGroupStandings:
  //    (a) Confronto direto (H2H) desempata 2 equipes com mesma pontuação
  {
    const h2hRes = computeGroupStandings(
      'A',
      [
        { teamId: 't1', teamName: 'Alpha' },
        { teamId: 't2', teamName: 'Beta' },
        { teamId: 't3', teamName: 'Gamma' },
      ],
      [
        {
          id: 'm1',
          stage: 'groups',
          groupName: 'A',
          format: 'MD3',
          teamId: 't1',
          teamName: 'Alpha',
          teamAId: 't1',
          teamBId: 't2',
          opponentName: 'Beta',
          status: 'completed',
          nxfScore: 1,
          opponentScore: 2,
          winnerTeamId: 't2',
          scheduledAt: sampleTs,
          isPublic: true,
          enteredBy: 'admin1',
        },
        {
          id: 'm2',
          stage: 'groups',
          groupName: 'A',
          format: 'MD3',
          teamId: 't1',
          teamName: 'Alpha',
          teamAId: 't1',
          teamBId: 't3',
          opponentName: 'Gamma',
          status: 'completed',
          nxfScore: 2,
          opponentScore: 0,
          winnerTeamId: 't1',
          scheduledAt: sampleTs,
          isPublic: true,
          enteredBy: 'admin1',
        },
        {
          id: 'm3',
          stage: 'groups',
          groupName: 'A',
          format: 'MD3',
          teamId: 't2',
          teamName: 'Beta',
          teamAId: 't2',
          teamBId: 't3',
          opponentName: 'Gamma',
          status: 'completed',
          nxfScore: 2,
          opponentScore: 1,
          winnerTeamId: 't2',
          scheduledAt: sampleTs,
          isPublic: true,
          enteredBy: 'admin1',
        },
      ],
      DEFAULT_NXF_TOURNAMENT_RULES
    );
    assert.equal(h2hRes.unresolvedTieTeamIds.length, 0);
    assert.equal(h2hRes.standings[0].teamId, 't2'); // 6 pts
    assert.equal(h2hRes.standings[1].teamId, 't1'); // 3 pts
    assert.equal(h2hRes.standings[2].teamId, 't3'); // 0 pts
  }

  //    (b) Empate triplo circular perfeito (A>B, B>C, C>A, todos 2x1 -> 3 pts, H2H 1V/1D, 1 vitória)
  //        NÃO classifica arbitrariamente quando additionalTiebreaker = 'none'
  {
    const circularRes = computeGroupStandings(
      'A',
      [
        { teamId: 't1', teamName: 'Alpha' },
        { teamId: 't2', teamName: 'Beta' },
        { teamId: 't3', teamName: 'Gamma' },
      ],
      [
        {
          id: 'c1',
          stage: 'groups',
          groupName: 'A',
          format: 'MD3',
          teamId: 't1',
          teamName: 'Alpha',
          teamAId: 't1',
          teamBId: 't2',
          opponentName: 'Beta',
          status: 'completed',
          nxfScore: 2,
          opponentScore: 1,
          winnerTeamId: 't1',
          scheduledAt: sampleTs,
          isPublic: true,
          enteredBy: 'admin1',
        },
        {
          id: 'c2',
          stage: 'groups',
          groupName: 'A',
          format: 'MD3',
          teamId: 't2',
          teamName: 'Beta',
          teamAId: 't2',
          teamBId: 't3',
          opponentName: 'Gamma',
          status: 'completed',
          nxfScore: 2,
          opponentScore: 1,
          winnerTeamId: 't2',
          scheduledAt: sampleTs,
          isPublic: true,
          enteredBy: 'admin1',
        },
        {
          id: 'c3',
          stage: 'groups',
          groupName: 'A',
          format: 'MD3',
          teamId: 't3',
          teamName: 'Gamma',
          teamAId: 't3',
          teamBId: 't1',
          opponentName: 'Alpha',
          status: 'completed',
          nxfScore: 2,
          opponentScore: 1,
          winnerTeamId: 't3',
          scheduledAt: sampleTs,
          isPublic: true,
          enteredBy: 'admin1',
        },
      ],
      { ...DEFAULT_NXF_TOURNAMENT_RULES, additionalTiebreaker: 'none' }
    );
    assert.equal(circularRes.unresolvedTieTeamIds.length, 3);
    assert.equal(circularRes.standings.every((r) => r.tieStatus === 'unresolved'), true);
    assert.equal(circularRes.standings.some((r) => r.qualified), false);
  }

  // 2. Fluxo completo de campeonato NXF padrão (2 grupos × 4 equipes -> 12 jogos MD3 -> empate bloqueado -> resolução manual -> lock -> SF1/SF2 MD5 -> FINAL MD5 -> Campeão)
  {
    const { db, store } = createMockFirestore();
    const participants = [
      { teamId: 'a1', teamName: 'Alpha 1', groupName: 'A', playerTags: [] },
      { teamId: 'a2', teamName: 'Alpha 2', groupName: 'A', playerTags: [] },
      { teamId: 'a3', teamName: 'Alpha 3', groupName: 'A', playerTags: [] },
      { teamId: 'a4', teamName: 'Alpha 4', groupName: 'A', playerTags: [] },
      { teamId: 'b1', teamName: 'Beta 1', groupName: 'B', playerTags: [] },
      { teamId: 'b2', teamName: 'Beta 2', groupName: 'B', playerTags: [] },
      { teamId: 'b3', teamName: 'Beta 3', groupName: 'B', playerTags: [] },
      { teamId: 'b4', teamName: 'Beta 4', groupName: 'B', playerTags: [] },
    ];

    const created = await createConfiguredTournament(db, actor, {
      name: 'NXF Major Season 1',
      participants,
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const tid = created.id;

    // Verifica padrão configurável NXF
    assert.equal(created.rules.groupCount, 2);
    assert.equal(created.rules.teamsPerGroup, 4);
    assert.equal(created.rules.groupMatchFormat, 'MD3');
    assert.equal(created.rules.playoffMatchFormat, 'MD5');
    assert.equal(created.rules.winPoints, 3);
    assert.equal(created.rules.lossPoints, 0);
    assert.equal(created.rules.qualifiersPerGroup, 2);

    const gen = await generateTournamentGroupStage(db, actor, tid);
    assert.equal(gen.ok, true);
    if (!gen.ok) return;
    assert.equal(gen.groupsCount, 2);
    assert.equal(gen.matchesCreated, 12); // 6 confrontos por grupo em turno único

    // Tentar avançar antes de concluir todos os confrontos -> bloqueado (409)
    const prematureAdvance = await advanceTournamentStage(db, actor, tid);
    assert.equal(prematureAdvance.ok, false);
    if (!prematureAdvance.ok) assert.equal(prematureAdvance.status, 409);

    // Preenche resultados:
    // Grupo A: a1 vence todos (9 pts), e a2/a3/a4 criam empate triplo circular (3 pts cada, tudo 2x1)!
    // Grupo B: b1 (9 pts), b2 (6 pts), b3 (3 pts), b4 (0 pts) — sem empate.
    const groupMatches: Array<Record<string, unknown> & { id: string }> = Array.from(store.entries())
      .filter(([k, v]) => k.startsWith('matches/') && v.tournamentId === tid && v.stage === 'groups')
      .map(([k, v]) => ({ ...(v as Record<string, unknown>), id: k.split('/')[1] }));
    assert.equal(groupMatches.length, 12);

    const winnerForPair = (a: string, b: string): string => {
      const set = new Set([a, b]);
      // Grupo A
      if (set.has('a1')) return 'a1';
      if (set.has('a2') && set.has('a3')) return 'a2';
      if (set.has('a3') && set.has('a4')) return 'a3';
      if (set.has('a4') && set.has('a2')) return 'a4';
      // Grupo B (ordem estrita b1 > b2 > b3 > b4)
      return a < b ? a : b;
    };

    for (const m of groupMatches) {
      const teamAId = String(m.teamAId);
      const teamBId = String(m.teamBId);
      const winner = winnerForPair(teamAId, teamBId);
      const res = await recordTournamentMatchResult(db, actor, {
        matchId: m.id,
        teamAScore: winner === teamAId ? 2 : 1,
        teamBScore: winner === teamBId ? 2 : 1,
        finalize: true,
      });
      assert.equal(res.ok, true);
    }

    // Todos os 12 confrontos foram concluídos, MAS há empate triplo persistente no Grupo A -> avanço BLOQUEADO (409)!
    const blockedByTie = await advanceTournamentStage(db, actor, tid);
    assert.equal(blockedByTie.ok, false);
    if (!blockedByTie.ok) {
      assert.equal(blockedByTie.status, 409);
      assert.match(blockedByTie.error, /empate não resolvido/i);
    }

    // Admin define ordem manual explícita para o Grupo A (a1, a3, a2, a4) -> resolve empate
    const resolveTie = await configureTournament(db, actor, tid, {
      manualTieBreakByGroup: { A: ['a1', 'a3', 'a2', 'a4'] },
    });
    assert.equal(resolveTie.ok, true);

    // Agora avança para Playoffs -> trava grupos e cria SF1 (1º A × 2º B = a1 × b2) e SF2 (1º B × 2º A = b1 × a3) em MD5!
    const toPlayoffs = await advanceTournamentStage(db, actor, tid);
    assert.equal(toPlayoffs.ok, true);
    if (!toPlayoffs.ok) return;
    assert.equal(toPlayoffs.nextStage, 'playoffs');
    assert.equal(toPlayoffs.createdMatchesCount, 2);

    // Fase de grupos travada: tentar alterar qualquer partida de grupo deve falhar com 409
    const editLocked = await recordTournamentMatchResult(db, actor, {
      matchId: groupMatches[0].id,
      teamAScore: 0,
      teamBScore: 2,
      finalize: true,
    });
    assert.equal(editLocked.ok, false);
    if (!editLocked.ok) assert.equal(editLocked.status, 409);

    const playoffMatches: Array<Record<string, unknown> & { id: string }> = Array.from(store.entries())
      .filter(([k, v]) => k.startsWith('matches/') && v.tournamentId === tid && v.stage === 'playoffs')
      .map(([k, v]) => ({ ...(v as Record<string, unknown>), id: k.split('/')[1] }));
    assert.equal(playoffMatches.length, 2);
    const sf1 = playoffMatches.find((m) => m.bracketSlot === 'SF1')!;
    const sf2 = playoffMatches.find((m) => m.bracketSlot === 'SF2')!;
    assert.equal(sf1.format, 'MD5');
    assert.equal(sf1.teamAId, 'a1');
    assert.equal(sf1.teamBId, 'b2');
    assert.equal(sf2.format, 'MD5');
    assert.equal(sf2.teamAId, 'b1');
    assert.equal(sf2.teamBId, 'a3');

    // Conclui SF1 (a1 vence 3x1) e SF2 (b1 vence 3x2) -> avança para Grand Final em MD5
    await recordTournamentMatchResult(db, actor, { matchId: sf1.id, teamAScore: 3, teamBScore: 1, finalize: true });
    await recordTournamentMatchResult(db, actor, { matchId: sf2.id, teamAScore: 3, teamBScore: 2, finalize: true });

    const toFinal = await advanceTournamentStage(db, actor, tid);
    assert.equal(toFinal.ok, true);
    if (!toFinal.ok) return;
    assert.equal(toFinal.nextStage, 'final');
    assert.equal(toFinal.createdMatchesCount, 1);

    const finalMatch: Record<string, unknown> & { id: string } = Array.from(store.entries())
      .filter(([k, v]) => k.startsWith('matches/') && v.tournamentId === tid && v.stage === 'final')
      .map(([k, v]) => ({ ...(v as Record<string, unknown>), id: k.split('/')[1] }))[0];
    assert.equal(finalMatch.format, 'MD5');
    assert.equal(finalMatch.teamAId, 'a1');
    assert.equal(finalMatch.teamBId, 'b1');

    // Conclui Grande Final (a1 vence 3x0) -> encerra torneio e coroa campeã Alpha 1
    await recordTournamentMatchResult(db, actor, { matchId: finalMatch.id, teamAScore: 3, teamBScore: 0, finalize: true });
    const complete = await advanceTournamentStage(db, actor, tid);
    assert.equal(complete.ok, true);
    if (!complete.ok) return;
    assert.equal(complete.nextStage, 'completed');
    assert.equal(complete.championTeamName, 'Alpha 1');
    assert.equal(store.get(`tournaments/${tid}`)?.status, 'completed');
  }

  // 3. Mais de 2 grupos (3 grupos × 2 equipes): exige chaveamento administrativo explícito antes de gerar playoffs
  {
    const { db, store } = createMockFirestore();
    const created3 = await createConfiguredTournament(db, actor, {
      name: 'NXF Tri-Group Cup',
      rules: { groupCount: 3, teamsPerGroup: 2, qualifiersPerGroup: 2 },
      participants: [
        { teamId: 'g1a', teamName: 'G1A', groupName: 'A', playerTags: [] },
        { teamId: 'g1b', teamName: 'G1B', groupName: 'A', playerTags: [] },
        { teamId: 'g2a', teamName: 'G2A', groupName: 'B', playerTags: [] },
        { teamId: 'g2b', teamName: 'G2B', groupName: 'B', playerTags: [] },
        { teamId: 'g3a', teamName: 'G3A', groupName: 'C', playerTags: [] },
        { teamId: 'g3b', teamName: 'G3B', groupName: 'C', playerTags: [] },
      ],
    });
    assert.equal(created3.ok, true);
    if (!created3.ok) return;
    const tid3 = created3.id;

    const gen3 = await generateTournamentGroupStage(db, actor, tid3);
    assert.equal(gen3.ok, true);

    const matches3 = Array.from(store.entries())
      .filter(([k, v]) => k.startsWith('matches/') && v.tournamentId === tid3 && v.stage === 'groups')
      .map(([k]) => k.split('/')[1]);
    for (const mId of matches3) {
      await recordTournamentMatchResult(db, actor, { matchId: mId, teamAScore: 2, teamBScore: 0, finalize: true });
    }

    // Sem definição administrativa -> bloqueado com 400
    const missingBracket = await advanceTournamentStage(db, actor, tid3);
    assert.equal(missingBracket.ok, false);
    if (!missingBracket.ok) {
      assert.equal(missingBracket.status, 400);
      assert.match(missingBracket.error, /chaveamento administrativo/i);
    }

    // Com playoffBracketConfig explícito -> gera playoffs MD5 corretamente
    const explicitPlayoffs = await advanceTournamentStage(db, actor, tid3, {
      playoffBracketConfig: [
        { slot: 'QF1', label: 'Quartas 1', teamAKey: 'A:1', teamBKey: 'C:2' },
        { slot: 'QF2', label: 'Quartas 2', teamAKey: 'B:1', teamBKey: 'A:2' },
      ],
    });
    assert.equal(explicitPlayoffs.ok, true);
    if (explicitPlayoffs.ok) {
      assert.equal(explicitPlayoffs.nextStage, 'playoffs');
      assert.equal(explicitPlayoffs.createdMatchesCount, 2);
    }
  }
});

test('Navegação do painel agrupa domínios e respeita permissões de cada cargo', () => {
  const makeUser = (roles: Array<'candidate' | 'player' | 'coach' | 'manager' | 'delegated_admin' | 'primary_admin'>) => ({
    uid: `u_${roles.join('_')}`,
    fullName: 'Teste NXF',
    displayName: 'Teste',
    code: '#TST001',
    roles,
    teamIds: ['team-test'],
    status: 'active' as const,
  });

  // 1. Administrador Principal: vê os 4 grupos e todas as 9 rotas
  const primaryCaps = resolveUnifiedCapabilities(makeUser(['primary_admin']), {
    uid: 'u_primary_admin',
    role: 'primary_admin',
    permissions: ['*'],
    active: true,
    grantedBy: 'u_primary_admin',
  });
  const primaryGroups = buildPanelNavigation(primaryCaps);
  assert.deepEqual(
    primaryGroups.map((g) => g.label),
    ['Visão Geral', 'Operação', 'Conteúdo', 'Administração']
  );
  const primaryPaths = primaryGroups.flatMap((g) => g.items.map((i) => i.to));
  assert.deepEqual(primaryPaths, [
    '/painel',
    '/painel/perfil',
    '/painel/notificacoes',
    '/painel/organizacao',
    '/painel/competitivo',
    '/painel/treinamentos',
    '/painel/recrutamento',
    '/painel/studio',
    '/painel/system',
  ]);
  assert.equal(resolveActiveNavItem(primaryGroups, '/painel')?.item.id, 'dashboard');
  assert.equal(resolveActiveNavItem(primaryGroups, '/painel/organizacao/')?.group.id, 'operations');
  assert.equal(resolveActiveNavItem(primaryGroups, '/painel/studio')?.group.id, 'content');
  assert.equal(resolveActiveNavItem(primaryGroups, '/painel/system')?.group.id, 'administration');
  assert.equal(resolveActiveNavItem(primaryGroups, '/rota-invalida'), null);

  // 2. Admin Delegado somente teams.manage: sem grupo Conteúdo, mantém Administração
  const delegatedTeamsCaps = resolveUnifiedCapabilities(makeUser(['delegated_admin']), {
    uid: 'u_delegated_admin',
    role: 'delegated_admin',
    permissions: ['teams.manage'],
    active: true,
    grantedBy: 'u_primary_admin',
  });
  const delegatedTeamsGroups = buildPanelNavigation(delegatedTeamsCaps);
  assert.deepEqual(
    delegatedTeamsGroups.map((g) => g.label),
    ['Visão Geral', 'Operação', 'Administração']
  );

  // 3. Admin Delegado com cms.manage: inclui Conteúdo (Portal e CMS)
  const delegatedCmsCaps = resolveUnifiedCapabilities(makeUser(['delegated_admin']), {
    uid: 'u_delegated_admin',
    role: 'delegated_admin',
    permissions: ['cms.manage'],
    active: true,
    grantedBy: 'u_primary_admin',
  });
  const delegatedCmsGroups = buildPanelNavigation(delegatedCmsCaps);
  assert.deepEqual(
    delegatedCmsGroups.map((g) => g.label),
    ['Visão Geral', 'Operação', 'Conteúdo', 'Administração']
  );

  // 4. Manager, Coach e Player: somente Visão Geral e Operação (sem Conteúdo nem Administração)
  for (const role of ['manager', 'coach', 'player'] as const) {
    const caps = resolveUnifiedCapabilities(makeUser([role]), null);
    const groups = buildPanelNavigation(caps);
    assert.deepEqual(
      groups.map((g) => g.label),
      ['Visão Geral', 'Operação']
    );
    const paths = groups.flatMap((g) => g.items.map((i) => i.to));
    assert(paths.includes('/painel/organizacao'));
    assert(!paths.includes('/painel/studio'));
    assert(!paths.includes('/painel/system'));
  }

  // 5. Candidato: vê Visão Geral e somente Recrutamento em Operação
  const candidateCaps = resolveUnifiedCapabilities(makeUser(['candidate']), null);
  const candidateGroups = buildPanelNavigation(candidateCaps);
  assert.deepEqual(
    candidateGroups.map((g) => g.label),
    ['Visão Geral', 'Operação']
  );
  assert.deepEqual(
    candidateGroups.find((g) => g.id === 'operations')?.items.map((i) => i.to),
    ['/painel/recrutamento']
  );

  assert.equal(formatTeamRoleLabel('starter'), 'Titular');
  assert.equal(formatTeamRoleLabel('manager'), 'Gerente');
  assert.equal(formatTeamRoleLabel(undefined), 'Integrante');
});

test('Organization Helpers preservam equipes legadas e filtram diretório por nome, código ou Brawl Tag mantendo UID', () => {
  // Equipe legada sem campos opcionais (ex.: documento existente criado fora do fluxo atual)
  const legacyTeam = { id: 'chifre', name: 'Chifre' };
  assert.equal(resolveTeamVisibility(legacyTeam), 'unknown');
  assert.equal(formatTeamVisibilityLabel(legacyTeam), 'Visibilidade não definida');
  assert.equal(isTeamActive(legacyTeam), true);

  assert.equal(formatTeamVisibilityLabel({ id: 'a', name: 'Alpha', isPublic: true }), 'Pública no portal');
  assert.equal(formatTeamVisibilityLabel({ id: 'b', name: 'Beta', isPublic: false }), 'Interna');
  assert.equal(isTeamActive({ id: 'c', name: 'Archived', active: false }), false);

  assert.equal(slugifyTeamId('  NXF Fúria Academy 2026! '), 'nxf-furia-academy-2026');

  const directory = buildMemberDirectory({
    users: [
      {
        uid: 'uid_alpha_1',
        fullName: 'Lucas Silva',
        displayName: 'FuryLux',
        code: '#NXF101',
        brawlTag: '#2PP99AA',
        roles: ['player'],
        status: 'active',
      },
      {
        uid: 'uid_susp_1',
        fullName: 'Conta Suspensa',
        displayName: 'BlockedUser',
        code: '#SUSP99',
        roles: ['player'],
        status: 'suspended',
      },
    ],
    publicProfiles: [
      {
        uid: 'uid_alpha_1',
        nickname: 'FuryLux',
        publicRole: 'Jogador',
        layout: 'competitive',
        brawlTag: '#2PP99AA',
        isActiveMember: true,
        showInEntrySelector: true,
        moderationStatus: 'approved',
      },
      {
        uid: 'uid_public_2',
        nickname: 'VortexBR',
        publicRole: 'Jogador',
        layout: 'competitive',
        brawlTag: '#88QQVTX',
        isActiveMember: true,
        showInEntrySelector: true,
        moderationStatus: 'approved',
      },
    ],
    memberships: [
      {
        id: 'chifre_uid_legacy_3',
        teamId: 'chifre',
        uid: 'uid_legacy_3',
        nickname: 'LegacyCap',
        roleInTeam: 'manager',
        status: 'active',
      },
    ],
  });

  // Usuário suspenso não entra no seletor; 3 integrantes válidos ordenados por displayName
  assert.equal(directory.length, 3);
  assert.equal(directory.some((m) => m.uid === 'uid_susp_1'), false);

  // Busca por Brawl Tag sem '#' retorna o membro correto preservando o UID interno
  const byTag = filterMemberDirectory(directory, '88qqvtx');
  assert.equal(byTag.length, 1);
  assert.equal(byTag[0].uid, 'uid_public_2');

  // Busca por código NXF com '#' retorna o membro correto
  const byCode = filterMemberDirectory(directory, '#nxf101');
  assert.equal(byCode.length, 1);
  assert.equal(byCode[0].uid, 'uid_alpha_1');

  // Busca por nome completo retorna mesmo quando displayName difere
  const byFullName = filterMemberDirectory(directory, 'lucas silva');
  assert.equal(byFullName.length, 1);
  assert.equal(byFullName[0].uid, 'uid_alpha_1');

  // Busca por apelido de integrante oriundo de membership legado
  const byLegacyNick = filterMemberDirectory(directory, 'legacycap');
  assert.equal(byLegacyNick.length, 1);
  assert.equal(byLegacyNick[0].uid, 'uid_legacy_3');
});

test('Fila de resultados a validar aplica RBAC competitivo no backend e classifica estados de partida', async () => {
  const { db } = createMockFirestore({
    'users/u_primary': {
      uid: 'u_primary',
      displayName: 'Admin Principal',
      roles: ['primary_admin'],
      status: 'active',
    },
    'admins/u_primary': {
      uid: 'u_primary',
      role: 'primary_admin',
      permissions: ['*'],
      active: true,
    },
    'users/u_del_comp': {
      uid: 'u_del_comp',
      displayName: 'Delegado Competitivo',
      roles: ['delegated_admin'],
      status: 'active',
    },
    'admins/u_del_comp': {
      uid: 'u_del_comp',
      role: 'delegated_admin',
      permissions: ['competitive.manage'],
      active: true,
    },
    'users/u_del_teams': {
      uid: 'u_del_teams',
      displayName: 'Delegado Equipes',
      roles: ['delegated_admin'],
      status: 'active',
    },
    'admins/u_del_teams': {
      uid: 'u_del_teams',
      role: 'delegated_admin',
      permissions: ['teams.manage'],
      active: true,
    },
    'users/u_manager': {
      uid: 'u_manager',
      displayName: 'Gestor Alpha',
      roles: ['manager'],
      status: 'active',
    },
    'users/u_coach': {
      uid: 'u_coach',
      displayName: 'Coach Alpha',
      roles: ['coach'],
      status: 'active',
    },
    'users/u_player': {
      uid: 'u_player',
      displayName: 'Jogador Alpha',
      roles: ['player'],
      status: 'active',
    },
    'users/u_candidate': {
      uid: 'u_candidate',
      displayName: 'Candidato Novo',
      roles: ['candidate'],
      status: 'active',
    },
    'matchTrackerCandidates/cand_1': {
      matchId: 'match_1',
      status: 'pending_review',
      confidence: 0.92,
      detectedAt: Timestamp.now(),
      teamAName: 'NXF Alpha',
      teamBName: 'Rival FC',
      proposedScoreA: 2,
      proposedScoreB: 1,
    },
    'matchTrackerCandidates/cand_2': {
      matchId: 'match_2',
      status: 'confirmed',
      confidence: 0.95,
      detectedAt: Timestamp.now(),
    },
  });

  const deps: AuthDeps = {
    verifyIdToken: async (token: string) => ({ uid: token, email: `${token}@nxf.test` }) as never,
    db,
  };

  const app = express();
  const requireAuthMock = createRequireAuth(() => deps);
  app.get(
    '/api/match-tracker/status',
    requireAuthMock,
    requireCapability((c) => c.canManageCompetitive),
    async (_req: Request, res: Response) => {
      const status = await getMatchTrackerStatus(db);
      res.json(status);
    }
  );

  await withServer(app, async (baseUrl) => {
    // Cargos autorizados: primary_admin, delegated_admin (competitive.manage), manager e coach
    for (const allowedUid of ['u_primary', 'u_del_comp', 'u_manager', 'u_coach']) {
      const res = await fetch(`${baseUrl}/api/match-tracker/status`, {
        headers: { Authorization: `Bearer ${allowedUid}` },
      });
      assert.equal(res.status, 200, `${allowedUid} deveria acessar fila de validação`);
      const body = (await res.json()) as {
        pendingCandidates: Array<{ id: string }>;
      };
      assert.equal(body.pendingCandidates.length, 1);
      assert.equal(body.pendingCandidates[0].id, 'cand_1');
    }

    // Cargos sem permissão competitiva: player, candidate e delegated_admin sem competitive.manage
    for (const blockedUid of ['u_player', 'u_candidate', 'u_del_teams']) {
      const res = await fetch(`${baseUrl}/api/match-tracker/status`, {
        headers: { Authorization: `Bearer ${blockedUid}` },
      });
      assert.equal(res.status, 403, `${blockedUid} deveria ser bloqueado na fila de validação`);
    }
  });

  // Diferenciação clara entre Partida encerrada, Resultado pendente e Resultado validado
  const completedNoValidation = classifyMatchResultState(
    {
      status: 'completed',
      locked: false,
      resultSource: 'manual',
      nxfScore: 2,
      opponentScore: 1,
    },
    0
  );
  assert.equal(completedNoValidation.state, 'completed');
  assert.equal(completedNoValidation.label, 'Partida encerrada');

  const pendingValidation = classifyMatchResultState(
    {
      status: 'completed',
      locked: false,
      resultSource: 'manual',
      nxfScore: 2,
      opponentScore: 0,
    },
    1
  );
  assert.equal(pendingValidation.state, 'pending_validation');
  assert.equal(pendingValidation.label, 'Resultado pendente');

  const validatedResult = classifyMatchResultState(
    {
      status: 'completed',
      locked: true,
      resultSource: 'auto_tracker',
      nxfScore: 3,
      opponentScore: 1,
    },
    0
  );
  assert.equal(validatedResult.state, 'validated');
  assert.equal(validatedResult.label, 'Resultado validado');
});

test('Governança protege o último Administrador Principal inclusive em revogações concorrentes e via /roles', async () => {
  const claimsLog: Array<{ uid: string; claims: Record<string, unknown> }> = [];
  const revokedTokens: string[] = [];
  const mockAuth = {
    async setCustomUserClaims(uid: string, claims: Record<string, unknown> | null) {
      claimsLog.push({ uid, claims: claims || {} });
    },
    async revokeRefreshTokens(uid: string) {
      revokedTokens.push(uid);
    },
  };

  const primaryCaps = resolveServerCapabilities(
    {
      uid: 'u_p1',
      fullName: 'Primary One',
      displayName: 'Primary One',
      code: '#NXFP1',
      roles: ['primary_admin'],
      status: 'active',
    },
    { uid: 'u_p1', role: 'primary_admin', permissions: ['*'], active: true, grantedBy: 'u_p1' }
  );
  const actor1 = { uid: 'u_p1', displayName: 'Primary One', capabilities: primaryCaps };
  const actor2 = { uid: 'u_p2', displayName: 'Primary Two', capabilities: primaryCaps };

  // 1. Conta única de Administrador Principal não pode ser revogada nem rebaixada via /roles
  const single = createMockFirestore({
    'systemSettings/global': { primaryAdminCount: 1 },
    'users/u_p1': { uid: 'u_p1', displayName: 'Primary One', roles: ['primary_admin'], status: 'active' },
    'admins/u_p1': { uid: 'u_p1', role: 'primary_admin', permissions: ['*'], active: true },
  });

  const revokeSole = await updatePrimaryAdminRole(single.db, mockAuth, actor1, {
    targetUid: 'u_p1',
    action: 'revoke',
  });
  assert.equal(revokeSole.ok, false);
  assert.equal(revokeSole.status, 409);
  assert.equal(revokeSole.code, 'LAST_PRIMARY');
  assert.equal((single.store.get('admins/u_p1') as { active?: boolean }).active, true);

  const demoteToCandidate = await assignUserRole(single.db, mockAuth, actor1, {
    targetUid: 'u_p1',
    role: 'candidate',
  });
  assert.equal(demoteToCandidate.ok, false);
  assert.equal(demoteToCandidate.status, 409);

  const demoteToDelegated = await assignUserRole(single.db, mockAuth, actor1, {
    targetUid: 'u_p1',
    role: 'delegated_admin',
    delegatedPermissions: ['teams.manage'],
  });
  assert.equal(demoteToDelegated.ok, false);
  assert.equal(demoteToDelegated.status, 409);

  // 2. Dois Administradores Principais disparando revogação simultânea: exatamente 1 sucesso e 1 bloqueio (409)
  const dual = createMockFirestore({
    'systemSettings/global': { primaryAdminCount: 2 },
    'users/u_p1': { uid: 'u_p1', displayName: 'Primary One', roles: ['primary_admin'], status: 'active' },
    'admins/u_p1': { uid: 'u_p1', role: 'primary_admin', permissions: ['*'], active: true },
    'users/u_p2': { uid: 'u_p2', displayName: 'Primary Two', roles: ['primary_admin'], status: 'active' },
    'admins/u_p2': { uid: 'u_p2', role: 'primary_admin', permissions: ['*'], active: true },
  });

  const [r1, r2] = await Promise.all([
    updatePrimaryAdminRole(dual.db, mockAuth, actor1, { targetUid: 'u_p2', action: 'revoke' }),
    updatePrimaryAdminRole(dual.db, mockAuth, actor2, { targetUid: 'u_p1', action: 'revoke' }),
  ]);

  const succeeded = [r1, r2].filter((r) => r.ok);
  const blocked = [r1, r2].filter((r) => !r.ok);
  assert.equal(succeeded.length, 1);
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].status, 409);
  assert.equal(blocked[0].code, 'LAST_PRIMARY');

  const remainingActive = ['admins/u_p1', 'admins/u_p2'].filter(
    (k) => (dual.store.get(k) as { active?: boolean }).active === true
  );
  assert.equal(remainingActive.length, 1);
  assert.equal(
    (dual.store.get('systemSettings/global') as { primaryAdminCount?: number }).primaryAdminCount,
    1
  );
  assert.equal(revokedTokens.length, 1);
});

test('Diagnóstico Supercell classifica 403/404/429/5xx corretamente e só marca operacional após HTTP 200', async () => {
  // Sanitização defensiva do token (aspas, quebras de linha e prefixo Bearer duplicado)
  assert.equal(normalizeBrawlToken(' "Bearer abc.def.ghi\r\n" '), 'abc.def.ghi');
  assert.equal(normalizeBrawlToken("'eyJhbGciOi'"), 'eyJhbGciOi');

  // Classificação detalhada de falhas Supercell
  const authInvalid = classifySupercellFailureDetailed(
    403,
    JSON.stringify({ reason: 'accessDenied', message: 'Invalid authorization' }),
    true
  );
  assert.equal(authInvalid.category, 'auth_rejected');
  assert.equal(authInvalid.authFailureKind, 'invalid_authorization');

  const invalidIp = classifySupercellFailureDetailed(
    403,
    JSON.stringify({ reason: 'accessDenied.invalidIp', message: 'Invalid authorization: API key does not allow access from IP 1.2.3.4' }),
    true
  );
  assert.equal(invalidIp.category, 'auth_rejected');
  assert.equal(invalidIp.authFailureKind, 'invalid_ip');

  const notFound = classifySupercellFailureDetailed(404, '{"reason":"notFound"}', false);
  assert.equal(notFound.category, 'tag_not_found');

  const rateLimited = classifySupercellFailureDetailed(429, '{"reason":"throttled"}', false);
  assert.equal(rateLimited.category, 'temporary_unavailable');

  const origToken = process.env.BRAWL_STARS_API_TOKEN;
  const origBaseUrl = process.env.BRAWL_STARS_API_BASE_URL;
  process.env.BRAWL_STARS_API_TOKEN = '"Bearer token_valido_teste"';
  process.env.BRAWL_STARS_API_BASE_URL = 'https://proxy.nxf.example/v1';

  try {
    // 1. Token + proxy configurados SEM sucesso confirmado => aguardando verificação (isOperational = false)
    const { db } = createMockFirestore({
      'systemSettings/global': { brawlApiConfigured: false },
    });
    const initialStatus = await getBrawlSyncStatus({ db });
    assert.equal(initialStatus.isOperational, false);
    assert.equal(initialStatus.diagnosticCategory, 'awaiting_verification');

    // 2. Teste com HTTP 404 (tag inexistente) NUNCA marca operacional
    const mockFetch404: typeof fetch = async () =>
      new Response(JSON.stringify({ reason: 'notFound' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    const test404 = await testBrawlStarsApiConnection('#NOPE999', { db, fetchImpl: mockFetch404 });
    assert.equal(test404.ok, false);
    assert.equal(test404.brawlApiConfigured, false);
    assert.equal(test404.diagnosticCategory, 'tag_not_found');

    const statusAfter404 = await getBrawlSyncStatus({ db });
    assert.equal(statusAfter404.isOperational, false);
    assert.equal(statusAfter404.brawlApiConfigured, false);
    assert.equal(statusAfter404.diagnosticCategory, 'tag_not_found');

    // 3. Teste com HTTP 403 Invalid authorization registra última tentativa e mantém não operacional
    let capturedAuthHeader = '';
    const mockFetch403: typeof fetch = async (_url, init) => {
      capturedAuthHeader = String((init?.headers as Record<string, string>)?.Authorization || '');
      return new Response(
        JSON.stringify({ reason: 'accessDenied', message: 'Invalid authorization' }),
        { status: 403, headers: { 'content-type': 'application/json' } }
      );
    };
    const test403 = await testBrawlStarsApiConnection('#2PP', { db, fetchImpl: mockFetch403 });
    assert.equal(capturedAuthHeader, 'Bearer token_valido_teste');
    assert.equal(test403.ok, false);
    assert.equal(test403.diagnosticCategory, 'auth_rejected');
    assert.equal(test403.authFailureKind, 'invalid_authorization');

    const statusAfter403 = await getBrawlSyncStatus({ db });
    assert.equal(statusAfter403.isOperational, false);
    assert.equal(statusAfter403.diagnosticCategory, 'auth_rejected');
    assert.equal(statusAfter403.authFailureKind, 'invalid_authorization');
    assert.ok(statusAfter403.lastRunAt);
    assert.equal(statusAfter403.lastSuccessAt, null);

    // Apresentação unificada (Dashboard + NXF System) reflete o mesmo diagnóstico e próxima ação
    const diag403 = describeBrawlDiagnostic(statusAfter403);
    assert.equal(diag403.category, 'auth_rejected');
    assert.equal(diag403.isOperational, false);
    assert.equal(resolveBrawlDiagnosticCategory(statusAfter403), 'auth_rejected');
    assert.match(diag403.nextAction, /Invalid authorization|Render|proxy/i);

    // 4. Somente resposta HTTP 200 real com tag válida marca a integração como operacional
    const mockFetch200: typeof fetch = async () =>
      new Response(
        JSON.stringify({ tag: '#2PP', name: 'FuryLux', trophies: 42000 }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    const test200 = await testBrawlStarsApiConnection('#2PP', { db, fetchImpl: mockFetch200 });
    assert.equal(test200.ok, true);
    assert.equal(test200.brawlApiConfigured, true);
    assert.equal(test200.diagnosticCategory, 'operational');

    const statusAfter200 = await getBrawlSyncStatus({ db });
    assert.equal(statusAfter200.isOperational, true);
    assert.equal(statusAfter200.brawlApiConfigured, true);
    assert.equal(statusAfter200.diagnosticCategory, 'operational');
    assert.ok(statusAfter200.lastSuccessAt);

    const diag200 = describeBrawlDiagnostic(statusAfter200);
    assert.equal(diag200.isOperational, true);
    assert.equal(diag200.statusLabel, 'Operacional');
  } finally {
    if (origToken === undefined) delete process.env.BRAWL_STARS_API_TOKEN;
    else process.env.BRAWL_STARS_API_TOKEN = origToken;
    if (origBaseUrl === undefined) delete process.env.BRAWL_STARS_API_BASE_URL;
    else process.env.BRAWL_STARS_API_BASE_URL = origBaseUrl;
  }
});

test('Fotos de perfil aceitam apenas mídia interna gerenciada e preservam documentos antigos com banner legado', () => {
  // Upload interno gerenciado (/api/media/<id>) é aceito
  assert.equal(resolveProfileAvatarUrl('/api/media/m_12345abc'), '/api/media/m_12345abc');
  assert.equal(
    resolveProfileAvatarUrl('https://nxf.onrender.com/api/media/m_9988xyz'),
    'https://nxf.onrender.com/api/media/m_9988xyz'
  );
  assert.equal(isManagedProfileMediaUrl('/api/media/m_12345abc'), true);
  assert.equal(extractManagedMediaId('/api/media/m_12345abc'), 'm_12345abc');

  // Links externos legados e URLs inválidas retornam null para exibir avatar padrão
  for (const legacyOrExternal of [
    '',
    '   ',
    'https://i.imgur.com/legacy-avatar.png',
    'http://example.com/photo.jpg',
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
  ]) {
    assert.equal(resolveProfileAvatarUrl(legacyOrExternal), null);
    assert.equal(isManagedProfileMediaUrl(legacyOrExternal), false);
    assert.equal(extractManagedMediaId(legacyOrExternal), null);
  }

  // Documento legado com bannerUrl e avatarUrl externo é tolerado sem erro ou remoção de dados
  const legacyProfileDoc = {
    uid: 'uid_legacy_banner',
    nickname: 'VeteranoNXF',
    publicRole: 'Jogador Oficial',
    avatarUrl: 'https://cdn.external.example/old-avatar.png',
    bannerUrl: 'https://cdn.external.example/old-banner.jpg',
  };
  assert.equal(resolveProfileAvatarUrl(legacyProfileDoc.avatarUrl), null);
  assert.equal(legacyProfileDoc.bannerUrl, 'https://cdn.external.example/old-banner.jpg');
});

test('Etapa 3 — Cadastro de integrante aprovado, exclusão de perfil somente admin da contagem esportiva, remoção e cancelamento de convite', async () => {
  const { db, store } = createMockFirestore({
    'teams/nxf-alpha': { id: 'nxf-alpha', name: 'NXF Alpha', active: true, isPublic: true },
    'users/admin1': {
      uid: 'admin1',
      fullName: 'Admin Principal',
      displayName: 'AdminPrincipal',
      code: '#ADM1',
      roles: ['primary_admin'],
      teamIds: [],
      status: 'active',
    },
    'admins/admin1': {
      uid: 'admin1',
      role: 'primary_admin',
      permissions: ['*'],
      active: true,
      grantedBy: 'admin1',
    },
    'invitations/inv-pending-1': {
      targetName: 'Convidado Pendente',
      targetCode: '#PEND1',
      role: 'player',
      status: 'pending',
      tokenHash: 'hash123',
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
    },
    'matches/m-hist-1': {
      id: 'm-hist-1',
      teamAId: 'nxf-alpha',
      status: 'completed',
    },
  });

  const createdAuthUsers = new Map<string, { email: string; password: string; claims?: Record<string, unknown> }>();
  const revokedUids: string[] = [];
  const disabledUids: string[] = [];
  let uidSeq = 1;

  const mockAuth = {
    async createUser(props: { email?: string; password?: string; displayName?: string }) {
      const uid = `u_created_${uidSeq++}`;
      createdAuthUsers.set(uid, { email: String(props.email || ''), password: String(props.password || '') });
      return { uid } as never;
    },
    async setCustomUserClaims(uid: string, claims: Record<string, unknown>) {
      const u = createdAuthUsers.get(uid);
      if (u) u.claims = claims;
    },
    async deleteUser(uid: string) {
      createdAuthUsers.delete(uid);
    },
    async updateUser(uid: string, props: { disabled?: boolean }) {
      if (props.disabled) disabledUids.push(uid);
    },
    async revokeRefreshTokens(uid: string) {
      revokedUids.push(uid);
    },
  };

  const primaryActor = {
    uid: 'admin1',
    displayName: 'AdminPrincipal',
    capabilities: resolveServerCapabilities(
      store.get('users/admin1') as never,
      store.get('admins/admin1') as never
    ),
  };

  // 1. Cadastra jogador aprovado com vínculo na equipe NXF Alpha e senha temporária aleatória
  const playerRes = await createApprovedMember(db, mockAuth as never, primaryActor, {
    fullName: 'Lucas Competitive',
    displayName: 'NXF Lucas',
    brawlTag: '2pp88',
    role: 'player',
    teamId: 'nxf-alpha',
    roleInTeam: 'starter',
  });
  assert.equal(playerRes.ok, true);
  assert.equal(playerRes.status, 201);
  assert.ok(playerRes.uid);
  assert.ok(playerRes.temporaryPassword && playerRes.temporaryPassword.length >= 12);
  assert.equal(playerRes.isAdminOnly, false);
  assert.deepEqual(playerRes.teamIds, ['nxf-alpha']);
  assert.equal(store.get(`users/${playerRes.uid}`)?.brawlTag, '#2PP88');
  assert.equal(store.get(`teamMemberships/nxf-alpha_${playerRes.uid}`)?.status, 'active');

  // 2. Cadastra administrador exclusivamente administrativo SEM Brawl Tag
  const adminOnlyRes = await createApprovedMember(db, mockAuth as never, primaryActor, {
    fullName: 'Carla Operacoes',
    displayName: 'CarlaOps',
    role: 'delegated_admin',
    delegatedPermissions: ['teams.manage', 'recruitment.manage'],
  });
  assert.equal(adminOnlyRes.ok, true);
  assert.equal(adminOnlyRes.status, 201);
  assert.equal(adminOnlyRes.isAdminOnly, true);
  assert.equal(store.get(`users/${adminOnlyRes.uid}`)?.brawlTag, undefined);
  assert.equal(
    isAdminOnlyProfile({ uid: adminOnlyRes.uid!, roles: ['delegated_admin'], teamIds: [] }),
    true
  );
  assert.equal(
    isEligibleSportingMember({ uid: adminOnlyRes.uid!, roles: ['delegated_admin'], teamIds: [], status: 'active' }),
    false
  );
  // Admin que também joga ou pertence a equipe continua elegível esportivamente
  assert.equal(
    isAdminOnlyProfile({ uid: 'dual', roles: ['delegated_admin', 'player'], teamIds: [] }),
    false
  );
  assert.equal(
    isAdminOnlyProfile({ uid: 'dual2', roles: ['primary_admin'], teamIds: ['nxf-alpha'] }),
    false
  );

  // 3. Proteções de remoção: bloqueia auto-remoção e remoção de primary_admin
  const selfRemove = await removeActiveMember(db, mockAuth as never, primaryActor, 'admin1');
  assert.equal(selfRemove.ok, false);
  assert.equal(selfRemove.status, 409);

  // 4. Remove integrante ativo preservando histórico de partidas e encerrando vínculo na equipe
  const removeRes = await removeActiveMember(db, mockAuth as never, primaryActor, playerRes.uid!);
  assert.equal(removeRes.ok, true);
  assert.equal(removeRes.status, 200);
  assert.equal(removeRes.endedMemberships, 1);
  assert.equal(store.get(`users/${playerRes.uid}`)?.status, 'suspended');
  assert.deepEqual(store.get(`users/${playerRes.uid}`)?.teamIds, []);
  assert.equal(store.get(`publicProfiles/${playerRes.uid}`)?.isActiveMember, false);
  assert.equal(store.get(`teamMemberships/nxf-alpha_${playerRes.uid}`)?.status, 'inactive');
  assert.ok(store.has('matches/m-hist-1'));
  assert.deepEqual(createdAuthUsers.get(playerRes.uid!)?.claims?.roles, ['candidate']);
  assert.ok(revokedUids.includes(playerRes.uid!));

  // 5. Cancela convite pendente e impede re-cancelamento / aceitação posterior
  const cancelRes = await cancelPendingInvitation(db, primaryActor, 'inv-pending-1');
  assert.equal(cancelRes.ok, true);
  assert.equal(cancelRes.status, 200);
  assert.equal(store.get('invitations/inv-pending-1')?.status, 'revoked');

  const cancelAgain = await cancelPendingInvitation(db, primaryActor, 'inv-pending-1');
  assert.equal(cancelAgain.ok, false);
  assert.equal(cancelAgain.status, 409);
});

test('Etapa 3 — Ciclo de vida de equipes: bloqueio de exclusão com histórico (409), arquivamento seguro e exclusão limpa sem histórico', async () => {
  const { db, store } = createMockFirestore({
    'users/admin1': {
      uid: 'admin1',
      fullName: 'Admin',
      displayName: 'Admin',
      code: '#ADM1',
      roles: ['primary_admin'],
      teamIds: [],
      status: 'active',
    },
    'admins/admin1': {
      uid: 'admin1',
      role: 'primary_admin',
      permissions: ['*'],
      active: true,
      grantedBy: 'admin1',
    },
    'teams/team-hist': { id: 'team-hist', name: 'NXF Historica', active: true, isPublic: true },
    'matches/m-1': { id: 'm-1', teamAId: 'team-hist', status: 'completed' },
    'trainings/tr-1': { id: 'tr-1', teamId: 'team-hist', title: 'Treino Tático' },
    'teams/team-clean': { id: 'team-clean', name: 'NXF Nova Sem Historico', active: true, isPublic: true },
    'users/p1': {
      uid: 'p1',
      fullName: 'Player One',
      displayName: 'P1',
      code: '#P1',
      roles: ['player'],
      teamIds: ['team-clean'],
      status: 'active',
    },
    'publicProfiles/p1': { uid: 'p1', nickname: 'P1', teamIds: ['team-clean'] },
    'teamMemberships/team-clean_p1': {
      teamId: 'team-clean',
      uid: 'p1',
      nickname: 'P1',
      roleInTeam: 'starter',
      status: 'active',
    },
  });

  const actor = {
    uid: 'admin1',
    displayName: 'Admin',
    capabilities: resolveServerCapabilities(
      store.get('users/admin1') as never,
      store.get('admins/admin1') as never
    ),
  };

  // 1. Equipe com histórico: inspeção aponta bloqueios e DELETE retorna 409 HISTORY_PROTECTED
  const histImpact = await inspectTeamDeletionImpact(db, 'team-hist');
  assert.equal(histImpact.ok, true);
  if (histImpact.ok) {
    assert.equal(histImpact.impact.canDelete, false);
    assert.equal(histImpact.impact.matchesCount, 1);
    assert.equal(histImpact.impact.trainingsCount, 1);
  }

  const blockedDelete = await deleteTeamSafely(db, actor, 'team-hist');
  assert.equal(blockedDelete.ok, false);
  assert.equal(blockedDelete.status, 409);
  assert.equal(blockedDelete.code, 'HISTORY_PROTECTED');
  assert.ok(store.has('teams/team-hist'));

  // 2. Arquivamento tira equipe da operação pública sem perder dados históricos
  const archived = await archiveTeam(db, actor, 'team-hist');
  assert.equal(archived.ok, true);
  assert.equal(store.get('teams/team-hist')?.active, false);
  assert.equal(store.get('teams/team-hist')?.isPublic, false);
  assert.ok(store.has('matches/m-1'));
  assert.ok(store.has('trainings/tr-1'));

  // 3. Equipe sem histórico: exclusão remove equipe, limpa vínculos ativos e sincroniza users.teamIds
  const deleted = await deleteTeamSafely(db, actor, 'team-clean');
  assert.equal(deleted.ok, true);
  assert.equal(deleted.deleted, true);
  assert.equal(store.has('teams/team-clean'), false);
  assert.equal(store.has('teamMemberships/team-clean_p1'), false);
  assert.deepEqual(store.get('users/p1')?.teamIds, []);
  assert.deepEqual(store.get('publicProfiles/p1')?.teamIds, []);
});

test('Etapa 3 — Recrutamento estruturado: ordem exata dos 6 campos, validação de Brawl Tag offline e pending_verification/verified', async () => {
  assert.deepEqual(
    RECRUITMENT_FORM_FIELDS.map((f) => f.answerLabel),
    [
      'Nick',
      'E-mail',
      'ID do jogador (Tag do Brawl Stars)',
      'Experiência competitiva',
      'Disponibilidade para treinos',
      'Por que você quer entrar para a NXF?',
    ]
  );

  assert.equal(validateBrawlTagFormat('#2PP8Q9').valid, true);
  assert.equal(validateBrawlTagFormat('#TAG!INVALID').valid, false);
  assert.equal(validateBrawlTagFormat('#AB').valid, false);

  const { db, store } = createMockFirestore({
    'vacancies/vac-1': {
      title: 'Titular Mid',
      teamId: 'nxf-alpha',
      status: 'open',
      isPublic: true,
    },
  });

  // 1. Tag inválida bloqueada antes mesmo de consultar Supercell
  const badTag = await submitRecruitmentApplication(
    db,
    { uid: 'cand-1', email: 'cand1@example.com' },
    {
      vacancyId: 'vac-1',
      nick: 'CandOne',
      email: 'cand1@example.com',
      brawlTag: '#ZZZ!!!',
      competitiveExperience: 'Campeonatos mensais',
      trainingAvailability: 'Seg a Sex 19h-22h',
      motivation: 'Quero evoluir com o elenco oficial da NXF.',
    },
    {
      lookupPlayer: async () => {
        throw new Error('Não deveria consultar API para tag com formato inválido');
      },
    }
  );
  assert.equal(badTag.ok, false);
  assert.equal(badTag.status, 400);

  // 2. Tag válida + API Supercell indisponível (403) => candidatura aceita como pending_verification
  const pendingRes = await submitRecruitmentApplication(
    db,
    { uid: 'cand-1', email: 'cand1@example.com' },
    {
      vacancyId: 'vac-1',
      nick: 'CandOne',
      email: 'cand1@example.com',
      brawlTag: '2pp8q9',
      competitiveExperience: 'Campeonatos mensais e scrims semanais',
      trainingAvailability: 'Seg a Sex 19h-22h',
      motivation: 'Quero competir em alto nível pela Nexo Fury.',
    },
    {
      lookupPlayer: async () => ({
        ok: false,
        httpStatus: 403,
        error: 'HTTP 403 Invalid authorization',
      }),
    }
  );
  assert.equal(pendingRes.ok, true);
  assert.equal(pendingRes.status, 201);
  assert.equal(pendingRes.brawlTag, '#2PP8Q9');
  assert.equal(pendingRes.tagVerificationStatus, 'pending_verification');
  const savedApp1 = store.get('applications/vac-1_cand-1');
  assert.ok(savedApp1);
  assert.equal(
    readTagVerificationStatus(savedApp1?.answers as Record<string, string>),
    'pending_verification'
  );

  // 3. Candidatura duplicada na mesma vaga retorna 409
  const duplicateRes = await submitRecruitmentApplication(
    db,
    { uid: 'cand-1', email: 'cand1@example.com' },
    {
      vacancyId: 'vac-1',
      nick: 'CandOne',
      email: 'cand1@example.com',
      brawlTag: '#2PP8Q9',
      competitiveExperience: 'Campeonatos mensais e scrims semanais',
      trainingAvailability: 'Seg a Sex 19h-22h',
      motivation: 'Tentativa duplicada.',
    },
    {
      lookupPlayer: async () => ({ ok: false, httpStatus: 503, error: 'HTTP 503' }),
    }
  );
  assert.equal(duplicateRes.ok, false);
  assert.equal(duplicateRes.status, 409);

  // 4. Tag válida + Supercell HTTP 200 => verified
  const verifiedRes = await submitRecruitmentApplication(
    db,
    { uid: 'cand-2', email: 'cand2@example.com' },
    {
      vacancyId: 'vac-1',
      nick: 'CandTwo',
      email: 'cand2@example.com',
      brawlTag: '#9Y2LQ8',
      competitiveExperience: 'Top 500 regional',
      trainingAvailability: 'Todos os dias após 20h',
      motivation: 'Foco competitivo na liga oficial.',
    },
    {
      lookupPlayer: async () => ({
        ok: true,
        httpStatus: 200,
        error: null,
        player: {
          tag: '#9Y2LQ8',
          name: 'CandTwoBS',
          trophies: 58000,
          highestTrophies: 60000,
          victories3v3: 9000,
          soloVictories: 200,
          duoVictories: 300,
          expLevel: 210,
          clubTag: '#CLB1',
          clubName: 'NXF Fury',
          brawlersCount: 80,
          topBrawlers: [],
        },
      }),
    }
  );
  assert.equal(verifiedRes.ok, true);
  assert.equal(verifiedRes.tagVerificationStatus, 'verified');
  assert.equal(verifiedRes.verifiedPlayerName, 'CandTwoBS');
});

test('Etapa 3 — Central de Avisos: escopo por cargo (gestor vs admin), bloqueio fora do escopo e proteção contra reenvio duplicado', async () => {
  const { db, store } = createMockFirestore({
    'users/admin1': {
      uid: 'admin1',
      fullName: 'Admin',
      displayName: 'Admin1',
      code: '#ADM1',
      roles: ['primary_admin'],
      teamIds: [],
      status: 'active',
    },
    'admins/admin1': {
      uid: 'admin1',
      role: 'primary_admin',
      permissions: ['*'],
      active: true,
      grantedBy: 'admin1',
    },
    'users/mgrA': {
      uid: 'mgrA',
      fullName: 'Gestor A',
      displayName: 'MgrA',
      code: '#MGRA',
      roles: ['manager'],
      teamIds: ['team-a'],
      status: 'active',
    },
    'users/playerA': {
      uid: 'playerA',
      fullName: 'Jogador A',
      displayName: 'PlayerA',
      code: '#PA',
      roles: ['player'],
      teamIds: ['team-a'],
      status: 'active',
    },
    'users/playerB': {
      uid: 'playerB',
      fullName: 'Jogador B',
      displayName: 'PlayerB',
      code: '#PB',
      roles: ['player'],
      teamIds: ['team-b'],
      status: 'active',
    },
    'teamMemberships/team-a_mgrA': { teamId: 'team-a', uid: 'mgrA', roleInTeam: 'manager', status: 'active' },
    'teamMemberships/team-a_playerA': { teamId: 'team-a', uid: 'playerA', roleInTeam: 'starter', status: 'active' },
    'teamMemberships/team-b_playerB': { teamId: 'team-b', uid: 'playerB', roleInTeam: 'starter', status: 'active' },
  });

  const mgrActor = {
    uid: 'mgrA',
    displayName: 'MgrA',
    capabilities: resolveServerCapabilities(store.get('users/mgrA') as never, null),
  };
  const adminActor = {
    uid: 'admin1',
    displayName: 'Admin1',
    capabilities: resolveServerCapabilities(
      store.get('users/admin1') as never,
      store.get('admins/admin1') as never
    ),
  };

  // Gestor vê apenas integrantes de team-a (não vê playerB de team-b nem admin1)
  const mgrEligible = await listEligibleNotificationRecipients(db, mgrActor);
  assert.deepEqual(
    new Set(mgrEligible.map((r) => r.uid)),
    new Set(['mgrA', 'playerA'])
  );

  // Admin vê todos os ativos
  const adminEligible = await listEligibleNotificationRecipients(db, adminActor);
  assert.equal(adminEligible.length, 4);

  // Gestor tentando enviar para playerA (permitido) + playerB (bloqueado)
  const nowMs = 1_760_000_000_000;
  const firstDispatch = await dispatchNotifications(
    db,
    mgrActor,
    {
      recipientUids: ['playerA', 'playerB'],
      title: 'Treino confirmado',
      body: 'Scrim hoje às 20h no canal oficial.',
      category: 'training',
    },
    nowMs
  );
  assert.equal(firstDispatch.ok, true);
  assert.equal(firstDispatch.sentCount, 1);
  assert.equal(firstDispatch.blockedCount, 1);
  assert.deepEqual(firstDispatch.blockedUids, ['playerB']);

  // Reenvio idêntico na janela de 2 minutos é ignorado sem duplicar notificações
  const duplicateDispatch = await dispatchNotifications(
    db,
    mgrActor,
    {
      recipientUids: ['playerA', 'playerB'],
      title: 'Treino confirmado',
      body: 'Scrim hoje às 20h no canal oficial.',
      category: 'training',
    },
    nowMs + 15_000
  );
  assert.equal(duplicateDispatch.ok, true);
  assert.equal(duplicateDispatch.sentCount, 0);
  assert.equal(duplicateDispatch.duplicateSkippedCount, 1);

  const storedNotifications = Array.from(store.entries()).filter(([k]) =>
    k.startsWith('notifications/')
  );
  assert.equal(storedNotifications.length, 1);
});

test('Etapa 3 — Pipeline ponta a ponta Brawl Stars: exclui perfis somente admin, aponta etapa com falha 403 e valida 5 etapas em HTTP 200', async () => {
  const { db } = createMockFirestore({
    'users/admin-only': {
      uid: 'admin-only',
      displayName: 'AdminOnly',
      roles: ['primary_admin'],
      teamIds: [],
      brawlTag: '#2PP',
      brawlTagStatus: 'approved',
      status: 'active',
    },
    'users/dual-admin': {
      uid: 'dual-admin',
      displayName: 'DualAdmin',
      roles: ['delegated_admin', 'player'],
      teamIds: ['team-a'],
      brawlTag: '#9Y2LQ8',
      brawlTagStatus: 'approved',
      status: 'active',
    },
    'users/player-pending': {
      uid: 'player-pending',
      displayName: 'PendingTagPlayer',
      roles: ['player'],
      teamIds: ['team-a'],
      brawlTag: '#8P9Q2L',
      brawlTagStatus: 'pending',
      status: 'active',
    },
    'teamMemberships/team-a_dual-admin': {
      teamId: 'team-a',
      uid: 'dual-admin',
      roleInTeam: 'starter',
      status: 'active',
    },
  });

  // 1. Sync deve sincronizar APENAS dual-admin e ignorar admin-only (exclusivamente administrativo)
  const fetchedUrls: string[] = [];
  const sync403 = await syncBrawlStarsStats(
    { force: true, triggeredBy: 'admin1' },
    {
      db,
      token: 'valid-token',
      fetchImpl: async (url) => {
        fetchedUrls.push(String(url));
        return new globalThis.Response(
          JSON.stringify({ reason: 'accessDenied', message: 'Invalid authorization' }),
          { status: 403, headers: { 'content-type': 'application/json' } }
        );
      },
      sleepImpl: async () => {},
    }
  );
  assert.equal(sync403.ok, false);
  assert.equal(fetchedUrls.length, 1);
  assert.match(fetchedUrls[0], /%239Y2LQ8/);

  // 2. Pipeline aponta exatamente 1 aprovado esportivo, 1 admin-only excluído, 1 tag pendente e etapa com erro em player_sync
  const pipeline403 = await getBrawlAutomationPipeline({ db, token: 'valid-token' });
  assert.equal(pipeline403.stages.length, 5);
  assert.equal(pipeline403.approvedPlayersCount, 1);
  assert.equal(pipeline403.excludedAdminOnlyCount, 1);
  assert.equal(pipeline403.pendingTagApprovalsCount, 1);
  assert.equal(pipeline403.status.isOperational, false);
  assert.equal(pipeline403.failedStage, 'player_sync');

  // 3. Após HTTP 200 real, pipeline fica operacional sem etapa em erro
  const sync200 = await syncBrawlStarsStats(
    { force: true, triggeredBy: 'admin1' },
    {
      db,
      token: 'valid-token',
      fetchImpl: async () =>
        new globalThis.Response(
          JSON.stringify({
            name: 'DualAdminBS',
            trophies: 51000,
            highestTrophies: 53000,
            '3vs3Victories': 7100,
            soloVictories: 120,
            duoVictories: 210,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
      sleepImpl: async () => {},
    }
  );
  assert.equal(sync200.ok, true);
  assert.equal(sync200.syncedCount, 1);

  const pipeline200 = await getBrawlAutomationPipeline({ db, token: 'valid-token' });
  assert.equal(pipeline200.status.isOperational, true);
  assert.equal(pipeline200.failedStage, null);
  assert.ok(pipeline200.lastSuccessAt);
});

test('Etapa 4 — Central de Avisos: falha temporária na gravação libera reenvio imediato e entrega apenas aos selecionados sem duplicar', async () => {
  const { db, store } = createMockFirestore({
    'users/admin1': {
      uid: 'admin1',
      fullName: 'Admin Principal',
      displayName: 'Admin1',
      code: '#ADM1',
      roles: ['primary_admin'],
      teamIds: [],
      status: 'active',
    },
    'admins/admin1': { uid: 'admin1', role: 'primary_admin', permissions: ['*'], active: true },
    'users/p1': {
      uid: 'p1',
      fullName: 'Jogador Um',
      displayName: 'Player1',
      code: '#P1',
      roles: ['player'],
      teamIds: ['team-a'],
      status: 'active',
    },
    'users/p2': {
      uid: 'p2',
      fullName: 'Jogador Dois',
      displayName: 'Player2',
      code: '#P2',
      roles: ['player'],
      teamIds: ['team-a'],
      status: 'active',
    },
    'users/p3': {
      uid: 'p3',
      fullName: 'Jogador Tres',
      displayName: 'Player3',
      code: '#P3',
      roles: ['player'],
      teamIds: ['team-b'],
      status: 'active',
    },
  });

  const adminActor = {
    uid: 'admin1',
    displayName: 'Admin1',
    capabilities: resolveServerCapabilities(
      store.get('users/admin1') as never,
      store.get('admins/admin1') as never
    ),
  };

  // Simula falha transitória no primeiro batch.commit()
  const originalBatch = db.batch.bind(db);
  let shouldFailCommit = true;
  (db as unknown as { batch: () => ReturnType<typeof originalBatch> }).batch = () => {
    const b = originalBatch();
    const origCommit = b.commit.bind(b);
    b.commit = async () => {
      if (shouldFailCommit) {
        shouldFailCommit = false;
        throw new Error('UNAVAILABLE: simulated Firestore write outage');
      }
      return origCommit();
    };
    return b;
  };

  const nowMs = 1_765_000_000_000;
  const payload = {
    recipientUids: ['p1', 'p2'],
    title: 'Convocação oficial de treino',
    body: 'Comparecer 15 minutos antes no canal da equipe Alpha.',
    category: 'training' as const,
  };

  // 1ª tentativa falha (HTTP 500) e marca dispatch como failed sem gravar notificações
  const firstAttempt = await dispatchNotifications(db, adminActor, payload, nowMs);
  assert.equal(firstAttempt.ok, false);
  assert.equal(firstAttempt.status, 500);
  assert.equal(firstAttempt.sentCount, 0);
  assert.ok(firstAttempt.dispatchId);
  const failedDedup = store.get(`notificationDispatches/${firstAttempt.dispatchId}`) as {
    status?: string;
  };
  assert.equal(failedDedup?.status, 'failed');
  assert.equal(
    Array.from(store.keys()).filter((k) => k.startsWith('notifications/')).length,
    0
  );

  // 2ª tentativa (reenvio dentro dos 2 minutos) NÃO é engolida pela deduplicação e entrega somente a p1 e p2
  const retryAttempt = await dispatchNotifications(db, adminActor, payload, nowMs + 5_000);
  assert.equal(retryAttempt.ok, true);
  assert.equal(retryAttempt.status, 201);
  assert.equal(retryAttempt.sentCount, 2);
  assert.equal(retryAttempt.duplicateSkippedCount, 0);

  const deliveredNotifs = Array.from(store.entries())
    .filter(([k]) => k.startsWith('notifications/'))
    .map(([, v]) => v as { recipientUid: string; title: string });
  assert.equal(deliveredNotifs.length, 2);
  assert.deepEqual(
    new Set(deliveredNotifs.map((n) => n.recipientUid)),
    new Set(['p1', 'p2'])
  );
  assert.equal(deliveredNotifs.some((n) => n.recipientUid === 'p3'), false);

  // 3ª tentativa após conclusão é corretamente deduplicada
  const dupAttempt = await dispatchNotifications(db, adminActor, payload, nowMs + 10_000);
  assert.equal(dupAttempt.ok, true);
  assert.equal(dupAttempt.status, 200);
  assert.equal(dupAttempt.sentCount, 0);
  assert.equal(dupAttempt.duplicateSkippedCount, 2);
  assert.equal(
    Array.from(store.keys()).filter((k) => k.startsWith('notifications/')).length,
    2
  );
});

test('Etapa 4 — Recrutamento: rejeita Tag vazia/inválida na camada de gravação, aceita pending_verification sem Supercell e rejeita vaga encerrada', async () => {
  const { db, store } = createMockFirestore({
    'vacancies/vac-open': {
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      title: 'Titular Competitivo (Teste)',
      status: 'open',
    },
    'vacancies/vac-closed': {
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      title: 'Vaga Encerrada',
      status: 'closed',
    },
  });

  const candActor = { uid: 'cand_e4_1', email: 'candidate@nxf.example' };

  // Tag vazia e formato inválido rejeitados na gravação
  const emptyTagRes = await submitRecruitmentApplication(
    db,
    candActor,
    {
      vacancyId: 'vac-open',
      nick: 'Teste Nick',
      email: 'teste@nxf.example',
      brawlTag: '',
      competitiveExperience: 'Top 500 mensal',
      trainingAvailability: 'Seg a Sex 20h-22h',
      motivation: 'Quero disputar torneios oficiais pela NXF.',
    },
    { lookupPlayer: async (tag) => lookupBrawlPlayerByTag(tag, { token: 'fake-token' }) }
  );
  assert.equal(emptyTagRes.ok, false);
  assert.equal(emptyTagRes.status, 400);

  const badFormatRes = await submitRecruitmentApplication(
    db,
    candActor,
    {
      vacancyId: 'vac-open',
      nick: 'Teste Nick',
      email: 'teste@nxf.example',
      brawlTag: '#A1',
      competitiveExperience: 'Top 500 mensal',
      trainingAvailability: 'Seg a Sex 20h-22h',
      motivation: 'Quero disputar torneios oficiais pela NXF.',
    },
    { lookupPlayer: async (tag) => lookupBrawlPlayerByTag(tag, { token: 'fake-token' }) }
  );
  assert.equal(badFormatRes.ok, false);
  assert.equal(badFormatRes.status, 400);

  // Vaga encerrada não aceita candidatura
  const closedVacRes = await submitRecruitmentApplication(
    db,
    candActor,
    {
      vacancyId: 'vac-closed',
      nick: 'Teste Nick',
      email: 'teste@nxf.example',
      brawlTag: '#2PP8Q9',
      competitiveExperience: 'Top 500 mensal',
      trainingAvailability: 'Seg a Sex 20h-22h',
      motivation: 'Quero disputar torneios oficiais pela NXF.',
    },
    { lookupPlayer: async (tag) => lookupBrawlPlayerByTag(tag, { token: '' }) }
  );
  assert.equal(closedVacRes.ok, false);
  assert.equal(closedVacRes.status, 409);

  // Com Supercell retornando 403 Invalid authorization, candidatura com Tag válida entra como pending_verification
  const pendingRes = await submitRecruitmentApplication(
    db,
    candActor,
    {
      vacancyId: 'vac-open',
      nick: 'FuryCandidate',
      email: 'candidate@nxf.example',
      brawlTag: '#2PP8Q9',
      competitiveExperience: 'Campeão regional amador',
      trainingAvailability: 'Todos os dias 19h às 22h',
      motivation: 'Evoluir no cenário competitivo organizado.',
    },
    {
      lookupPlayer: async (tag) =>
        lookupBrawlPlayerByTag(tag, {
          token: 'invalid-token',
          fetchImpl: async () =>
            new globalThis.Response(
              JSON.stringify({ reason: 'accessDenied', message: 'Invalid authorization' }),
              { status: 403, headers: { 'content-type': 'application/json' } }
            ),
        }),
    }
  );
  assert.equal(pendingRes.ok, true);
  assert.equal(pendingRes.status, 201);
  assert.equal(pendingRes.tagVerificationStatus, 'pending_verification');
  assert.ok(pendingRes.applicationId);

  const savedApp = store.get(`applications/${pendingRes.applicationId}`) as Record<string, unknown>;
  assert.equal(savedApp.vacancyId, 'vac-open');
  assert.equal(savedApp.teamId, 'nxf-alpha');
  assert.equal(savedApp.stage, 'recebida');
  assert.equal(savedApp.brawlTag, '#2PP8Q9');
  const savedAnswers = savedApp.answers as Record<string, string>;
  assert.deepEqual(Object.keys(savedAnswers).slice(0, 6), [
    'Nick',
    'E-mail',
    'ID do jogador (Tag do Brawl Stars)',
    'Experiência competitiva',
    'Disponibilidade para treinos',
    'Por que você quer entrar para a NXF?',
  ]);
  assert.equal(savedApp.applicantName, 'FuryCandidate');
  assert.equal(savedAnswers['E-mail'], 'candidate@nxf.example');
  assert.equal(savedAnswers.statusVerificacaoTag, 'pending_verification');
  // Privacidade: nada gravado em coleções públicas
  assert.equal(
    Array.from(store.keys()).some((k) => k.startsWith('publicProfiles/')),
    false
  );
});

test('Etapa 4 — Torneios: lockedStages bloqueia alteração mesmo sem match.locked, deduplica battleId e mantém revisão manual sem Supercell', async () => {
  const { db, store } = createMockFirestore({
    'tournaments/t-lock': {
      name: 'Copa Teste NXF',
      currentStage: 'playoffs',
      lockedStages: ['groups'],
    },
    'matches/m-group-stale': {
      id: 'm-group-stale',
      tournamentId: 't-lock',
      teamId: 'team-a',
      teamAId: 'team-a',
      teamBId: 'team-b',
      teamName: 'NXF Alpha',
      opponentName: 'NXF Beta',
      stage: 'groups',
      format: 'MD3',
      status: 'live_manual',
      nxfScore: 1,
      opponentScore: 0,
      locked: false, // Mesmo se locked não estiver marcado no doc da partida, lockedStages deve barrar
    },
    'matches/m-playoff-open': {
      id: 'm-playoff-open',
      tournamentId: 't-lock',
      teamId: 'team-a',
      teamAId: 'team-a',
      teamBId: 'team-b',
      teamName: 'NXF Alpha',
      opponentName: 'NXF Beta',
      stage: 'playoffs',
      format: 'MD3',
      status: 'scheduled',
      nxfScore: 0,
      opponentScore: 0,
      locked: false,
      games: [],
    },
  });

  const actor: TournamentActor = { uid: 'admin1', displayName: 'Admin1' };

  // 1. lockedStages bloqueia alteração na fase de grupos encerrada
  const blockedByStage = await recordTournamentMatchResult(db, actor, {
    matchId: 'm-group-stale',
    teamAScore: 2,
    teamBScore: 0,
    finalize: true,
  });
  assert.equal(blockedByStage.ok, false);
  if (!blockedByStage.ok) {
    assert.equal(blockedByStage.status, 409);
  }

  // 2. Deduplicação de battleId impede placar duplicado ao reprocessar
  const game1 = await recordTournamentMatchResult(db, actor, {
    matchId: 'm-playoff-open',
    game: {
      winnerSide: 'teamA',
      mode: 'gemGrab',
      map: 'Hard Rock Mine',
      battleId: 'bt_unique_001',
      source: 'admin_confirmed',
    },
  });
  assert.equal(game1.ok, true);
  if (game1.ok) assert.equal(game1.teamAScore, 1);

  const dupGame1 = await recordTournamentMatchResult(db, actor, {
    matchId: 'm-playoff-open',
    game: {
      winnerSide: 'teamA',
      mode: 'gemGrab',
      map: 'Hard Rock Mine',
      battleId: 'bt_unique_001',
      source: 'admin_confirmed',
    },
  });
  assert.equal(dupGame1.ok, true);
  if (dupGame1.ok) {
    assert.equal(dupGame1.duplicateBattle, true);
    assert.equal(dupGame1.teamAScore, 1);
  }

  // 3. Finalização manual funciona mesmo sem token Supercell configurado
  const prevToken = process.env.BRAWL_STARS_API_TOKEN;
  delete process.env.BRAWL_STARS_API_TOKEN;
  try {
    const manualFinal = await recordTournamentMatchResult(db, actor, {
      matchId: 'm-playoff-open',
      teamAScore: 2,
      teamBScore: 1,
      finalize: true,
    });
    assert.equal(manualFinal.ok, true);
    if (manualFinal.ok) {
      assert.equal(manualFinal.status, 'completed');
      assert.equal(manualFinal.winnerTeamId, 'team-a');
    }
    const storedMatch = store.get('matches/m-playoff-open') as { status?: string; nxfScore?: number };
    assert.equal(storedMatch.status, 'completed');
    assert.equal(storedMatch.nxfScore, 2);
  } finally {
    if (prevToken !== undefined) process.env.BRAWL_STARS_API_TOKEN = prevToken;
  }
});

test('Etapa 4 — Governança: último Admin Principal permite papel duplo (player), bloqueia rebaixamento e preserva histórico ao desvincular elenco', async () => {
  const { db, store } = createMockFirestore({
    'systemSettings/global': { primaryAdminCount: 1 },
    'teams/nxf-alpha': { id: 'nxf-alpha', name: 'NXF Alpha', active: true, isPublic: true },
    'users/u_primary': {
      uid: 'u_primary',
      fullName: 'Líder Único',
      displayName: 'LiderUnico',
      code: '#ADM1',
      roles: ['primary_admin'],
      teamIds: [],
      status: 'active',
    },
    'admins/u_primary': {
      uid: 'u_primary',
      role: 'primary_admin',
      permissions: ['*'],
      active: true,
    },
    'users/u_member': {
      uid: 'u_member',
      fullName: 'Atleta Teste',
      displayName: 'AtletaTeste',
      code: '#P99',
      roles: ['player'],
      teamIds: ['nxf-alpha'],
      status: 'active',
    },
    'publicProfiles/u_member': {
      uid: 'u_member',
      nickname: 'AtletaTeste',
      teamIds: ['nxf-alpha'],
      publicRole: 'Jogador Oficial',
      visible: true,
    },
    'teamMemberships/nxf-alpha_u_member': {
      teamId: 'nxf-alpha',
      uid: 'u_member',
      nickname: 'AtletaTeste',
      roleInTeam: 'starter',
      status: 'active',
    },
    'trainings/tr-1': {
      teamId: 'nxf-alpha',
      title: 'Scrim Histórico',
      status: 'completed',
    },
    'attendance/tr-1_u_member': {
      trainingId: 'tr-1',
      teamId: 'nxf-alpha',
      uid: 'u_member',
      playerStatus: 'confirmed',
      coachVerifiedStatus: 'present',
    },
    'matches/m-1': {
      teamId: 'nxf-alpha',
      status: 'completed',
      nxfScore: 2,
      opponentScore: 0,
    },
    'invitations/inv-cancel-e4': {
      targetName: 'Convidado Cancelado',
      role: 'player',
      status: 'pending',
      tokenHash: 'hash-e4',
    },
  });

  const mockAuth = {
    async setCustomUserClaims() {},
    async revokeRefreshTokens() {},
  };

  const primaryActor = {
    uid: 'u_primary',
    displayName: 'LiderUnico',
    capabilities: resolveServerCapabilities(
      store.get('users/u_primary') as never,
      store.get('admins/u_primary') as never
    ),
  };

  // 1. Rebaixar Admin Principal para delegated_admin via assignUserRole é bloqueado (409)
  const blockDowngrade = await assignUserRole(db, mockAuth, primaryActor, {
    targetUid: 'u_primary',
    role: 'delegated_admin',
  });
  assert.equal(blockDowngrade.ok, false);
  assert.equal(blockDowngrade.status, 409);

  // 2. Adicionar papel esportivo 'player' ao Admin Principal preserva 'primary_admin' (papel duplo)
  const dualRoleRes = await assignUserRole(db, mockAuth, primaryActor, {
    targetUid: 'u_primary',
    role: 'player',
  });
  assert.equal(dualRoleRes.ok, true);
  assert.deepEqual(
    new Set((store.get('users/u_primary') as { roles: string[] }).roles),
    new Set(['primary_admin', 'player'])
  );

  // 3. Cancelamento de convite pendente muda status para revoked e impede novo cancelamento
  const cancelRes = await cancelPendingInvitation(db, primaryActor, 'inv-cancel-e4');
  assert.equal(cancelRes.ok, true);
  assert.equal((store.get('invitations/inv-cancel-e4') as { status?: string }).status, 'revoked');
  const cancelAgain = await cancelPendingInvitation(db, primaryActor, 'inv-cancel-e4');
  assert.equal(cancelAgain.ok, false);
  assert.equal(cancelAgain.status, 409);

  // 4. Remover vínculo do elenco mantém histórico de treinos, presenças e partidas intacto
  const endRes = await endTeamMembership(db, primaryActor, {
    teamId: 'nxf-alpha',
    targetUid: 'u_member',
  });
  assert.equal(endRes.ok, true);
  assert.equal(
    (store.get('teamMemberships/nxf-alpha_u_member') as { status?: string }).status,
    'transferred'
  );
  assert.deepEqual((store.get('users/u_member') as { teamIds: string[] }).teamIds, []);
  assert.ok(store.get('trainings/tr-1'));
  assert.ok(store.get('attendance/tr-1_u_member'));
  assert.ok(store.get('matches/m-1'));
});

test('Etapa 5 (Fluxo 1 & 2): prevenção de treino duplicado e progressão de partida agendada até resultado público', () => {
  const baseMs = Date.parse('2026-12-01T20:00:00.000Z');
  const existing = [
    {
      id: 'tr_1',
      teamId: 'nxf-alpha',
      title: 'Scrim MD5 — Zona Estratégica',
      scheduledAtMs: baseMs,
      status: 'scheduled',
    },
    {
      id: 'tr_cancelled',
      teamId: 'nxf-alpha',
      title: 'Treino Cancelado',
      scheduledAtMs: baseMs,
      status: 'cancelled',
    },
  ];

  // Mesmo time, mesmo título (case-insensitive) e horário dentro de ±5 min -> bloqueado como duplicado
  const dup = isDuplicateTrainingCandidate(existing, {
    teamId: 'nxf-alpha',
    title: '  scrim md5 — zona estratégica ',
    scheduledAtMs: baseMs + 2 * 60 * 1000,
  });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.existingId, 'tr_1');

  // Horário diferente ou equipe diferente -> permitido
  const okDifferentTime = isDuplicateTrainingCandidate(existing, {
    teamId: 'nxf-alpha',
    title: 'Scrim MD5 — Zona Estratégica',
    scheduledAtMs: baseMs + 60 * 60 * 1000,
  });
  assert.equal(okDifferentTime.duplicate, false);

  const okCancelled = isDuplicateTrainingCandidate(existing, {
    teamId: 'nxf-alpha',
    title: 'Treino Cancelado',
    scheduledAtMs: baseMs,
  });
  assert.equal(okCancelled.duplicate, false);

  // Fluxo 2: Partida agendada com Supercell indisponível -> fluxo manual claro
  const scheduledManual = resolveMatchNextAction(
    { status: 'scheduled', isPublic: true, nxfScore: 0, opponentScore: 0 },
    0,
    { canManageCompetitive: true, supercellOperational: false }
  );
  assert.equal(scheduledManual.actionType, 'enter_score');
  assert.equal(scheduledManual.canScoreManually, true);
  assert.equal(scheduledManual.resultStageLabel, 'Agendada');
  assert.match(scheduledManual.detail, /Supercell indisponível/i);

  // Resultado parcial lançado -> em andamento
  const partialScore = resolveMatchNextAction(
    { status: 'live_manual', isPublic: true, nxfScore: 1, opponentScore: 0 },
    0,
    { canManageCompetitive: true, supercellOperational: false }
  );
  assert.equal(partialScore.resultStageLabel, 'Resultado lançado (em andamento)');

  // Pendência do Match Tracker -> prioriza revisão
  const pendingValidation = resolveMatchNextAction(
    { status: 'live_manual', isPublic: true, nxfScore: 1, opponentScore: 1 },
    2,
    { canManageCompetitive: true, supercellOperational: true }
  );
  assert.equal(pendingValidation.actionType, 'review_validation');
  assert.equal(pendingValidation.resultStageLabel, 'Pendente de validação');

  // Validado e público -> libera consulta no portal público (/competitivo)
  const validatedPublic = resolveMatchNextAction(
    {
      status: 'completed',
      locked: true,
      isPublic: true,
      resultSource: 'hybrid',
      confirmedBy: 'admin1',
      nxfScore: 2,
      opponentScore: 1,
    },
    0,
    { canManageCompetitive: true, supercellOperational: true }
  );
  assert.equal(validatedPublic.actionType, 'view_public');
  assert.equal(validatedPublic.resultStageLabel, 'Validado');
  assert.equal(validatedPublic.isPublicValidated, true);

  // Validado mas privado -> NÃO oferece link público
  const validatedPrivate = resolveMatchNextAction(
    {
      status: 'completed',
      locked: true,
      isPublic: false,
      resultSource: 'manual',
      confirmedBy: 'admin1',
      nxfScore: 2,
      opponentScore: 0,
    },
    0,
    { canManageCompetitive: true, supercellOperational: true }
  );
  assert.equal(validatedPrivate.actionType, 'open_details');
  assert.equal(validatedPrivate.isPublicValidated, false);
});

test('Etapa 5 (Fluxo 3): da candidatura aprovada ao integrante sem duplicidade, vínculo de conta existente e tratamento de ambiguidade', async () => {
  const { db, store } = createMockFirestore({
    'users/u_primary': {
      uid: 'u_primary',
      fullName: 'Admin Principal',
      displayName: 'Lider',
      code: 'NXF-001',
      roles: ['primary_admin'],
      status: 'active',
      teamIds: [],
    },
    'admins/u_primary': { uid: 'u_primary', isPrimary: true, permissions: [] },
    'users/u_coach': {
      uid: 'u_coach',
      fullName: 'Tecnico Sem Perm',
      displayName: 'Coach',
      code: 'NXF-010',
      roles: ['coach'],
      status: 'active',
      teamIds: ['nxf-alpha'],
    },
    'teams/nxf-alpha': {
      id: 'nxf-alpha',
      name: 'NXF Alpha',
      category: 'Principal',
      isPublic: true,
      active: true,
    },
    'teams/nxf-beta': {
      id: 'nxf-beta',
      name: 'NXF Beta',
      category: 'Academy',
      isPublic: true,
      active: true,
    },
    'vacancies/vac_1': {
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      title: 'Titular 3v3',
      roleTarget: 'Jogador Titular',
      status: 'open',
    },
    // Candidatura 1: Nova pessoa (sem conta prévia), etapa aprovada
    'applications/app_new': {
      vacancyId: 'vac_1',
      teamId: 'nxf-alpha',
      applicantUid: 'pub_abc123',
      applicantName: 'KiraNXF',
      brawlTag: '#2PP99AA',
      answers: {
        Nick: 'KiraNXF',
        'E-mail': 'kira.teste@nxf.example',
        'ID do jogador (Tag do Brawl Stars)': '#2PP99AA',
      },
      stage: 'aprovada',
    },
    // Candidatura 2: Ainda em teste (NÃO pode converter)
    'applications/app_not_ready': {
      vacancyId: 'vac_1',
      teamId: 'nxf-alpha',
      applicantUid: 'pub_xyz',
      applicantName: 'AindaEmTeste',
      brawlTag: '#88PP22Q',
      answers: { 'E-mail': 'teste@nxf.example' },
      stage: 'em_teste',
    },
    // Conta existente A (já vinculada à nxf-beta) -> match inequívoco por Brawl Tag
    'users/u_existing_a': {
      uid: 'u_existing_a',
      fullName: 'Bruno Existente',
      displayName: 'BrunoPro',
      code: 'NXF-020',
      email: 'bruno.a@nxf.example',
      brawlTag: '#99CC22P',
      brawlTagStatus: 'approved',
      roles: ['player'],
      status: 'active',
      teamIds: ['nxf-beta'],
    },
    'publicProfiles/u_existing_a': {
      uid: 'u_existing_a',
      nickname: 'BrunoPro',
      publicRole: 'Jogador',
      teamIds: ['nxf-beta'],
      brawlTag: '#99CC22P',
      brawlTagApproved: true,
      isActiveMember: true,
      showInEntrySelector: true,
    },
    'teamMemberships/nxf-beta_u_existing_a': {
      teamId: 'nxf-beta',
      uid: 'u_existing_a',
      nickname: 'BrunoPro',
      roleInTeam: 'starter',
      status: 'active',
    },
    'applications/app_existing': {
      vacancyId: 'vac_1',
      teamId: 'nxf-alpha',
      applicantUid: 'pub_existing',
      applicantName: 'BrunoPro',
      brawlTag: '#99CC22P',
      answers: { 'E-mail': 'bruno.a@nxf.example' },
      stage: 'aprovada',
    },
    // Conta existente B (e-mail diferente, Tag igual à candidatura ambígua)
    'users/u_existing_b': {
      uid: 'u_existing_b',
      fullName: 'Carlos Tag',
      displayName: 'CarlosB',
      code: 'NXF-021',
      email: 'carlos.b@nxf.example',
      brawlTag: '#77LL88Q',
      brawlTagStatus: 'pending',
      roles: ['candidate'],
      status: 'active',
      teamIds: [],
    },
    // Candidatura ambígua: e-mail bate com u_existing_a e Tag bate com u_existing_b!
    'applications/app_ambiguous': {
      vacancyId: 'vac_1',
      teamId: 'nxf-alpha',
      applicantUid: 'pub_ambig',
      applicantName: 'Ambiguo',
      brawlTag: '#77LL88Q',
      answers: { 'E-mail': 'bruno.a@nxf.example' },
      stage: 'aprovada',
    },
  });

  let createdAuthCount = 0;
  const mockAuth = {
    async createUser(props: { email?: string; displayName?: string }) {
      createdAuthCount += 1;
      return { uid: `auth_new_${createdAuthCount}`, email: props.email };
    },
    async deleteUser() {},
    async setCustomUserClaims() {},
    async revokeRefreshTokens() {},
  } as never;

  const primaryActor = {
    uid: 'u_primary',
    displayName: 'Lider',
    capabilities: resolveServerCapabilities(
      store.get('users/u_primary') as never,
      store.get('admins/u_primary') as never
    ),
  };
  const coachActor = {
    uid: 'u_coach',
    displayName: 'Coach',
    capabilities: resolveServerCapabilities(store.get('users/u_coach') as never, null),
  };

  // 1. RBAC: Técnico sem users.manage não pode inspecionar nem cadastrar integrante (403)
  const deniedCheck = await inspectApplicationOnboarding(db, coachActor, 'app_new');
  assert.equal(deniedCheck.ok, false);
  assert.equal(deniedCheck.status, 403);

  // 2. Candidatura não aprovada ('em_teste') não é elegível e falha com 409
  const notReadyCheck = await inspectApplicationOnboarding(db, primaryActor, 'app_not_ready');
  assert.equal(notReadyCheck.ok, true);
  assert.equal(notReadyCheck.eligible, false);
  const notReadySubmit = await onboardApprovedApplication(db, mockAuth, primaryActor, 'app_not_ready', {
    action: 'create_new',
  });
  assert.equal(notReadySubmit.ok, false);
  assert.equal(notReadySubmit.status, 409);

  // 3. Nova pessoa aprovada -> pré-preenche Nick, Tag, E-mail privado e equipe sugerida da vaga
  const newCheck = await inspectApplicationOnboarding(db, primaryActor, 'app_new');
  assert.equal(newCheck.ok, true);
  assert.equal(newCheck.mode, 'new_account');
  assert.equal(newCheck.suggested?.nick, 'KiraNXF');
  assert.equal(newCheck.suggested?.brawlTag, '#2PP99AA');
  assert.equal(newCheck.suggested?.privateEmail, 'kira.teste@nxf.example');
  assert.equal(newCheck.suggested?.teamId, 'nxf-alpha');
  assert.equal(newCheck.suggested?.role, 'player');

  const createdRes = await onboardApprovedApplication(db, mockAuth, primaryActor, 'app_new', {
    action: 'create_new',
    displayName: 'KiraNXF',
    fullName: 'Kira NXF',
    brawlTag: '#2PP99AA',
    email: 'kira.teste@nxf.example',
    role: 'player',
    teamId: 'nxf-alpha',
    roleInTeam: 'starter',
  });
  assert.equal(createdRes.ok, true);
  assert.equal(createdRes.status, 201);
  assert.equal(createdRes.mode, 'created');
  assert.equal(createdAuthCount, 1);
  assert.ok(createdRes.credentials?.temporaryPassword);
  assert.equal(createdRes.onboarding?.teamId, 'nxf-alpha');
  assert.ok(store.get('applicationOnboardings/app_new'));
  assert.ok(store.get(`teamMemberships/nxf-alpha_${createdRes.onboarding!.uid}`));

  // Repetir na mesma candidatura -> bloqueado (409 ALREADY_ONBOARDED), sem criar nova conta
  const repeatRes = await onboardApprovedApplication(db, mockAuth, primaryActor, 'app_new', {
    action: 'create_new',
  });
  assert.equal(repeatRes.ok, false);
  assert.equal(repeatRes.status, 409);
  assert.equal(repeatRes.code, 'ALREADY_ONBOARDED');
  assert.equal(createdAuthCount, 1);

  // 4. Conta existente inequívoca -> detecta existing_match, bloqueia criação duplicada e vincula preservando equipe anterior!
  const existingCheck = await inspectApplicationOnboarding(db, primaryActor, 'app_existing');
  assert.equal(existingCheck.ok, true);
  assert.equal(existingCheck.mode, 'existing_match');
  assert.equal(existingCheck.matchedUsers?.length, 1);
  assert.equal(existingCheck.matchedUsers?.[0].uid, 'u_existing_a');

  const blockedDupCreate = await onboardApprovedApplication(db, mockAuth, primaryActor, 'app_existing', {
    action: 'create_new',
  });
  assert.equal(blockedDupCreate.ok, false);
  assert.equal(blockedDupCreate.status, 409);
  assert.equal(createdAuthCount, 1);

  const linkedRes = await onboardApprovedApplication(db, mockAuth, primaryActor, 'app_existing', {
    action: 'link_existing',
    targetUid: 'u_existing_a',
    role: 'player',
    teamId: 'nxf-alpha',
    roleInTeam: 'starter',
  });
  assert.equal(linkedRes.ok, true);
  assert.equal(linkedRes.mode, 'linked');
  assert.equal(createdAuthCount, 1); // Nenhuma conta Auth duplicada criada!
  // Preserva vínculo antigo em nxf-beta E adiciona vínculo em nxf-alpha!
  const updatedTeamIds = (store.get('users/u_existing_a') as { teamIds: string[] }).teamIds;
  assert.deepEqual(new Set(updatedTeamIds), new Set(['nxf-beta', 'nxf-alpha']));

  // 5. Ambiguidade (2 contas distintas) -> exige revisão e seleção explícita
  const ambigCheck = await inspectApplicationOnboarding(db, primaryActor, 'app_ambiguous');
  assert.equal(ambigCheck.ok, true);
  assert.equal(ambigCheck.mode, 'ambiguous');
  assert.equal(ambigCheck.matchedUsers?.length, 2);

  const ambigCreateBlocked = await onboardApprovedApplication(
    db,
    mockAuth,
    primaryActor,
    'app_ambiguous',
    { action: 'create_new' }
  );
  assert.equal(ambigCreateBlocked.ok, false);
  assert.equal(ambigCreateBlocked.status, 409);
  assert.equal(ambigCreateBlocked.code, 'AMBIGUOUS_ACCOUNT_MATCH');

  // Admin revisa e escolhe explicitamente u_existing_b -> promove de candidate para player e vincula
  const ambigLinkRes = await onboardApprovedApplication(
    db,
    mockAuth,
    primaryActor,
    'app_ambiguous',
    {
      action: 'link_existing',
      targetUid: 'u_existing_b',
      role: 'player',
      teamId: 'nxf-alpha',
      roleInTeam: 'reserve',
    }
  );
  assert.equal(ambigLinkRes.ok, true);
  assert.equal(ambigLinkRes.mode, 'linked');
  const promotedRoles = (store.get('users/u_existing_b') as { roles: string[] }).roles;
  assert.equal(promotedRoles.includes('player'), true);
  assert.equal(promotedRoles.includes('candidate'), false);

  // Listagem de onboardings retorna todos os 3 registros concluídos
  const listRes = await listApplicationOnboardings(db, primaryActor);
  assert.equal(listRes.ok, true);
  assert.equal(Object.keys(listRes.onboardings || {}).length, 3);
});

test('Etapa 5 (Parte 5): Central do Clube NXF (Brawlify-inspired) cobre equipe com dados, equipe sem histórico, filtros e falha Supercell preservando dados', async () => {
  const nowMs = Date.parse('2026-12-10T18:00:00.000Z');
  const recentBattleMs = nowMs - 2 * 24 * 3600 * 1000; // 2 dias atrás (entra em 7d)
  const olderBattleMs = nowMs - 20 * 24 * 3600 * 1000; // 20 dias atrás (entra em 30d, fora de 7d)

  const { db } = createMockFirestore({
    // Simula falha HTTP 403 recente na Supercell, mas com último sucesso anterior confirmado
    'systemSettings/global': { brawlApiConfigured: false, brawlSyncIntervalHours: 6 },
    'systemJobs/brawlStarsSync': {
      running: false,
      lastStatus: 'auth_rejected',
      lastDiagnosticCategory: 'auth_rejected',
      lastHttpStatus: 403,
      lastError: 'HTTP 403 (accessDenied.invalidIp)',
      lastSuccessAt: Timestamp.fromMillis(nowMs - 6 * 3600 * 1000),
      lastRunAt: Timestamp.fromMillis(nowMs - 30 * 60 * 1000),
      lastSuccessCount: 2,
      lastErrorCount: 1,
    },
    'teams/nxf-alpha': {
      id: 'nxf-alpha',
      name: 'NXF Alpha',
      category: 'Principal',
      isPublic: true,
      active: true,
    },
    'teams/nxf-empty': {
      id: 'nxf-empty',
      name: 'NXF Academy Nova',
      category: 'Academy',
      isPublic: true,
      active: true,
    },
    'teamMemberships/nxf-alpha_p1': {
      teamId: 'nxf-alpha',
      uid: 'p1',
      nickname: 'Vortex',
      roleInTeam: 'starter',
      status: 'active',
    },
    'teamMemberships/nxf-alpha_p2': {
      teamId: 'nxf-alpha',
      uid: 'p2',
      nickname: 'Blaze',
      roleInTeam: 'starter',
      status: 'active',
    },
    'publicProfiles/p1': {
      uid: 'p1',
      nickname: 'Vortex',
      brawlTag: '#2PP111',
      // Foto enviada pelo fluxo interno -> preservada
      avatarUrl: '/api/media/media_vortex_123',
      bannerUrl: 'https://legacy.example/banner.png',
    },
    'publicProfiles/p2': {
      uid: 'p2',
      nickname: 'Blaze',
      brawlTag: '#2PP222',
      // Link externo legado -> deve virar null (avatar padrão)
      avatarUrl: 'https://external.example/old-avatar.png',
    },
    'playerStats/p1': {
      uid: 'p1',
      brawlTag: '#2PP111',
      trophies: 62400,
      victories3v3: 14200,
      lastSyncedAt: Timestamp.fromMillis(nowMs - 6 * 3600 * 1000),
    },
    'trainings/tr_next': {
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      title: 'Treino Draft Bounty',
      status: 'scheduled',
      scheduledAt: Timestamp.fromMillis(nowMs + 4 * 3600 * 1000),
      durationMinutes: 90,
    },
    'matches/m_next': {
      tournamentName: 'Liga NXF',
      format: 'MD5',
      teamAName: 'NXF Alpha',
      teamBName: 'Rival FC',
      nxfScore: 0,
      opponentScore: 0,
      status: 'scheduled',
      isPublic: true,
      scheduledAt: Timestamp.fromMillis(nowMs + 24 * 3600 * 1000),
    },
    'matches/m_official_done': {
      tournamentName: 'Liga NXF',
      format: 'MD3',
      teamAName: 'NXF Alpha',
      teamBName: 'Fury Squad',
      nxfScore: 2,
      opponentScore: 1,
      status: 'completed',
      locked: true,
      isPublic: true,
      resultSource: 'hybrid',
      confirmedBy: 'admin1',
      scheduledAt: Timestamp.fromMillis(nowMs - 12 * 3600 * 1000),
    },
    'brawlBattles/bat_1': {
      battleId: 'bat_1',
      battleTime: '20261208T180000.000Z',
      battleTimeMs: recentBattleMs,
      mode: 'bounty',
      map: 'Shooting Star',
      battleType: 'ranked',
      participantTags: ['#2PP111', '#2PP222', '#OPP1'],
      perspectives: { '#2PP111': 'victory' },
      teams: [
        [
          { tag: '#2PP111', name: 'Vortex', brawlerName: 'PIPER', brawlerId: 1, power: 11, trophies: 900 },
          { tag: '#2PP222', name: 'Blaze', brawlerName: 'ANGELO', brawlerId: 2, power: 11, trophies: 880 },
        ],
        [{ tag: '#OPP1', name: 'Rival', brawlerName: 'BROCK', brawlerId: 3, power: 11, trophies: 850 }],
      ],
    },
    'brawlBattles/bat_2': {
      battleId: 'bat_2',
      battleTime: '20261208T181000.000Z',
      battleTimeMs: recentBattleMs + 600_000,
      mode: 'bounty',
      map: 'Shooting Star',
      battleType: 'ranked',
      participantTags: ['#2PP111', '#OPP1'],
      perspectives: { '#2PP111': 'victory' },
      teams: [
        [{ tag: '#2PP111', name: 'Vortex', brawlerName: 'PIPER', brawlerId: 1, power: 11, trophies: 900 }],
        [{ tag: '#OPP1', name: 'Rival', brawlerName: 'BELLE', brawlerId: 4, power: 11, trophies: 850 }],
      ],
    },
    'brawlBattles/bat_3': {
      battleId: 'bat_3',
      battleTime: '20261120T180000.000Z',
      battleTimeMs: olderBattleMs,
      mode: 'gemGrab',
      map: 'Hard Rock Mine',
      battleType: 'ranked',
      participantTags: ['#2PP111', '#2PP222', '#OPP1'],
      perspectives: { '#2PP111': 'defeat' },
      teams: [
        [
          { tag: '#2PP111', name: 'Vortex', brawlerName: 'GENE', brawlerId: 5, power: 11, trophies: 900 },
          { tag: '#2PP222', name: 'Blaze', brawlerName: 'SANDY', brawlerId: 6, power: 11, trophies: 880 },
        ],
        [{ tag: '#OPP1', name: 'Rival', brawlerName: 'TARA', brawlerId: 7, power: 11, trophies: 850 }],
      ],
    },
  });

  // 1. Visão completa com Supercell em 403 -> mantém últimos dados confirmados e expõe erro claramente
  const hubAll = await getClubHubOverview(
    db,
    { teamId: 'nxf-alpha', period: 'all', nowMs },
    { token: 'dummy-token' }
  );
  assert.equal(hubAll.syncStatus.isOperational, false);
  assert.equal(hubAll.syncStatus.lastHttpStatus, 403);
  assert.ok(hubAll.syncStatus.lastSuccessAt);
  assert.equal(hubAll.overview.nextTraining?.id, 'tr_next');
  assert.equal(hubAll.overview.nextMatch?.id, 'm_next');

  // Distinção explícita entre resultados oficiais do clube e batalhas do Battlelog
  assert.equal(hubAll.overview.recentOfficialResults.length, 2);
  assert.equal(hubAll.overview.recentOfficialResults[0].origin, 'official_club');
  assert.equal(hubAll.overview.recentBattlelogBattles.length, 3);
  assert.equal(hubAll.overview.recentBattlelogBattles[0].origin, 'battlelog');

  // Equipe com dados suficientes (3 batalhas) -> mapas, modos e brawlers + avatars sanitizados (sem links externos)
  assert.equal(hubAll.selectedTeam?.id, 'nxf-alpha');
  assert.equal(hubAll.selectedTeam?.analyzedBattles, 3);
  assert.equal(hubAll.selectedTeam?.sufficientData, true);
  assert.equal(hubAll.selectedTeam?.topMaps[0].map, 'Shooting Star');
  assert.equal(hubAll.selectedTeam?.topBrawlers[0].brawlerName, 'PIPER');
  const p1 = hubAll.selectedTeam?.roster.find((p) => p.uid === 'p1');
  const p2 = hubAll.selectedTeam?.roster.find((p) => p.uid === 'p2');
  assert.equal(p1?.avatarUrl, '/api/media/media_vortex_123');
  assert.equal(p2?.avatarUrl, null); // Link externo legado filtrado para avatar padrão!

  // 2. Filtro por período (7d) e modo ('bounty') -> restringe para as 2 batalhas recentes
  const hub7d = await getClubHubOverview(
    db,
    { teamId: 'nxf-alpha', period: '7d', mode: 'bounty', nowMs },
    { token: 'dummy-token' }
  );
  assert.equal(hub7d.selectedTeam?.analyzedBattles, 2);
  assert.equal(hub7d.selectedTeam?.winRate, 100);
  assert.equal(hub7d.selectedTeam?.sufficientData, false); // 2 < 3 mínimo recomendado

  // 3. Equipe sem histórico -> resposta limpa com sufficientData=false e 0 batalhas
  const hubEmpty = await getClubHubOverview(
    db,
    { teamId: 'nxf-empty', period: 'all', nowMs },
    { token: 'dummy-token' }
  );
  assert.equal(hubEmpty.selectedTeam?.id, 'nxf-empty');
  assert.equal(hubEmpty.selectedTeam?.analyzedBattles, 0);
  assert.equal(hubEmpty.selectedTeam?.sufficientData, false);
  assert.equal(hubEmpty.selectedTeam?.topMaps.length, 0);
});

test('Etapa 6 (Portal Público): Home encontra próximo confronto, resultado validado aparece, streamUrl é validada, privadas ficam bloqueadas e CTA usa Recrutamento sem vagas', () => {
  const nowMs = Date.parse('2026-12-10T18:00:00.000Z');

  const matches = [
    // Partida privada (rascunho interno) mais próxima — NUNCA pode aparecer no portal público
    {
      id: 'm_private',
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      opponentName: 'Scrim Secreta',
      tournamentName: 'Treino Fechado',
      format: 'MD3' as const,
      scheduledAt: Timestamp.fromMillis(nowMs + 1 * 3600 * 1000),
      status: 'scheduled' as const,
      nxfScore: 0,
      opponentScore: 0,
      isPublic: false,
      enteredBy: 'admin_interno',
      streamUrl: 'https://twitch.tv/privada',
    },
    // Partida cancelada pública — também não pode aparecer como próximo confronto
    {
      id: 'm_cancelled',
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      opponentName: 'Cancelado FC',
      tournamentName: 'Liga NXF',
      format: 'MD3' as const,
      scheduledAt: Timestamp.fromMillis(nowMs + 2 * 3600 * 1000),
      status: 'cancelled' as const,
      nxfScore: 0,
      opponentScore: 0,
      isPublic: true,
      enteredBy: 'admin_interno',
    },
    // Próximo confronto público válido
    {
      id: 'm_next_public',
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      opponentName: 'Titan Gaming',
      tournamentName: 'Copa Sul-Americana',
      stage: 'playoffs' as const,
      bracketSlot: 'SF1',
      format: 'MD5' as const,
      scheduledAt: Timestamp.fromMillis(nowMs + 5 * 3600 * 1000),
      status: 'scheduled' as const,
      nxfScore: 0,
      opponentScore: 0,
      isPublic: true,
      enteredBy: 'admin_interno',
      streamUrl: 'https://twitch.tv/nexofury',
    },
    // Resultado validado mais antigo
    {
      id: 'm_done_old',
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      opponentName: 'Vortex Crew',
      tournamentName: 'Liga NXF',
      format: 'MD3' as const,
      scheduledAt: Timestamp.fromMillis(nowMs - 48 * 3600 * 1000),
      confirmedAt: Timestamp.fromMillis(nowMs - 47 * 3600 * 1000),
      status: 'completed' as const,
      nxfScore: 2,
      opponentScore: 0,
      isPublic: true,
      locked: true,
      resultSource: 'manual' as const,
      enteredBy: 'admin_interno',
      confirmedBy: 'admin_interno',
      streamUrl: 'javascript:alert(1)',
    },
    // Resultado validado mais recente (deve subir para Home, página da partida e histórico da equipe)
    {
      id: 'm_done_latest',
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      opponentName: 'Rival Zenith',
      tournamentName: 'Copa Sul-Americana',
      format: 'MD5' as const,
      scheduledAt: Timestamp.fromMillis(nowMs - 8 * 3600 * 1000),
      confirmedAt: Timestamp.fromMillis(nowMs - 6 * 3600 * 1000),
      status: 'completed' as const,
      nxfScore: 3,
      opponentScore: 1,
      isPublic: true,
      locked: true,
      resultSource: 'hybrid' as const,
      enteredBy: 'admin_interno',
      confirmedBy: 'admin_interno',
    },
    // Resultado concluído, mas PRIVADO — não pode aparecer como último resultado público
    {
      id: 'm_done_private',
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      opponentName: 'Scrim Privada',
      tournamentName: 'Interno',
      format: 'MD3' as const,
      scheduledAt: Timestamp.fromMillis(nowMs - 2 * 3600 * 1000),
      confirmedAt: Timestamp.fromMillis(nowMs - 1 * 3600 * 1000),
      status: 'completed' as const,
      nxfScore: 2,
      opponentScore: 1,
      isPublic: false,
      locked: true,
      enteredBy: 'admin_interno',
    },
  ];

  // Privacidade: privadas e canceladas são bloqueadas
  assert.equal(isPubliclyVisibleMatch(matches[0]), false);
  assert.equal(isPubliclyVisibleMatch(matches[1]), false);
  assert.equal(isPubliclyVisibleMatch(matches[2]), true);
  assert.equal(isValidatedPublicResult(matches[5]), false);
  assert.equal(isValidatedPublicResult(matches[4]), true);

  // Visitante encontra o próximo confronto público correto (ignora privada e cancelada)
  const nextPublic = selectNextPublicMatch(matches, nowMs);
  assert.equal(nextPublic?.id, 'm_next_public');
  assert.equal(nextPublic?.opponentName, 'Titan Gaming');
  assert.equal(nextPublic?.tournamentName, 'Copa Sul-Americana');

  // Último resultado validado reflete a confirmação pública mais recente (ignora resultado privado mais novo)
  const latestValidated = selectLatestValidatedResult(matches);
  assert.equal(latestValidated?.id, 'm_done_latest');
  assert.equal(latestValidated?.nxfScore, 3);
  assert.equal(latestValidated?.opponentScore, 1);

  // Projeção pública de partida: valida streamUrl segura, rejeita javascript: e não expõe campos internos
  const nextVm = buildPublicMatchViewModel(matches[2]);
  assert.equal(nextVm.streamUrl, 'https://twitch.tv/nexofury');
  assert.equal(nextVm.stageLabel, 'Playoffs · SF1');
  assert.equal(nextVm.showScore, false);
  assert.equal('enteredBy' in nextVm, false);
  assert.equal('confirmedBy' in nextVm, false);

  const oldDoneVm = buildPublicMatchViewModel(matches[3]);
  assert.equal(oldDoneVm.streamUrl, null); // javascript:alert(1) bloqueado!
  assert.equal(oldDoneVm.isFinalValidated, true);
  assert.equal(oldDoneVm.showScore, true);

  const latestVm = buildPublicMatchViewModel(matches[4]);
  assert.equal(latestVm.streamUrl, null); // sem transmissão cadastrada -> oculto
  assert.equal(latestVm.scoreA, 3);
  assert.equal(latestVm.scoreB, 1);
  assert.match(latestVm.resultOriginLabel, /Resultado oficial NXF/i);

  // Validação de URLs públicas e rótulo do link de recrutamento sem vagas abertas
  assert.equal(isValidPublicHttpUrl('https://youtube.com/@nxf'), 'https://youtube.com/@nxf');
  assert.equal(isValidPublicHttpUrl('javascript:alert(1)'), null);
  assert.equal(isValidPublicHttpUrl('data:text/html,xss'), null);
  assert.equal(isValidPublicHttpUrl(''), null);
  assert.equal(getRecruitmentCtaLabel(0), 'Recrutamento');
  assert.equal(getRecruitmentCtaLabel(2), 'Vagas abertas');
});

test('Etapa 6 (Páginas de Equipe e Supercell 403): bloqueia equipes privadas, filtra perfis autorizados, oculta filtros sem histórico e mantém dados confirmados sem vazar 403', async () => {
  const nowMs = Date.parse('2026-12-10T18:00:00.000Z');
  const recentMs = nowMs - 2 * 24 * 3600 * 1000;
  const oldMs = nowMs - 20 * 24 * 3600 * 1000;

  const { db } = createMockFirestore({
    'brawlSyncMeta/global': {
      status: 'error',
      lastHttpStatus: 403,
      lastError: 'HTTP 403 accessDenied.invalidIp: API key does not allow access from IP 10.20.30.40',
      lastSuccessAt: Timestamp.fromMillis(nowMs - 5 * 3600 * 1000),
      lastRunAt: Timestamp.fromMillis(nowMs - 10 * 60 * 1000),
    },
    'teams/nxf-public': {
      id: 'nxf-public',
      name: 'NXF Principal',
      category: 'Principal',
      active: true,
      isPublic: true,
    },
    'teams/nxf-empty': {
      id: 'nxf-empty',
      name: 'NXF Academy',
      category: 'Academy',
      active: true,
      isPublic: true,
    },
    'teams/nxf-private': {
      id: 'nxf-private',
      name: 'NXF Laboratório',
      category: 'Interna',
      active: true,
      isPublic: false,
    },
    'teams/nxf-archived': {
      id: 'nxf-archived',
      name: 'NXF 2024',
      category: 'Legado',
      active: false,
      isPublic: true,
    },
    // Integrante 1: aprovado, avatar de upload interno
    'teamMemberships/nxf-public_p1': {
      teamId: 'nxf-public',
      uid: 'p1',
      nickname: 'Vortex',
      roleInTeam: 'starter',
      status: 'active',
    },
    'publicProfiles/p1': {
      uid: 'p1',
      nickname: 'Vortex',
      publicRole: 'Titular',
      brawlTag: '#2PP111',
      brawlTagApproved: true,
      isActiveMember: true,
      moderationStatus: 'approved',
      avatarUrl: '/api/media/media_vortex_ok',
    },
    'playerStats/p1': {
      uid: 'p1',
      brawlTag: '#2PP111',
      trophies: 64200,
      victories3v3: 15100,
      syncStatus: 'error', // 403 recente, mas mantém últimos números confirmados!
      lastSyncedAt: Timestamp.fromMillis(nowMs - 5 * 3600 * 1000),
    },
    // Integrante 2: aprovado, mas com URL externa legada -> avatar deve virar null (sem link externo)
    'teamMemberships/nxf-public_p2': {
      teamId: 'nxf-public',
      uid: 'p2',
      nickname: 'Blaze',
      roleInTeam: 'reserve',
      status: 'active',
    },
    'publicProfiles/p2': {
      uid: 'p2',
      nickname: 'Blaze',
      publicRole: 'Reserva',
      brawlTag: '#2PP222',
      brawlTagApproved: true,
      isActiveMember: true,
      moderationStatus: 'approved',
      avatarUrl: 'https://externo.exemplo/foto.png',
    },
    // Integrante 3: perfil pendente de moderação -> NÃO pode aparecer no elenco público
    'teamMemberships/nxf-public_p3': {
      teamId: 'nxf-public',
      uid: 'p3',
      nickname: 'Oculto',
      roleInTeam: 'starter',
      status: 'active',
    },
    'publicProfiles/p3': {
      uid: 'p3',
      nickname: 'Oculto',
      publicRole: 'Titular',
      brawlTag: '#2PP333',
      brawlTagApproved: true,
      isActiveMember: true,
      moderationStatus: 'pending',
    },
    // 3 batalhas confirmadas no Battlelog (amostra >= PUBLIC_STATS_MIN_SAMPLE)
    'brawlBattles/pub_1': {
      battleId: 'pub_1',
      battleTime: '20261208T180000.000Z',
      battleTimeMs: recentMs,
      mode: 'bounty',
      map: 'Shooting Star',
      battleType: 'ranked',
      participantTags: ['#2PP111', '#2PP222', '#OPP1'],
      perspectives: { '#2PP111': 'victory' },
      teams: [
        [
          { tag: '#2PP111', name: 'Vortex', brawlerName: 'PIPER', brawlerId: 1, power: 11, trophies: 900 },
          { tag: '#2PP222', name: 'Blaze', brawlerName: 'ANGELO', brawlerId: 2, power: 11, trophies: 880 },
        ],
        [{ tag: '#OPP1', name: 'Rival', brawlerName: 'BROCK', brawlerId: 3, power: 11, trophies: 850 }],
      ],
    },
    'brawlBattles/pub_2': {
      battleId: 'pub_2',
      battleTime: '20261208T181500.000Z',
      battleTimeMs: recentMs + 900_000,
      mode: 'bounty',
      map: 'Shooting Star',
      battleType: 'ranked',
      participantTags: ['#2PP111', '#OPP1'],
      perspectives: { '#2PP111': 'victory' },
      teams: [
        [{ tag: '#2PP111', name: 'Vortex', brawlerName: 'PIPER', brawlerId: 1, power: 11, trophies: 900 }],
        [{ tag: '#OPP1', name: 'Rival', brawlerName: 'BELLE', brawlerId: 4, power: 11, trophies: 850 }],
      ],
    },
    'brawlBattles/pub_3': {
      battleId: 'pub_3',
      battleTime: '20261120T180000.000Z',
      battleTimeMs: oldMs,
      mode: 'gemGrab',
      map: 'Hard Rock Mine',
      battleType: 'ranked',
      participantTags: ['#2PP111', '#OPP1'],
      perspectives: { '#2PP111': 'defeat' },
      teams: [
        [{ tag: '#2PP111', name: 'Vortex', brawlerName: 'GENE', brawlerId: 5, power: 11, trophies: 900 }],
        [{ tag: '#OPP1', name: 'Rival', brawlerName: 'TARA', brawlerId: 6, power: 11, trophies: 850 }],
      ],
    },
  });

  // 1. Equipe privada e equipe arquivada retornam 404 na API pública
  const privRes = await getPublicTeamBrawlStats(db, 'nxf-private', undefined, {
    token: 'dummy',
    nowMs: () => nowMs,
  });
  assert.equal(privRes.ok, false);
  if (!privRes.ok) assert.equal(privRes.status, 404);

  const archRes = await getPublicTeamBrawlStats(db, 'nxf-archived', undefined, {
    token: 'dummy',
    nowMs: () => nowMs,
  });
  assert.equal(archRes.ok, false);
  if (!archRes.ok) assert.equal(archRes.status, 404);

  // 2. Equipe pública com histórico durante falha Supercell 403:
  //    preserva dados confirmados, aplica filtros, exclui perfil pendente e NÃO vaza detalhes técnicos de 403
  const pubAll = await getPublicTeamBrawlStats(
    db,
    'nxf-public',
    { period: 'all' },
    { token: 'dummy', nowMs: () => nowMs }
  );
  assert.equal(pubAll.ok, true);
  if (!pubAll.ok) return;
  assert.equal(pubAll.source, 'battlelog');
  assert.equal(pubAll.usingCachedData, true);
  assert.ok(pubAll.lastUpdatedAt);
  assert.equal(pubAll.totalSampleBattles, 3);
  assert.equal(pubAll.hasSufficientPublicData, true);
  assert.equal(pubAll.minSampleForFilters, PUBLIC_STATS_MIN_SAMPLE);
  assert.equal(pubAll.topModes[0].mode, 'bounty');
  assert.equal(pubAll.topMaps[0].map, 'Shooting Star');

  // Somente p1 e p2 (aprovados) entram no elenco público; p3 (pendente) fica fora
  assert.equal(pubAll.authorizedRoster.length, 2);
  assert.equal(pubAll.authorizedRoster.some((m) => m.uid === 'p3'), false);
  const pubP1 = pubAll.authorizedRoster.find((m) => m.uid === 'p1');
  const pubP2 = pubAll.authorizedRoster.find((m) => m.uid === 'p2');
  assert.equal(pubP1?.avatarUrl, '/api/media/media_vortex_ok');
  assert.equal(pubP1?.trophies, 64200);
  assert.equal(pubP2?.avatarUrl, null); // link externo removido

  // Zero vazamento de detalhes técnicos de 403 / IP / erro interno na resposta pública
  const serialized = JSON.stringify(pubAll);
  assert.equal(serialized.includes('403'), false);
  assert.equal(serialized.includes('invalidIp'), false);
  assert.equal(serialized.includes('10.20.30.40'), false);
  assert.equal(serialized.includes('lastError'), false);
  assert.equal(serialized.includes('lastHttpStatus'), false);

  // Filtro por período (7d) e modo ('bounty') reduz amostra filtrada mantendo filtros disponíveis
  const pub7d = await getPublicTeamBrawlStats(
    db,
    'nxf-public',
    { period: '7d', mode: 'bounty' },
    { token: 'dummy', nowMs: () => nowMs }
  );
  assert.equal(pub7d.ok, true);
  if (pub7d.ok) {
    assert.equal(pub7d.totalSampleBattles, 3);
    assert.equal(pub7d.filteredSampleBattles, 2);
    assert.equal(pub7d.summary.winRate, 100);
  }

  // 3. Equipe pública sem histórico do Battlelog -> hasSufficientPublicData=false (filtros ocultos no frontend)
  const emptyTeam = await getPublicTeamBrawlStats(
    db,
    'nxf-empty',
    { period: 'all' },
    { token: 'dummy', nowMs: () => nowMs }
  );
  assert.equal(emptyTeam.ok, true);
  if (emptyTeam.ok) {
    assert.equal(emptyTeam.totalSampleBattles, 0);
    assert.equal(emptyTeam.hasSufficientPublicData, false);
    assert.equal(emptyTeam.topMaps.length, 0);
    assert.equal(emptyTeam.topModes.length, 0);
  }
});

test('Etapa 6 (Área do Integrante): seleciona próximo treino e partida da equipe vinculada e trata jogador sem equipe', () => {
  const nowMs = Date.parse('2026-12-10T18:00:00.000Z');

  const trainings = [
    // Treino de outra equipe (não vinculada ao jogador)
    {
      id: 'tr_other_team',
      teamId: 'nxf-beta',
      teamName: 'NXF Beta',
      title: 'Treino Beta',
      scheduledAt: Timestamp.fromMillis(nowMs + 1 * 3600 * 1000),
      durationMinutes: 60,
      createdBy: 'coach1',
      status: 'scheduled' as const,
    },
    // Treino concluído da equipe do jogador (ignorar)
    {
      id: 'tr_done',
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      title: 'Treino Encerrado',
      scheduledAt: Timestamp.fromMillis(nowMs + 2 * 3600 * 1000),
      durationMinutes: 60,
      createdBy: 'coach1',
      status: 'completed' as const,
    },
    // Próximo treino válido da equipe do jogador
    {
      id: 'tr_alpha_next',
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      title: 'Draft Bounty & Knockout',
      scheduledAt: Timestamp.fromMillis(nowMs + 4 * 3600 * 1000),
      durationMinutes: 90,
      createdBy: 'coach1',
      status: 'scheduled' as const,
    },
  ];

  const matches = [
    {
      id: 'm_other_team',
      teamId: 'nxf-beta',
      teamName: 'NXF Beta',
      opponentName: 'Outro Clube',
      format: 'MD3' as const,
      scheduledAt: Timestamp.fromMillis(nowMs + 3 * 3600 * 1000),
      status: 'scheduled' as const,
      nxfScore: 0,
      opponentScore: 0,
      isPublic: true,
      enteredBy: 'admin1',
    },
    {
      id: 'm_alpha_next',
      teamId: 'nxf-alpha',
      teamName: 'NXF Alpha',
      opponentName: 'Apex Esports',
      format: 'MD5' as const,
      scheduledAt: Timestamp.fromMillis(nowMs + 10 * 3600 * 1000),
      status: 'scheduled' as const,
      nxfScore: 0,
      opponentScore: 0,
      isPublic: true,
      enteredBy: 'admin1',
    },
  ];

  // Jogador vinculado à equipe nxf-alpha recebe exatamente o próximo treino e partida da sua equipe
  const nextTr = selectMemberNextTraining(trainings, ['nxf-alpha'], nowMs);
  assert.equal(nextTr?.id, 'tr_alpha_next');
  const nextM = selectMemberNextMatch(matches, ['nxf-alpha'], nowMs);
  assert.equal(nextM?.id, 'm_alpha_next');

  // Jogador sem equipe vinculada retorna null limpo (aciona aviso de "sem equipe vinculada")
  assert.equal(selectMemberNextTraining(trainings, [], nowMs), null);
  assert.equal(selectMemberNextMatch(matches, [], nowMs), null);
});
