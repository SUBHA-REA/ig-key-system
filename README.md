# IG 5-Follow Key System

A Node.js + TypeScript + SQLite web app and verification API where users must follow your Instagram account from **5 distinct Instagram accounts** to unlock a generated key. If any of those 5 accounts unfollows later, the key is automatically revoked and stops working.

## Features

- **5-Account Follow Gate**: Users submit 5 distinct Instagram usernames, are instructed to follow your target Instagram handle from all 5, and click verify.
- **Anti-Abuse Checks**:
  - Normalizes and validates Instagram usernames.
  - Rejects duplicate usernames within the same claim.
  - Prevents reusing an Instagram username that is already linked to another active or pending key.
- **Automatic Unfollow Revocation**:
  - **On-Demand Check**: `POST /api/keys/verify` re-verifies follow status (controlled by `REVERIFY_TTL_SECONDS`) and immediately revokes the key if any account unfollowed.
  - **Background Sweep**: Periodically checks active keys (every `CHECK_INTERVAL_SECONDS`) and revokes keys whose accounts unfollowed.
- **Pluggable Verifier Modes**:
  - `mock` (default): Built-in follow/unfollow simulator for instant end-to-end testing.
  - `manual`: Admin approves or marks unfollowed accounts in the Admin Panel.
  - `instagrapi`: Uses `verifier/ig_checker.py` with an Instagram session file to check real followers.
  - `http`: Calls your own external HTTP microservice (`HTTP_VERIFIER_URL`).
- **Admin Dashboard**: Manage target Instagram username, required account count, verifier mode, active keys, manual revocations, and audit logs.

## Quick Start

Requires **Node.js >= 24** (uses built-in `node:sqlite` and native TypeScript support — no external npm dependencies needed).

```bash
cp .env.example .env
pnpm start
```

Or run tests:

```bash
pnpm test
```

Open `http://localhost:3000` in your browser. The startup logs print your `ADMIN_TOKEN` (unless set in `.env`).

## Key Verification API

Your script, app, or bot can verify a user's key with:

```bash
curl -X POST http://localhost:3000/api/keys/verify \
  -H "Content-Type: application/json" \
  -d '{"key":"IGK-XXXX-XXXX-XXXX-XXXX"}'
```

- **Active key (`200 OK`)**: `{"valid": true, "status": "active", ...}`
- **Unfollowed / Revoked (`403 Forbidden`)**: `{"valid": false, "status": "revoked", "unfollowedAccounts": ["acc3"], "reason": "Unfollowed @your_instagram_account from: @acc3"}`

## Optional: Real Instagram Verification (`instagrapi`)

Instagram's official Graph API does not allow checking whether specific usernames follow an account. To check real followers via an Instagram session:

1. Install Python dependency: `pip install -r verifier/requirements.txt`
2. Create a session file (`verifier/ig_session.json`) using a dedicated account (avoid using your primary personal account to reduce rate-limit/checkpoint risk):

```python
from instagrapi import Client
cl = Client()
cl.login("YOUR_CHECKER_USERNAME", "YOUR_CHECKER_PASSWORD")
cl.dump_settings("verifier/ig_session.json")
```

3. In `.env` or Admin Panel, set `VERIFIER_MODE=instagrapi` and `REVERIFY_TTL_SECONDS=300` (recommended so you don't hit Instagram rate limits on every verify call).
