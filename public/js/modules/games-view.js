/**
 * The Flying Dutchmen - Games Catalog & Quick Match Flow
 */

import {
  state,
  el,
  escapeHtml,
  promptForName,
  showToast,
  isUserAdmin,
  isSinglePlayerGame,
  getTransportGameId,
  getSelectedGameOptions,
  buildMatchSetupData,
  matchesCatalogGame,
  resolveGameLogoSrc
} from './state.js';
import { refreshTables } from './tables-modals.js';
import { enterMatch, abandonActiveMatch } from './match-manager.js';
import { t } from './i18n.js';

/**
 * Load list of available games from the backend
 * @param {boolean | null} [isAdmin]
 */
export async function loadGamesCatalog(isAdmin = null) {
  try {
    const userIsAdmin = isAdmin !== null ? Boolean(isAdmin) : isUserAdmin(state.currentUser);
    const url = userIsAdmin ? '/api/games?admin=true' : '/api/games';
    const res = await fetch(url);
    const data = await res.json();
    state.serverIsAdmin = Boolean(data.isAdmin);
    state.games = data.games || [];
    if (!state.selectedGameId || !state.games.some(g => g.id === state.selectedGameId)) {
      state.selectedGameId = state.games.length > 0 ? state.games[0].id : null;
    }
    renderGamesCatalog();
  } catch (err) {
    showToast('Failed to load games catalog', 'error');
  }
}

/**
 * Select a specific game mode for a game
 * @param {string} gameId 
 * @param {string} modeId 
 */
export function selectGameMode(gameId, modeId) {
  state.selectedGameMode[gameId] = modeId;
  const game = state.games.find(g => g.id === gameId);
  const modes = (game && game.modes) || [];
  modes.forEach(m => {
    const optEl = el(`modeOpt_${m.id}_${gameId}`);
    if (optEl) {
      if (m.id === modeId) {
        optEl.classList.add('active');
      } else {
        optEl.classList.remove('active');
      }
    }
  });
}

/**
 * Toggle a boolean game option for a game
 * @param {string} gameId
 * @param {string} optionId
 * @param {boolean} checked
 */
export function toggleGameOption(gameId, optionId, checked) {
  if (!state.selectedGameOptions[gameId]) {
    state.selectedGameOptions[gameId] = getSelectedGameOptions(gameId);
  }
  state.selectedGameOptions[gameId][optionId] = Boolean(checked);
  const optEl = el(`gameOpt_${optionId}_${gameId}`);
  if (optEl) {
    optEl.classList.toggle('active', Boolean(checked));
  }
}

/**
 * Select player count for a game
 * @param {string} gameId 
 * @param {number} count 
 */
export function selectPlayerCount(gameId, count) {
  state.selectedPlayerCount[gameId] = count;
}

/**
 * Render games catalog cards grid
 */
export function renderGamesCatalog() {
  const grid = el('gamesGrid');
  if (!grid) return;

  if (state.games.length === 0) {
    grid.innerHTML = `<div class="empty-state"><p>No games installed.</p></div>`;
    return;
  }

  grid.innerHTML = state.games.map(game => {
    let playerCounts = game.playerCounts || (game.minPlayers ? [game.minPlayers] : [2]);
    if (!playerCounts || playerCounts.length === 0) playerCounts = [2];
    const selectedPlayerCount = state.selectedPlayerCount[game.id] || playerCounts[0];
    const isSinglePlayer = isSinglePlayerGame(game);

    const playerSelectHtml = playerCounts.length > 1 ? `
      <div class="player-select-wrapper">
        <label for="playerCountSelect_${game.id}"><i class="bi bi-people"></i></label>
        <select class="player-count-select" id="playerCountSelect_${game.id}" onchange="selectPlayerCount('${game.id}', parseInt(this.value, 10))">
          ${playerCounts.map(n => `<option value="${n}" ${n === selectedPlayerCount ? 'selected' : ''}>${t('catalog.playersCountOption', { count: n })}</option>`).join('')}
        </select>
      </div>
    ` : `<span class="game-players-badge"><i class="bi bi-person"></i> ${playerCounts[0] === 1 ? t('catalog.singlePlayer', { defaultValue: '1 Player' }) : t('catalog.playersCount', { count: playerCounts[0] })}</span>`;

    let modes = game.modes || [];
    const options = Array.isArray(game.options) ? game.options : [];
    const defaultMode = (modes.find(m => m.isDefault) || modes[0] || {}).id || 'normal';
    const selectedMode = state.selectedGameMode[game.id] || defaultMode;
    const selectedOpts = getSelectedGameOptions(game);

    const modeSelectorHtml = options.length > 0 ? `
      <div class="mode-options-grid">
        ${options.map(opt => {
          const isChecked = Boolean(selectedOpts[opt.id]);
          const optTitle = t(`catalog.options.${opt.id}`, { defaultValue: opt.name });
          return `
            <label class="mode-option-card ${isChecked ? 'active' : ''}" id="gameOpt_${opt.id}_${game.id}">
              <div class="mode-radio-row" style="margin-bottom: ${opt.description ? '0.3rem' : '0'};">
                <input type="checkbox" name="gameOpt_${game.id}_${escapeHtml(opt.id)}" value="${escapeHtml(opt.id)}" ${isChecked ? 'checked' : ''} onchange="toggleGameOption('${game.id}', '${opt.id}', this.checked)">
                <span class="mode-title">${escapeHtml(optTitle)}</span>
              </div>
              ${opt.description ? `<p class="mode-desc">${escapeHtml(opt.description)}</p>` : ''}
            </label>
          `;
        }).join('')}
      </div>
    ` : modes.length > 0 ? `
      <div class="mode-options-grid">
        ${modes.map(mode => {
          const modeTitle = t(`catalog.modes.${mode.id}`, { defaultValue: mode.name });
          return `
            <label class=" ${selectedMode === mode.id ? 'active' : ''}" id="modeOpt_${mode.id}_${game.id}">
              <div class="mode-radio-row">
                <input type="radio" name="gameMode_${game.id}" value="${escapeHtml(mode.id)}" ${selectedMode === mode.id ? 'checked' : ''} onchange="selectGameMode('${game.id}', '${mode.id}')">
                <span class="mode-title">${escapeHtml(modeTitle)}</span>
              </div>
              ${mode.description ? `<p class="mode-desc">${escapeHtml(mode.description)}</p>` : ''}
            </label>
          `;
        }).join('')}
      </div>
    ` : '';

    const gameDesc = t(`catalog.descriptions.${game.id}`, { defaultValue: game.description });
    const adminBadgeHtml = (game.enabled === false) ? `
      <span class="game-admin-badge" title="${game.isPublishedSandbox ? 'Published Sandbox (Admin Only)' : 'Hidden from regular users via games.config.json'}">
        <i class="bi bi-shield-lock-fill"></i> Admin Only${game.isPublishedSandbox ? ' • Published Sandbox' : ''}
      </span>
    ` : '';

    const devToolsHtml = (game.devTools && game.devTools.length > 0) ? `
      <div class="card-devtools-section">
        <div class="card-devtools-header">
          <span class="devtools-header-title"><i class="bi bi-tools"></i> ${t('catalog.devTools', { defaultValue: 'Admin Dev & Test Tools' })}</span>
          <span class="devtools-badge"><i class="bi bi-shield-fill"></i> Admin</span>
        </div>
        <div class="card-devtools-grid">
          ${game.devTools.map(tool => {
            const icon = tool.icon || 'bi-play-circle-fill';
            const badge = tool.badge ? `<span class="devtool-pill">${escapeHtml(tool.badge)}</span>` : '';
            const targetAttr = (tool.url && !tool.url.startsWith('javascript:')) ? 'target="_blank" rel="noopener"' : '';
            return `
              <a href="${escapeHtml(tool.url || '#')}" ${targetAttr} class="devtool-btn" title="${escapeHtml(tool.description || tool.name)}">
                <div class="devtool-content-left">
                  <div class="devtool-icon-wrapper">
                    <i class="bi ${escapeHtml(icon)}"></i>
                  </div>
                  <div class="devtool-text-group">
                    <span class="devtool-title">${escapeHtml(tool.name)}</span>
                    ${tool.description ? `<span class="devtool-desc">${escapeHtml(tool.description)}</span>` : ''}
                  </div>
                </div>
                <div class="devtool-meta">
                  ${badge}
                  <i class="bi bi-arrow-up-right-circle-fill devtool-icon-ext"></i>
                </div>
              </a>
            `;
          }).join('')}
        </div>
      </div>
    ` : '';

    const playBtnLabel = isSinglePlayer ? t('catalog.playGame', { defaultValue: 'Play Game' }) : t('catalog.quickMatch');
    const playBtnIcon = isSinglePlayer ? 'bi-play-fill' : 'bi-lightning-charge-fill';

    const tablesSectionHtml = isSinglePlayer ? '' : `
      <div class="card-tables-section hidden" id="tablesSection_${game.id}">
        <div class="card-tables-header">
          <span>${t('catalog.openTables')}</span>
          <button class="btn-refresh-sm" onclick="refreshTables('${game.id}')" title="${t('common.refresh', { defaultValue: 'Refresh' })}">
            <i class="bi bi-arrow-clockwise"></i> ${t('common.refresh', { defaultValue: 'Refresh' })}
          </button>
        </div>
        <div class="card-tables-list" id="tablesList_${game.id}"></div>
      </div>
    `;

    const logoSrc = resolveGameLogoSrc(game);
    const titleHtml = logoSrc
      ? `<img src="${escapeHtml(logoSrc)}" alt="${escapeHtml(game.name)}" class="game-card-logo">`
      : `<h3 class="game-card-title">${escapeHtml(game.name)}</h3>`;

    return `
      <div class="game-card consolidated-card" id="gameCard_${game.id}">
        <div class="game-card-header">
          <div class="game-title-group">
            ${titleHtml}
            ${adminBadgeHtml}
          </div>
          ${playerSelectHtml}
        </div>

        <p class="game-card-desc">${escapeHtml(gameDesc)}</p>

        ${modeSelectorHtml}

        <div class="game-card-actions">
          <button class="btn-primary w-100" onclick="handleQuickMatch('${game.id}')">
            <i class="bi ${playBtnIcon}"></i> ${playBtnLabel}
          </button>
        </div>

        ${tablesSectionHtml}

        ${devToolsHtml}

      </div>
    `;
  }).join('');

  // Fetch open tables for all multiplayer games
  state.games.forEach(g => {
    if (!isSinglePlayerGame(g)) {
      refreshTables(g.id);
    }
  });
}

/**
 * Focus / select a specific game
 * @param {string} gameId 
 */
export function selectGame(gameId) {
  state.selectedGameId = gameId;
  const game = state.games.find(g => g.id === gameId);
  if (!isSinglePlayerGame(game)) {
    refreshTables(gameId);
  }
}

/**
 * Quick Match matchmaking handler:
 * Finds unfilled table with matching options or creates one automatically.
 * @param {string} [targetGameId]
 */
export async function handleQuickMatch(targetGameId) {
  const gameId = targetGameId || state.selectedGameId || (state.games[0] && state.games[0].id);
  const game = state.games.find(g => g.id === gameId);
  if (!game) return;

  const playerName = promptForName();
  if (!playerName) return;

  const modes = game.modes || [];
  const options = Array.isArray(game.options) ? game.options : [];
  const defaultMode = (modes.find(m => m.isDefault) || modes[0] || {}).id || 'normal';
  const selectedMode = (state.selectedGameMode && state.selectedGameMode[game.id]) || defaultMode;
  const selectedOptions = getSelectedGameOptions(game);

  const selectElem = el(`playerCountSelect_${game.id}`);
  const numPlayers = selectElem ? parseInt(selectElem.value, 10) : (state.selectedPlayerCount && state.selectedPlayerCount[game.id]) || (game.playerCounts ? game.playerCounts[0] : (game.minPlayers || 2));

  const modeObj = modes.find(m => m.id === selectedMode);
  const activeOptionLabels = options.filter(o => selectedOptions[o.id]).map(o => o.name.split(' (')[0]);
  const modeLabel = options.length > 0
    ? (activeOptionLabels.length > 0 ? activeOptionLabels.join(', ') : 'Standard')
    : (modeObj ? modeObj.name : selectedMode);

  // 1. If player already has an active match for this game, resume it directly!
  let activeMatch = state.activeMatch;
  if (!activeMatch) {
    try {
      const saved = localStorage.getItem('tfd_active_match');
      if (saved) activeMatch = JSON.parse(saved);
    } catch (e) {}
  }

  if (activeMatch && activeMatch.gameName === game.id && !state.isMatchOver) {
    showToast(`Resuming your active ${game.name} match...`, 'info');
    enterMatch(activeMatch);
    return;
  }

  // If user had an active match for a different game, abandon it cleanly first
  if (activeMatch && (activeMatch.matchID || activeMatch.matchId)) {
    await abandonActiveMatch();
  }

  const isSingle = isSinglePlayerGame(game);
  if (isSingle) {
    showToast(`Starting ${game.name} (${modeLabel})...`, 'info');
  } else {
    showToast(`Searching for open ${game.name} match (${modeLabel}, ${numPlayers}P)...`, 'info');
  }

  const transportGameId = getTransportGameId(game);
  const setupData = buildMatchSetupData(game, selectedMode, selectedOptions);

  try {
    const res = await fetch(`/games/${transportGameId}`);
    const data = await res.json();
    const matches = data.matches || [];

    // Find match with open seat that matches chosen options (mode/options, player count, publishedSandboxId)
    for (const m of matches) {
      if (m.gameover) continue;
      if (!matchesCatalogGame(m, game)) continue;

      const matchMode = (m.setupData && m.setupData.mode) || 'normal';
      if (options.length > 0) {
        const sameOptions = options.every(o => Boolean(m.setupData && m.setupData[o.id]) === Boolean(selectedOptions[o.id]));
        if (!sameOptions) continue;
      } else if (matchMode !== selectedMode) {
        continue;
      }

      const totalSeats = (m.players || []).length;
      if (totalSeats !== numPlayers) continue;

      // Don't join a table where this player is already registered
      if ((m.players || []).some(p => p && p.name === playerName)) continue;

      // Don't join a dead table where all existing players are disconnected and older than 5 minutes
      const hasConnectedPlayer = (m.players || []).some(p => p && p.name && p.isConnected);
      const matchAge = Date.now() - (m.updatedAt || m.createdAt || Date.now());
      if (!hasConnectedPlayer && matchAge > 5 * 60 * 1000) continue;

      const openSlot = (m.players || []).findIndex(p => !p.name);
      if (openSlot !== -1) {
        // Join this match!
        const joinRes = await fetch(`/games/${transportGameId}/${m.matchID}/join`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            playerID: String(openSlot),
            playerName
          })
        });
        if (joinRes.ok) {
          const joinData = await joinRes.json();
          showToast(`Joined open match #${m.matchID.substring(0, 8)}!`, 'success');
          enterMatch({
            gameName: transportGameId,
            catalogGameId: game.id,
            gameTitle: game.name,
            matchID: m.matchID,
            playerID: String(openSlot),
            credentials: joinData.playerCredentials,
            playerName,
            mode: matchMode,
            setupData: m.setupData || setupData
          });
          return;
        }
      }
    }

    // No open table found with matching options -> Create one automatically!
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

    // Join as player 0
    const joinRes = await fetch(`/games/${transportGameId}/${createData.matchID}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerID: '0',
        playerName
      })
    });
    if (!joinRes.ok) throw new Error('Failed to join match');
    const joinData = await joinRes.json();

    const startMsg = isSingle
      ? `Starting ${game.name} #${createData.matchID.substring(0, 8)}...`
      : `Created new table #${createData.matchID.substring(0, 8)}. Waiting for opponent...`;
    showToast(startMsg, 'info');
    enterMatch({
      gameName: transportGameId,
      catalogGameId: game.id,
      gameTitle: game.name,
      matchID: createData.matchID,
      playerID: '0',
      credentials: joinData.playerCredentials,
      playerName,
      mode: selectedMode,
      setupData
    });
  } catch (err) {
    showToast('Quick match error: ' + err.message, 'error');
  }
}
