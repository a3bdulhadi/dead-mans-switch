if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js")
      .then((reg) => console.log("SW registered:", reg.scope))
      .catch((err) => console.error("SW registration failed:", err));
  });
}

const RPC_STORAGE = "dms_rpc_url_v1";
const CONTRACT_STORAGE = "dms_contract_addr_v1";
const BRIDGE_URL = "http://127.0.0.1:8787";
const ALERT_SECONDS = 2 * 24 * 60 * 60;

const statusEl = document.getElementById("status");
const stageBadge = document.getElementById("stageBadge");
const lastCheckInText = document.getElementById("lastCheckInText");
const countdownText = document.getElementById("countdownText");
const queueText = document.getElementById("queueText");
const syncQueueBtn = document.getElementById("syncQueueBtn");

const fileSearchInput = document.getElementById("fileSearchInput");
const fileSearchBtn = document.getElementById("fileSearchBtn");
const fileSearchBox = document.getElementById("fileSearchBox");
const fileSearchStatus = document.getElementById("fileSearchStatus");
const fileSearchDetails = document.getElementById("fileSearchDetails");

const casesPinGate = document.getElementById("casesPinGate");
const casesPinInput = document.getElementById("casesPinInput");
const unlockCasesBtn = document.getElementById("unlockCasesBtn");
const casesPinError = document.getElementById("casesPinError");
const casesList = document.getElementById("casesList");
const refreshCasesBtn = document.getElementById("refreshCasesBtn");
const lockCasesBtn = document.getElementById("lockCasesBtn");

// "locked" | "real" | "decoy"
let casesUnlockMode = "locked";

const decryptFileInput = document.getElementById("decryptFileInput");
const decryptKeyInput = document.getElementById("decryptKeyInput");
const expectedHashInput = document.getElementById("expectedHashInput");
const decryptBtn = document.getElementById("decryptBtn");

const rpcInput = document.getElementById("rpcInput");
const contractInput = document.getElementById("contractInput");
const genKeyBtn = document.getElementById("genKeyBtn");
const refreshStageBtn = document.getElementById("refreshStageBtn");
const sendCheckInBtn = document.getElementById("sendCheckInBtn");
const pinInput = document.getElementById("pinInput");
const checkInBox = document.getElementById("checkInBox");
const signerAddressOutput = document.getElementById("signerAddressOutput");
const sigOutput = document.getElementById("sigOutput");

const oldPassInput = document.getElementById("oldPassInput");
const walletPassInput = document.getElementById("walletPassInput");
const lockWalletBtn = document.getElementById("lockWalletBtn");
const unlockWalletBtn = document.getElementById("unlockWalletBtn");

const DEFAULT_CHAIN_ID = 31337;
let lastCheckInUnix = 0;

rpcInput.value = localStorage.getItem(RPC_STORAGE) || "http://127.0.0.1:8545";
contractInput.value = localStorage.getItem(CONTRACT_STORAGE) || "";
statusEl.textContent = `Ready (ethers ${ethers.version})`;

function getBridgeHeaders() {
  const token = localStorage.getItem("bridgeToken") || "";
  const headers = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

function formatDuration(sec) {
  if (sec <= 0) return "0h 0m (ALERT due)";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}

function updateStatusGrid(unixSec) {
  lastCheckInUnix = unixSec;
  if (!unixSec) {
    lastCheckInText.textContent = "—";
    countdownText.textContent = "—";
    return;
  }
  const date = new Date(unixSec * 1000);
  lastCheckInText.textContent = date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const nowSec = Math.floor(Date.now() / 1000);
  const remaining = unixSec + ALERT_SECONDS - nowSec;
  countdownText.textContent = formatDuration(remaining);
}

setInterval(() => {
  if (lastCheckInUnix > 0) updateStatusGrid(lastCheckInUnix);
}, 30000);

function updateStageBadge(stage) {
  stageBadge.className = "stage-badge";
  if (stage === "SAFE") {
    stageBadge.classList.add("stage-safe");
  } else if (stage === "ALERT") {
    stageBadge.classList.add("stage-alert");
  } else if (stage === "RELEASED") {
    stageBadge.classList.add("stage-released");
  } else {
    stageBadge.classList.add("stage-unknown");
  }
  stageBadge.textContent = stage;
}

async function refreshQueueCount() {
  const items = await getPendingCheckIns();
  queueText.textContent = `Queued: ${items.length}`;
  return items;
}

function downloadBytes(bytes, filename) {
  const blob = new Blob([bytes], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function publishToSiteFolder(encFileName, encryptedBytes, evidenceHash, keyBase64) {
  try {
    const res = await fetch(`${BRIDGE_URL}/publish-evidence`, {
      method: "POST",
      headers: getBridgeHeaders(),
      body: JSON.stringify({
        fileName: encFileName,
        dataBase64: bytesToBase64(encryptedBytes),
        evidenceHash,
        keyBase64,
      }),
    });
    if (res.ok) return true;
  } catch (err) {
    console.warn("Bridge upload failed, falling back to download:", err);
  }
  return false;
}

async function seedCaseEscrow({ caseId, label, evidenceHash, keyBase64, ivBase64, storageUri }) {
  try {
    const res = await fetch(`${BRIDGE_URL}/escrow`, {
      method: "POST",
      headers: getBridgeHeaders(),
      body: JSON.stringify({
        caseId,
        label,
        evidenceHash,
        keyBase64,
        ivBase64,
        storageUri,
      }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      console.warn("Escrow seed failed:", errData.error || res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.warn("Bridge /escrow unreachable:", err);
    return false;
  }
}

function lockCasesView() {
  casesUnlockMode = "locked";
  if (casesPinInput) casesPinInput.value = "";
  if (casesPinError) {
    casesPinError.textContent = "";
    casesPinError.classList.add("hidden");
  }
  if (casesPinGate) casesPinGate.classList.remove("hidden");
  if (casesList) {
    casesList.classList.add("hidden");
    casesList.innerHTML = "";
  }
  if (refreshCasesBtn) refreshCasesBtn.classList.add("hidden");
  if (lockCasesBtn) lockCasesBtn.classList.add("hidden");
}

function renderEmptyDecoyCases() {
  if (!casesList) return;
  casesList.innerHTML = `<span class="muted">No cases registered yet.</span>`;
}

async function unlockCasesWithPin() {
  const pin = (casesPinInput?.value || "").trim();
  if (casesPinError) {
    casesPinError.textContent = "";
    casesPinError.classList.add("hidden");
  }
  if (!pin) {
    if (casesPinError) {
      casesPinError.textContent = "Enter your check-in PIN first.";
      casesPinError.classList.remove("hidden");
    }
    return;
  }

  if (unlockCasesBtn) {
    unlockCasesBtn.disabled = true;
    unlockCasesBtn.textContent = "Verifying...";
  }

  try {
    const pinMode = await verifyPin(pin);
    if (casesPinInput) casesPinInput.value = "";

    if (pinMode === "invalid") {
      if (casesPinError) {
        casesPinError.textContent = "Invalid PIN.";
        casesPinError.classList.remove("hidden");
      }
      statusEl.textContent = "Invalid PIN";
      return;
    }

    if (casesPinGate) casesPinGate.classList.add("hidden");
    if (casesList) casesList.classList.remove("hidden");
    if (refreshCasesBtn) refreshCasesBtn.classList.remove("hidden");
    if (lockCasesBtn) lockCasesBtn.classList.remove("hidden");

    if (pinMode === "duress") {
      casesUnlockMode = "decoy";
      renderEmptyDecoyCases();
      statusEl.textContent = "Cases unlocked";
      return;
    }

    casesUnlockMode = "real";
    await loadCases();
    statusEl.textContent = "Cases unlocked";
  } catch (err) {
    console.error("Case unlock failed:", err);
    if (casesPinError) {
      casesPinError.textContent = "Could not verify PIN.";
      casesPinError.classList.remove("hidden");
    }
  } finally {
    if (unlockCasesBtn) {
      unlockCasesBtn.disabled = false;
      unlockCasesBtn.textContent = "Unlock Cases";
    }
  }
}

async function loadCases() {
  if (!casesList) return;
  if (casesUnlockMode === "locked") return;
  if (casesUnlockMode === "decoy") {
    renderEmptyDecoyCases();
    return;
  }

  casesList.innerHTML = `<span class="muted">Loading cases...</span>`;
  try {
    const res = await fetch(`${BRIDGE_URL}/cases`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const list = Array.isArray(data.cases) ? data.cases : [];

    if (list.length === 0) {
      casesList.innerHTML = `<span class="muted">No cases registered yet. Use Protect File above to add Case #0.</span>`;
      return;
    }

    casesList.innerHTML = "";
    for (const c of list) {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid #e2e6ee;";

      const left = document.createElement("label");
      left.style.cssText = "display:flex;align-items:center;gap:10px;cursor:pointer;flex:1;";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = Boolean(c.releaseEnabled);
      checkbox.disabled = !c.existsOnChain;

      const text = document.createElement("span");
      text.textContent = `Case #${c.caseId}: ${c.label || "Untitled"}`;

      left.appendChild(checkbox);
      left.appendChild(text);

      const badge = document.createElement("code");
      badge.textContent = c.releaseEnabled ? "ARMED" : "VAULT ONLY";
      badge.style.cssText = c.releaseEnabled
        ? "color:#059669;font-weight:600;"
        : "color:#8a94a6;font-weight:600;";

      checkbox.addEventListener("change", async () => {
        checkbox.disabled = true;
        statusEl.textContent = `Updating Case #${c.caseId} on-chain...`;
        try {
          const rpcUrl = rpcInput.value.trim();
          const contractAddress = contractInput.value.trim();
          if (!rpcUrl || !contractAddress) {
            throw new Error("Enter RPC URL and Contract Address in Settings first");
          }
          await toggleCaseReleaseOnChain({
            rpcUrl,
            contractAddress,
            caseId: c.caseId,
            enabled: checkbox.checked,
          });
          statusEl.textContent = `Case #${c.caseId} set to ${checkbox.checked ? "ARMED" : "VAULT ONLY"}`;
          await loadCases();
        } catch (err) {
          console.error("Toggle failed:", err);
          statusEl.textContent = `Toggle failed: ${err.message}`;
          checkbox.checked = !checkbox.checked;
          checkbox.disabled = false;
        }
      });

      row.appendChild(left);
      row.appendChild(badge);
      casesList.appendChild(row);
    }
  } catch (err) {
    console.warn("Could not load cases:", err);
    casesList.innerHTML = `<span class="muted">Agent bridge offline (start Terminal 3: cd agent && npm start).</span>`;
  }
}

async function refreshContractUI() {
  const rpcUrl = rpcInput.value.trim();
  const contractAddress = contractInput.value.trim();
  if (!rpcUrl || !contractAddress) {
    statusEl.textContent = "Enter RPC URL and Contract Address in Settings";
    return;
  }

  localStorage.setItem(RPC_STORAGE, rpcUrl);
  localStorage.setItem(CONTRACT_STORAGE, contractAddress);

  try {
    statusEl.textContent = "Connecting to chain...";
    const { stage, lastCheckIn } = await fetchContractStage(rpcUrl, contractAddress);
    updateStageBadge(stage);
    updateStatusGrid(lastCheckIn);
    statusEl.textContent = `Connected (${stage})`;
  } catch (err) {
    console.error("Stage fetch failed:", err);
    updateStageBadge("Not Connected");
    updateStatusGrid(0);
    statusEl.textContent = "Offline or Hardhat not running";
  }
}

async function syncPendingQueue() {
  const items = await getPendingCheckIns();
  if (items.length === 0) {
    statusEl.textContent = "Queue is empty";
    return;
  }

  syncQueueBtn.disabled = true;
  let synced = 0;

  try {
    for (const item of items) {
      if (!item.r || !item.s || item.v === undefined) {
        await removePendingCheckIn(item.id);
        continue;
      }
      statusEl.textContent = `Syncing queued check-in #${item.nonce}...`;
      const receipt = await sendSignedCheckIn(item);
      await removePendingCheckIn(item.id);
      synced += 1;
      updateStageBadge(receipt.stage);
      updateStatusGrid(receipt.lastCheckIn);
      sigOutput.textContent = `Synced nonce ${item.nonce} | Tx: ${receipt.txHash}`;
      checkInBox.classList.remove("hidden");
    }
    statusEl.textContent = `Synced ${synced} queued check-in(s)`;
  } catch (err) {
    console.error("Queue sync failed:", err);
    statusEl.textContent = `Synced ${synced}, remaining stay queued`;
  } finally {
    await refreshQueueCount();
    syncQueueBtn.disabled = false;
  }
}

async function searchUploadedFiles() {
  const query = (fileSearchInput?.value || "").trim().toLowerCase();
  if (!fileSearchBox || !fileSearchStatus || !fileSearchDetails) return;

  fileSearchBox.classList.remove("hidden");

  if (!query) {
    fileSearchStatus.textContent = "Enter a filename or hash";
    fileSearchDetails.textContent = "—";
    return;
  }

  fileSearchStatus.textContent = "Searching...";
  fileSearchDetails.textContent = "—";
  statusEl.textContent = "Searching uploaded files...";

  try {
    const res = await fetch(`../site/release-manifest.json?t=${Date.now()}`, {
      cache: "no-store",
    });
    if (!res.ok) {
      fileSearchStatus.textContent = "No files uploaded yet";
      fileSearchDetails.textContent = "release-manifest.json not found";
      statusEl.textContent = "No uploaded files found yet";
      return;
    }

    const manifest = await res.json();
    const list = Array.isArray(manifest.files)
      ? manifest.files
      : manifest.fileName || manifest.name
        ? [manifest]
        : [];

    const matches = list.filter((f) => {
      const name = (f.fileName || f.name || f.filename || "").toLowerCase();
      const hash = (f.evidenceHash || f.hash || f.keccak256 || "").toLowerCase();
      return name.includes(query) || hash.includes(query);
    });

    if (matches.length === 0) {
      fileSearchStatus.textContent = "Not uploaded";
      fileSearchDetails.textContent = `No match for "${fileSearchInput.value.trim()}"`;
      statusEl.textContent = "File not found in uploaded archive";
    } else {
      fileSearchStatus.textContent = `Uploaded (${matches.length})`;
      fileSearchDetails.textContent = matches
        .map((f) => {
          const name = f.fileName || f.name || f.filename || "unnamed";
          const hash = f.evidenceHash || f.hash || f.keccak256 || "";
          return hash ? `${name} (${hash.slice(0, 12)}...)` : name;
        })
        .join(" • ");
      statusEl.textContent = `Found ${matches.length} matching uploaded file(s)`;
    }
  } catch (err) {
    console.error("Search failed:", err);
    fileSearchStatus.textContent = "Error";
    fileSearchDetails.textContent = "Could not read release-manifest.json";
    statusEl.textContent = "Search failed — see console";
  }
}

if (fileSearchBtn && fileSearchInput) {
  fileSearchBtn.addEventListener("click", searchUploadedFiles);
  fileSearchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") searchUploadedFiles();
  });
}

if (unlockCasesBtn && casesPinInput) {
  unlockCasesBtn.addEventListener("click", unlockCasesWithPin);
  casesPinInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") unlockCasesWithPin();
  });
}

if (lockCasesBtn) {
  lockCasesBtn.addEventListener("click", () => {
    lockCasesView();
    statusEl.textContent = "Cases locked";
  });
}

if (refreshCasesBtn) {
  refreshCasesBtn.addEventListener("click", loadCases);
}

decryptBtn.addEventListener("click", async () => {
  const file = decryptFileInput.files[0];
  const keyBase64 = decryptKeyInput.value.trim();
  const expectedHash = expectedHashInput.value.trim();

  if (!file || !keyBase64) {
    statusEl.textContent = "Select a .enc file and paste the decryption key";
    return;
  }

  try {
    statusEl.textContent = "Verifying & decrypting...";
    const encBytes = new Uint8Array(await file.arrayBuffer());

    if (expectedHash) {
      const actualHash = hashEncryptedBytes(encBytes);
      if (actualHash.toLowerCase() !== expectedHash.toLowerCase()) {
        statusEl.textContent = "Hash mismatch! File was modified or wrong file.";
        return;
      }
    }

    const plainBytes = await decryptBytes(encBytes, keyBase64);
    const outName = file.name.endsWith(".enc")
      ? file.name.slice(0, -4)
      : `decrypted_${file.name}`;

    downloadBytes(plainBytes, outName);
    statusEl.textContent = `Decrypted ${outName} (${plainBytes.length} bytes)`;
  } catch (err) {
    console.error("Decryption failed:", err);
    statusEl.textContent = "Decryption failed: wrong key or tampered file";
  }
});

genKeyBtn.addEventListener("click", () => {
  const wallet = getOrCreateSigningWallet();
  if (!wallet) {
    statusEl.textContent = "Signing key is locked";
    return;
  }
  signerAddressOutput.textContent = wallet.address;
  sigOutput.textContent = "(ready to sign)";
  checkInBox.classList.remove("hidden");
  statusEl.textContent = "Signing key ready";
});

lockWalletBtn.addEventListener("click", async () => {
  try {
    const oldPass = oldPassInput.value;
    const newPass = walletPassInput.value;

    if (!oldPass) {
      throw new Error("Enter your current passphrase");
    }
    if (!newPass || newPass.length < 6) {
      throw new Error("New passphrase must be at least 6 characters");
    }

    await unlockWallet(oldPass);
    const addr = await lockAndSaveWallet(newPass);

    oldPassInput.value = "";
    walletPassInput.value = "";
    signerAddressOutput.textContent = addr;
    sigOutput.textContent = "Passphrase updated";
    checkInBox.classList.remove("hidden");
    statusEl.textContent = "Passphrase updated successfully";
  } catch (err) {
    statusEl.textContent = err.message === "Wrong passphrase"
      ? "Current passphrase is incorrect"
      : err.message;
  }
});

unlockWalletBtn.addEventListener("click", async () => {
  try {
    const addr = await unlockWallet(walletPassInput.value);
    walletPassInput.value = "";
    signerAddressOutput.textContent = addr;
    sigOutput.textContent = "Key unlocked in memory";
    checkInBox.classList.remove("hidden");
    statusEl.textContent = "Signing key unlocked";
  } catch (err) {
    statusEl.textContent = err.message;
  }
});

refreshStageBtn.addEventListener("click", refreshContractUI);
syncQueueBtn.addEventListener("click", syncPendingQueue);
window.addEventListener("online", syncPendingQueue);

sendCheckInBtn.addEventListener("click", async () => {
  const rpcUrl = rpcInput.value.trim();
  const contractAddress = contractInput.value.trim();
  const pin = pinInput.value.trim();

  if (!pin) {
    statusEl.textContent = "Enter your PIN first";
    return;
  }
  if (!rpcUrl || !contractAddress) {
    statusEl.textContent = "Enter Blockchain URL and Contract Address in Settings first";
    return;
  }

  localStorage.setItem(RPC_STORAGE, rpcUrl);
  localStorage.setItem(CONTRACT_STORAGE, contractAddress);

  sendCheckInBtn.disabled = true;
  sendCheckInBtn.textContent = "Verifying PIN...";

  try {
    const pinMode = await verifyPin(pin);
    pinInput.value = "";
    if (pinMode === "invalid") {
      statusEl.textContent = "Invalid PIN";
      return;
    }

    const isDuress = pinMode === "duress";
    sendCheckInBtn.textContent = "Signing Check-In...";

    const nonce = getNextCounter();
    const signed = await signCheckInTypedData({
      contractAddress,
      chainId: DEFAULT_CHAIN_ID,
      nonce,
      duress: isDuress,
    });
    saveCounter(nonce);

    signerAddressOutput.textContent = signed.signerAddress;
    checkInBox.classList.remove("hidden");

    const payload = {
      rpcUrl,
      contractAddress,
      nonce: signed.nonce,
      deadline: signed.deadline,
      duress: signed.duress,
      v: signed.v,
      r: signed.r,
      s: signed.s,
    };

    if (!navigator.onLine) {
      await enqueueCheckIn(payload);
      await refreshQueueCount();
      sigOutput.textContent = `Queued offline (nonce ${nonce})`;
      statusEl.textContent = `Offline — check-in (nonce ${nonce}) queued`;
      return;
    }

    try {
      sendCheckInBtn.textContent = "Sending Check-In...";
      const receipt = await sendSignedCheckIn(payload);
      updateStageBadge(receipt.stage);
      updateStatusGrid(receipt.lastCheckIn);
      sigOutput.textContent = `Nonce: ${nonce} | Tx: ${receipt.txHash}`;
      statusEl.textContent = `Check-in confirmed (${receipt.stage})`;
    } catch (netErr) {
      await enqueueCheckIn(payload);
      await refreshQueueCount();
      sigOutput.textContent = `Queued offline (nonce ${nonce})`;
      statusEl.textContent = `Chain unreachable — check-in queued`;
    }
  } catch (err) {
    console.error("Check-in error:", err);
    statusEl.textContent = "Check-in failed — see console";
  } finally {
    sendCheckInBtn.disabled = false;
    sendCheckInBtn.textContent = "Check In Now";
  }
});

const wizardFileInput = document.getElementById("wizardFileInput");
const caseLabelInput = document.getElementById("caseLabelInput");
const caseArmedToggle = document.getElementById("caseArmedToggle");
const agentKeyInput = document.getElementById("agentKeyInput");
const runWizardBtn = document.getElementById("runWizardBtn");
const wizardBox = document.getElementById("wizardBox");
const wizardOutput = document.getElementById("wizardOutput");

runWizardBtn.addEventListener("click", async () => {
  const file = wizardFileInput.files[0];
  const rpcUrl = rpcInput.value.trim();
  const contractAddress = contractInput.value.trim();
  const caseLabel = (caseLabelInput?.value || "").trim() || (file ? file.name : "Untitled Case");
  const releaseEnabled = caseArmedToggle ? Boolean(caseArmedToggle.checked) : true;

  wizardOutput.classList.remove("wizard-ok", "wizard-err");

  if (!file) {
    statusEl.textContent = "Choose a file to protect first";
    return;
  }
  if (file.size === 0) {
    statusEl.textContent = "Selected file is empty (0 bytes)";
    return;
  }
  if (!rpcUrl || !contractAddress) {
    statusEl.textContent = "Enter Blockchain URL and Contract Address in Settings first";
    return;
  }

  let agentPubJwk = null;
  const rawJwk = agentKeyInput.value.trim();
  if (rawJwk) {
    try {
      agentPubJwk = JSON.parse(rawJwk);
      if (agentPubJwk.kty !== "EC" || agentPubJwk.crv !== "P-256") {
        throw new Error("Expected an EC P-256 JWK");
      }
    } catch (parseErr) {
      wizardBox.classList.remove("hidden");
      wizardOutput.classList.add("wizard-err");
      wizardOutput.textContent = "Invalid Agent Public Key JWK — check the JSON format.";
      statusEl.textContent = "Invalid Agent Public Key JWK";
      return;
    }
  }

  runWizardBtn.disabled = true;
  runWizardBtn.textContent = "Protecting File...";
  wizardBox.classList.remove("hidden");
  const log = [];

  try {
    statusEl.textContent = "Step 1/5: Encrypting file...";
    const plainBytes = new Uint8Array(await file.arrayBuffer());
    const { encryptedBytes, keyBase64 } = await encryptBytes(plainBytes);
    const ivBase64 = bytesToBase64(encryptedBytes.slice(0, 12));
    const hash = hashEncryptedBytes(encryptedBytes);
    log.push(`1. Encrypted (${encryptedBytes.length} bytes)`);
    log.push(`   Hash: ${hash}`);
    log.push(`   Key (save backup): ${keyBase64}`);

    statusEl.textContent = "Step 2/5: Wrapping key...";
    if (!agentPubJwk) {
      const tempAgent = await crypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveBits"]
      );
      agentPubJwk = await crypto.subtle.exportKey("jwk", tempAgent.publicKey);
    }
    const envelope = await wrapKeyForAgent(keyBase64, agentPubJwk);
    log.push("2. Wrapped AES key (ECDH+HKDF+AES-GCM)");

    statusEl.textContent = "Step 3/5: Registering case on-chain...";
    let registeredCaseId = null;
    try {
      const { txHash, caseId } = await registerCaseOnChain({
        rpcUrl,
        contractAddress,
        evidenceHash: hash,
        releaseEnabled,
      });
      registeredCaseId = caseId;
      log.push(`3. Registered Case #${caseId} (${releaseEnabled ? "ARMED" : "VAULT ONLY"}) — Tx: ${txHash}`);
    } catch (chainErr) {
      throw new Error("Could not register case on-chain — did you restart & redeploy Hardhat?");
    }

    statusEl.textContent = "Step 4/5: Seeding agent escrow...";
    const encName = `${file.name}.enc`;
    const escrowOk = await seedCaseEscrow({
      caseId: registeredCaseId,
      label: caseLabel,
      evidenceHash: hash,
      keyBase64,
      ivBase64,
      storageUri: `./${encName}`,
    });
    log.push(escrowOk
      ? `4. Saved Case #${registeredCaseId} ("${caseLabel}") to agent escrow`
      : "4. Warning: Agent bridge unreachable — escrow not saved");

    statusEl.textContent = "Step 5/5: Saving to site/...";
    const saved = await publishToSiteFolder(encName, encryptedBytes, hash, keyBase64);
    if (!saved) {
      downloadBytes(encryptedBytes, encName);
      log.push(`5. Downloaded ${encName}`);
    } else {
      log.push(`5. Saved ${encName} + release-manifest.json to site/`);
    }
    const wrappedJson = new TextEncoder().encode(
      JSON.stringify({ caseId: registeredCaseId, label: caseLabel, releaseEnabled, fileName: encName, evidenceHash: hash, envelope }, null, 2)
    );
    downloadBytes(wrappedJson, "wrapped-key.json");
    log.push("   Downloaded wrapped-key.json");

    if (caseLabelInput) caseLabelInput.value = "";
    if (casesUnlockMode === "real") {
      await loadCases();
    }

    wizardOutput.classList.add("wizard-ok");
    wizardOutput.textContent = log.join("\n");
    statusEl.textContent = `Case #${registeredCaseId} protected (${releaseEnabled ? "ARMED" : "VAULT ONLY"})!`;
  } catch (err) {
    console.error("Setup Wizard failed:", err);
    log.push(`Error: ${err.message || err}`);
    wizardOutput.classList.add("wizard-err");
    wizardOutput.textContent = log.join("\n");
    statusEl.textContent = err.message || "Protection failed";
  } finally {
    runWizardBtn.disabled = false;
    runWizardBtn.textContent = "Encrypt & Protect File";
  }
});

const pauseDaysInput = document.getElementById("pauseDaysInput");
const pauseBtn = document.getElementById("pauseBtn");
const pauseBox = document.getElementById("pauseBox");
const pauseOutput = document.getElementById("pauseOutput");

const savedPause = localStorage.getItem("dms_pause_note_v1");
if (savedPause) {
  pauseOutput.textContent = savedPause;
  pauseBox.classList.remove("hidden");
}

pauseBtn.addEventListener("click", async () => {
  const days = Number(pauseDaysInput.value.trim());
  if (!Number.isInteger(days) || days < 1 || days > 7) {
    statusEl.textContent = "Pause must be between 1 and 7 days";
    return;
  }

  const until = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toLocaleString();
  const note = `Travel pause set for ${days} day(s) — resumes by ${until}`;
  localStorage.setItem("dms_pause_note_v1", note);
  pauseOutput.textContent = note;
  pauseBox.classList.remove("hidden");
  statusEl.textContent = `Travel pause set (${days} days)`;
});

const demoModeToggle = document.getElementById("demoModeToggle");
const demoControls = document.getElementById("demoControls");
const ff2dBtn = document.getElementById("ff2dBtn");
const ff3dBtn = document.getElementById("ff3dBtn");

demoModeToggle.addEventListener("change", () => {
  demoControls.classList.toggle("hidden", !demoModeToggle.checked);
});

ff2dBtn.addEventListener("click", async () => {
  const rpcUrl = rpcInput.value.trim();
  if (!rpcUrl) return;
  try {
    await fastForwardChain(rpcUrl, 2 * 24 * 60 * 60 + 60);
    await refreshContractUI();
    statusEl.textContent = "Demo: skipped +2 days (ALERT)";
  } catch (err) {
    statusEl.textContent = "Skip failed — is Hardhat running?";
  }
});

ff3dBtn.addEventListener("click", async () => {
  const rpcUrl = rpcInput.value.trim();
  if (!rpcUrl) return;
  try {
    await fastForwardChain(rpcUrl, 3 * 24 * 60 * 60 + 60);
    await refreshContractUI();
    statusEl.textContent = "Demo: skipped +3 days (RELEASED)";
  } catch (err) {
    statusEl.textContent = "Skip failed — is Hardhat running?";
  }
});

// Top-bar Tab Switcher
document.querySelectorAll(".side-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".side-tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(btn.dataset.tab).classList.add("active");
    if (btn.dataset.tab === "tabVault" && casesUnlockMode === "real") {
      loadCases();
    }
  });
});

// Login / Vault Gate
const loginScreen = document.getElementById("loginScreen");
const appShell = document.getElementById("appShell");
const loginTitle = document.getElementById("loginTitle");
const loginSub = document.getElementById("loginSub");
const loginPassInput = document.getElementById("loginPassInput");
const loginError = document.getElementById("loginError");
const loginBtn = document.getElementById("loginBtn");
const logoutBtn = document.getElementById("logoutBtn");

function updateLoginLabels() {
  if (hasEncryptedWallet()) {
    loginTitle.textContent = "Sign in to your vault";
    loginSub.textContent = "Enter your vault passphrase to unlock your signing key.";
    loginBtn.textContent = "Sign In";
  } else {
    loginTitle.textContent = "Create your vault passphrase";
    loginSub.textContent = "First-time setup: choose a passphrase (min 6 chars) to protect your key.";
    loginBtn.textContent = "Create & Sign In";
  }
}

async function handleLogin() {
  const pass = loginPassInput.value;
  loginError.classList.add("hidden");
  loginBtn.disabled = true;
  loginBtn.textContent = "Unlocking...";

  try {
    const addr = hasEncryptedWallet()
      ? await unlockWallet(pass)
      : await lockAndSaveWallet(pass);

    loginPassInput.value = "";
    signerAddressOutput.textContent = addr;
    sigOutput.textContent = "Vault unlocked";
    checkInBox.classList.remove("hidden");

    loginScreen.classList.add("hidden");
    appShell.classList.remove("hidden");
    statusEl.textContent = "Signed in — vault unlocked";
  } catch (err) {
    loginError.textContent = err.message || "Invalid passphrase";
    loginError.classList.remove("hidden");
  } finally {
    loginBtn.disabled = false;
    updateLoginLabels();
  }
}

loginBtn.addEventListener("click", handleLogin);
loginPassInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") handleLogin();
});

logoutBtn.addEventListener("click", () => {
  location.reload();
});

updateLoginLabels();
refreshQueueCount();
if (contractInput.value.trim()) {
  refreshContractUI();
}
lockCasesView();