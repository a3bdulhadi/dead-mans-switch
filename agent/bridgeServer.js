const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { processPacketQueue, DEFAULT_QUEUE_DIR } = require("./queueRelayer");
const {
  saveLocalEscrow,
  saveCaseEscrow,
  loadAllCaseEscrows,
  DEFAULT_BUNDLE_PATH,
} = require("./releaseBuilder");

const STAGE_NAMES = {
  0: "SAFE",
  1: "ALERT",
  2: "RELEASED",
};

const RATE_WINDOW_MS = 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 60;
const SITE_DIR = path.resolve(__dirname, "..", "site");

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(payload, null, 2));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 25 * 1024 * 1024) {
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function isAuthorized(req, authToken) {
  if (!authToken) return true;
  const header = req.headers["authorization"] || "";
  const expected = `Bearer ${authToken}`;
  const headerBuf = Buffer.from(header);
  const expectedBuf = Buffer.from(expected);
  if (headerBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(headerBuf, expectedBuf);
}

function createBridgeServer({
  contract,
  provider,
  queueDir = DEFAULT_QUEUE_DIR,
  bundlePath = DEFAULT_BUNDLE_PATH,
  authToken = process.env.BRIDGE_AUTH_TOKEN || "",
  maxRequestsPerWindow = MAX_REQUESTS_PER_WINDOW,
}) {
  const rateTracker = new Map();

  return http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      return sendJson(res, 204, {});
    }

    // Sliding-window rate limit check
    const clientIp = req.socket.remoteAddress || "127.0.0.1";
    const now = Date.now();
    const record = rateTracker.get(clientIp) || { count: 0, windowStart: now };
    if (now - record.windowStart > RATE_WINDOW_MS) {
      record.count = 0;
      record.windowStart = now;
    }
    record.count += 1;
    rateTracker.set(clientIp, record);

    if (record.count > maxRequestsPerWindow) {
      return sendJson(res, 429, {
        ok: false,
        error: "Rate limit exceeded. Try again shortly.",
      });
    }

    try {
      // 1. Live Switch Status (Public read-only telemetry)
      if (req.method === "GET" && req.url === "/status") {
        const stageNum = Number(await contract.getStage());
        const nonce = Number(await contract.nonce());
        const lastCheckIn = Number(await contract.lastCheckIn());
        const duressTriggered = await contract.duressTriggered();
        const released = await contract.released();
        const evidenceHash = await contract.evidenceHash();

        return sendJson(res, 200, {
          stage: STAGE_NAMES[stageNum] || "UNKNOWN",
          stageCode: stageNum,
          nonce,
          lastCheckIn,
          duressTriggered,
          released,
          evidenceHash,
        });
      }

      // 1b. List Multi-Case Metadata + Live On-Chain Toggle (Public read-only, NO keys exposed)
      if (req.method === "GET" && req.url === "/cases") {
        const storedCases = loadAllCaseEscrows();
        const results = [];

        for (const item of storedCases) {
          const onChain = await contract.cases(item.caseId);
          results.push({
            caseId: Number(item.caseId),
            label: item.label || `Case #${item.caseId}`,
            evidenceHash: item.evidenceHash,
            releaseEnabled: Boolean(onChain.releaseEnabled),
            existsOnChain: Boolean(onChain.exists),
          });
        }

        return sendJson(res, 200, { ok: true, cases: results });
      }

      // Enforce Bearer token on sensitive/mutating endpoints when configured
      if (!isAuthorized(req, authToken)) {
        return sendJson(res, 401, {
          ok: false,
          error: "Unauthorized: valid Bearer token required",
        });
      }

      // 2. Relay Signed Offline EIP-712 Packet from PWA
      if (req.method === "POST" && req.url === "/relay") {
        const packetObj = await readJsonBody(req);
        if (!packetObj || typeof packetObj !== "object" || !packetObj.signature) {
          return sendJson(res, 400, {
            ok: false,
            error: "Malformed offline packet: missing signature",
          });
        }

        if (!fs.existsSync(queueDir)) {
          fs.mkdirSync(queueDir, { recursive: true });
        }

        const fileName = `bridge_${Date.now()}_${crypto.randomBytes(3).toString("hex")}.json`;
        const filePath = path.join(queueDir, fileName);
        fs.writeFileSync(filePath, JSON.stringify(packetObj, null, 2), "utf8");

        const result = await processPacketQueue({
          contract,
          provider,
          queueDir,
        });

        if (result.failed > 0 || result.processed === 0) {
          return sendJson(res, 400, {
            ok: false,
            error: "Packet rejected by pre-flight or on-chain verification",
          });
        }

        return sendJson(res, 200, {
          ok: true,
          relayed: result.processed,
          newNonce: Number(await contract.nonce()),
        });
      }

      // 3. Seed Local Key Escrow from PWA (supports v1.0.0 single-file & v2 multi-case)
      if (req.method === "POST" && req.url === "/escrow") {
        const body = await readJsonBody(req);
        if (!body.evidenceHash || !body.keyBase64 || !body.ivBase64) {
          return sendJson(res, 400, {
            ok: false,
            error: "Missing required escrow fields (evidenceHash, keyBase64, ivBase64)",
          });
        }

        if (body.caseId !== undefined && body.caseId !== null) {
          const savedCase = saveCaseEscrow(body);
          return sendJson(res, 200, {
            ok: true,
            caseId: savedCase.caseId,
            label: savedCase.label,
            evidenceHash: savedCase.evidenceHash,
          });
        }

        const saved = saveLocalEscrow(body);
        return sendJson(res, 200, {
          ok: true,
          evidenceHash: saved.evidenceHash,
        });
      }

      // 3b. Toggle a Specific Case's releaseEnabled Flag On-Chain
      if (req.method === "POST" && req.url === "/cases/toggle") {
        const body = await readJsonBody(req);
        if (body.caseId === undefined || body.caseId === null || typeof body.enabled !== "boolean") {
          return sendJson(res, 400, {
            ok: false,
            error: "Missing required fields (caseId, enabled boolean)",
          });
        }

        const tx = await contract.setCaseReleaseEnabled(Number(body.caseId), body.enabled);
        await tx.wait();

        return sendJson(res, 200, {
          ok: true,
          caseId: Number(body.caseId),
          releaseEnabled: body.enabled,
          txHash: tx.hash,
        });
      }

      // 4. Save Encrypted Evidence + Manifest directly into site/
      if (req.method === "POST" && req.url === "/publish-evidence") {
        const body = await readJsonBody(req);
        if (!body.fileName || !body.dataBase64 || !body.evidenceHash || !body.keyBase64) {
          return sendJson(res, 400, {
            ok: false,
            error: "Missing required fields (fileName, dataBase64, evidenceHash, keyBase64)",
          });
        }

        if (!fs.existsSync(SITE_DIR)) {
          fs.mkdirSync(SITE_DIR, { recursive: true });
        }

        const safeName = path.basename(body.fileName);
        const encPath = path.join(SITE_DIR, safeName);
        fs.writeFileSync(encPath, Buffer.from(body.dataBase64, "base64"));

        const manifestPath = path.join(SITE_DIR, "release-manifest.json");
        let files = [];
        if (fs.existsSync(manifestPath)) {
          try {
            const existing = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
            if (Array.isArray(existing.files)) {
              files = existing.files.filter((f) => f.fileName !== safeName);
            } else if (existing.fileName && existing.fileName !== safeName) {
              files = [existing];
            }
          } catch (_) {}
        }

        const entry = {
          fileName: safeName,
          fileUrl: `./${safeName}`,
          evidenceHash: body.evidenceHash,
          keyBase64: body.keyBase64,
          updatedAt: new Date().toISOString(),
        };
        files.unshift(entry);

        fs.writeFileSync(
          manifestPath,
          JSON.stringify({ ...entry, files }, null, 2),
          "utf8"
        );

        return sendJson(res, 200, {
          ok: true,
          fileName: safeName,
          totalFiles: files.length,
        });
      }

      // 5. Serve Release Bundle Only After RELEASED
      if (req.method === "GET" && req.url === "/release") {
        const stageNum = Number(await contract.getStage());
        if (stageNum !== 2) {
          return sendJson(res, 403, {
            ok: false,
            error: "Switch is not in RELEASED state yet",
          });
        }

        if (!fs.existsSync(bundlePath)) {
          return sendJson(res, 404, {
            ok: false,
            error: "Release bundle not generated yet",
          });
        }

        const bundle = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
        return sendJson(res, 200, bundle);
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  });
}

function startBridgeServer(options) {
  const port = Number(process.env.BRIDGE_PORT || 8787);
  const server = createBridgeServer(options);
  server.listen(port, "127.0.0.1", () => {
    const authStatus = process.env.BRIDGE_AUTH_TOKEN ? "ENABLED" : "DISABLED (local open mode)";
    console.log(`[Bridge] Local PWA HTTP Bridge listening on http://127.0.0.1:${port} | Auth: ${authStatus}`);
  });
  return server;
}

module.exports = { createBridgeServer, startBridgeServer };