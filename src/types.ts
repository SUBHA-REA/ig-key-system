export type VerifierMode = 'mock' | 'manual' | 'instagrapi' | 'http';

export type ClaimStatus = 'pending' | 'active' | 'revoked' | 'disabled';

export interface SystemSettings {
  targetIgUsername: string;
  requiredAccounts: number;
  verifierMode: VerifierMode;
  checkIntervalSeconds: number;
  reverifyTtlSeconds: number;
  allowReactivate: boolean;
  adminToken: string;
}

export interface ClaimAccountRecord {
  id: number;
  claimId: number;
  slotIndex: number;
  igUsername: string;
  isFollowing: boolean;
  lastCheckedAt: string | null;
}

export interface ClaimRecord {
  id: number;
  claimCode: string;
  targetIgUsername: string;
  apiKey: string | null;
  status: ClaimStatus;
  revokedReason: string | null;
  createdAt: string;
  activatedAt: string | null;
  lastVerifiedAt: string | null;
  revokedAt: string | null;
  accounts: ClaimAccountRecord[];
}

export interface AuditLogRecord {
  id: number;
  claimId: number | null;
  event: string;
  details: string | null;
  createdAt: string;
}

export interface KeyVerificationResult {
  valid: boolean;
  status: ClaimStatus | 'invalid';
  message: string;
  targetAccount?: string;
  reason?: string | null;
  unfollowedAccounts?: string[];
  accounts?: Array<{ igUsername: string; isFollowing: boolean }>;
  lastVerifiedAt?: string | null;
}

export interface FollowerVerifier {
  readonly mode: VerifierMode;
  checkFollowers(
    targetUsername: string,
    followerUsernames: string[]
  ): Promise<Record<string, boolean>>;
}

export interface VerifierRuntimeConfig {
  httpVerifierUrl?: string;
  httpVerifierSecret?: string;
  pythonBin?: string;
  igSessionFile?: string;
  verifierScriptPath?: string;
}
