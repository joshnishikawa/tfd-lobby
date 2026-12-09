/**
 * The Flying Dutchmen - Match Lifecycle, Game Mounting & Rematch Manager
 */

import { state, el, escapeHtml, showToast, isUserAdmin, getActivePlayerName, getTransportGameId, buildMatchSetupData } from './state.js';
import { t } from './i18n.js';
import { matchToolbar } from './match-toolbar.js';

let switchFlowHandler = null;
let leaveGroupHandler = null;
let partyPollingHandler = null;

const trackedAudioContexts = new Set();
const trackedAudioElements = new Set();
const gameWindowListeners = [];
const gameIntervals = new Set();
let hasMountedGame = false;

let currentAudioVolume = (() => {
  try {
    const saved = parseFloat(localStorage.getItem('tfd_audio_volume'));
    return Number.isFinite(saved) ? Math.min(1, Math.max(0, saved)) : 1;
  } catch (e) {
    return 1;
  }
})();
let currentAudioMuted = (() => {
  try {
    return localStorage.getItem('tfd_audio_muted') === 'true';
  } catch (e) {
    return false;
  }
})();

export function getGameAudioState() {
  return { volume: currentAudioVolume, muted: currentAudioMuted };
}

export function setGameAudioState({ volume, muted } = {}) {
  if (volume !== undefined) {
    const num = Number(volume);
    if (Number.isFinite(num)) currentAudioVolume = Math.min(1, Math.max(0, num));
  }
  if (muted !== undefined) {
    currentAudioMuted = Boolean(muted);
  }
  try {
    localStorage.setItem('tfd_audio_volume', String(currentAudioVolume));
    localStorage.setItem('tfd_audio_muted', String(currentAudioMuted));
  } catch (e) {}

  const effectivelyMuted = currentAudioMuted || currentAudioVolume <= 0;
  trackedAudioElements.forEach((media) => {
    try {
      media.volume = currentAudioVolume;
      media.muted = effectivelyMuted;
    } catch (e) {}
  });

  if (document.body.classList.contains('in-game')) {
    trackedAudioContexts.forEach((ctx) => {
      if (!ctx || ctx.state === 'closed') return;
      try {
        if (effectivelyMuted) {
          const suspendFn = ctx.__tfdOrigSuspend || ctx.suspend.bind(ctx);
          suspendFn().catch(() => {});
        } else if (ctx.state === 'suspended') {
          const resumeFn = ctx.__tfdOrigResume || ctx.resume.bind(ctx);
          resumeFn().catch(() => {});
        }
      } catch (e) {}
    });
  }

  window.dispatchEvent(new CustomEvent('tfd-audio-change', {
    detail: { volume: currentAudioVolume, muted: effectivelyMuted }
  }));
}

const origWindowAddEventListener = window.addEventListener.bind(window);
const origWindowRemoveEventListener = window.removeEventListener.bind(window);
const origSetInterval = window.setInterval.bind(window);
const origClearInterval = window.clearInterval.bind(window);

(function installGameSandboxHooks() {
  // 1. Intercept Web Audio API (AudioContext / webkitAudioContext)
  ['AudioContext', 'webkitAudioContext'].forEach((ctxName) => {
    const OrigAudioContext = window[ctxName];
    if (!OrigAudioContext || OrigAudioContext.__tfdWrapped) return;

    const WrappedAudioContext = function (...args) {
      const ctx = new OrigAudioContext(...args);
      trackedAudioContexts.add(ctx);

      const origSuspend = ctx.suspend.bind(ctx);
      const origResume = ctx.resume.bind(ctx);
      ctx.__tfdOrigSuspend = origSuspend;
      ctx.__tfdOrigResume = origResume;

      ctx.resume = function () {
        if (!document.body.classList.contains('in-game') || currentAudioMuted || currentAudioVolume <= 0) {
          return origSuspend().catch(() => {});
        }
        return origResume();
      };

      ['createOscillator', 'createBufferSource'].forEach((method) => {
        if (typeof ctx[method] !== 'function') return;
        const origCreate = ctx[method].bind(ctx);
        ctx[method] = function (...createArgs) {
          const node = origCreate(...createArgs);
          const origStart = node.start.bind(node);
          node.start = function (...startArgs) {
            if (!document.body.classList.contains('in-game') || currentAudioMuted || currentAudioVolume <= 0) {
              origSuspend().catch(() => {});
              return;
            }
            return origStart(...startArgs);
          };
          return node;
        };
      });

      if (!document.body.classList.contains('in-game') || currentAudioMuted || currentAudioVolume <= 0) {
        origSuspend().catch(() => {});
      }
      return ctx;
    };

    WrappedAudioContext.prototype = OrigAudioContext.prototype;
    Object.setPrototypeOf(WrappedAudioContext, OrigAudioContext);
    WrappedAudioContext.__tfdWrapped = true;
    window[ctxName] = WrappedAudioContext;
  });

  // 2. Intercept HTMLMediaElement.prototype.play (<audio>, <video>, new Audio())
  if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype && !HTMLMediaElement.prototype.__tfdWrapped) {
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      trackedAudioElements.add(this);
      try {
        this.volume = currentAudioVolume;
        this.muted = currentAudioMuted || currentAudioVolume <= 0;
      } catch (e) {}
      if (!document.body.classList.contains('in-game')) {
        try { this.pause(); } catch (e) {}
        return Promise.resolve();
      }
      return origPlay.apply(this, args);
    };
    HTMLMediaElement.prototype.__tfdWrapped = true;
  }

  // 3. Track & guard window event listeners registered by game modules
  if (!window.addEventListener.__tfdWrapped) {
    const lobbyEventTypes = new Set(['tfd-language-change', 'languageChanged', 'tfd-auth-change', 'DOMContentLoaded']);
    window.addEventListener = function (type, listener, options) {
      if (!hasMountedGame || lobbyEventTypes.has(type) || typeof listener !== 'function') {
        return origWindowAddEventListener(type, listener, options);
      }
      const wrappedListener = function (event, ...rest) {
        if (!document.body.classList.contains('in-game')) return;
        if (event && event.target && typeof event.target.closest === 'function' && event.target.closest('.match-toolbar, .match-manual-modal, .match-state-modal')) {
          return;
        }
        return listener.call(this, event, ...rest);
      };
      gameWindowListeners.push({ type, listener: wrappedListener, origListener: listener, options });
      return origWindowAddEventListener(type, wrappedListener, options);
    };
    window.addEventListener.__tfdWrapped = true;

    window.removeEventListener = function (type, listener, options) {
      for (let i = gameWindowListeners.length - 1; i >= 0; i--) {
        const entry = gameWindowListeners[i];
        if (entry.type === type && (entry.origListener === listener || entry.listener === listener)) {
          gameWindowListeners.splice(i, 1);
          return origWindowRemoveEventListener(type, entry.listener, entry.options);
        }
      }
      return origWindowRemoveEventListener(type, listener, options);
    };
  }

  // 4. Track & guard setInterval timers created by game modules
  if (!window.setInterval.__tfdWrapped) {
    window.setInterval = function (fn, delay, ...args) {
      if (!hasMountedGame || typeof fn !== 'function') {
        return origSetInterval(fn, delay, ...args);
      }
      const id = origSetInterval((...cbArgs) => {
        if (id === state.partyPollTimer || id === state.tablesPollTimer) {
          return fn(...cbArgs);
        }
        if (!document.body.classList.contains('in-game')) {
          origClearInterval(id);
          gameIntervals.delete(id);
          return;
        }
        return fn(...cbArgs);
      }, delay, ...args);
      gameIntervals.add(id);
      return id;
    };
    window.setInterval.__tfdWrapped = true;

    window.clearInterval = function (id) {
      gameIntervals.delete(id);
      return origClearInterval(id);
    };
  }
})();

/**
 * Stop all active game audio, timers, sockets, and unmount game client UI
 */
export function unmountGameClient() {
  // 1. Pause/stop any active game simulation before calling module unmount
  if (window.game) {
    try {
      if (window.game.simulation) {
        if (typeof window.game.simulation.pause === 'function') window.game.simulation.pause();
        if (typeof window.game.simulation.stop === 'function') window.game.simulation.stop();
        if (window.game.simulation.time && typeof window.game.simulation.time.pause === 'function') {
          window.game.simulation.time.pause();
        }
      }
      if (typeof window.game.pauseSimulation === 'function') window.game.pauseSimulation();
    } catch (e) {}
  }

  // 2. Invoke unmountClient on registered game modules
  if (window.GameModules && typeof window.GameModules === 'object') {
    const seen = new Set();
    Object.values(window.GameModules).forEach((mod) => {
      if (mod && !seen.has(mod) && typeof mod.unmountClient === 'function') {
        seen.add(mod);
        try { mod.unmountClient(); } catch (e) {}
      }
    });
  }

  // 3. Stop boardgame.io client, sockets, and polling timers
  if (state.boardgameClient) {
    try { state.boardgameClient.stop(); } catch (e) {}
    state.boardgameClient = null;
  }
  ['__currentTTTSocket', '__currentMeijiSocket', '__currentSandboxSocket'].forEach((key) => {
    if (window[key]) {
      try { window[key].disconnect(); } catch (e) {}
      window[key] = null;
    }
  });
  ['__currentTTTPoll', '__meijiAutoSaveTimer'].forEach((key) => {
    if (window[key]) {
      origClearInterval(window[key]);
      window[key] = null;
    }
  });

  // 4. Clear any remaining game intervals (preserving lobby pollers)
  gameIntervals.forEach((id) => {
    if (id !== state.partyPollTimer && id !== state.tablesPollTimer) {
      origClearInterval(id);
      gameIntervals.delete(id);
    }
  });

  // 5. Remove window event listeners registered by the game
  while (gameWindowListeners.length > 0) {
    const entry = gameWindowListeners.pop();
    try { origWindowRemoveEventListener(entry.type, entry.listener, entry.options); } catch (e) {}
  }

  // 6. Pause and reset all HTML5 audio/video elements (including inside Shadow DOM)
  const container = el('boardMountContainer');
  if (container) {
    const shadowHost = container.querySelector('.game-shadow-host');
    const roots = [container, shadowHost && shadowHost.shadowRoot].filter(Boolean);
    roots.forEach((root) => {
      try {
        root.querySelectorAll('audio, video').forEach((media) => trackedAudioElements.add(media));
      } catch (e) {}
    });
  }
  trackedAudioElements.forEach((media) => {
    try {
      media.pause();
      media.currentTime = 0;
    } catch (e) {}
  });

  // 7. Suspend all Web Audio contexts and cancel any speech synthesis
  trackedAudioContexts.forEach((ctx) => {
    if (ctx && ctx.state !== 'closed') {
      const suspendFn = ctx.__tfdOrigSuspend || ctx.suspend.bind(ctx);
      try { suspendFn().catch(() => {}); } catch (e) {}
    }
  });
  if (typeof window.speechSynthesis !== 'undefined' && window.speechSynthesis) {
    try { window.speechSynthesis.cancel(); } catch (e) {}
  }

  // 8. Reset game-configured toolbar slots and clear board mount container DOM
  matchToolbar.bindAudioBridge({ getAudioState: getGameAudioState, setAudioState: setGameAudioState });
  matchToolbar.reset();
  if (container) {
    container.innerHTML = '';
  }
}

/**
 * Register callbacks to avoid circular dependencies
 */
export function registerMatchCallbacks({ switchFlow, leaveGroup, startPartyPolling }) {
  if (switchFlow) switchFlowHandler = switchFlow;
  if (leaveGroup) leaveGroupHandler = leaveGroup;
  if (startPartyPolling) partyPollingHandler = startPartyPolling;
}

/**
 * Enter active match and mount the game board
 * @param {object} matchConfig 
 */
export function enterMatch(matchConfig) {
  unmountGameClient();
  state.activeMatch = matchConfig;
  state.isMatchOver = false;
  const matchIdStr = matchConfig.matchID || matchConfig.matchId || '';
  try {
    localStorage.setItem('tfd_active_match', JSON.stringify(matchConfig));
    if (matchIdStr) {
      localStorage.setItem(`tfd_creds_${matchIdStr}`, JSON.stringify(matchConfig));
    }
  } catch (e) {}

  document.body.classList.add('in-game');
  trackedAudioContexts.forEach((ctx) => {
    if (ctx && ctx.state === 'suspended') {
      try { ctx.resume().catch(() => {}); } catch (e) {}
    }
  });
  const viewGame = el('viewGameFirst');
  const viewGroup = el('viewGroupFirst');
  const viewBoard = el('viewMatchBoard');

  if (viewGame) {
    viewGame.classList.remove('active');
    viewGame.classList.add('hidden');
  }
  if (viewGroup) {
    viewGroup.classList.remove('active');
    viewGroup.classList.add('hidden');
  }
  if (viewBoard) {
    viewBoard.classList.remove('hidden');
  }
  console.log(`[Match] Active match loaded: game="${matchConfig.gameName}", matchID="${matchIdStr}", playerID="${matchConfig.playerID}"`);

  // Sync match party & update Play Again button
  syncMatchParty(matchConfig);
  updatePlayAgainButton();

  checkActiveMatchBanner();
  mountGameClient(matchConfig);
}

/**
 * Exit full-screen match board and return to lobby
 */
export function exitToLobby() {
  document.body.classList.remove('in-game');
  unmountGameClient();
  if (state.currentParty && state.currentParty.code && state.currentParty.code.startsWith('M-')) {
    if (typeof leaveGroupHandler === 'function') {
      leaveGroupHandler();
    }
  }
  updatePlayAgainButton();
  const viewBoard = el('viewMatchBoard');
  if (viewBoard) viewBoard.classList.add('hidden');

  const targetFlow = state.currentParty && !state.currentParty.code.startsWith('M-') ? 'group' : (state.activeFlow || 'game');
  if (typeof switchFlowHandler === 'function') {
    switchFlowHandler(targetFlow);
  }
  checkActiveMatchBanner();
  if (typeof window.refreshTables === 'function') {
    window.refreshTables();
  }
}

/**
 * Check if there is a saved active match and display resume banner
 */
export function checkActiveMatchBanner() {
  const banner = el('activeMatchBanner');
  if (!banner) return;

  let activeMatch = state.activeMatch;
  if (!activeMatch) {
    try {
      const saved = localStorage.getItem('tfd_active_match');
      if (saved) activeMatch = JSON.parse(saved);
    } catch (e) {}
  }

  if (activeMatch && !document.body.classList.contains('in-game')) {
    const catalogId = activeMatch.catalogGameId || activeMatch.gameName;
    const game = state.games.find(g => g.id === catalogId);
    const gameTitle = activeMatch.gameTitle || (game ? game.name : catalogId);
    const matchIdVal = activeMatch.matchID || activeMatch.matchId || '';
    const matchShortId = matchIdVal ? matchIdVal.substring(0, 8) : '000';

    const isInParty = Boolean(state.currentParty && state.currentParty.code && !state.currentParty.code.startsWith('M-'));

    banner.innerHTML = `
      <div class="active-match-info">
        <span class="active-match-pulse"></span>
        <span>${escapeHtml(t('match.activeMatchBanner', { game: gameTitle, matchId: matchShortId }))}</span>
      </div>
      <div class="active-match-actions">
        <button class="btn-gold btn-sm active-banner-btn" onclick="resumeActiveMatch()">
          <i class="bi bi-play-fill"></i> ${escapeHtml(t('match.resumeMatch'))}
        </button>
        ${isInParty ? '' : `
        <button class="btn-secondary btn-sm active-banner-btn" onclick="abandonActiveMatch()">
          <i class="bi bi-x-lg"></i> ${escapeHtml(t('match.abandonMatch'))}
        </button>`}
      </div>
    `;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

/**
 * Resume active match from banner
 */
export function resumeActiveMatch(targetGameId, targetMatchId) {
  let activeMatch = state.activeMatch;
  if (!activeMatch) {
    try {
      const saved = localStorage.getItem('tfd_active_match');
      if (saved) activeMatch = JSON.parse(saved);
    } catch (e) {}
  }
  
  if (activeMatch && (!targetMatchId || activeMatch.matchID === targetMatchId || activeMatch.matchId === targetMatchId)) {
    enterMatch(activeMatch);
    return;
  }

  // If we have saved credentials for target match
  if (targetMatchId) {
    try {
      const credsKey = `tfd_creds_${targetMatchId}`;
      const savedCreds = localStorage.getItem(credsKey);
      if (savedCreds) {
        const parsed = JSON.parse(savedCreds);
        enterMatch(parsed);
        return;
      }
    } catch (e) {}
  }

  if (activeMatch) {
    enterMatch(activeMatch);
  } else {
    showToast('No active match credentials found to resume.', 'warning');
  }
}

/**
 * Abandon and clear active match
 */
export async function abandonActiveMatch() {
  let activeMatch = state.activeMatch;
  if (!activeMatch) {
    try {
      const saved = localStorage.getItem('tfd_active_match');
      if (saved) activeMatch = JSON.parse(saved);
    } catch (e) {}
  }

  // Immediately silence audio and unmount active game client before async network calls
  document.body.classList.remove('in-game');
  unmountGameClient();

  if (activeMatch) {
    const gameName = activeMatch.gameName || activeMatch.gameId;
    const matchID = activeMatch.matchID || activeMatch.matchId;
    const playerID = activeMatch.playerID !== undefined ? String(activeMatch.playerID) : null;
    const credentials = activeMatch.credentials;
    if (matchID) state.abandonedMatchId = String(matchID);

    // Send leave request to boardgame.io server
    if (gameName && matchID && playerID !== null && credentials) {
      try {
        await fetch(`/games/${gameName}/${matchID}/leave`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            playerID,
            credentials
          })
        });
      } catch (err) {
        console.warn('[MATCH-ABANDON] Failed to send leave request to server:', err.message);
      }
    }
  }

  // Leave match party room if currently in a match-synced group
  if (state.currentParty && state.currentParty.code && state.currentParty.code.startsWith('M-')) {
    try {
      const code = state.currentParty.code;
      const memberId = state.currentMember ? state.currentMember.id : null;
      if (code && memberId) {
        await fetch(`/api/groups/${code}/leave`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ memberId })
        });
      }
    } catch (e) {}
    state.currentParty = null;
    state.currentMember = null;
    try { sessionStorage.removeItem('tfd_party_code'); } catch (e) {}
  }

  state.activeMatch = null;
  state.isMatchOver = false;
  try {
    localStorage.removeItem('tfd_active_match');
  } catch (e) {}

  const viewBoard = el('viewMatchBoard');
  if (viewBoard) viewBoard.classList.add('hidden');

  const targetFlow = state.currentParty && !state.currentParty.code.startsWith('M-') ? 'group' : (state.activeFlow || 'game');
  if (typeof switchFlowHandler === 'function') {
    switchFlowHandler(targetFlow);
  }

  checkActiveMatchBanner();
  if (typeof window.refreshTables === 'function') {
    window.refreshTables();
  }
  showToast('Left active match.', 'info');
}

/**
 * Dynamically load game client assets and mount client onto board container
 * @param {object} matchConfig 
 */
export function mountGameClient(matchConfig) {
  const gameName = (matchConfig.gameName || (state.games[0] ? state.games[0].id : '')).toLowerCase();
  const container = el('boardMountContainer');
  if (!container || !gameName) return;
  hasMountedGame = true;
  container.innerHTML = '';

  // Create isolated Shadow DOM host
  const shadowHost = document.createElement('div');
  shadowHost.className = 'game-shadow-host';
  shadowHost.style.cssText = 'width: 100%; height: 100%; display: flex; flex-direction: column;';
  container.appendChild(shadowHost);

  const shadowRoot = shadowHost.attachShadow({ mode: 'open' });

  // 1. Reset all inherited CSS and theme properties from parent document
  const resetStyle = document.createElement('style');
  resetStyle.textContent = `
    :host {
      all: initial;
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      box-sizing: border-box;
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
  `;
  shadowRoot.appendChild(resetStyle);

  // 2. Load Bootstrap Icons inside the Shadow DOM for game icon support
  const iconStyle = document.createElement('link');
  iconStyle.rel = 'stylesheet';
  iconStyle.href = 'https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css';
  shadowRoot.appendChild(iconStyle);

  // 3. Load game-specific stylesheet strictly inside the Shadow DOM
  const gameStyle = document.createElement('link');
  gameStyle.rel = 'stylesheet';
  gameStyle.href = `/game_modules/${gameName}/style.css`;
  shadowRoot.appendChild(gameStyle);

  // 4. Create internal mount point for the game client (always scrollable so zoomed boards never clip)
  const mountRoot = document.createElement('div');
  mountRoot.className = 'game-mount-root';
  mountRoot.style.cssText = 'width: 100%; height: 100%; overflow: auto; display: flex; flex-direction: column;';
  shadowRoot.appendChild(mountRoot);

  matchToolbar.bindAudioBridge({ getAudioState: getGameAudioState, setAudioState: setGameAudioState });
  matchToolbar.reset();
  const catalogId = matchConfig.catalogGameId || matchConfig.gameName;
  const catalogGame = state.games.find((g) => g.id === catalogId || g.id === gameName);
  const userIsAdmin = isUserAdmin(state.currentUser) || Boolean(window.tfdNavbar && isUserAdmin(window.tfdNavbar.currentUser));
  if (catalogGame) {
    const resolveAsset = (p) => {
      if (!p || typeof p !== 'string') return p;
      if (/^(https?:)?\/\//i.test(p) || p.startsWith('/') || p.startsWith('data:')) return p;
      return `/game_modules/${gameName}/${p.replace(/^\.\//, '')}`;
    };

    let manifestLogo = { text: matchConfig.gameTitle || catalogGame.name, icon: catalogGame.icon || 'bi-dice-5' };
    if (typeof catalogGame.logo === 'string') {
      manifestLogo = { src: resolveAsset(catalogGame.logo), alt: catalogGame.name };
    } else if (catalogGame.logo && typeof catalogGame.logo === 'object') {
      manifestLogo = {
        ...catalogGame.logo,
        ...(catalogGame.logo.src ? { src: resolveAsset(catalogGame.logo.src) } : {}),
        alt: catalogGame.logo.alt || catalogGame.name
      };
    }

    let manifestManual = null;
    if (typeof catalogGame.manual === 'string') {
      manifestManual = { url: resolveAsset(catalogGame.manual), modal: true, title: `${catalogGame.name} Manual` };
    } else if (catalogGame.manual && typeof catalogGame.manual === 'object') {
      manifestManual = {
        ...catalogGame.manual,
        ...(catalogGame.manual.url ? { url: resolveAsset(catalogGame.manual.url) } : {})
      };
    }

    const manifestLinks = Array.isArray(catalogGame.links)
      ? catalogGame.links.map((link) => ({
          ...link,
          ...(link && link.url ? { url: resolveAsset(link.url) } : {})
        }))
      : [];

    const manifestDevTools = Array.isArray(catalogGame.devTools)
      ? catalogGame.devTools.map((tool) => ({
          label: tool.name || tool.label || 'Tool',
          icon: tool.icon || 'bi-tools',
          url: resolveAsset(tool.url),
          title: tool.description || tool.name
        }))
      : [];

    let manifestZoom = null;
    if (catalogGame.zoom !== false && catalogGame.zoom !== null) {
      const zCfg = (catalogGame.zoom && typeof catalogGame.zoom === 'object') ? catalogGame.zoom : {};
      const min = zCfg.min !== undefined ? Number(zCfg.min) : 0.5;
      const max = zCfg.max !== undefined ? Number(zCfg.max) : 2;
      const step = zCfg.step !== undefined ? Number(zCfg.step) : 0.01;
      const defaultVal = zCfg.default !== undefined ? Number(zCfg.default) : (zCfg.value !== undefined ? Number(zCfg.value) : 1);
      const applyDefaultZoom = (val) => {
        const clamped = Math.min(max, Math.max(min, Number(val) || defaultVal));
        Array.from(mountRoot.children).forEach((child) => {
          if (child && child.style) child.style.zoom = String(clamped);
        });
        matchToolbar.updateZoom(clamped);
      };
      manifestZoom = {
        min,
        max,
        step,
        value: defaultVal,
        defaultValue: defaultVal,
        onChange: applyDefaultZoom,
        onReset: () => applyDefaultZoom(defaultVal)
      };
    }

    matchToolbar.setDefaults({
      logo: manifestLogo,
      manual: manifestManual,
      links: manifestLinks,
      zoom: manifestZoom,
      audio: Boolean(catalogGame.audio),
      language: Boolean(catalogGame.language),
      saveLoad: Boolean(catalogGame.saveLoad),
      newGame: Boolean(catalogGame.newGame),
      onNewGame: () => {
        if (state.activeMatch) createDirectRematch(state.activeMatch);
      },
      devTools: manifestDevTools
    });
  }

  const enrichedConfig = {
    ...matchConfig,
    toolbar: matchToolbar,
    isAdmin: userIsAdmin
  };

  const doMount = () => {
    if (window.GameModules && window.GameModules[gameName] && typeof window.GameModules[gameName].mountClient === 'function') {
      window.GameModules[gameName].mountClient(mountRoot, enrichedConfig);
      return true;
    }
    return false;
  };

  if (!doMount()) {
    const scriptId = `script_game_${gameName}`;
    let script = document.getElementById(scriptId);
    if (!script) {
      script = document.createElement('script');
      script.id = scriptId;
      script.src = `/game_modules/${gameName}/client.js`;
      document.head.appendChild(script);
    }
    const onScriptLoaded = () => {
      if (!doMount()) {
        renderDefaultGamePlaceholder(mountRoot, matchConfig);
      }
    };
    script.onload = onScriptLoaded;
    script.onerror = onScriptLoaded;
  }
}

/**
 * Fallback game board placeholder UI
 */
export function renderDefaultGamePlaceholder(container, matchConfig) {
  container.innerHTML = `
    <div class="empty-state">
      <i class="bi bi-dice-5-fill"></i>
      <h3>${escapeHtml(matchConfig.gameName)} in progress</h3>
      <p>Match ID: ${matchConfig.matchID} | You are Player ${parseInt(matchConfig.playerID, 10) + 1}</p>
    </div>
  `;
}

/**
 * Sync match with party group for Play Again coordination
 * @param {object} [matchConfig]
 */
export async function syncMatchParty(matchConfig) {
  const cfg = matchConfig || state.activeMatch;
  if (!cfg) return;
  const matchId = cfg.matchID || cfg.matchId;

  // Preserve active party lounge rooms across matches, and avoid re-syncing the same match group
  if (state.currentParty && state.currentMember) {
    const isMatchGroup = state.currentParty.code && state.currentParty.code.startsWith('M-');
    if (!isMatchGroup || state.currentParty.matchId === matchId) return;
  }

  const gameId = cfg.catalogGameId || cfg.gameName || cfg.gameId || 'tic-tac-toe';
  const playerSeat = cfg.playerID !== undefined ? String(cfg.playerID) : '0';
  const memberName = cfg.playerName || getActivePlayerName(`Player ${parseInt(playerSeat, 10) + 1}`);
  const mode = cfg.mode || (cfg.setupData && cfg.setupData.mode) || 'normal';

  if (!matchId) return;

  try {
    const res = await fetch('/api/groups/sync-match', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        matchId,
        memberName,
        userId: state.currentUser ? state.currentUser.id : null,
        avatar: state.currentUser ? state.currentUser.avatar : null,
        gameId,
        setupData: cfg.setupData || { mode },
        playerSeat
      })
    });
    if (res.ok) {
      const data = await res.json();
      state.currentParty = data.group;
      state.currentMember = data.member;
      if (typeof partyPollingHandler === 'function') {
        partyPollingHandler();
      }
      updatePlayAgainButton();
    }
  } catch (e) {
    console.warn('[MATCH-SYNC] Could not sync match group:', e.message);
  }
}

/**
 * Handle Play Again / Rematch coordination
 */
export async function handlePlayAgain() {
  if (!state.currentParty || !state.currentMember) {
    const active = state.activeMatch || (localStorage.getItem('tfd_active_match') ? JSON.parse(localStorage.getItem('tfd_active_match')) : null);
    if (active) {
      await syncMatchParty(active);
    }
  }

  if (!state.currentParty || !state.currentMember) {
    // Direct rematch fallback if party API is unreachable
    const active = state.activeMatch || (localStorage.getItem('tfd_active_match') ? JSON.parse(localStorage.getItem('tfd_active_match')) : null);
    if (active) {
      showToast('Starting a new match...', 'info');
      await createDirectRematch(active);
      return;
    }
    showToast('Cannot request rematch: no active match data.', 'warning');
    return;
  }

  try {
    const res = await fetch(`/api/groups/${state.currentParty.code}/play-again`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberId: state.currentMember.id,
        isPlayAgain: true
      })
    });

    if (res.ok) {
      const data = await res.json();
      if (data.group) {
        state.currentParty = data.group;
        updatePlayAgainButton();

        const members = data.group.members || [];
        const voted = members.filter(m => m.playAgain).length;
        const total = members.length;

        // If all active players voted
        if (data.allPlayAgain || (total > 0 && voted >= total)) {
          if (data.group.matchId && state.activeMatch && data.group.matchId !== state.activeMatch.matchID) {
            showToast('All players ready! Starting new game...', 'success');
            await transitionToNewMatch(data.group);
          } else {
            // Provision new match and launch
            showToast('Everyone voted! Launching new game...', 'success');
            const catalogGameId = data.group.selectedGameId || (state.activeMatch && (state.activeMatch.catalogGameId || state.activeMatch.gameName)) || 'tic-tac-toe';
            const game = state.games.find(g => g.id === catalogGameId);
            const transportGameId = getTransportGameId(game || catalogGameId);
            const numPlayers = data.group.numPlayers || Math.max(members.length, (game && game.minPlayers) || 2);
            const baseSetup = buildMatchSetupData(game || catalogGameId, 'normal');
            const setupData = { ...baseSetup, ...(data.group.setupData || (state.activeMatch && state.activeMatch.setupData) || {}) };

            try {
              const createRes = await fetch(`/games/${transportGameId}/create`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ numPlayers, setupData })
              });
              if (createRes.ok) {
                const createData = await createRes.json();
                const launchRes = await fetch(`/api/groups/${data.group.code}/launch`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    memberId: state.currentMember.id,
                    matchId: createData.matchID,
                    isPlayAgain: true
                  })
                });
                const launchData = launchRes.ok ? await launchRes.json() : null;
                await transitionToNewMatch((launchData && launchData.group) || { ...data.group, matchId: createData.matchID });
              }
            } catch (createErr) {
              console.error('[PLAY AGAIN] Error creating match on client:', createErr.message);
            }
          }
        } else {
          showToast(`Play Again requested (${voted}/${total} players ready)`, 'info');
        }
      }
    } else {
      // If server process hasn't reloaded the route or group expired, fallback to direct table launch
      const active = state.activeMatch || (localStorage.getItem('tfd_active_match') ? JSON.parse(localStorage.getItem('tfd_active_match')) : null);
      if (active) {
        showToast('Restarting match...', 'info');
        await createDirectRematch(active);
        return;
      }
      throw new Error(`HTTP ${res.status}`);
    }
  } catch (err) {
    const active = state.activeMatch || (localStorage.getItem('tfd_active_match') ? JSON.parse(localStorage.getItem('tfd_active_match')) : null);
    if (active) {
      showToast('Restarting match...', 'info');
      await createDirectRematch(active);
      return;
    }
    showToast('Play again error: ' + err.message, 'error');
  }
}

/**
 * Direct rematch creation fallback (alternates first-player turn for 2 players)
 * @param {object} active 
 */
export async function createDirectRematch(active) {
  const catalogGameId = active.catalogGameId || active.gameName || 'tic-tac-toe';
  const game = state.games.find(g => g.id === catalogGameId);
  const transportGameId = getTransportGameId(game || catalogGameId);
  const mode = active.mode || (active.setupData && active.setupData.mode) || 'normal';
  const setupData = { ...buildMatchSetupData(game || catalogGameId, mode), ...(active.setupData || {}), mode };
  const isSolo = game && game.maxPlayers === 1;
  const numPlayers = isSolo ? 1 : (active.numPlayers || (game && game.minPlayers) || 2);
  const playerName = active.playerName || getActivePlayerName('Player 1');
  const prevSeat = active.playerID !== undefined ? String(active.playerID) : '0';
  const nextSeat = isSolo ? '0' : (prevSeat === '0' ? '1' : '0');

  try {
    const createRes = await fetch(`/games/${transportGameId}/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        numPlayers,
        setupData
      })
    });
    if (!createRes.ok) throw new Error('Failed to create match');
    const createData = await createRes.json();

    const joinRes = await fetch(`/games/${transportGameId}/${createData.matchID}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerID: nextSeat,
        playerName
      })
    });
    const joinData = await joinRes.json();

    enterMatch({
      gameName: transportGameId,
      catalogGameId: game ? game.id : catalogGameId,
      gameTitle: active.gameTitle || (game ? game.name : catalogGameId),
      matchID: createData.matchID,
      playerID: nextSeat,
      credentials: joinData.playerCredentials,
      playerName,
      mode,
      setupData
    });
  } catch (err) {
    showToast('Rematch error: ' + err.message, 'error');
  }
}

/**
 * Update the state and label of the Play Again button
 */
export function updatePlayAgainButton() {
  const btn = el('btnPlayAgain');
  const label = el('playAgainLabel');
  if (!btn || !label) return;

  // Only visible when there is NOT an active game (i.e. match has finished)
  if (!state.isMatchOver || !document.body.classList.contains('in-game')) {
    btn.classList.add('hidden');
    return;
  }

  btn.classList.remove('hidden');
  const members = (state.currentParty && state.currentParty.members) || [];
  const votedCount = members.filter(m => m.playAgain).length;
  const totalCount = Math.max(members.length, 1);
  const myMember = members.find(m => state.currentMember && m.id === state.currentMember.id);
  const iVoted = myMember && myMember.playAgain;

  if (iVoted) {
    btn.classList.add('voted');
    label.textContent = totalCount > 1 && votedCount < totalCount ?
      `${t('party.ready')} (${votedCount}/${totalCount})` :
      `${t('party.ready')} (${votedCount}/${totalCount})`;
  } else {
    btn.classList.remove('voted');
    label.textContent = votedCount > 0 ? `${t('match.playAgain')} (${votedCount}/${totalCount})` : t('match.playAgain');
  }
}

let transitioningMatchId = null;

/**
 * Transition current party into a newly launched match
 * @param {object} group 
 */
export async function transitionToNewMatch(group) {
  if (!group || !group.matchId || !state.currentMember) return;
  if (transitioningMatchId === group.matchId) return;
  if (state.activeMatch && state.activeMatch.matchID === group.matchId) return;
  transitioningMatchId = group.matchId;
  state.currentParty = group;

  // Use the seat assigned by groupManager.launchGame (which already alternates for 2-player rematches)
  const myMember = group.members && state.currentMember
    ? group.members.find(m => m.id === state.currentMember.id)
    : null;
  const myIndex = myMember ? group.members.indexOf(myMember) : -1;
  let playerID = myMember && myMember.playerSeat !== undefined
    ? String(myMember.playerSeat)
    : (myIndex >= 0 ? String(myIndex) : '0');

  const catalogGameId = group.selectedGameId || (state.activeMatch && (state.activeMatch.catalogGameId || state.activeMatch.gameName)) || 'tic-tac-toe';
  const game = state.games.find(g => g.id === catalogGameId);
  const transportGameId = getTransportGameId(game || catalogGameId);
  const playerName = state.currentMember ? state.currentMember.name : getActivePlayerName(`Player ${parseInt(playerID, 10) + 1}`);
  const mode = (group.setupData && group.setupData.mode) || (state.activeMatch && state.activeMatch.mode) || 'normal';
  const isPartyRoom = Boolean(group.code && !group.code.startsWith('M-'));
  const setupData = {
    ...buildMatchSetupData(game || catalogGameId, mode),
    ...(group.setupData || {}),
    ...(isPartyRoom ? { fromParty: true } : {})
  };

  // If we already have saved credentials for this match (e.g. after a page refresh), reuse them directly!
  let savedCreds = null;
  try {
    const rawActive = localStorage.getItem('tfd_active_match');
    if (rawActive) {
      const parsed = JSON.parse(rawActive);
      const savedId = parsed && (parsed.matchID || parsed.matchId);
      if (savedId === group.matchId && parsed.credentials) {
        savedCreds = parsed;
      }
    }
    if (!savedCreds) {
      const rawByMatch = localStorage.getItem(`tfd_creds_${group.matchId}`);
      if (rawByMatch) {
        const parsed = JSON.parse(rawByMatch);
        if (parsed && parsed.credentials) savedCreds = parsed;
      }
    }
  } catch (e) {}

  if (savedCreds) {
    enterMatch({
      gameName: transportGameId,
      catalogGameId: game ? game.id : catalogGameId,
      gameTitle: game ? game.name : catalogGameId,
      matchID: group.matchId,
      playerID: String(savedCreds.playerID !== undefined ? savedCreds.playerID : playerID),
      credentials: savedCreds.credentials,
      playerName: savedCreds.playerName || playerName,
      mode: savedCreds.mode || mode,
      setupData: { ...setupData, ...(savedCreds.setupData || {}) }
    });
    updatePlayAgainButton();
    if (transitioningMatchId === group.matchId) transitioningMatchId = null;
    return;
  }

  try {
    let joinRes = await fetch(`/games/${transportGameId}/${group.matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerID,
        playerName
      })
    });

    let assignedSeat = playerID;
    let credentials = '';

    if (joinRes.ok) {
      const joinData = await joinRes.json();
      credentials = joinData.playerCredentials;
      assignedSeat = joinData.playerID !== undefined ? String(joinData.playerID) : playerID;
    } else if (joinRes.status === 409) {
      if (state.activeMatch && state.activeMatch.matchID === group.matchId && state.activeMatch.credentials) {
        credentials = state.activeMatch.credentials;
        assignedSeat = state.activeMatch.playerID;
      } else {
        // Seat already claimed -> find any open seat in the match
        const totalSeats = group.numPlayers || Math.max((group.members && group.members.length) || 2, (game && game.minPlayers) || 2);
        for (let s = 0; s < totalSeats; s++) {
          const altSeat = String(s);
          if (altSeat === playerID) continue;
          const retryRes = await fetch(`/games/${transportGameId}/${group.matchId}/join`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ playerID: altSeat, playerName })
          });
          if (retryRes.ok) {
            const retryData = await retryRes.json();
            credentials = retryData.playerCredentials;
            assignedSeat = retryData.playerID !== undefined ? String(retryData.playerID) : altSeat;
            break;
          }
        }
      }
    }

    if (!credentials) {
      console.warn(`[PARTY TRANSITION] Could not acquire credentials for match ${group.matchId}; skipping mount`);
      return;
    }

    showToast('Starting new match!', 'success');
    enterMatch({
      gameName: transportGameId,
      catalogGameId: game ? game.id : catalogGameId,
      gameTitle: game ? game.name : catalogGameId,
      matchID: group.matchId,
      playerID: assignedSeat,
      credentials,
      playerName,
      mode,
      setupData
    });
    updatePlayAgainButton();
  } catch (err) {
    console.error('[PLAY AGAIN] Transition error:', err.message);
  } finally {
    if (transitioningMatchId === group.matchId) {
      transitioningMatchId = null;
    }
  }
}
