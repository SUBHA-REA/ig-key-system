import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import type { KeyDatabase } from './db.ts';
import type {
  FollowerVerifier,
  VerifierMode,
  VerifierRuntimeConfig,
} from './types.ts';

export class VerifierError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'VerifierError';
    this.statusCode = statusCode;
  }
}

export class MockFollowerVerifier implements FollowerVerifier {
  public readonly mode: VerifierMode;
  private readonly db: KeyDatabase;

  constructor(db: KeyDatabase, mode: 'mock' | 'manual' = 'mock') {
    this.db = db;
    this.mode = mode;
  }

  public async checkFollowers(
    targetUsername: string,
    followerUsernames: string[]
  ): Promise<Record<string, boolean>> {
    return this.db.getMockFollowMap(targetUsername, followerUsernames);
  }
}

export class HttpFollowerVerifier implements FollowerVerifier {
  public readonly mode: VerifierMode = 'http';
  private readonly url: string;
  private readonly secret?: string;

  constructor(url: string, secret?: string) {
    this.url = url;
    this.secret = secret;
  }

  public async checkFollowers(
    targetUsername: string,
    followerUsernames: string[]
  ): Promise<Record<string, boolean>> {
    if (!this.url) {
      throw new VerifierError(
        'HTTP_VERIFIER_URL is not configured for http verifier mode',
        503
      );
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.secret) {
      headers['Authorization'] = `Bearer ${this.secret}`;
    }

    const res = await fetch(this.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ targetUsername, followerUsernames }),
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new VerifierError(
        `HTTP verifier returned ${res.status}: ${text.slice(0, 200)}`,
        502
      );
    }

    const payload = (await res.json()) as { results?: Record<string, boolean> };
    if (!payload || typeof payload.results !== 'object' || !payload.results) {
      throw new VerifierError('HTTP verifier returned invalid payload shape', 502);
    }

    const normalized: Record<string, boolean> = {};
    for (const username of followerUsernames) {
      normalized[username] = Boolean(payload.results[username]);
    }
    return normalized;
  }
}

export class InstagrapiFollowerVerifier implements FollowerVerifier {
  public readonly mode: VerifierMode = 'instagrapi';
  private readonly pythonBin: string;
  private readonly scriptPath: string;
  private readonly sessionFile: string;

  constructor(config: VerifierRuntimeConfig) {
    this.pythonBin = config.pythonBin || 'python3';
    this.scriptPath =
      config.verifierScriptPath ||
      resolve(process.cwd(), 'verifier/ig_checker.py');
    this.sessionFile =
      config.igSessionFile ||
      resolve(process.cwd(), 'verifier/ig_session.json');
  }

  public async checkFollowers(
    targetUsername: string,
    followerUsernames: string[]
  ): Promise<Record<string, boolean>> {
    const input = JSON.stringify({
      targetUsername,
      followerUsernames,
      sessionFile: this.sessionFile,
    });

    const stdout = await new Promise<string>((resolvePromise, reject) => {
      const child = spawn(this.pythonBin, [this.scriptPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let out = '';
      let err = '';

      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new VerifierError('instagrapi verifier timed out after 30s', 504));
      }, 30000);

      child.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        err += chunk.toString('utf8');
      });
      child.on('error', (spawnErr) => {
        clearTimeout(timer);
        reject(
          new VerifierError(
            `Failed to launch ${this.pythonBin}: ${spawnErr.message}`,
            503
          )
        );
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          reject(
            new VerifierError(
              `instagrapi checker exited with code ${code}: ${err.trim() || out.trim()}`,
              503
            )
          );
          return;
        }
        resolvePromise(out);
      });

      child.stdin.write(input);
      child.stdin.end();
    });

    let parsed: { results?: Record<string, boolean>; error?: string };
    try {
      parsed = JSON.parse(stdout) as {
        results?: Record<string, boolean>;
        error?: string;
      };
    } catch {
      throw new VerifierError(
        `instagrapi checker returned non-JSON output: ${stdout.slice(0, 200)}`,
        502
      );
    }

    if (parsed.error) {
      throw new VerifierError(parsed.error, 503);
    }
    if (!parsed.results || typeof parsed.results !== 'object') {
      throw new VerifierError('instagrapi checker missing results field', 502);
    }

    const normalized: Record<string, boolean> = {};
    for (const username of followerUsernames) {
      normalized[username] = Boolean(parsed.results[username]);
    }
    return normalized;
  }
}

export function createVerifier(
  mode: VerifierMode,
  db: KeyDatabase,
  runtimeConfig: VerifierRuntimeConfig
): FollowerVerifier {
  switch (mode) {
    case 'mock':
      return new MockFollowerVerifier(db, 'mock');
    case 'manual':
      return new MockFollowerVerifier(db, 'manual');
    case 'http':
      return new HttpFollowerVerifier(
        runtimeConfig.httpVerifierUrl ?? '',
        runtimeConfig.httpVerifierSecret
      );
    case 'instagrapi':
      return new InstagrapiFollowerVerifier(runtimeConfig);
  }
}
