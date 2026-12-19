const fs = require("fs");
const path = require("path");

const DEFAULT_ESCROW_PATH = path.join(__dirname, "escrow.json");
const DEFAULT_BUNDLE_PATH = path.join(__dirname, "release_bundle.json");

/**
 * Seeds a local key-escrow file matching the AES-256-GCM parameters
 * used by Member B's pwa/keydelivery.js. (v1.0.0 single-file compatible)
 */
function saveLocalEscrow(
  { evidenceHash, keyBase64, ivBase64, storageUri, algorithm = "AES-256-GCM" },
  escrowPath = DEFAULT_ESCROW_PATH
) {
  if (!evidenceHash || !keyBase64 || !ivBase64 || !storageUri) {
    throw new Error("Missing required escrow fields (evidenceHash, keyBase64, ivBase64, storageUri)");
  }

  const record = {
    version: "1",
    algorithm,
    evidenceHash,
    keyBase64,
    ivBase64,
    storageUri,
    createdAt: new Date().toISOString(),
  };

  fs.writeFileSync(escrowPath, JSON.stringify(record, null, 2), "utf8");
  return record;
}

/**
 * Saves or updates a single case inside the escrow.cases array (v2 multi-case).
 * Preserves any existing cases and legacy v1.0.0 fields in escrow.json.
 */
function saveCaseEscrow(
  { caseId, label = "", evidenceHash, keyBase64, ivBase64, storageUri, algorithm = "AES-256-GCM" },
  escrowPath = DEFAULT_ESCROW_PATH
) {
  if (caseId === undefined || caseId === null || !evidenceHash || !keyBase64 || !ivBase64 || !storageUri) {
    throw new Error("Missing required case escrow fields (caseId, evidenceHash, keyBase64, ivBase64, storageUri)");
  }

  let data = { version: "2", cases: [] };
  if (fs.existsSync(escrowPath)) {
    const existing = JSON.parse(fs.readFileSync(escrowPath, "utf8"));
    data = { ...existing, version: "2", cases: Array.isArray(existing.cases) ? existing.cases : [] };
  }

  const numericId = Number(caseId);
  const entry = {
    caseId: numericId,
    label: label || `Case #${numericId}`,
    algorithm,
    evidenceHash,
    keyBase64,
    ivBase64,
    storageUri,
    createdAt: new Date().toISOString(),
  };

  const idx = data.cases.findIndex((c) => Number(c.caseId) === numericId);
  if (idx >= 0) {
    data.cases[idx] = entry;
  } else {
    data.cases.push(entry);
  }

  fs.writeFileSync(escrowPath, JSON.stringify(data, null, 2), "utf8");
  return entry;
}

/**
 * Reads all stored cases from escrow.json (returns [] if none exist yet).
 */
function loadAllCaseEscrows(escrowPath = DEFAULT_ESCROW_PATH) {
  if (!fs.existsSync(escrowPath)) {
    return [];
  }
  const data = JSON.parse(fs.readFileSync(escrowPath, "utf8"));
  return Array.isArray(data.cases) ? data.cases : [];
}

/**
 * Verifies the local escrow against the on-chain evidenceHash and builds
 * the public release bundle once the smart contract is permanently RELEASED.
 * (v1.0.0 single-file compatible)
 */
function buildReleaseBundle({
  contractAddress,
  chainId,
  onChainEvidenceHash,
  releaseTxHash = null,
  escrowPath = DEFAULT_ESCROW_PATH,
  outputPath = DEFAULT_BUNDLE_PATH,
}) {
  if (!fs.existsSync(escrowPath)) {
    throw new Error(`Escrow file not found at ${escrowPath}`);
  }

  const escrow = JSON.parse(fs.readFileSync(escrowPath, "utf8"));

  // Enforce strict cryptographic binding between on-chain hash and local key escrow
  if (escrow.evidenceHash.toLowerCase() !== onChainEvidenceHash.toLowerCase()) {
    throw new Error(
      `Evidence hash mismatch! On-chain: ${onChainEvidenceHash}, Escrow: ${escrow.evidenceHash}`
    );
  }

  const bundle = {
    status: "RELEASED",
    releasedAt: new Date().toISOString(),
    contract: {
      address: contractAddress,
      chainId: Number(chainId),
      releaseTxHash,
    },
    evidence: {
      evidenceHash: onChainEvidenceHash,
      storageUri: escrow.storageUri,
      algorithm: escrow.algorithm || "AES-256-GCM",
      keyBase64: escrow.keyBase64,
      ivBase64: escrow.ivBase64,
    },
  };

  fs.writeFileSync(outputPath, JSON.stringify(bundle, null, 2), "utf8");
  return bundle;
}

/**
 * Multi-case Day-5 release builder.
 * Checks each case on-chain and ONLY includes cases where releaseEnabled === true.
 */
async function buildMultiCaseReleaseBundle({
  contract,
  contractAddress,
  chainId,
  releaseTxHash = null,
  escrowPath = DEFAULT_ESCROW_PATH,
  outputPath = DEFAULT_BUNDLE_PATH,
}) {
  const cases = loadAllCaseEscrows(escrowPath);
  const releasedCases = [];

  for (const item of cases) {
    const onChain = await contract.cases(item.caseId);
    if (!onChain.exists) {
      continue;
    }
    if (!onChain.releaseEnabled) {
      console.log(`[ReleaseBuilder] Skipping Case #${item.caseId} (toggle OFF)`);
      continue;
    }
    if (onChain.evidenceHash.toLowerCase() !== item.evidenceHash.toLowerCase()) {
      throw new Error(
        `Hash mismatch on Case #${item.caseId}! On-chain: ${onChain.evidenceHash}, Escrow: ${item.evidenceHash}`
      );
    }
    releasedCases.push({
      caseId: item.caseId,
      label: item.label,
      evidenceHash: onChain.evidenceHash,
      storageUri: item.storageUri,
      algorithm: item.algorithm || "AES-256-GCM",
      keyBase64: item.keyBase64,
      ivBase64: item.ivBase64,
    });
  }

  const bundle = {
    status: "RELEASED",
    releasedAt: new Date().toISOString(),
    contract: {
      address: contractAddress,
      chainId: Number(chainId),
      releaseTxHash,
    },
    cases: releasedCases,
  };

  fs.writeFileSync(outputPath, JSON.stringify(bundle, null, 2), "utf8");
  return bundle;
}

module.exports = {
  saveLocalEscrow,
  saveCaseEscrow,
  loadAllCaseEscrows,
  buildReleaseBundle,
  buildMultiCaseReleaseBundle,
  DEFAULT_ESCROW_PATH,
  DEFAULT_BUNDLE_PATH,
};