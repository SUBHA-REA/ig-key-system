import { randomBytes } from 'node:crypto';
import type { KeyDatabase } from './db.ts';
import type {
  ClaimRecord,
  KeyVerificationResult,
  SystemSettings,
  VerifierRuntimeConfig,
} from './types.ts';
import { createVerifier } from './verifiers.ts';

export class AppError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
  }
}

const IG_USERNAME_RE = /^[a-z0-9._]{1,30}$/;
const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function normalizeIgUsername(raw: string): string {
  const cleaned = raw.trim().replace(/^@+/, '').toLowerCase();
  if (!IG_USERNAME_RE.test(cleaned) || cleaned.startsWith('.') || cleaned.endsWith('.') || cleaned.includes('..')) {
    throw new AppError(
      `Invalid Instagram username "${raw}". Use 1-30 letters, numbers, underscores, or single dots.`
    );
  }
  return cleaned;
}

function randomFromAlphabet(length: number): string {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += KEY_ALPHABET[bytes[i] % KEY_ALPHABET.length];
  }
  return out;
}

export function generateApiKey(): string {
  return `IGK-${randomFromAlphabet(4)}-${randomFromAlphabet(4)}-${randomFromAlphabet(4)}-${randomFromAlphabet(4)}`;
}

export function generateClaimCode(): string {
  return `CLM-${randomFromAlphabet(6)}-${randomFromAlphabet(4)}`;
}

export class KeySystemService {
  private readonly db: KeyDatabase;
  private readonly verifierConfig: VerifierRuntimeConfig;
  private sweepTimer: NodeJS.Timeout | null = null;
  private sweepRunning = false;

  constructor(db: KeyDatabase, verifierConfig: VerifierRuntimeConfig = {}) {
    this.db = db;
    this.verifierConfig = verifierConfig;
  }

  public getPublicConfig(): Omit<SystemSettings, 'adminToken'> {
    const settings = this.db.getSettings();
    return {
      targetIgUsername: settings.targetIgUsername,
      requiredAccounts: settings.requiredAccounts,
      verifierMode: settings.verifierMode,
      checkIntervalSeconds: settings.checkIntervalSeconds,
      reverifyTtlSeconds: settings.reverifyTtlSeconds,
      allowReactivate: settings.allowReactivate,
    };
  }

  public getSettings(): SystemSettings {
    return this.db.getSettings();
  }

  public updateSettings(
    patch: Partial<Omit<SystemSettings, 'adminToken'>>
  ): SystemSettings {
    const cleaned: Partial<Omit<SystemSettings, 'adminToken'>> = {};

    if (patch.targetIgUsername !== undefined) {
      cleaned.targetIgUsername = normalizeIgUsername(patch.targetIgUsername);
    }
    if (patch.requiredAccounts !== undefined) {
      const count = Number(patch.requiredAccounts);
      if (!Number.isInteger(count) || count < 1 || count > 20) {
        throw new AppError('requiredAccounts must be an integer between 1 and 20');
      }
      cleaned.requiredAccounts = count;
    }
    if (patch.verifierMode !== undefined) {
      if (!['mock', 'manual', 'instagrapi', 'http'].includes(patch.verifierMode)) {
        throw new AppError('verifierMode must be mock, manual, instagrapi, or http');
      }
      cleaned.verifierMode = patch.verifierMode;
    }
    if (patch.checkIntervalSeconds !== undefined) {
      const sec = Number(patch.checkIntervalSeconds);
      if (!Number.isFinite(sec) || sec < 0 || sec > 86400) {
        throw new AppError('checkIntervalSeconds must be between 0 and 86400');
      }
      cleaned.checkIntervalSeconds = Math.floor(sec);
    }
    if (patch.reverifyTtlSeconds !== undefined) {
      const ttl = Number(patch.reverifyTtlSeconds);
      if (!Number.isFinite(ttl) || ttl < 0 || ttl > 86400) {
        throw new AppError('reverifyTtlSeconds must be between 0 and 86400');
      }
      cleaned.reverifyTtlSeconds = Math.floor(ttl);
    }
    if (patch.allowReactivate !== undefined) {
      cleaned.allowReactivate = Boolean(patch.allowReactivate);
    }

    const updated = this.db.updateSettings(cleaned);
    this.restartBackgroundSweep();
    return updated;
  }

  public createOrResumeClaim(rawUsernames: string[]): {
    claim: ClaimRecord;
    resumed: boolean;
  } {
    const settings = this.db.getSettings();
    if (!Array.isArray(rawUsernames)) {
      throw new AppError('usernames must be an array');
    }

    const normalized = rawUsernames.map((u) => normalizeIgUsername(u));
    if (normalized.length !== settings.requiredAccounts) {
      throw new AppError(
        `Exactly ${settings.requiredAccounts} Instagram usernames are required`
      );
    }

    const unique = new Set(normalized);
    if (unique.size !== normalized.length) {
      throw new AppError('All submitted Instagram usernames must be distinct');
    }

    const sorted = [...normalized].sort();
    const existing = this.db.findMatchingClaim(settings.targetIgUsername, sorted);
    if (existing) {
      return { claim: existing, resumed: true };
    }

    const conflicts = this.db.findConflictingUsernames(
      settings.targetIgUsername,
      normalized
    );
    if (conflicts.length > 0) {
      throw new AppError(
        `These Instagram account(s) are already linked to another active or pending key: ${conflicts
          .map((u) => `@${u}`)
          .join(', ')}`,
        409
      );
    }

    const claim = this.db.createClaim(
      generateClaimCode(),
      settings.targetIgUsername,
      normalized
    );
    return { claim, resumed: false };
  }

  public async verifyClaim(claimCode: string): Promise<{
    claim: ClaimRecord;
    verifiedCount: number;
    requiredCount: number;
    missingAccounts: string[];
  }> {
    const claim = this.db.getClaimByCode(claimCode.trim().toUpperCase());
    if (!claim) {
      throw new AppError('Claim not found', 404);
    }

    return this.evaluateClaimFollows(claim);
  }

  public async verifyClaimById(claimId: number): Promise<{
    claim: ClaimRecord;
    verifiedCount: number;
    requiredCount: number;
    missingAccounts: string[];
  }> {
    const claim = this.db.getClaimById(claimId);
    if (!claim) {
      throw new AppError('Claim not found', 404);
    }

    return this.evaluateClaimFollows(claim);
  }

  private async evaluateClaimFollows(claim: ClaimRecord): Promise<{
    claim: ClaimRecord;
    verifiedCount: number;
    requiredCount: number;
    missingAccounts: string[];
  }> {
    const settings = this.db.getSettings();

    if (claim.status === 'disabled') {
      throw new AppError('This key has been disabled by an administrator', 403);
    }

    if (claim.status === 'revoked' && !settings.allowReactivate) {
      const missing = claim.accounts
        .filter((a) => !a.isFollowing)
        .map((a) => a.igUsername);
      return {
        claim,
        verifiedCount: claim.accounts.length - missing.length,
        requiredCount: claim.accounts.length,
        missingAccounts: missing,
      };
    }

    const usernames = claim.accounts.map((a) => a.igUsername);
    const verifier = createVerifier(
      settings.verifierMode,
      this.db,
      this.verifierConfig
    );
    const results = await verifier.checkFollowers(
      claim.targetIgUsername,
      usernames
    );

    const now = new Date().toISOString();
    this.db.updateClaimAccountStates(claim.id, results, now);

    const missingAccounts = usernames.filter((u) => !results[u]);
    const verifiedCount = usernames.length - missingAccounts.length;

    let updatedClaim: ClaimRecord;
    if (missingAccounts.length === 0) {
      const keyToUse = claim.apiKey ?? generateApiKey();
      updatedClaim = this.db.activateClaim(claim.id, keyToUse, now);
    } else if (claim.status === 'active') {
      const reason = `Unfollowed @${claim.targetIgUsername} from: ${missingAccounts
        .map((u) => `@${u}`)
        .join(', ')}`;
      updatedClaim = this.db.revokeClaim(claim.id, 'revoked', reason, now);
    } else {
      updatedClaim = this.db.touchClaimVerifiedAt(claim.id, now);
    }

    return {
      claim: updatedClaim,
      verifiedCount,
      requiredCount: usernames.length,
      missingAccounts,
    };
  }

  public async verifyApiKey(rawKey: string): Promise<KeyVerificationResult> {
    const apiKey = rawKey.trim().toUpperCase();
    if (!apiKey) {
      return {
        valid: false,
        status: 'invalid',
        message: 'Key is required',
      };
    }

    const claim = this.db.getClaimByApiKey(apiKey);
    if (!claim) {
      return {
        valid: false,
        status: 'invalid',
        message: 'Key does not exist',
      };
    }

    if (claim.status !== 'active') {
      return {
        valid: false,
        status: claim.status,
        targetAccount: claim.targetIgUsername,
        reason: claim.revokedReason,
        message:
          claim.status === 'revoked'
            ? `Key stopped working: ${claim.revokedReason ?? 'Unfollowed required account'}`
            : `Key is ${claim.status}`,
        accounts: claim.accounts.map((a) => ({
          igUsername: a.igUsername,
          isFollowing: a.isFollowing,
        })),
        lastVerifiedAt: claim.lastVerifiedAt,
      };
    }

    const settings = this.db.getSettings();
    const lastMs = claim.lastVerifiedAt
      ? Date.parse(claim.lastVerifiedAt)
      : 0;
    const ttlMs = settings.reverifyTtlSeconds * 1000;
    const needsLiveCheck =
      settings.verifierMode !== 'manual' &&
      (settings.reverifyTtlSeconds === 0 || Date.now() - lastMs >= ttlMs);

    if (needsLiveCheck) {
      try {
        const evaluation = await this.evaluateClaimFollows(claim);
        if (evaluation.claim.status !== 'active') {
          return {
            valid: false,
            status: evaluation.claim.status,
            targetAccount: evaluation.claim.targetIgUsername,
            reason: evaluation.claim.revokedReason,
            unfollowedAccounts: evaluation.missingAccounts,
            message: `Key stopped working: ${evaluation.claim.revokedReason ?? 'Unfollowed required account'}`,
            accounts: evaluation.claim.accounts.map((a) => ({
              igUsername: a.igUsername,
              isFollowing: a.isFollowing,
            })),
            lastVerifiedAt: evaluation.claim.lastVerifiedAt,
          };
        }

        return {
          valid: true,
          status: 'active',
          targetAccount: evaluation.claim.targetIgUsername,
          message: 'Key is valid and all required accounts are following',
          accounts: evaluation.claim.accounts.map((a) => ({
            igUsername: a.igUsername,
            isFollowing: a.isFollowing,
          })),
          lastVerifiedAt: evaluation.claim.lastVerifiedAt,
        };
      } catch (err) {
        // Keep active key valid if the external verifier temporarily errors
        this.db.addAuditLog(
          claim.id,
          'verifier_warning',
          err instanceof Error ? err.message : 'Unknown verifier error'
        );
      }
    }

    return {
      valid: true,
      status: 'active',
      targetAccount: claim.targetIgUsername,
      message: 'Key is valid',
      accounts: claim.accounts.map((a) => ({
        igUsername: a.igUsername,
        isFollowing: a.isFollowing,
      })),
      lastVerifiedAt: claim.lastVerifiedAt,
    };
  }

  public setMockFollowState(
    targetIgUsername: string,
    followerUsername: string,
    isFollowing: boolean
  ): void {
    const target = normalizeIgUsername(targetIgUsername);
    const follower = normalizeIgUsername(followerUsername);
    this.db.setMockFollow(target, follower, isFollowing);
  }

  public async setAccountFollowStateAndEvaluate(
    claimId: number,
    followerUsername: string,
    isFollowing: boolean
  ): Promise<{
    claim: ClaimRecord;
    verifiedCount: number;
    requiredCount: number;
    missingAccounts: string[];
  }> {
    const claim = this.db.getClaimById(claimId);
    if (!claim) {
      throw new AppError('Claim not found', 404);
    }
    const normalized = normalizeIgUsername(followerUsername);
    if (!claim.accounts.some((a) => a.igUsername === normalized)) {
      throw new AppError(`@${normalized} is not part of this claim`, 400);
    }

    this.db.setMockFollow(claim.targetIgUsername, normalized, isFollowing);
    return this.evaluateClaimFollows(claim);
  }

  public adminRevokeClaim(claimId: number, reason: string, disable = false): ClaimRecord {
    const claim = this.db.getClaimById(claimId);
    if (!claim) {
      throw new AppError('Claim not found', 404);
    }
    return this.db.revokeClaim(
      claimId,
      disable ? 'disabled' : 'revoked',
      reason.trim() || 'Revoked by administrator',
      new Date().toISOString()
    );
  }

  public adminDeleteClaim(claimId: number): void {
    const deleted = this.db.deleteClaim(claimId);
    if (!deleted) {
      throw new AppError('Claim not found', 404);
    }
  }

  public async runBackgroundSweep(): Promise<{
    checked: number;
    revoked: number;
  }> {
    if (this.sweepRunning) {
      return { checked: 0, revoked: 0 };
    }
    this.sweepRunning = true;
    let checked = 0;
    let revoked = 0;
    try {
      const settings = this.db.getSettings();
      if (settings.verifierMode === 'manual') {
        return { checked: 0, revoked: 0 };
      }

      const intervalMs = Math.max(10, settings.checkIntervalSeconds) * 1000;
      const cutoffIso = new Date(Date.now() - intervalMs).toISOString();
      const dueClaims = this.db.listActiveClaimsDueForCheck(cutoffIso);

      for (const claim of dueClaims) {
        try {
          const result = await this.evaluateClaimFollows(claim);
          checked += 1;
          if (result.claim.status !== 'active') {
            revoked += 1;
          }
        } catch (err) {
          this.db.addAuditLog(
            claim.id,
            'sweep_error',
            err instanceof Error ? err.message : 'Unknown sweep error'
          );
        }
      }
      return { checked, revoked };
    } finally {
      this.sweepRunning = false;
    }
  }

  public startBackgroundSweep(): void {
    this.stopBackgroundSweep();
    const settings = this.db.getSettings();
    if (settings.checkIntervalSeconds <= 0) {
      return;
    }
    const intervalMs = Math.max(5, settings.checkIntervalSeconds) * 1000;
    this.sweepTimer = setInterval(() => {
      void this.runBackgroundSweep();
    }, intervalMs);
    this.sweepTimer.unref();
  }

  public restartBackgroundSweep(): void {
    this.startBackgroundSweep();
  }

  public stopBackgroundSweep(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }
}
