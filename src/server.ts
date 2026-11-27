import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KeyDatabase, type EnvDefaults } from './db.ts';
import { AppError, KeySystemService } from './service.ts';
import type { VerifierMode, VerifierRuntimeConfig } from './types.ts';
import { VerifierError } from './verifiers.ts';

const CURRENT_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)));
const PROJECT_ROOT = resolve(CURRENT_DIR, '..');
const PUBLIC_DIR = resolve(PROJECT_ROOT, 'public');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export interface AppRuntime {
  server: Server;
  db: KeyDatabase;
  service: KeySystemService;
  close: () => Promise<void>;
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token',
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const maxBytes = 64 * 1024;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new AppError('Request body too large', 413);
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AppError('JSON body must be an object', 400);
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError('Invalid JSON request body', 400);
  }
}

function safeTokenEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  return timingSafeEqual(a, b);
}

function extractAdminToken(req: IncomingMessage): string {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const headerToken = req.headers['x-admin-token'];
  if (typeof headerToken === 'string') {
    return headerToken.trim();
  }
  return '';
}

function requireAdmin(req: IncomingMessage, service: KeySystemService): void {
  const expected = service.getSettings().adminToken;
  const provided = extractAdminToken(req);
  if (!safeTokenEquals(provided, expected)) {
    throw new AppError('Unauthorized: invalid admin token', 401);
  }
}

async function serveStaticFile(
  pathname: string,
  res: ServerResponse
): Promise<boolean> {
  const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const fullPath = resolve(PUBLIC_DIR, relPath);

  if (fullPath !== PUBLIC_DIR && !fullPath.startsWith(PUBLIC_DIR + sep)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return true;
  }

  try {
    const content = await readFile(fullPath);
    const mime = MIME_TYPES[extname(fullPath)] ?? 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': content.length,
    });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

export function createApp(options?: {
  dbPath?: string;
  defaults?: Partial<EnvDefaults>;
  verifierConfig?: VerifierRuntimeConfig;
  enableSweep?: boolean;
}): AppRuntime {
  const envMode = (process.env.VERIFIER_MODE ?? 'mock') as VerifierMode;
  const defaults: EnvDefaults = {
    targetIgUsername: (
      options?.defaults?.targetIgUsername ??
      process.env.TARGET_IG_USERNAME ??
      'your_instagram_account'
    )
      .trim()
      .replace(/^@+/, '')
      .toLowerCase(),
    requiredAccounts:
      options?.defaults?.requiredAccounts ??
      Number(process.env.REQUIRED_ACCOUNTS ?? '5'),
    verifierMode: options?.defaults?.verifierMode ?? envMode,
    checkIntervalSeconds:
      options?.defaults?.checkIntervalSeconds ??
      Number(process.env.CHECK_INTERVAL_SECONDS ?? '60'),
    reverifyTtlSeconds:
      options?.defaults?.reverifyTtlSeconds ??
      Number(process.env.REVERIFY_TTL_SECONDS ?? '0'),
    allowReactivate:
      options?.defaults?.allowReactivate ??
      process.env.ALLOW_REACTIVATE === 'true',
    adminToken: options?.defaults?.adminToken ?? process.env.ADMIN_TOKEN,
  };

  const dbPath =
    options?.dbPath ?? process.env.DB_PATH ?? resolve(PROJECT_ROOT, 'data/ig-keys.sqlite');
  const db = new KeyDatabase(dbPath, defaults);

  const verifierConfig: VerifierRuntimeConfig = {
    httpVerifierUrl:
      options?.verifierConfig?.httpVerifierUrl ?? process.env.HTTP_VERIFIER_URL,
    httpVerifierSecret:
      options?.verifierConfig?.httpVerifierSecret ?? process.env.HTTP_VERIFIER_SECRET,
    pythonBin: options?.verifierConfig?.pythonBin ?? process.env.PYTHON_BIN,
    igSessionFile:
      options?.verifierConfig?.igSessionFile ?? process.env.IG_SESSION_FILE,
    verifierScriptPath:
      options?.verifierConfig?.verifierScriptPath ??
      resolve(PROJECT_ROOT, 'verifier/ig_checker.py'),
  };

  const service = new KeySystemService(db, verifierConfig);
  if (options?.enableSweep !== false) {
    service.startBackgroundSweep();
  }

  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const pathname = url.pathname;

      if (method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token',
        });
        res.end();
        return;
      }

      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, time: new Date().toISOString() });
        return;
      }

      if (method === 'GET' && pathname === '/api/config') {
        sendJson(res, 200, service.getPublicConfig());
        return;
      }

      if (method === 'POST' && pathname === '/api/claims') {
        const body = await readJsonBody(req);
        const usernames = Array.isArray(body.usernames)
          ? body.usernames.map((v) => String(v))
          : [];
        const result = service.createOrResumeClaim(usernames);
        sendJson(res, result.resumed ? 200 : 201, result);
        return;
      }

      const claimMatch = pathname.match(/^\/api\/claims\/([^/]+)$/);
      if (method === 'GET' && claimMatch) {
        const claimCode = decodeURIComponent(claimMatch[1]).trim().toUpperCase();
        const claim = db.getClaimByCode(claimCode);
        if (!claim) {
          throw new AppError('Claim not found', 404);
        }
        sendJson(res, 200, { claim });
        return;
      }

      const claimVerifyMatch = pathname.match(/^\/api\/claims\/([^/]+)\/verify$/);
      if (method === 'POST' && claimVerifyMatch) {
        const claimCode = decodeURIComponent(claimVerifyMatch[1]);
        const result = await service.verifyClaim(claimCode);
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/keys/verify' && (method === 'POST' || method === 'GET')) {
        let key = url.searchParams.get('key') ?? '';
        if (method === 'POST') {
          const body = await readJsonBody(req);
          if (typeof body.key === 'string') {
            key = body.key;
          }
        }
        const result = await service.verifyApiKey(key);
        sendJson(res, result.valid ? 200 : 403, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/mock/follow') {
        const settings = service.getSettings();
        if (settings.verifierMode !== 'mock') {
          throw new AppError(
            'Mock follow endpoint is only available when verifierMode is set to mock',
            403
          );
        }
        const body = await readJsonBody(req);
        const username = String(body.username ?? '');
        const isFollowing = Boolean(body.isFollowing);
        const target =
          typeof body.targetUsername === 'string' && body.targetUsername.trim()
            ? body.targetUsername
            : settings.targetIgUsername;

        service.setMockFollowState(target, username, isFollowing);
        sendJson(res, 200, {
          ok: true,
          targetUsername: target.replace(/^@+/, '').toLowerCase(),
          username: username.replace(/^@+/, '').toLowerCase(),
          isFollowing,
        });
        return;
      }

      // Admin API endpoints
      if (pathname.startsWith('/api/admin')) {
        requireAdmin(req, service);

        if (method === 'GET' && pathname === '/api/admin/overview') {
          const settings = service.getPublicConfig();
          const claims = db.listClaims(200);
          const logs = db.listAuditLogs(50);
          sendJson(res, 200, { settings, claims, logs });
          return;
        }

        if (method === 'PATCH' && pathname === '/api/admin/settings') {
          const body = await readJsonBody(req);
          const updated = service.updateSettings({
            targetIgUsername:
              body.targetIgUsername !== undefined
                ? String(body.targetIgUsername)
                : undefined,
            requiredAccounts:
              body.requiredAccounts !== undefined
                ? Number(body.requiredAccounts)
                : undefined,
            verifierMode:
              body.verifierMode !== undefined
                ? (String(body.verifierMode) as VerifierMode)
                : undefined,
            checkIntervalSeconds:
              body.checkIntervalSeconds !== undefined
                ? Number(body.checkIntervalSeconds)
                : undefined,
            reverifyTtlSeconds:
              body.reverifyTtlSeconds !== undefined
                ? Number(body.reverifyTtlSeconds)
                : undefined,
            allowReactivate:
              body.allowReactivate !== undefined
                ? Boolean(body.allowReactivate)
                : undefined,
          });
          const { adminToken: _omit, ...publicSettings } = updated;
          sendJson(res, 200, { settings: publicSettings });
          return;
        }

        const adminVerifyMatch = pathname.match(/^\/api\/admin\/claims\/(\d+)\/verify$/);
        if (method === 'POST' && adminVerifyMatch) {
          const claimId = Number(adminVerifyMatch[1]);
          const result = await service.verifyClaimById(claimId);
          sendJson(res, 200, result);
          return;
        }

        const adminAccountMatch = pathname.match(/^\/api\/admin\/claims\/(\d+)\/account$/);
        if (method === 'POST' && adminAccountMatch) {
          const claimId = Number(adminAccountMatch[1]);
          const body = await readJsonBody(req);
          const result = await service.setAccountFollowStateAndEvaluate(
            claimId,
            String(body.username ?? ''),
            Boolean(body.isFollowing)
          );
          sendJson(res, 200, result);
          return;
        }

        const adminRevokeMatch = pathname.match(/^\/api\/admin\/claims\/(\d+)\/revoke$/);
        if (method === 'POST' && adminRevokeMatch) {
          const claimId = Number(adminRevokeMatch[1]);
          const body = await readJsonBody(req);
          const claim = service.adminRevokeClaim(
            claimId,
            String(body.reason ?? 'Revoked by administrator'),
            Boolean(body.disable)
          );
          sendJson(res, 200, { claim });
          return;
        }

        const adminDeleteMatch = pathname.match(/^\/api\/admin\/claims\/(\d+)$/);
        if (method === 'DELETE' && adminDeleteMatch) {
          const claimId = Number(adminDeleteMatch[1]);
          service.adminDeleteClaim(claimId);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/sweep') {
          const result = await service.runBackgroundSweep();
          sendJson(res, 200, result);
          return;
        }

        throw new AppError('Admin endpoint not found', 404);
      }

      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const served = await serveStaticFile(pathname, res);
        if (served) {
          return;
        }
        const indexServed = await serveStaticFile('/', res);
        if (indexServed) {
          return;
        }
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (err instanceof AppError || err instanceof VerifierError) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      console.error('Unhandled request error:', err);
      sendJson(res, 500, { error: 'Internal server error' });
    }
  });

  const close = async (): Promise<void> => {
    service.stopBackgroundSweep();
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
    });
    db.close();
  };

  return { server, db, service, close };
}

const isMainModule =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const port = Number(process.env.PORT ?? '3000');
  const host = process.env.HOST ?? '0.0.0.0';
  const app = createApp();

  app.server.listen(port, host, () => {
    const settings = app.service.getSettings();
    console.log(`IG Key System running at http://${host}:${port}`);
    console.log(`Target IG account : @${settings.targetIgUsername}`);
    console.log(`Required accounts : ${settings.requiredAccounts}`);
    console.log(`Verifier mode     : ${settings.verifierMode}`);
    console.log(`Admin token       : ${settings.adminToken}`);
  });

  const shutdown = (): void => {
    void app.close().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
