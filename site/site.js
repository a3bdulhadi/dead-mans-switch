const SITE_ABI = [
  "function getStage() view returns (uint8)",
  "function lastCheckIn() view returns (uint256)",
  "function evidenceHash() view returns (bytes32)",
  "function caseCount() view returns (uint256)",
  "function cases(uint256) view returns (bytes32 evidenceHash, bool releaseEnabled, bool exists)"
];

const STAGE_NAMES = ["SAFE", "ALERT", "RELEASED"];
const ZERO_HASH = "0x0000000000000000000000000000000000000000000000000000000000000000";

const stageBadge = document.getElementById("stageBadge");
const rpcInput = document.getElementById("rpcInput");
const contractInput = document.getElementById("contractInput");
const refreshBtn = document.getElementById("refreshBtn");
const lastCheckInOutput = document.getElementById("lastCheckInOutput");
const onChainHashOutput = document.getElementById("onChainHashOutput");
const fileListOutput = document.getElementById("fileListOutput");
const publishedKeyOutput = document.getElementById("publishedKeyOutput");

const publicEncFile = document.getElementById("publicEncFile");
const publicKeyInput = document.getElementById("publicKeyInput");
const publicDecryptBtn = document.getElementById("publicDecryptBtn");
const verifyStatus = document.getElementById("verifyStatus");

let currentOnChainHash = ZERO_HASH;
let onChainCasesByHash = new Map();

function setStageBadge(stage) {
  stageBadge.className = "stage-badge";
  if (stage === "SAFE") stageBadge.classList.add("stage-safe");
  else if (stage === "ALERT") stageBadge.classList.add("stage-alert");
  else if (stage === "RELEASED") stageBadge.classList.add("stage-released");
  else stageBadge.classList.add("stage-unknown");
  stageBadge.textContent = `STAGE: ${stage}`;
}

async function loadDeploymentDefaults() {
  try {
    const res = await fetch("./shared/deployment.json");
    if (res.ok) {
      const data = await res.json();
      const addr = data.contractAddress || data.address;
      if (addr) contractInput.value = addr;
      rpcInput.value = data.rpcUrl || "http://127.0.0.1:8545";
    }
  } catch (_) {}
}

function triggerDownload(bytes, filename) {
  const blob = new Blob([bytes], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function decryptAesGcm(packedBytes, base64Key) {
  const rawKey = Uint8Array.from(atob(base64Key), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, [
    "decrypt",
  ]);
  const iv = packedBytes.slice(0, 12);
  const ciphertext = packedBytes.slice(12);
  const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new Uint8Array(plainBuf);
}

async function decryptFromManifestItem(item) {
  try {
    verifyStatus.textContent = `Fetching ${item.fileName}...`;
    const res = await fetch(`${item.fileUrl}?t=${Date.now()}`);
    if (!res.ok) throw new Error(`Could not fetch ${item.fileUrl}`);
    const encBytes = new Uint8Array(await res.arrayBuffer());
    const actualHash = ethers.keccak256(encBytes);

    if (item.evidenceHash && actualHash.toLowerCase() !== item.evidenceHash.toLowerCase()) {
      verifyStatus.textContent = `HASH MISMATCH for ${item.fileName}!`;
      return;
    }

    const plainBytes = await decryptAesGcm(encBytes, item.keyBase64);
    const outName = item.fileName.endsWith(".enc")
      ? item.fileName.slice(0, -4)
      : `decrypted_${item.fileName}`;

    triggerDownload(plainBytes, outName);
    verifyStatus.textContent = `Verified & decrypted ${outName} (${plainBytes.length} bytes)`;
  } catch (err) {
    console.error("1-click decrypt failed:", err);
    verifyStatus.textContent = `Decryption failed: ${err.message}`;
  }
}

async function loadReleaseManifest(stage) {
  if (stage !== "RELEASED") {
    fileListOutput.textContent = "LOCKED until contract stage reaches RELEASED";
    publishedKeyOutput.textContent = "LOCKED until contract stage reaches RELEASED";
    return;
  }

  try {
    const res = await fetch(`./release-manifest.json?t=${Date.now()}`);
    if (!res.ok) {
      fileListOutput.textContent = "No encrypted files published yet.";
      publishedKeyOutput.textContent = "No release manifest found yet.";
      return;
    }
    const manifest = await res.json();
    const allFiles = Array.isArray(manifest.files)
      ? manifest.files
      : manifest.fileName
      ? [manifest]
      : [];

    // Filter strictly to on-chain ARMED cases (hides VAULT ONLY and old unmatched files)
    const releasedFiles = allFiles
      .map((item) => {
        const hashKey = (item.evidenceHash || "").toLowerCase();
        const onChain = onChainCasesByHash.get(hashKey);
        if (!onChain || !onChain.releaseEnabled) return null;
        return { ...item, caseId: onChain.caseId };
      })
      .filter(Boolean)
      .sort((a, b) => a.caseId - b.caseId);

    if (releasedFiles.length === 0) {
      fileListOutput.textContent = "No armed cases released.";
      publishedKeyOutput.textContent = "No armed keys released.";
      publicKeyInput.value = "";
      return;
    }

    fileListOutput.innerHTML = "";
    releasedFiles.forEach((item) => {
      const row = document.createElement("div");
      row.style.display = "flex";
      row.style.justifyContent = "space-between";
      row.style.alignItems = "center";
      row.style.gap = "8px";
      row.style.padding = "6px 0";

      const link = document.createElement("a");
      link.href = item.fileUrl;
      link.download = item.fileName;
      link.textContent = `Case #${item.caseId} — ${item.fileName}`;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Decrypt & Download";
      btn.style.width = "auto";
      btn.style.margin = "0";
      btn.style.padding = "6px 12px";
      btn.style.fontSize = "12px";
      btn.addEventListener("click", () => decryptFromManifestItem(item));

      row.appendChild(link);
      if (item.keyBase64) row.appendChild(btn);
      fileListOutput.appendChild(row);
    });

    const firstKey = releasedFiles[0].keyBase64;
    if (firstKey) {
      publishedKeyOutput.textContent = firstKey;
      publicKeyInput.value = firstKey;
    } else {
      publishedKeyOutput.textContent = "—";
    }
  } catch (err) {
    console.error("Manifest load failed:", err);
  }
}

async function refreshSite() {
  const rpcUrl = rpcInput.value.trim();
  const addr = contractInput.value.trim();
  if (!rpcUrl || !addr) {
    setStageBadge("ENTER CONTRACT ADDRESS");
    return;
  }

  try {
    const provider = new ethers.JsonRpcProvider(rpcUrl);
    const contract = new ethers.Contract(addr, SITE_ABI, provider);

    const stageNum = Number(await contract.getStage());
    const stage = STAGE_NAMES[stageNum] || "UNKNOWN";
    const lastUnix = Number(await contract.lastCheckIn());
    currentOnChainHash = await contract.evidenceHash();

    // Load all on-chain cases keyed by evidenceHash
    onChainCasesByHash = new Map();
    try {
      const total = Number(await contract.caseCount());
      for (let i = 0; i < total; i++) {
        const c = await contract.cases(i);
        if (c.exists) {
          onChainCasesByHash.set(String(c.evidenceHash).toLowerCase(), {
            caseId: i,
            releaseEnabled: Boolean(c.releaseEnabled),
          });
        }
      }
    } catch (caseErr) {
      console.warn("Could not load on-chain cases:", caseErr);
    }

    setStageBadge(stage);
    lastCheckInOutput.textContent = lastUnix
      ? new Date(lastUnix * 1000).toLocaleString()
      : "—";
    onChainHashOutput.textContent = currentOnChainHash;

    await loadReleaseManifest(stage);
  } catch (err) {
    console.error("Failed to load public site state:", err);
    setStageBadge("NOT CONNECTED");
  }
}

publicDecryptBtn.addEventListener("click", async () => {
  const file = publicEncFile.files[0];
  const keyBase64 = publicKeyInput.value.trim();

  if (!file || !keyBase64) {
    verifyStatus.textContent = "Select an .enc file and enter the Base64 key.";
    return;
  }

  try {
    verifyStatus.textContent = "Computing keccak256 hash...";
    const encBytes = new Uint8Array(await file.arrayBuffer());
    const actualHash = ethers.keccak256(encBytes);

    if (currentOnChainHash && currentOnChainHash !== ZERO_HASH) {
      if (actualHash.toLowerCase() !== currentOnChainHash.toLowerCase()) {
        verifyStatus.textContent = `HASH MISMATCH! Expected ${currentOnChainHash}, got ${actualHash}`;
        return;
      }
      verifyStatus.textContent = "Hash matches on-chain evidenceHash! Decrypting...";
    } else {
      verifyStatus.textContent = `Hash: ${actualHash} (not registered on-chain yet). Decrypting...`;
    }

    const plainBytes = await decryptAesGcm(encBytes, keyBase64);
    const outName = file.name.endsWith(".enc")
      ? file.name.slice(0, -4)
      : `decrypted_${file.name}`;

    triggerDownload(plainBytes, outName);
    verifyStatus.textContent = `Verified & decrypted ${outName} (${plainBytes.length} bytes)`;
  } catch (err) {
    console.error("Public decrypt failed:", err);
    verifyStatus.textContent = "Decryption failed: wrong key or tampered file.";
  }
});

refreshBtn.addEventListener("click", refreshSite);

(async () => {
  await loadDeploymentDefaults();
  if (contractInput.value.trim()) {
    await refreshSite();
  }
})();