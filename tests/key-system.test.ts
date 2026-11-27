import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../src/server.ts';

async function startTestApp(overrides?: Parameters<typeof createApp>[0]) {
  const runtime = createApp({
    dbPath: ':memory:',
    enableSweep: false,
    defaults: {
      targetIgUsername: 'creator_official',
      requiredAccounts: 5,
      verifierMode: 'mock',
      checkIntervalSeconds: 60,
      reverifyTtlSeconds: 0,
      allowReactivate: false,
      adminToken: 'test_admin_secret',
      ...overrides?.defaults,
    },
    verifierConfig: overrides?.verifierConfig,
  });

  await new Promise<void>((resolve) => {
    runtime.server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = runtime.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    ...runtime,
    baseUrl,
  };
}

async function jsonReq(
  url: string,
  method = 'GET',
  body?: unknown,
  headers: Record<string, string> = {}
) {
  const res = await fetch(url, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as Record<string, unknown>;
  return { status: res.status, data };
}

test('full 5-follow gate lifecycle: partial fails, 5/5 issues key, 1 unfollow revokes key', async () => {
  const app = await startTestApp();
  try {
    // 1. Reject duplicate usernames
    const dupRes = await jsonReq(`${app.baseUrl}/api/claims`, 'POST', {
      usernames: ['@alpha', 'alpha', 'charlie', 'delta', 'echo'],
    });
    assert.equal(dupRes.status, 400);

    // 2. Reject fewer than 5 usernames
    const shortRes = await jsonReq(`${app.baseUrl}/api/claims`, 'POST', {
      usernames: ['alpha', 'bravo', 'charlie'],
    });
    assert.equal(shortRes.status, 400);

    // 3. Create valid 5-account claim (mixed case and @ prefixes normalize cleanly)
    const createRes = await jsonReq(`${app.baseUrl}/api/claims`, 'POST', {
      usernames: ['@Alpha_1', 'bravo.2', '@charlie_3', 'delta_4', 'echo_5'],
    });
    assert.equal(createRes.status, 201);
    const claim = createRes.data.claim as {
      claimCode: string;
      status: string;
      apiKey: string | null;
      accounts: Array<{ igUsername: string }>;
    };
    assert.equal(claim.status, 'pending');
    assert.equal(claim.apiKey, null);
    assert.deepEqual(
      claim.accounts.map((a) => a.igUsername),
      ['alpha_1', 'bravo.2', 'charlie_3', 'delta_4', 'echo_5']
    );

    // 4. Reject conflicting claim sharing one of those active/pending accounts
    const conflictRes = await jsonReq(`${app.baseUrl}/api/claims`, 'POST', {
      usernames: ['alpha_1', 'other_2', 'other_3', 'other_4', 'other_5'],
    });
    assert.equal(conflictRes.status, 409);

    // 5. Simulate only 4 of 5 accounts following -> still pending, no key generated
    for (const u of ['alpha_1', 'bravo.2', 'charlie_3', 'delta_4']) {
      const m = await jsonReq(`${app.baseUrl}/api/mock/follow`, 'POST', {
        username: u,
        isFollowing: true,
      });
      assert.equal(m.status, 200);
    }

    const partialVerify = await jsonReq(
      `${app.baseUrl}/api/claims/${claim.claimCode}/verify`,
      'POST'
    );
    assert.equal(partialVerify.status, 200);
    assert.equal(partialVerify.data.verifiedCount, 4);
    assert.deepEqual(partialVerify.data.missingAccounts, ['echo_5']);
    assert.equal((partialVerify.data.claim as { apiKey: string | null }).apiKey, null);

    // 6. 5th account follows -> key is generated and active!
    await jsonReq(`${app.baseUrl}/api/mock/follow`, 'POST', {
      username: 'echo_5',
      isFollowing: true,
    });

    const fullVerify = await jsonReq(
      `${app.baseUrl}/api/claims/${claim.claimCode}/verify`,
      'POST'
    );
    assert.equal(fullVerify.status, 200);
    const activeClaim = fullVerify.data.claim as { status: string; apiKey: string };
    assert.equal(activeClaim.status, 'active');
    assert.match(activeClaim.apiKey, /^IGK-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    // 7. Verify API key works while all 5 follow
    const keyOk = await jsonReq(`${app.baseUrl}/api/keys/verify`, 'POST', {
      key: activeClaim.apiKey,
    });
    assert.equal(keyOk.status, 200);
    assert.equal(keyOk.data.valid, true);
    assert.equal(keyOk.data.status, 'active');

    // 8. User unfollows from 1 account -> key immediately stops working!
    await jsonReq(`${app.baseUrl}/api/mock/follow`, 'POST', {
      username: 'charlie_3',
      isFollowing: false,
    });

    const keyRevoked = await jsonReq(`${app.baseUrl}/api/keys/verify`, 'POST', {
      key: activeClaim.apiKey,
    });
    assert.equal(keyRevoked.status, 403);
    assert.equal(keyRevoked.data.valid, false);
    assert.equal(keyRevoked.data.status, 'revoked');
    assert.deepEqual(keyRevoked.data.unfollowedAccounts, ['charlie_3']);

    // 9. Even if they re-follow while allowReactivate=false, key stays dead
    await jsonReq(`${app.baseUrl}/api/mock/follow`, 'POST', {
      username: 'charlie_3',
      isFollowing: true,
    });
    const stillDead = await jsonReq(`${app.baseUrl}/api/keys/verify`, 'POST', {
      key: activeClaim.apiKey,
    });
    assert.equal(stillDead.status, 403);
    assert.equal(stillDead.data.valid, false);
    assert.equal(stillDead.data.status, 'revoked');
  } finally {
    await app.close();
  }
});

test('background sweep revokes keys when an account unfollows and admin auth works', async () => {
  const app = await startTestApp({
    defaults: {
      targetIgUsername: 'creator_official',
      requiredAccounts: 5,
      verifierMode: 'mock',
      checkIntervalSeconds: 60,
      reverifyTtlSeconds: 600,
      allowReactivate: false,
      adminToken: 'super_secret_token',
    },
  });

  try {
    const accounts = ['u1', 'u2', 'u3', 'u4', 'u5'];
    for (const u of accounts) {
      await jsonReq(`${app.baseUrl}/api/mock/follow`, 'POST', {
        username: u,
        isFollowing: true,
      });
    }

    const created = await jsonReq(`${app.baseUrl}/api/claims`, 'POST', {
      usernames: accounts,
    });
    const claimCode = (created.data.claim as { claimCode: string }).claimCode;
    const verified = await jsonReq(
      `${app.baseUrl}/api/claims/${claimCode}/verify`,
      'POST'
    );
    const apiKey = (verified.data.claim as { apiKey: string }).apiKey;

    // Backdate last_verified_at so sweep treats it as due
    app.db.db
      .prepare('UPDATE claims SET last_verified_at = ? WHERE claim_code = ?')
      .run('2020-01-01T00:00:00.000Z', claimCode);

    // Unfollow u2
    await jsonReq(`${app.baseUrl}/api/mock/follow`, 'POST', {
      username: 'u2',
      isFollowing: false,
    });

    // Unauthenticated admin request rejected
    const unauth = await jsonReq(`${app.baseUrl}/api/admin/sweep`, 'POST');
    assert.equal(unauth.status, 401);

    // Authenticated sweep revokes the key
    const sweep = await jsonReq(
      `${app.baseUrl}/api/admin/sweep`,
      'POST',
      undefined,
      { 'X-Admin-Token': 'super_secret_token' }
    );
    assert.equal(sweep.status, 200);
    assert.equal(sweep.data.checked, 1);
    assert.equal(sweep.data.revoked, 1);

    const checkKey = await jsonReq(
      `${app.baseUrl}/api/keys/verify?key=${encodeURIComponent(apiKey)}`
    );
    assert.equal(checkKey.status, 403);
    assert.equal(checkKey.data.valid, false);
    assert.equal(checkKey.data.status, 'revoked');

    // Switching mode to manual disables /api/mock/follow
    const patchRes = await jsonReq(
      `${app.baseUrl}/api/admin/settings`,
      'PATCH',
      { verifierMode: 'manual' },
      { Authorization: 'Bearer super_secret_token' }
    );
    assert.equal(patchRes.status, 200);

    const mockBlocked = await jsonReq(`${app.baseUrl}/api/mock/follow`, 'POST', {
      username: 'u1',
      isFollowing: true,
    });
    assert.equal(mockBlocked.status, 403);
  } finally {
    await app.close();
  }
});

test('http verifier mode integrates with an external verification endpoint', async () => {
  const followState: Record<string, boolean> = {
    a1: true,
    a2: true,
    a3: true,
    a4: true,
    a5: true,
  };

  const mockRemote: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      followerUsernames: string[];
    };
    const results: Record<string, boolean> = {};
    for (const u of body.followerUsernames) {
      results[u] = Boolean(followState[u]);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ results }));
  });

  await new Promise<void>((resolve) => {
    mockRemote.listen(0, '127.0.0.1', () => resolve());
  });
  const remotePort = (mockRemote.address() as AddressInfo).port;

  const app = await startTestApp({
    defaults: {
      targetIgUsername: 'creator_official',
      requiredAccounts: 5,
      verifierMode: 'http',
      checkIntervalSeconds: 60,
      reverifyTtlSeconds: 0,
      allowReactivate: false,
      adminToken: 'http_admin',
    },
    verifierConfig: {
      httpVerifierUrl: `http://127.0.0.1:${remotePort}/check`,
    },
  });

  try {
    const created = await jsonReq(`${app.baseUrl}/api/claims`, 'POST', {
      usernames: ['a1', 'a2', 'a3', 'a4', 'a5'],
    });
    const claimCode = (created.data.claim as { claimCode: string }).claimCode;

    const verified = await jsonReq(
      `${app.baseUrl}/api/claims/${claimCode}/verify`,
      'POST'
    );
    assert.equal(verified.status, 200);
    const apiKey = (verified.data.claim as { apiKey: string }).apiKey;
    assert.ok(apiKey);

    const ok = await jsonReq(`${app.baseUrl}/api/keys/verify`, 'POST', { key: apiKey });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.valid, true);

    followState.a4 = false;
    const revoked = await jsonReq(`${app.baseUrl}/api/keys/verify`, 'POST', { key: apiKey });
    assert.equal(revoked.status, 403);
    assert.equal(revoked.data.valid, false);
    assert.deepEqual(revoked.data.unfollowedAccounts, ['a4']);
  } finally {
    await app.close();
    await new Promise<void>((resolve) => mockRemote.close(() => resolve()));
  }
});
