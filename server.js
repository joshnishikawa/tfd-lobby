require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Server, Origins } = require('boardgame.io/server');
const Router = require('@koa/router');
const bodyParser = require('koa-bodyparser');
const serve = require('koa-static');
const send = require('koa-send');

const GameLoader = require('./lib/game-loader');
const GameWebhookManager = require('./lib/game-webhook');
const GroupManager = require('./lib/group-manager');
const MySQLAdapter = require('./lib/mysql-adapter');
const MatchRecorder = require('./lib/match-recorder');
const { resolveRequestAdmin, verifyPublishSignature } = require('./lib/auth');
const publishedSandboxStore = require('./lib/published-sandbox-store');

const port = parseInt(process.env.PORT, 10) || 4002;

// Load all self-contained game modules
const gameLoader = new GameLoader(path.join(__dirname, 'game_modules'));
const { games, metadata: gamesMetadata } = gameLoader.loadAll();

const groupManager = new GroupManager();
const mysqlAdapter = new MySQLAdapter();
const matchRecorder = new MatchRecorder();

// Record completed matches into match_history immediately when gameover is reached
const origSetState = mysqlAdapter.setState.bind(mysqlAdapter);
mysqlAdapter.setState = async (matchID, state, deltalog) => {
  await origSetState(matchID, state, deltalog);
  if (state && state.ctx && state.ctx.gameover) {
    groupManager.resetMatchStatus(matchID);
  }
  if (matchRecorder.enabled && state && state.ctx && state.ctx.gameover) {
    try {
      const { metadata } = await mysqlAdapter.fetch(matchID, { metadata: true });
      if (metadata) {
        await matchRecorder.recordCompletedMatch(
          matchID,
          { ...metadata, gameover: state.ctx.gameover, updatedAt: Date.now() },
          state
        );
      }
    } catch (err) {
      console.error(`[MATCH RECORDER] Auto-record failed for ${matchID}:`, err.message);
    }
  }
};
const INTERNAL_LOOPBACK_TOKEN = crypto.randomBytes(24).toString('hex');
const sandboxStoreReady = publishedSandboxStore.loadAll().catch((err) => {
  console.error('[PUBLISHED-SANDBOX] Initial load error:', err.message);
});

// Configure boardgame.io Server with Origins and MySQL DB Adapter
const server = Server({
  games,
  db: mysqlAdapter,
  origins: [
    Origins.LOCALHOST,
    'https://theflyingdutchmen.games',
    'https://www.theflyingdutchmen.games',
    'https://lobby.theflyingdutchmen.games',
    'https://forum.theflyingdutchmen.games',
    'https://stats.theflyingdutchmen.games',
    /^https:\/\/.*\.theflyingdutchmen\.games$/,
    'http://localhost:4000',
    'http://localhost:4002'
  ],
});

// Prepend server-side admin enforcement before boardgame.io Lobby routes handle /games/:gameId/create
server.app.middleware.unshift(async (ctx, next) => {
  const match = ctx.method === 'POST' ? /^\/games\/([^/]+)\/create\/?$/.exec(ctx.path) : null;
  if (match) {
    const requestedGameId = decodeURIComponent(match[1]);
    const isInternal = ctx.headers && ctx.headers['x-tfd-internal'] === INTERNAL_LOOPBACK_TOKEN;
    const isSandboxRunner = requestedGameId === 'sandbox-runner';
    const meta = gamesMetadata.find((m) => m.id === requestedGameId);
    const isAdminRestricted = isSandboxRunner || (meta && (meta.enabled === false || meta.hidden === true));

    if (!isInternal && isAdminRestricted) {
      const authResult = await resolveRequestAdmin(ctx);
      if (!authResult.isAdmin) {
        ctx.status = 403;
        ctx.body = { error: 'Administrator privileges are required to launch this game.' };
        return;
      }
    }
  }
  return next();
});

// Custom API Router
const router = new Router();
const apiBodyParser = bodyParser({ jsonLimit: '32mb', textLimit: '32mb' });

// Middleware: parse request body for custom /api routes
server.app.use(async (ctx, next) => {
  if (ctx.path.startsWith('/api') && ['POST', 'PUT', 'PATCH'].includes(ctx.method)) {
    return apiBodyParser(ctx, next);
  }
  return next();
});

// API: Health Check
router.get('/api/health', (ctx) => {
  ctx.body = {
    status: 'ok',
    service: 'tfd-lobby',
    port,
    gamesCount: games.length,
    timestamp: new Date().toISOString()
  };
});

// API: Discovered Games Metadata
// API: KRED server-side bot manager
let kredBotManager = null;
try {
  const { createKredBotManager } = require('./game_modules/KRED/bot-runner.cjs');
  kredBotManager = createKredBotManager({ db: mysqlAdapter, port });
  router.post('/api/kred/:matchId/start-bots', async (ctx) => {
    try {
      const result = await kredBotManager.startBotsForMatch(ctx.params.matchId);
      ctx.body = { success: true, ...result };
    } catch (err) {
      ctx.status = 400;
      ctx.body = { error: err.message };
    }
  });
  console.log('[SERVER] KRED server-side bot manager initialized');
} catch (e) {
  console.warn('[SERVER] Could not initialize KRED bot manager:', e.message);
}

// API: Generic per-game GitHub Auto-Update Webhooks (configured in games.config.json)
const gameWebhookManager = new GameWebhookManager();
router.post('/api/webhooks/games/:gameId', (ctx) => gameWebhookManager.handleRequest(ctx));
router.get('/api/webhooks/games/:gameId/logs', async (ctx) => {
  const authResult = await resolveRequestAdmin(ctx);
  if (!authResult.isAdmin) {
    ctx.status = 403;
    ctx.body = { error: 'Admin privileges required' };
    return;
  }
  ctx.body = {
    game: ctx.params.gameId,
    logs: gameWebhookManager.getLogs(ctx.params.gameId),
  };
});

// API: GitHub Webhook for Meiji Town auto-update (legacy alias)
try {
  const MeijiWebhookHandler = require('./game_modules/meiji-town/scripts/webhook-handler.cjs');
  const meijiWebhook = new MeijiWebhookHandler();
  router.post('/api/webhooks/meiji', (ctx) => meijiWebhook.handleRequest(ctx));
  router.get('/api/webhooks/meiji/logs', (ctx) => meijiWebhook.getLogs(ctx));
  console.log('[SERVER] GitHub webhook endpoints registered at /api/webhooks/meiji');
} catch (e) {
  console.warn('[SERVER] Could not initialize Meiji Town webhook:', e.message);
}

// API: Get all enabled games metadata (or all games including published sandboxes if admin)
router.get('/api/games', async (ctx) => {
  await sandboxStoreReady;
  const authResult = await resolveRequestAdmin(ctx);
  const baseGames = gameLoader.getMetadata({ isAdmin: authResult.isAdmin });
  const publishedGames = authResult.isAdmin ? publishedSandboxStore.getCatalogEntries() : [];
  ctx.body = {
    games: [...baseGames, ...publishedGames],
    isAdmin: authResult.isAdmin
  };
});

// API: Publish or update an Admin-Only sandbox game bundle (HMAC-signed server-to-server from tfdtaskmanager)
router.post('/api/admin/published-sandboxes', async (ctx) => {
  await sandboxStoreReady;
  const sigCheck = verifyPublishSignature(ctx);
  if (!sigCheck.ok) {
    ctx.status = 403;
    ctx.body = { error: sigCheck.reason || 'Forbidden' };
    return;
  }

  try {
    const record = await publishedSandboxStore.publishSandbox(ctx.request.body || {});
    ctx.body = {
      success: true,
      sandboxId: record.sandboxId,
      slug: record.slug,
      version: record.version,
      publishedAt: record.publishedAt
    };
  } catch (err) {
    ctx.status = 400;
    ctx.body = { error: err.message };
  }
});

// API: Unpublish a sandbox game from the lobby
router.delete('/api/admin/published-sandboxes/:sandboxId', async (ctx) => {
  await sandboxStoreReady;
  const sigCheck = verifyPublishSignature(ctx);
  if (!sigCheck.ok) {
    ctx.status = 403;
    ctx.body = { error: sigCheck.reason || 'Forbidden' };
    return;
  }

  try {
    const removed = await publishedSandboxStore.unpublishSandbox(ctx.params.sandboxId);
    ctx.body = { success: true, removed };
  } catch (err) {
    ctx.status = 400;
    ctx.body = { error: err.message };
  }
});

// Serve baked static assets for published sandbox games (strict CSP for SVG safety)
router.get('/published-sandbox-assets/:sandboxId/:filename', async (ctx) => {
  await sandboxStoreReady;
  const fullPath = publishedSandboxStore.resolveAssetPath(ctx.params.sandboxId, ctx.params.filename);
  if (!fullPath) {
    ctx.status = 404;
    return;
  }

  ctx.set('X-Content-Type-Options', 'nosniff');
  ctx.set('Cache-Control', 'public, max-age=300');
  if (fullPath.endsWith('.svg')) {
    ctx.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
    ctx.type = 'image/svg+xml';
  }
  await send(ctx, path.basename(fullPath), { root: path.dirname(fullPath) });
});

// Helper function to wipe orphaned and stale matches
async function cleanOrphanedMatches() {
  if (!server.db) return [];
  const wiped = [];
  try {
    const matchIds = await server.db.listMatches();
    const now = Date.now();
    for (const matchId of matchIds) {
      const { metadata } = await server.db.fetch(matchId, { metadata: true });
      if (!metadata) {
        await server.db.wipe(matchId);
        groupManager.resetMatchStatus(matchId);
        wiped.push(matchId);
        continue;
      }
      const players = Object.values(metadata.players || {});
      const namedPlayers = players.filter(p => p && p.name);
      const humanPlayers = namedPlayers.filter(p => !(p.data && p.data.isBot) && !p.name.endsWith('(Bot)'));
      const connectedPlayers = humanPlayers.filter(p => p.isConnected);
      const age = now - (metadata.updatedAt || metadata.createdAt || 0);

      // 1. Matches with 0 human players (bot-only immediately, or empty > 15s to allow create->join handshake)
      if (humanPlayers.length === 0 && (namedPlayers.length > 0 || age > 15 * 1000)) {
        console.log(`[CLEANUP] Wiping empty/bot-only match ${matchId} (${metadata.gameName})`);
        if (kredBotManager) kredBotManager.stopMatchBots(matchId);
        await server.db.wipe(matchId);
        groupManager.resetMatchStatus(matchId);
        wiped.push(matchId);
        continue;
      }

      // 2. Matches where all players are disconnected (abandoned) and inactive for 24 hours
      if (connectedPlayers.length === 0 && age > 24 * 60 * 60 * 1000) {
        console.log(`[CLEANUP] Wiping abandoned match ${matchId} (${metadata.gameName}, age: ${Math.round(age / 60000)}m)`);
        if (kredBotManager) kredBotManager.stopMatchBots(matchId);
        await server.db.wipe(matchId);
        groupManager.resetMatchStatus(matchId);
        wiped.push(matchId);
        continue;
      }

      // 3. Completed matches older than 15 minutes
      if (metadata.gameover && age > 15 * 60 * 1000) {
        console.log(`[CLEANUP] Wiping completed match ${matchId} (${metadata.gameName})`);
        const { state } = await server.db.fetch(matchId, { state: true });
        await matchRecorder.recordCompletedMatch(matchId, metadata, state);
        if (kredBotManager) kredBotManager.stopMatchBots(matchId);
        await server.db.wipe(matchId);
        groupManager.resetMatchStatus(matchId);
        wiped.push(matchId);
        continue;
      }
    }
  } catch (err) {
    console.error('[CLEANUP] Error cleaning matches:', err.message);
  }
  return wiped;
}

// API: Recent Match History Stats
router.get('/api/stats/recent', async (ctx) => {
  const limit = parseInt(ctx.query.limit, 10) || 50;
  const gameName = ctx.query.game || null;
  const history = await matchRecorder.getRecentMatches(limit, gameName);
  ctx.body = { history };
});

router.get('/api/stats/game/:gameId', async (ctx) => {
  const limit = parseInt(ctx.query.limit, 10) || 50;
  const history = await matchRecorder.getRecentMatches(limit, ctx.params.gameId);
  ctx.body = { gameId: ctx.params.gameId, history };
});

// API: Manual / Client Match Wipe
router.delete('/api/matches/:matchId', async (ctx) => {
  const { matchId } = ctx.params;
  try {
    if (server.db) {
      const { metadata, state } = await server.db.fetch(matchId, { metadata: true, state: true });
      if (metadata && (metadata.gameover || (state && state.ctx && state.ctx.gameover))) {
        await matchRecorder.recordCompletedMatch(matchId, metadata, state);
      }
      if (kredBotManager) kredBotManager.stopMatchBots(matchId);
      await server.db.wipe(matchId);
    }
    ctx.body = { success: true, wiped: matchId };
  } catch (err) {
    ctx.status = 500;
    ctx.body = { error: err.message };
  }
});

// API: Trigger Stale Match Cleanup
router.post('/api/matches/cleanup', async (ctx) => {
  const wiped = await cleanOrphanedMatches();
  ctx.body = { success: true, count: wiped.length, wiped };
});

// Run cleanup periodically every 3 minutes, and immediately on leave / open-tables fetch
setInterval(cleanOrphanedMatches, 3 * 60 * 1000);
server.app.middleware.unshift(async (ctx, next) => {
  if (ctx.method === 'GET' && /^\/games\/[^/]+\/?$/.test(ctx.path)) {
    await cleanOrphanedMatches();
    return next();
  }
  await next();
  if (ctx.method === 'POST' && /^\/games\/[^/]+\/[^/]+\/leave\/?$/.test(ctx.path)) {
    await cleanOrphanedMatches();
  }
});

// API: Group-First Matchmaking Endpoints
router.post('/api/groups/create', (ctx) => {
  const { hostName, hostUserId, hostAvatar } = ctx.request.body || {};
  const { group, hostMember } = groupManager.createGroup({ hostName, hostUserId, hostAvatar });
  ctx.body = { group, member: hostMember };
});

router.get('/api/groups/:code', (ctx) => {
  const group = groupManager.getGroup(ctx.params.code);
  if (!group) {
    ctx.status = 404;
    ctx.body = { error: 'Group room not found' };
    return;
  }
  ctx.body = { group };
});

router.post('/api/groups/:code/join', (ctx) => {
  const { memberName, userId, avatar } = ctx.request.body || {};
  try {
    const { group, member } = groupManager.joinGroup(ctx.params.code, { memberName, userId, avatar });
    ctx.body = { group, member };
  } catch (err) {
    ctx.status = 400;
    ctx.body = { error: err.message };
  }
});

router.post('/api/groups/:code/leave', (ctx) => {
  const { memberId } = ctx.request.body || {};
  const group = groupManager.leaveGroup(ctx.params.code, memberId);
  ctx.body = { success: true, group };
});

router.post('/api/groups/:code/select-game', (ctx) => {
  const { memberId, gameId, setupData, numPlayers } = ctx.request.body || {};
  try {
    const group = groupManager.selectGame(ctx.params.code, memberId, gameId, setupData, numPlayers);
    ctx.body = { group };
  } catch (err) {
    ctx.status = 400;
    ctx.body = { error: err.message };
  }
});

router.post('/api/groups/:code/ready', (ctx) => {
  const { memberId, isReady } = ctx.request.body || {};
  try {
    const group = groupManager.toggleReady(ctx.params.code, memberId, isReady);
    ctx.body = { group };
  } catch (err) {
    ctx.status = 400;
    ctx.body = { error: err.message };
  }
});

router.post('/api/groups/:code/rename', (ctx) => {
  const { memberId, name } = ctx.request.body || {};
  try {
    const group = groupManager.renameMember(ctx.params.code, memberId, name);
    ctx.body = { group };
  } catch (err) {
    ctx.status = 400;
    ctx.body = { error: err.message };
  }
});

router.post('/api/groups/:code/launch', async (ctx) => {
  const { memberId, matchId, isPlayAgain } = ctx.request.body || {};
  try {
    const group = groupManager.launchGame(ctx.params.code, memberId, matchId, Boolean(isPlayAgain));

    // Party Lounge matches already know who is playing — auto-fill and start bot seats immediately
    if (group && group.selectedGameId === 'kred' && kredBotManager && matchId) {
      try {
        const fetched = await mysqlAdapter.fetch(matchId, { metadata: true });
        const players = fetched && fetched.metadata && fetched.metadata.players
          ? Object.values(fetched.metadata.players)
          : [];
        const totalSeats = players.length || group.numPlayers || group.members.length;
        const humanCount = group.members.length;
        if (totalSeats > humanCount) {
          const botSeatIds = [];
          for (let seatIdx = humanCount; seatIdx < totalSeats; seatIdx++) {
            botSeatIds.push(String(seatIdx));
          }
          await kredBotManager.startBotsForMatch(matchId, { seatIds: botSeatIds });
        }
      } catch (botErr) {
        console.warn(`[PARTY LAUNCH] Failed to auto-start KRED bots for ${matchId}:`, botErr.message);
      }
    }

    ctx.body = { group };
  } catch (err) {
    ctx.status = 400;
    ctx.body = { error: err.message };
  }
});

router.post('/api/groups/sync-match', (ctx) => {
  const { matchId, memberName, userId, avatar, gameId, setupData, playerSeat } = ctx.request.body || {};
  try {
    const { group, member } = groupManager.getOrCreateMatchGroup(matchId, { memberName, userId, avatar, gameId, setupData, playerSeat });
    ctx.body = { group, member };
  } catch (err) {
    ctx.status = 400;
    ctx.body = { error: err.message };
  }
});

router.post('/api/groups/:code/play-again', async (ctx) => {
  const { memberId, isPlayAgain } = ctx.request.body || {};
  try {
    const result = groupManager.votePlayAgain(ctx.params.code, memberId, isPlayAgain);
    let group = result.group;

    if (result.allPlayAgain && group && group.selectedGameId) {
      let prevMetadata = null;
      if (group.matchId) {
        try {
          const fetched = await mysqlAdapter.fetch(group.matchId, { metadata: true });
          prevMetadata = fetched && fetched.metadata ? fetched.metadata : null;
        } catch (_) {}
      }
      const prevPlayers = prevMetadata && prevMetadata.players ? Object.values(prevMetadata.players) : [];
      const prevBots = prevPlayers.filter(p => p && ((p.data && p.data.isBot) || (p.name && p.name.endsWith('(Bot)'))));
      const metaEntry = gamesMetadata.find(m => m.id === group.selectedGameId);
      const minPlayers = (metaEntry && metaEntry.minPlayers) || 2;
      const numPlayers = Math.max(prevPlayers.length || group.numPlayers || group.members.length || minPlayers, minPlayers);
      const setupData = {
        ...(prevMetadata && prevMetadata.setupData ? prevMetadata.setupData : {}),
        ...(group.setupData || {})
      };
      let transportGameId = group.selectedGameId;
      const sandboxMatch = /^sandbox-(\d+)$/.exec(group.selectedGameId);
      if (sandboxMatch) {
        transportGameId = 'sandbox-runner';
        setupData.publishedSandboxId = setupData.publishedSandboxId || Number(sandboxMatch[1]);
      }
      try {
        const createRes = await fetch(`http://127.0.0.1:${port}/games/${transportGameId}/create`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-TFD-Internal': INTERNAL_LOOPBACK_TOKEN
          },
          body: JSON.stringify({ numPlayers, setupData })
        });
        if (createRes.ok) {
          const createData = await createRes.json();
          const hostMember = group.members.find(m => m.isHost) || group.members[0];
          group = groupManager.launchGame(ctx.params.code, hostMember.id, createData.matchID, true);
          group.numPlayers = numPlayers;
          group.setupData = setupData;

          // Auto-fill and attach bot seats if the previous match had bots
          if (prevBots.length > 0 && transportGameId === 'kred' && kredBotManager) {
            const humanCount = group.members.length;
            for (let seatIdx = humanCount; seatIdx < numPlayers; seatIdx++) {
              const prevBot = prevBots[seatIdx - humanCount];
              const botName = (prevBot && prevBot.name) || `Bot ${seatIdx + 1} (Bot)`;
              const botData = (prevBot && prevBot.data) ? { ...prevBot.data, isBot: true } : { isBot: true };
              try {
                await fetch(`http://127.0.0.1:${port}/games/${transportGameId}/${createData.matchID}/join`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    playerID: String(seatIdx),
                    playerName: botName,
                    data: botData
                  })
                });
              } catch (botJoinErr) {
                console.warn(`[PLAY AGAIN] Failed to join bot seat ${seatIdx}:`, botJoinErr.message);
              }
            }
            try {
              await kredBotManager.attachMatchBots(createData.matchID);
            } catch (botAttachErr) {
              console.warn('[PLAY AGAIN] Failed to attach match bots:', botAttachErr.message);
            }
          }
        }
      } catch (e) {
        console.error('[PLAY AGAIN] Error auto-creating match:', e.message);
      }
    }

    ctx.body = { group, allPlayAgain: result.allPlayAgain };
  } catch (err) {
    ctx.status = 400;
    ctx.body = { error: err.message };
  }
});

// Dynamic static asset serving for self-contained game modules (client.js, style.css, images, etc.)
router.get('/game_modules/:gameId', async (ctx) => {
  ctx.redirect(`/game_modules/${ctx.params.gameId}/`);
});

router.get('/game_modules/:gameId/(.*)', async (ctx) => {
  const { gameId } = ctx.params;
  let subPath = ctx.params[0] || '';

  const modulesDir = path.join(__dirname, 'game_modules');
  let gameDir = path.join(modulesDir, gameId);

  // If exact folder does not exist, check case-insensitive match (e.g. 'kred' -> 'KRED')
  if (!fs.existsSync(gameDir)) {
    if (fs.existsSync(modulesDir)) {
      const entries = fs.readdirSync(modulesDir);
      const match = entries.find(e => e.toLowerCase() === gameId.toLowerCase());
      if (match) {
        gameDir = path.join(modulesDir, match);
      }
    }
  }

  if (!fs.existsSync(gameDir)) return;

  if (!subPath || subPath === '/') {
    subPath = fs.existsSync(path.join(gameDir, 'dist', 'index.html')) ? 'dist/index.html' : 'index.html';
  }

  const directPath = path.join(gameDir, subPath);

  // Check direct -> dist/ -> public/
  if (fs.existsSync(directPath) && !fs.statSync(directPath).isDirectory()) {
    await send(ctx, subPath, { root: gameDir });
  } else if (fs.existsSync(path.join(gameDir, 'dist', subPath)) && !fs.statSync(path.join(gameDir, 'dist', subPath)).isDirectory()) {
    await send(ctx, path.join('dist', subPath), { root: gameDir });
  } else if (fs.existsSync(path.join(gameDir, 'public', subPath)) && !fs.statSync(path.join(gameDir, 'public', subPath)).isDirectory()) {
    await send(ctx, path.join('public', subPath), { root: gameDir });
  } else if (fs.existsSync(path.join(directPath, 'index.html'))) {
    await send(ctx, path.join(subPath, 'index.html'), { root: gameDir });
  }
});

server.app.use(router.routes()).use(router.allowedMethods());

// Serve static assets from public/
const publicDir = path.join(__dirname, 'public');
server.app.use(serve(publicDir));

// Fallback to index.html for SPA client navigation
server.app.use(async (ctx, next) => {
  if (
    ctx.method === 'GET' &&
    !ctx.path.startsWith('/api') &&
    !ctx.path.startsWith('/games') &&
    !ctx.path.startsWith('/game_modules') &&
    !ctx.path.startsWith('/published-sandbox-assets')
  ) {
    await send(ctx, 'index.html', { root: publicDir });
  } else {
    await next();
  }
});

// Run server
server.run(port, () => {
  console.log(`======================================================`);
  console.log(`🎲 The Flying Dutchmen Game Lobby & Matchmaking Server`);
  console.log(`🚀 Running on: http://localhost:${port}`);
  console.log(`🌐 Public domain: https://lobby.theflyingdutchmen.games`);
  console.log(`📦 Active Games Loaded: ${games.map(g => g.name).join(', ')}`);
  console.log(`======================================================`);
  setTimeout(async () => {
    await cleanOrphanedMatches();
    if (kredBotManager) kredBotManager.reattachAllActiveMatches();
  }, 1500);
});
