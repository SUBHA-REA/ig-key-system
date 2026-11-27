const state = {
  config: null,
  claim: null,
  adminToken: sessionStorage.getItem('ig_key_admin_token') || '',
};

const els = {
  headerTarget: document.getElementById('headerTarget'),
  headerCount: document.getElementById('headerCount'),
  modePill: document.getElementById('modePill'),
  targetProfileLink: document.getElementById('targetProfileLink'),
  verifyTargetName: document.getElementById('verifyTargetName'),
  keyTargetName: document.getElementById('keyTargetName'),
  usernameInputs: document.getElementById('usernameInputs'),
  claimForm: document.getElementById('claimForm'),
  fillDemoBtn: document.getElementById('fillDemoBtn'),
  resetClaimBtn: document.getElementById('resetClaimBtn'),
  stepVerifyCard: document.getElementById('stepVerifyCard'),
  claimStatusBadge: document.getElementById('claimStatusBadge'),
  mockHintBanner: document.getElementById('mockHintBanner'),
  simulateAllBtn: document.getElementById('simulateAllBtn'),
  accountChecklist: document.getElementById('accountChecklist'),
  verifyClaimBtn: document.getElementById('verifyClaimBtn'),
  claimCodeLabel: document.getElementById('claimCodeLabel'),
  stepKeyCard: document.getElementById('stepKeyCard'),
  keyStatusBadge: document.getElementById('keyStatusBadge'),
  generatedKeyValue: document.getElementById('generatedKeyValue'),
  copyKeyBtn: document.getElementById('copyKeyBtn'),
  keyRevokedBanner: document.getElementById('keyRevokedBanner'),
  liveCheckKeyBtn: document.getElementById('liveCheckKeyBtn'),
  liveCheckResult: document.getElementById('liveCheckResult'),
  verifyKeyForm: document.getElementById('verifyKeyForm'),
  verifyKeyInput: document.getElementById('verifyKeyInput'),
  verifyKeyOutput: document.getElementById('verifyKeyOutput'),
  curlSnippet: document.getElementById('curlSnippet'),
  nodeSnippet: document.getElementById('nodeSnippet'),
  pythonSnippet: document.getElementById('pythonSnippet'),
  adminLoginCard: document.getElementById('adminLoginCard'),
  adminLoginForm: document.getElementById('adminLoginForm'),
  adminTokenInput: document.getElementById('adminTokenInput'),
  adminDashboard: document.getElementById('adminDashboard'),
  adminSettingsForm: document.getElementById('adminSettingsForm'),
  setTargetIg: document.getElementById('setTargetIg'),
  setReqCount: document.getElementById('setReqCount'),
  setVerifierMode: document.getElementById('setVerifierMode'),
  setCheckInterval: document.getElementById('setCheckInterval'),
  setReverifyTtl: document.getElementById('setReverifyTtl'),
  setAllowReactivate: document.getElementById('setAllowReactivate'),
  runSweepBtn: document.getElementById('runSweepBtn'),
  adminRefreshBtn: document.getElementById('adminRefreshBtn'),
  adminLogoutBtn: document.getElementById('adminLogoutBtn'),
  adminClaimsList: document.getElementById('adminClaimsList'),
  adminLogsList: document.getElementById('adminLogsList'),
  toast: document.getElementById('toast'),
};

let toastTimer = null;

function showToast(message, isError = false) {
  els.toast.textContent = message;
  els.toast.classList.toggle('error', isError);
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 4000);
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !options.allowErrorPayload) {
    throw new Error(data.error || data.message || `Request failed (${res.status})`);
  }
  return { status: res.status, ok: res.ok, data };
}

function renderSnippets() {
  const origin = window.location.origin;
  els.curlSnippet.textContent =
`curl -X POST ${origin}/api/keys/verify \\
  -H "Content-Type: application/json" \\
  -d '{"key":"IGK-XXXX-XXXX-XXXX-XXXX"}'`;

  els.nodeSnippet.textContent =
`const res = await fetch('${origin}/api/keys/verify', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ key: userKey })
});
const data = await res.json();
if (!data.valid) {
  throw new Error(data.message || 'Key is invalid or unfollowed');
}`;

  els.pythonSnippet.textContent =
`import requests

r = requests.post('${origin}/api/keys/verify', json={'key': user_key}, timeout=10)
data = r.json()
if not data.get('valid'):
    raise RuntimeError(data.get('message', 'Key is invalid or unfollowed'))`;
}

function renderUsernameInputs(count, existingValues = []) {
  els.usernameInputs.innerHTML = '';
  for (let i = 0; i < count; i += 1) {
    const label = document.createElement('label');
    label.className = 'input-group';
    label.textContent = `Account #${i + 1}`;

    const input = document.createElement('input');
    input.type = 'text';
    input.name = `ig_${i}`;
    input.required = true;
    input.placeholder = `@your_account_${i + 1}`;
    input.autocomplete = 'off';
    input.value = existingValues[i] ? `@${existingValues[i]}` : '';

    label.appendChild(input);
    els.usernameInputs.appendChild(label);
  }
}

function applyConfigToUi(config) {
  state.config = config;
  const targetHandle = `@${config.targetIgUsername}`;
  els.headerTarget.textContent = targetHandle;
  els.headerCount.textContent = String(config.requiredAccounts);
  els.modePill.textContent = `Mode: ${config.verifierMode}`;
  els.targetProfileLink.textContent = targetHandle;
  els.targetProfileLink.href = `https://www.instagram.com/${encodeURIComponent(config.targetIgUsername)}/`;
  els.verifyTargetName.textContent = targetHandle;
  els.keyTargetName.textContent = targetHandle;

  document.querySelectorAll('.req-count').forEach((node) => {
    node.textContent = String(config.requiredAccounts);
  });

  els.fillDemoBtn.classList.toggle('hidden', config.verifierMode !== 'mock');
  els.mockHintBanner.classList.toggle('hidden', config.verifierMode !== 'mock');

  const currentInputs = Array.from(
    els.usernameInputs.querySelectorAll('input')
  ).map((i) => i.value.replace(/^@+/, '').trim());
  if (currentInputs.length !== config.requiredAccounts) {
    const seed = state.claim
      ? state.claim.accounts.map((a) => a.igUsername)
      : currentInputs;
    renderUsernameInputs(config.requiredAccounts, seed);
  }
}

function setBadge(el, status) {
  el.textContent = String(status).toUpperCase();
  el.className = `badge badge-${status}`;
}

function renderClaim(claim) {
  state.claim = claim;
  if (!claim) {
    els.stepVerifyCard.classList.add('hidden');
    els.stepKeyCard.classList.add('hidden');
    els.resetClaimBtn.classList.add('hidden');
    localStorage.removeItem('ig_key_claim_code');
    return;
  }

  localStorage.setItem('ig_key_claim_code', claim.claimCode);
  els.resetClaimBtn.classList.remove('hidden');
  els.stepVerifyCard.classList.remove('hidden');
  els.claimCodeLabel.textContent = `Claim: ${claim.claimCode}`;
  setBadge(els.claimStatusBadge, claim.status);

  renderUsernameInputs(
    state.config ? state.config.requiredAccounts : claim.accounts.length,
    claim.accounts.map((a) => a.igUsername)
  );

  els.accountChecklist.innerHTML = '';
  const isMock = state.config && state.config.verifierMode === 'mock';

  for (const acc of claim.accounts) {
    const row = document.createElement('div');
    row.className = 'check-item';

    const left = document.createElement('div');
    left.className = 'check-item-left';

    const name = document.createElement('strong');
    name.textContent = `@${acc.igUsername}`;

    const badge = document.createElement('span');
    badge.className = acc.isFollowing ? 'badge badge-active' : 'badge badge-pending';
    badge.textContent = acc.isFollowing ? 'Following' : 'Not Following';

    left.appendChild(name);
    left.appendChild(badge);
    row.appendChild(left);

    if (isMock) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = acc.isFollowing ? 'btn btn-danger btn-sm' : 'btn btn-success btn-sm';
      btn.textContent = acc.isFollowing ? 'Simulate Unfollow' : 'Simulate Follow';
      btn.addEventListener('click', async () => {
        try {
          await apiFetch('/api/mock/follow', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              targetUsername: claim.targetIgUsername,
              username: acc.igUsername,
              isFollowing: !acc.isFollowing,
            }),
          });
          await verifyCurrentClaim(true);
        } catch (err) {
          showToast(err.message, true);
        }
      });
      row.appendChild(btn);
    }

    els.accountChecklist.appendChild(row);
  }

  if (claim.apiKey) {
    els.stepKeyCard.classList.remove('hidden');
    els.generatedKeyValue.textContent = claim.apiKey;
    setBadge(els.keyStatusBadge, claim.status);

    if (claim.status === 'active') {
      els.keyRevokedBanner.classList.add('hidden');
    } else {
      els.keyRevokedBanner.classList.remove('hidden');
      els.keyRevokedBanner.textContent =
        claim.revokedReason || 'This key is no longer active.';
    }
  } else {
    els.stepKeyCard.classList.add('hidden');
  }
}

async function verifyCurrentClaim(silent = false) {
  if (!state.claim) return;
  try {
    const { data } = await apiFetch(
      `/api/claims/${encodeURIComponent(state.claim.claimCode)}/verify`,
      { method: 'POST' }
    );
    renderClaim(data.claim);
    if (!silent) {
      if (data.claim.status === 'active') {
        showToast('All accounts verified! Your key is active.');
      } else if (data.claim.status === 'revoked') {
        showToast(data.claim.revokedReason || 'Key revoked due to unfollow.', true);
      } else {
        showToast(
          `Verified ${data.verifiedCount}/${data.requiredCount}. Missing: ${data.missingAccounts
            .map((u) => `@${u}`)
            .join(', ')}`,
          true
        );
      }
    }
  } catch (err) {
    showToast(err.message, true);
  }
}

async function loadInitialState() {
  renderSnippets();
  const { data: config } = await apiFetch('/api/config');
  applyConfigToUi(config);

  const savedClaimCode = localStorage.getItem('ig_key_claim_code');
  if (savedClaimCode) {
    try {
      const { data } = await apiFetch(
        `/api/claims/${encodeURIComponent(savedClaimCode)}`
      );
      renderClaim(data.claim);
    } catch {
      localStorage.removeItem('ig_key_claim_code');
    }
  }

  if (state.adminToken) {
    void loadAdminOverview();
  }
}

// Tabs
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${tab}`).classList.add('active');
  });
});

els.fillDemoBtn.addEventListener('click', () => {
  const inputs = els.usernameInputs.querySelectorAll('input');
  const suffix = Math.floor(100 + Math.random() * 900);
  inputs.forEach((input, idx) => {
    input.value = `demo_acc_${suffix}_${idx + 1}`;
  });
});

els.resetClaimBtn.addEventListener('click', () => {
  renderClaim(null);
  renderUsernameInputs(state.config ? state.config.requiredAccounts : 5, []);
  els.liveCheckResult.classList.add('hidden');
});

els.claimForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const usernames = Array.from(els.usernameInputs.querySelectorAll('input')).map(
    (input) => input.value
  );
  try {
    const { data } = await apiFetch('/api/claims', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usernames }),
    });
    renderClaim(data.claim);
    showToast(data.resumed ? 'Resumed existing claim.' : 'Claim created. Now follow & verify!');
  } catch (err) {
    showToast(err.message, true);
  }
});

els.verifyClaimBtn.addEventListener('click', () => {
  void verifyCurrentClaim(false);
});

els.simulateAllBtn.addEventListener('click', async () => {
  if (!state.claim) return;
  try {
    await Promise.all(
      state.claim.accounts.map((acc) =>
        apiFetch('/api/mock/follow', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetUsername: state.claim.targetIgUsername,
            username: acc.igUsername,
            isFollowing: true,
          }),
        })
      )
    );
    await verifyCurrentClaim(false);
  } catch (err) {
    showToast(err.message, true);
  }
});

els.copyKeyBtn.addEventListener('click', async () => {
  const key = els.generatedKeyValue.textContent;
  try {
    await navigator.clipboard.writeText(key);
    showToast('Key copied to clipboard!');
  } catch {
    showToast('Copy failed — please copy manually.', true);
  }
});

els.liveCheckKeyBtn.addEventListener('click', async () => {
  if (!state.claim || !state.claim.apiKey) return;
  const { data } = await apiFetch('/api/keys/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: state.claim.apiKey }),
    allowErrorPayload: true,
  });
  els.liveCheckResult.textContent = JSON.stringify(data, null, 2);
  els.liveCheckResult.classList.remove('hidden');

  // Refresh claim card in case verify revoked the key
  const refreshed = await apiFetch(
    `/api/claims/${encodeURIComponent(state.claim.claimCode)}`
  );
  renderClaim(refreshed.data.claim);
});

els.verifyKeyForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const key = els.verifyKeyInput.value.trim();
  const { data } = await apiFetch('/api/keys/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key }),
    allowErrorPayload: true,
  });
  els.verifyKeyOutput.textContent = JSON.stringify(data, null, 2);
  els.verifyKeyOutput.classList.remove('hidden');
});

// Admin Panel
async function adminApi(path, options = {}) {
  return apiFetch(path, {
    ...options,
    headers: {
      ...(options.headers || {}),
      'X-Admin-Token': state.adminToken,
    },
  });
}

function renderAdminOverview(payload) {
  const { settings, claims, logs } = payload;
  applyConfigToUi(settings);

  els.setTargetIg.value = settings.targetIgUsername;
  els.setReqCount.value = String(settings.requiredAccounts);
  els.setVerifierMode.value = settings.verifierMode;
  els.setCheckInterval.value = String(settings.checkIntervalSeconds);
  els.setReverifyTtl.value = String(settings.reverifyTtlSeconds);
  els.setAllowReactivate.checked = Boolean(settings.allowReactivate);

  els.adminClaimsList.innerHTML = '';
  if (claims.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No claims yet.';
    els.adminClaimsList.appendChild(empty);
  }

  for (const claim of claims) {
    const card = document.createElement('div');
    card.className = 'admin-claim-card';

    const top = document.createElement('div');
    top.className = 'admin-claim-top';

    const info = document.createElement('div');
    const code = document.createElement('strong');
    code.className = 'mono';
    code.textContent = claim.apiKey ? `${claim.apiKey} (${claim.claimCode})` : claim.claimCode;
    info.appendChild(code);

    const sub = document.createElement('div');
    sub.className = 'muted';
    sub.style.margin = '2px 0 0';
    sub.textContent = `Target: @${claim.targetIgUsername}${claim.revokedReason ? ` · ${claim.revokedReason}` : ''}`;
    info.appendChild(sub);

    const badge = document.createElement('span');
    setBadge(badge, claim.status);

    top.appendChild(info);
    top.appendChild(badge);
    card.appendChild(top);

    const pills = document.createElement('div');
    pills.className = 'account-pills';

    for (const acc of claim.accounts) {
      const pill = document.createElement('div');
      pill.className = 'acc-pill';

      const uname = document.createElement('span');
      uname.textContent = `${acc.isFollowing ? '✓' : '✗'} @${acc.igUsername}`;
      uname.style.color = acc.isFollowing ? '#6ee7b7' : '#fca5a5';
      pill.appendChild(uname);

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn btn-ghost btn-sm';
      toggleBtn.textContent = acc.isFollowing ? 'Unfollow' : 'Approve';
      toggleBtn.addEventListener('click', async () => {
        try {
          await adminApi(`/api/admin/claims/${claim.id}/account`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              username: acc.igUsername,
              isFollowing: !acc.isFollowing,
            }),
          });
          await loadAdminOverview();
          showToast(`Updated @${acc.igUsername}`);
        } catch (err) {
          showToast(err.message, true);
        }
      });
      pill.appendChild(toggleBtn);
      pills.appendChild(pill);
    }
    card.appendChild(pills);

    const actions = document.createElement('div');
    actions.className = 'actions-row';

    const verifyBtn = document.createElement('button');
    verifyBtn.type = 'button';
    verifyBtn.className = 'btn btn-secondary btn-sm';
    verifyBtn.textContent = 'Re-Verify Now';
    verifyBtn.addEventListener('click', async () => {
      try {
        await adminApi(`/api/admin/claims/${claim.id}/verify`, { method: 'POST' });
        await loadAdminOverview();
        showToast('Re-verified claim');
      } catch (err) {
        showToast(err.message, true);
      }
    });
    actions.appendChild(verifyBtn);

    if (claim.status === 'active' || claim.status === 'pending') {
      const revokeBtn = document.createElement('button');
      revokeBtn.type = 'button';
      revokeBtn.className = 'btn btn-danger btn-sm';
      revokeBtn.textContent = 'Revoke Key';
      revokeBtn.addEventListener('click', async () => {
        try {
          await adminApi(`/api/admin/claims/${claim.id}/revoke`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason: 'Revoked by administrator' }),
          });
          await loadAdminOverview();
          showToast('Key revoked');
        } catch (err) {
          showToast(err.message, true);
        }
      });
      actions.appendChild(revokeBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost btn-sm';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', async () => {
      try {
        await adminApi(`/api/admin/claims/${claim.id}`, { method: 'DELETE' });
        await loadAdminOverview();
        showToast('Claim deleted');
      } catch (err) {
        showToast(err.message, true);
      }
    });
    actions.appendChild(delBtn);

    card.appendChild(actions);
    els.adminClaimsList.appendChild(card);
  }

  els.adminLogsList.innerHTML = '';
  for (const log of logs) {
    const row = document.createElement('div');
    row.className = 'log-row';
    const left = document.createElement('span');
    left.textContent = `[${log.event}] ${log.details || ''}`;
    const right = document.createElement('span');
    right.className = 'muted mono';
    right.textContent = log.createdAt;
    row.appendChild(left);
    row.appendChild(right);
    els.adminLogsList.appendChild(row);
  }
}

async function loadAdminOverview() {
  try {
    const { data } = await adminApi('/api/admin/overview');
    els.adminLoginCard.classList.add('hidden');
    els.adminDashboard.classList.remove('hidden');
    renderAdminOverview(data);
  } catch (err) {
    state.adminToken = '';
    sessionStorage.removeItem('ig_key_admin_token');
    els.adminLoginCard.classList.remove('hidden');
    els.adminDashboard.classList.add('hidden');
    showToast(err.message, true);
  }
}

els.adminLoginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  state.adminToken = els.adminTokenInput.value.trim();
  sessionStorage.setItem('ig_key_admin_token', state.adminToken);
  await loadAdminOverview();
});

els.adminLogoutBtn.addEventListener('click', () => {
  state.adminToken = '';
  sessionStorage.removeItem('ig_key_admin_token');
  els.adminTokenInput.value = '';
  els.adminLoginCard.classList.remove('hidden');
  els.adminDashboard.classList.add('hidden');
});

els.adminRefreshBtn.addEventListener('click', () => {
  void loadAdminOverview();
});

els.runSweepBtn.addEventListener('click', async () => {
  try {
    const { data } = await adminApi('/api/admin/sweep', { method: 'POST' });
    await loadAdminOverview();
    showToast(`Sweep complete: checked ${data.checked}, revoked ${data.revoked}`);
  } catch (err) {
    showToast(err.message, true);
  }
});

els.adminSettingsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const { data } = await adminApi('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetIgUsername: els.setTargetIg.value,
        requiredAccounts: Number(els.setReqCount.value),
        verifierMode: els.setVerifierMode.value,
        checkIntervalSeconds: Number(els.setCheckInterval.value),
        reverifyTtlSeconds: Number(els.setReverifyTtl.value),
        allowReactivate: els.setAllowReactivate.checked,
      }),
    });
    applyConfigToUi(data.settings);
    await loadAdminOverview();
    showToast('Settings saved');
  } catch (err) {
    showToast(err.message, true);
  }
});

void loadInitialState();
