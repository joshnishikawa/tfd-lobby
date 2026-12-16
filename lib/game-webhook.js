/**
 * Generic Per-Game GitHub Auto-Update Webhook Manager
 *
 * Reads per-game webhook configuration dynamically from `games.config.json`:
 *
 *   {
 *     "my-game": {
 *       "enabled": false,
 *       "webhookSecret": "github-hmac-secret",
 *       "branch": "main"
 *     }
 *   }
 *
 * Endpoint:
 *   POST /api/webhooks/games/:gameId
 *   GET  /api/webhooks/games/:gameId/logs  (admin-only)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const SAFE_GAME_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const SAFE_BRANCH_RE = /^[a-zA-Z0-9._/-]{1,100}$/;
const SERVER_RELOAD_FILES = new Set(['game.js', 'game.cjs', 'index.js', 'index.cjs', 'game.json']);

class GameWebhookManager {
  constructor({ gameModulesDir, configPath } = {}) {
    this.gameModulesDir = path.resolve(gameModulesDir || path.join(__dirname, '../game_modules'));
    this.configPath = path.resolve(configPath || path.join(__dirname, '../games.config.json'));
    this.logsByGame = new Map();
  }

  log(gameId, msg) {
    const key = String(gameId || 'unknown').toLowerCase();
    const entry = `[${new Date().toISOString()}] ${msg}`;
    console.log(`[GAME-WEBHOOK:${key}] ${msg}`);
    if (!this.logsByGame.has(key)) this.logsByGame.set(key, []);
    const list = this.logsByGame.get(key);
    list.unshift(entry);
    if (list.length > 50) list.pop();
  }

  getLogs(gameId) {
    const key = String(gameId || '').toLowerCase();
    return this.logsByGame.get(key) || [];
  }

  loadConfig() {
    if (!fs.existsSync(this.configPath)) return {};
    try {
      return JSON.parse(fs.readFileSync(this.configPath, 'utf8')) || {};
    } catch (err) {
      console.error(`[GAME-WEBHOOK] Error reading ${this.configPath}:`, err.message);
      return {};
    }
  }

  findConfigEntry(config, gameId, dirName) {
    if (!config || typeof config !== 'object') return null;
    const candidates = [
      gameId,
      gameId ? gameId.toLowerCase() : null,
      dirName,
      dirName ? dirName.toLowerCase() : null,
    ].filter(Boolean);

    for (const key of candidates) {
      if (Object.prototype.hasOwnProperty.call(config, key)) {
        return config[key];
      }
    }
    for (const [k, v] of Object.entries(config)) {
      if (candidates.some((c) => c.toLowerCase() === k.toLowerCase())) {
        return v;
      }
    }
    return null;
  }

  resolveGameDir(gameId) {
    if (!gameId || !SAFE_GAME_ID_RE.test(gameId)) return null;
    if (!fs.existsSync(this.gameModulesDir)) return null;

    let targetDir = path.join(this.gameModulesDir, gameId);
    let dirName = gameId;

    if (!fs.existsSync(targetDir)) {
      const entries = fs.readdirSync(this.gameModulesDir, { withFileTypes: true });
      const match = entries.find(
        (e) => (e.isDirectory() || e.isSymbolicLink()) && e.name.toLowerCase() === gameId.toLowerCase()
      );
      if (!match) return null;
      dirName = match.name;
      targetDir = path.join(this.gameModulesDir, dirName);
    }

    // Ensure resolved path remains strictly under game_modules/
    const rel = path.relative(this.gameModulesDir, targetDir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;

    return { dirName, targetDir };
  }

  verifySignature(ctx, secret) {
    if (!secret || typeof secret !== 'string') return false;
    const sig = ctx.request.headers['x-hub-signature-256'];
    if (!sig || typeof sig !== 'string' || !sig.startsWith('sha256=')) return false;

    const raw = ctx.request.rawBody !== undefined
      ? ctx.request.rawBody
      : (typeof ctx.request.body === 'string' ? ctx.request.body : JSON.stringify(ctx.request.body || {}));

    const digest = 'sha256=' + crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex');

    try {
      const a = Buffer.from(sig, 'utf8');
      const b = Buffer.from(digest, 'utf8');
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch (_) {
      return false;
    }
  }

  runGit(args, cwd) {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 45000,
    }).trim();
  }

  async handleRequest(ctx) {
    const gameId = ctx.params && ctx.params.gameId;
    const resolved = this.resolveGameDir(gameId);
    if (!resolved) {
      ctx.status = 404;
      ctx.body = { error: 'Game module not found' };
      return;
    }

    const { dirName, targetDir } = resolved;
    const config = this.loadConfig();
    const entry = this.findConfigEntry(config, gameId, dirName);
    const webhookSecret = entry && typeof entry === 'object' ? entry.webhookSecret : null;
    const branch = (entry && typeof entry === 'object' && typeof entry.branch === 'string' && SAFE_BRANCH_RE.test(entry.branch))
      ? entry.branch
      : 'main';

    if (!webhookSecret) {
      this.log(dirName, 'Rejected webhook: no webhookSecret configured in games.config.json.');
      ctx.status = 403;
      ctx.body = { error: 'Webhook is not enabled for this game in games.config.json' };
      return;
    }

    if (!this.verifySignature(ctx, webhookSecret)) {
      this.log(dirName, 'Rejected webhook: invalid X-Hub-Signature-256.');
      ctx.status = 401;
      ctx.body = { error: 'Invalid webhook signature' };
      return;
    }

    const event = ctx.request.headers['x-github-event'] || 'push';
    if (event === 'ping') {
      this.log(dirName, 'Received GitHub ping event.');
      ctx.status = 200;
      ctx.body = { status: 'ok', game: dirName, branch, message: 'Pong! Game webhook endpoint is active.' };
      return;
    }

    if (event !== 'push') {
      this.log(dirName, `Ignored GitHub event "${event}".`);
      ctx.status = 200;
      ctx.body = { status: 'ignored', event };
      return;
    }

    const pushRef = ctx.request.body && ctx.request.body.ref;
    const expectedRef = `refs/heads/${branch}`;
    if (pushRef && pushRef !== expectedRef) {
      this.log(dirName, `Ignored push to ${pushRef} (watching ${expectedRef}).`);
      ctx.status = 200;
      ctx.body = { status: 'ignored', ref: pushRef, expectedRef };
      return;
    }

    if (!fs.existsSync(path.join(targetDir, '.git'))) {
      this.log(dirName, `Directory ${targetDir} is not a git repository.`);
      ctx.status = 400;
      ctx.body = { error: 'Target game module is not a git repository' };
      return;
    }

    try {
      this.log(dirName, `Pulling origin/${branch} in ${targetDir}...`);
      try {
        this.runGit(['config', '--global', '--add', 'safe.directory', targetDir], targetDir);
      } catch (_) {}

      let beforeSha = '';
      try {
        beforeSha = this.runGit(['rev-parse', 'HEAD'], targetDir);
      } catch (_) {}

      const dirty = this.runGit(['status', '--porcelain'], targetDir);
      if (dirty) {
        this.log(dirName, 'Dirty working tree detected; stashing local changes before sync...');
        this.runGit(['stash', 'push', '-u', '-m', `Auto-stashed before deploy on ${new Date().toISOString()}`], targetDir);
      }

      this.runGit(['fetch', 'origin', branch], targetDir);
      const resetOut = this.runGit(['reset', '--hard', `origin/${branch}`], targetDir);
      const afterSha = this.runGit(['rev-parse', 'HEAD'], targetDir);

      let changedFiles = [];
      let serverReloadRequired = false;
      if (beforeSha && afterSha && beforeSha !== afterSha) {
        try {
          const diffOut = this.runGit(['diff', '--name-only', beforeSha, afterSha], targetDir);
          changedFiles = diffOut ? diffOut.split('\n').filter(Boolean) : [];
          serverReloadRequired = changedFiles.some((f) => SERVER_RELOAD_FILES.has(path.basename(f)));
        } catch (_) {}
      }

      this.log(
        dirName,
        `Updated ${beforeSha.slice(0, 7) || 'none'} -> ${afterSha.slice(0, 7)} (${changedFiles.length} file(s); serverReloadRequired=${serverReloadRequired})`
      );

      ctx.status = 200;
      ctx.body = {
        success: true,
        game: dirName,
        branch,
        before: beforeSha,
        after: afterSha,
        changedFiles,
        serverReloadRequired,
        output: resetOut,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      this.log(dirName, `Git sync failed: ${err.message}`);
      ctx.status = 500;
      ctx.body = { success: false, error: err.message };
    }
  }
}

module.exports = GameWebhookManager;
