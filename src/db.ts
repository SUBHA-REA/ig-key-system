import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  AuditLogRecord,
  ClaimAccountRecord,
  ClaimRecord,
  ClaimStatus,
  SystemSettings,
  VerifierMode,
} from './types.ts';

export interface EnvDefaults {
  targetIgUsername: string;
  requiredAccounts: number;
  verifierMode: VerifierMode;
  checkIntervalSeconds: number;
  reverifyTtlSeconds: number;
  allowReactivate: boolean;
  adminToken?: string;
}

export class KeyDatabase {
  public readonly db: DatabaseSync;

  constructor(dbPath: string, defaults: EnvDefaults) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.seedDefaults(defaults);
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS claims (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        claim_code TEXT NOT NULL UNIQUE,
        target_ig_username TEXT NOT NULL,
        api_key TEXT UNIQUE,
        status TEXT NOT NULL DEFAULT 'pending',
        revoked_reason TEXT,
        created_at TEXT NOT NULL,
        activated_at TEXT,
        last_verified_at TEXT,
        revoked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS claim_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        claim_id INTEGER NOT NULL,
        slot_index INTEGER NOT NULL,
        ig_username TEXT NOT NULL,
        is_following INTEGER NOT NULL DEFAULT 0,
        last_checked_at TEXT,
        FOREIGN KEY (claim_id) REFERENCES claims(id) ON DELETE CASCADE,
        UNIQUE (claim_id, ig_username)
      );

      CREATE INDEX IF NOT EXISTS idx_claim_accounts_username
        ON claim_accounts(ig_username);

      CREATE INDEX IF NOT EXISTS idx_claims_api_key
        ON claims(api_key);

      CREATE INDEX IF NOT EXISTS idx_claims_status
        ON claims(status);

      CREATE TABLE IF NOT EXISTS mock_follows (
        target_ig_username TEXT NOT NULL,
        follower_username TEXT NOT NULL,
        is_following INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (target_ig_username, follower_username)
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        claim_id INTEGER,
        event TEXT NOT NULL,
        details TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (claim_id) REFERENCES claims(id) ON DELETE SET NULL
      );
    `);
  }

  private seedDefaults(defaults: EnvDefaults): void {
    const insertIfMissing = this.db.prepare(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
    );

    const token =
      defaults.adminToken && defaults.adminToken.trim().length > 0
        ? defaults.adminToken.trim()
        : `adm_${randomBytes(16).toString('hex')}`;

    insertIfMissing.run('target_ig_username', defaults.targetIgUsername);
    insertIfMissing.run('required_accounts', String(defaults.requiredAccounts));
    insertIfMissing.run('verifier_mode', defaults.verifierMode);
    insertIfMissing.run('check_interval_seconds', String(defaults.checkIntervalSeconds));
    insertIfMissing.run('reverify_ttl_seconds', String(defaults.reverifyTtlSeconds));
    insertIfMissing.run('allow_reactivate', defaults.allowReactivate ? 'true' : 'false');
    insertIfMissing.run('admin_token', token);

    if (defaults.adminToken && defaults.adminToken.trim().length > 0) {
      this.db
        .prepare('UPDATE settings SET value = ? WHERE key = ?')
        .run(defaults.adminToken.trim(), 'admin_token');
    }
  }

  public getSettings(): SystemSettings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string;
      value: string;
    }>;
    const map = new Map<string, string>();
    for (const row of rows) {
      map.set(row.key, row.value);
    }
    return {
      targetIgUsername: map.get('target_ig_username') ?? 'your_instagram_account',
      requiredAccounts: Number(map.get('required_accounts') ?? '5'),
      verifierMode: (map.get('verifier_mode') ?? 'mock') as VerifierMode,
      checkIntervalSeconds: Number(map.get('check_interval_seconds') ?? '60'),
      reverifyTtlSeconds: Number(map.get('reverify_ttl_seconds') ?? '0'),
      allowReactivate: map.get('allow_reactivate') === 'true',
      adminToken: map.get('admin_token') ?? '',
    };
  }

  public updateSettings(patch: Partial<Omit<SystemSettings, 'adminToken'>>): SystemSettings {
    const upsert = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    if (patch.targetIgUsername !== undefined) {
      upsert.run('target_ig_username', patch.targetIgUsername);
    }
    if (patch.requiredAccounts !== undefined) {
      upsert.run('required_accounts', String(patch.requiredAccounts));
    }
    if (patch.verifierMode !== undefined) {
      upsert.run('verifier_mode', patch.verifierMode);
    }
    if (patch.checkIntervalSeconds !== undefined) {
      upsert.run('check_interval_seconds', String(patch.checkIntervalSeconds));
    }
    if (patch.reverifyTtlSeconds !== undefined) {
      upsert.run('reverify_ttl_seconds', String(patch.reverifyTtlSeconds));
    }
    if (patch.allowReactivate !== undefined) {
      upsert.run('allow_reactivate', patch.allowReactivate ? 'true' : 'false');
    }
    return this.getSettings();
  }

  public transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private mapClaimRow(row: Record<string, unknown>): ClaimRecord {
    const claimId = Number(row.id);
    const accountRows = this.db
      .prepare(
        `SELECT id, claim_id, slot_index, ig_username, is_following, last_checked_at
         FROM claim_accounts
         WHERE claim_id = ?
         ORDER BY slot_index ASC`
      )
      .all(claimId) as Array<Record<string, unknown>>;

    const accounts: ClaimAccountRecord[] = accountRows.map((a) => ({
      id: Number(a.id),
      claimId: Number(a.claim_id),
      slotIndex: Number(a.slot_index),
      igUsername: String(a.ig_username),
      isFollowing: Number(a.is_following) === 1,
      lastCheckedAt: a.last_checked_at ? String(a.last_checked_at) : null,
    }));

    return {
      id: claimId,
      claimCode: String(row.claim_code),
      targetIgUsername: String(row.target_ig_username),
      apiKey: row.api_key ? String(row.api_key) : null,
      status: String(row.status) as ClaimStatus,
      revokedReason: row.revoked_reason ? String(row.revoked_reason) : null,
      createdAt: String(row.created_at),
      activatedAt: row.activated_at ? String(row.activated_at) : null,
      lastVerifiedAt: row.last_verified_at ? String(row.last_verified_at) : null,
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
      accounts,
    };
  }

  public getClaimById(id: number): ClaimRecord | null {
    const row = this.db
      .prepare('SELECT * FROM claims WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapClaimRow(row) : null;
  }

  public getClaimByCode(claimCode: string): ClaimRecord | null {
    const row = this.db
      .prepare('SELECT * FROM claims WHERE claim_code = ?')
      .get(claimCode) as Record<string, unknown> | undefined;
    return row ? this.mapClaimRow(row) : null;
  }

  public getClaimByApiKey(apiKey: string): ClaimRecord | null {
    const row = this.db
      .prepare('SELECT * FROM claims WHERE api_key = ?')
      .get(apiKey) as Record<string, unknown> | undefined;
    return row ? this.mapClaimRow(row) : null;
  }

  public findMatchingClaim(
    targetIgUsername: string,
    sortedUsernames: string[]
  ): ClaimRecord | null {
    const candidates = this.db
      .prepare(
        `SELECT DISTINCT c.*
         FROM claims c
         JOIN claim_accounts ca ON ca.claim_id = c.id
         WHERE c.target_ig_username = ?
           AND ca.ig_username = ?
         ORDER BY c.id DESC`
      )
      .all(targetIgUsername, sortedUsernames[0]) as Array<Record<string, unknown>>;

    for (const row of candidates) {
      const claim = this.mapClaimRow(row);
      const claimUsers = claim.accounts.map((a) => a.igUsername).sort();
      if (
        claimUsers.length === sortedUsernames.length &&
        claimUsers.every((u, idx) => u === sortedUsernames[idx])
      ) {
        return claim;
      }
    }
    return null;
  }

  public findConflictingUsernames(
    targetIgUsername: string,
    usernames: string[],
    excludeClaimId?: number
  ): string[] {
    const conflicts: string[] = [];
    const stmt = this.db.prepare(
      `SELECT c.id
       FROM claims c
       JOIN claim_accounts ca ON ca.claim_id = c.id
       WHERE c.target_ig_username = ?
         AND ca.ig_username = ?
         AND c.status IN ('pending', 'active')
       LIMIT 1`
    );

    for (const username of usernames) {
      const row = stmt.get(targetIgUsername, username) as { id: number } | undefined;
      if (row && row.id !== excludeClaimId) {
        conflicts.push(username);
      }
    }
    return conflicts;
  }

  public createClaim(
    claimCode: string,
    targetIgUsername: string,
    usernames: string[]
  ): ClaimRecord {
    const now = new Date().toISOString();
    const claimId = this.transaction(() => {
      const res = this.db
        .prepare(
          `INSERT INTO claims (claim_code, target_ig_username, status, created_at)
           VALUES (?, ?, 'pending', ?)`
        )
        .run(claimCode, targetIgUsername, now);

      const id = Number(res.lastInsertRowid);
      const insertAcc = this.db.prepare(
        `INSERT INTO claim_accounts (claim_id, slot_index, ig_username, is_following)
         VALUES (?, ?, ?, 0)`
      );
      usernames.forEach((username, index) => {
        insertAcc.run(id, index + 1, username);
      });
      return id;
    });

    this.addAuditLog(claimId, 'claim_created', `Accounts: ${usernames.join(', ')}`);
    return this.getClaimById(claimId)!;
  }

  public updateClaimAccountStates(
    claimId: number,
    results: Record<string, boolean>,
    checkedAt: string
  ): void {
    const stmt = this.db.prepare(
      `UPDATE claim_accounts
       SET is_following = ?, last_checked_at = ?
       WHERE claim_id = ? AND ig_username = ?`
    );
    this.transaction(() => {
      for (const [username, isFollowing] of Object.entries(results)) {
        stmt.run(isFollowing ? 1 : 0, checkedAt, claimId, username);
      }
    });
  }

  public activateClaim(claimId: number, apiKey: string, verifiedAt: string): ClaimRecord {
    this.db
      .prepare(
        `UPDATE claims
         SET status = 'active',
             api_key = COALESCE(api_key, ?),
             activated_at = COALESCE(activated_at, ?),
             last_verified_at = ?,
             revoked_reason = NULL,
             revoked_at = NULL
         WHERE id = ?`
      )
      .run(apiKey, verifiedAt, verifiedAt, claimId);

    this.addAuditLog(claimId, 'key_activated', 'All required Instagram accounts verified following');
    return this.getClaimById(claimId)!;
  }

  public touchClaimVerifiedAt(claimId: number, verifiedAt: string): ClaimRecord {
    this.db
      .prepare('UPDATE claims SET last_verified_at = ? WHERE id = ?')
      .run(verifiedAt, claimId);
    return this.getClaimById(claimId)!;
  }

  public revokeClaim(
    claimId: number,
    status: 'revoked' | 'disabled',
    reason: string,
    revokedAt: string
  ): ClaimRecord {
    this.db
      .prepare(
        `UPDATE claims
         SET status = ?,
             revoked_reason = ?,
             revoked_at = ?,
             last_verified_at = ?
         WHERE id = ?`
      )
      .run(status, reason, revokedAt, revokedAt, claimId);

    this.addAuditLog(claimId, `claim_${status}`, reason);
    return this.getClaimById(claimId)!;
  }

  public deleteClaim(claimId: number): boolean {
    const res = this.db.prepare('DELETE FROM claims WHERE id = ?').run(claimId);
    return Number(res.changes) > 0;
  }

  public listClaims(limit = 100): ClaimRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM claims ORDER BY id DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapClaimRow(row));
  }

  public listActiveClaimsDueForCheck(cutoffIso: string): ClaimRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM claims
         WHERE status = 'active'
           AND (last_verified_at IS NULL OR last_verified_at <= ?)
         ORDER BY last_verified_at ASC`
      )
      .all(cutoffIso) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapClaimRow(row));
  }

  public setMockFollow(
    targetIgUsername: string,
    followerUsername: string,
    isFollowing: boolean
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO mock_follows (target_ig_username, follower_username, is_following, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(target_ig_username, follower_username)
         DO UPDATE SET is_following = excluded.is_following, updated_at = excluded.updated_at`
      )
      .run(targetIgUsername, followerUsername, isFollowing ? 1 : 0, now);
  }

  public getMockFollowMap(
    targetIgUsername: string,
    followerUsernames: string[]
  ): Record<string, boolean> {
    const result: Record<string, boolean> = {};
    const stmt = this.db.prepare(
      `SELECT is_following FROM mock_follows
       WHERE target_ig_username = ? AND follower_username = ?`
    );
    for (const username of followerUsernames) {
      const row = stmt.get(targetIgUsername, username) as
        | { is_following: number }
        | undefined;
      result[username] = row ? row.is_following === 1 : false;
    }
    return result;
  }

  public addAuditLog(claimId: number | null, event: string, details: string | null): void {
    this.db
      .prepare(
        'INSERT INTO audit_logs (claim_id, event, details, created_at) VALUES (?, ?, ?, ?)'
      )
      .run(claimId, event, details, new Date().toISOString());
  }

  public listAuditLogs(limit = 50): AuditLogRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: Number(row.id),
      claimId: row.claim_id !== null ? Number(row.claim_id) : null,
      event: String(row.event),
      details: row.details !== null ? String(row.details) : null,
      createdAt: String(row.created_at),
    }));
  }

  public close(): void {
    this.db.close();
  }
}
