/**
 * The Flying Dutchmen - Party Lounge (Group-First Flow)
 */

import {
  state,
  el,
  escapeHtml,
  showToast,
  isSinglePlayerGame,
  getActivePlayerName,
  saveGuestName,
  getTransportGameId,
  getSelectedGameOptions,
  buildMatchSetupData,
  resolveGameLogoSrc
} from './state.js';
import { enterMatch, updatePlayAgainButton, transitionToNewMatch, abandonActiveMatch, checkActiveMatchBanner } from './match-manager.js';
import { t, getLanguage } from './i18n.js';

let lastPartyGridSignature = '';
let hostConfigSeq = 0;
let renameDebounceTimer = null;
let pendingRenameName = null;

window.addEventListener('tfd-player-name-change', (e) => {
  const nextName = (e && e.detail && e.detail.name ? String(e.detail.name) : '').trim();
  if (!nextName || !state.currentParty || !state.currentMember) return;
  if (state.currentMember.name === nextName && pendingRenameName === null) return;

  pendingRenameName = nextName;
  state.currentMember = { ...state.currentMember, name: nextName };
  if (Array.isArray(state.currentParty.members)) {
    state.currentParty = {
      ...state.currentParty,
      members: state.currentParty.members.map(m => (
        m.id === state.currentMember.id ? { ...m, name: nextName } : m
      ))
    };
  }
  savePartySession(state.currentParty, state.currentMember);
  renderActiveParty();

  if (renameDebounceTimer) clearTimeout(renameDebounceTimer);
  const code = state.currentParty.code;
  const memberId = state.currentMember.id;
  renameDebounceTimer = setTimeout(async () => {
    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(code)}/rename`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId, name: nextName })
      });
      if (res.ok && pendingRenameName === nextName) {
        const data = await res.json();
        if (data && data.group && state.currentParty && state.currentParty.code === code) {
          state.currentParty = data.group;
          const me = data.group.members.find(m => m.id === memberId);
          if (me) {
            state.currentMember = me;
            savePartySession(data.group, me);
          }
          renderActiveParty();
        }
      }
    } catch (err) {
      console.warn('[PARTY RENAME] Failed to sync display name:', err.message);
    } finally {
      if (pendingRenameName === nextName) pendingRenameName = null;
    }
  }, 250);
});

/**
 * Resolve valid player counts and current party configuration for a game
 * @param {object | null} game
 * @param {object | null} party
 */
function getPartyGameConfig(game, party) {
  let playerCounts = (game && Array.isArray(game.playerCounts) && game.playerCounts.length > 0)
    ? game.playerCounts.map(Number).filter(n => Number.isInteger(n) && n > 0)
    : [(game && game.minPlayers) || 2];
  if (playerCounts.length === 0) playerCounts = [2];

  const memberCount = (party && Array.isArray(party.members) && party.members.length) || 1;
  const savedNum = party && Number(party.numPlayers);
  const numPlayers = playerCounts.includes(savedNum)
    ? savedNum
    : (playerCounts.find(n => n >= memberCount) || playerCounts[0]);

  const modes = (game && Array.isArray(game.modes)) ? game.modes : [];
  const options = (game && Array.isArray(game.options)) ? game.options : [];
  const defaultMode = (modes.find(m => m.isDefault) || modes[0] || {}).id || 'normal';
  const savedSetup = (party && party.setupData && typeof party.setupData === 'object') ? party.setupData : {};
  const mode = (savedSetup.mode && modes.some(m => m.id === savedSetup.mode)) ? savedSetup.mode : defaultMode;

  const selectedOptions = {};
  options.forEach(opt => {
    selectedOptions[opt.id] = opt.id in savedSetup ? Boolean(savedSetup[opt.id]) : Boolean(opt.default);
  });

  return { playerCounts, numPlayers, modes, options, mode, selectedOptions };
}

/**
 * Render Quick-Match-style game cards grid below the Party Panel (visible for host)
 * @param {boolean} isHost
 */
function renderPartyGamesGrid(isHost) {
  const grid = el('partyGamesGrid');
  if (!grid) return;

  if (!isHost || !state.currentParty) {
    grid.style.display = 'none';
    if (lastPartyGridSignature !== '') {
      grid.innerHTML = '';
      lastPartyGridSignature = '';
    }
    return;
  }

  grid.style.display = '';
  const multiplayerGames = state.games.filter(g => !isSinglePlayerGame(g));
  const selectedGameId = state.currentParty.selectedGameId || (multiplayerGames[0] ? multiplayerGames[0].id : '');

  const sig = JSON.stringify({
    selectedGameId,
    numPlayers: state.currentParty.numPlayers || null,
    setupData: state.currentParty.setupData || null,
    memberCount: state.currentParty.members ? state.currentParty.members.length : 1,
    gameIds: multiplayerGames.map(g => g.id),
    lang: getLanguage()
  });

  if (sig === lastPartyGridSignature) return;
  lastPartyGridSignature = sig;

  if (multiplayerGames.length === 0) {
    grid.innerHTML = `<div class="empty-state"><p>No multiplayer games available.</p></div>`;
    return;
  }

  grid.innerHTML = multiplayerGames.map(game => {
    const isSelected = game.id === selectedGameId;
    const cardPartyCtx = isSelected
      ? state.currentParty
      : {
          members: state.currentParty.members,
          numPlayers: state.selectedPlayerCount && state.selectedPlayerCount[game.id],
          setupData: buildMatchSetupData(
            game,
            state.selectedGameMode && state.selectedGameMode[game.id],
            getSelectedGameOptions(game)
          )
        };
    const cfg = getPartyGameConfig(game, cardPartyCtx);

    const playerSelectHtml = cfg.playerCounts.length > 1 ? `
      <div class="player-select-wrapper">
        <label for="partyPlayerCount_${game.id}"><i class="bi bi-people"></i></label>
        <select class="player-count-select" id="partyPlayerCount_${game.id}" onchange="handleHostOptionsChange('${game.id}')">
          ${cfg.playerCounts.map(n => `<option value="${n}" ${n === cfg.numPlayers ? 'selected' : ''}>${t('catalog.playersCountOption', { count: n })}</option>`).join('')}
        </select>
      </div>
    ` : `<span class="game-players-badge"><i class="bi bi-people"></i> ${t('catalog.playersCount', { count: cfg.playerCounts[0] })}</span>`;

    const modeSelectorHtml = cfg.options.length > 0 ? `
      <div class="mode-options-grid">
        ${cfg.options.map(opt => {
          const isChecked = Boolean(cfg.selectedOptions[opt.id]);
          const optTitle = t(`catalog.options.${opt.id}`, { defaultValue: opt.name });
          return `
            <label class="mode-option-card ${isChecked ? 'active' : ''}">
              <div class="mode-radio-row" style="margin-bottom: ${opt.description ? '0.3rem' : '0'};">
                <input type="checkbox" name="partyGameOpt_${escapeHtml(game.id)}_${escapeHtml(opt.id)}" value="${escapeHtml(opt.id)}" ${isChecked ? 'checked' : ''} onchange="handleHostOptionsChange('${game.id}')">
                <span class="mode-title">${escapeHtml(optTitle)}</span>
              </div>
              ${opt.description ? `<p class="mode-desc">${escapeHtml(opt.description)}</p>` : ''}
            </label>
          `;
        }).join('')}
      </div>
    ` : cfg.modes.length > 0 ? `
      <div class="mode-options-grid">
        ${cfg.modes.map(mode => {
          const isActiveMode = cfg.mode === mode.id;
          const modeTitle = t(`catalog.modes.${mode.id}`, { defaultValue: mode.name });
          return `
            <label class="mode-option-card ${isActiveMode ? 'active' : ''}">
              <div class="mode-radio-row">
                <input type="radio" name="partyGameMode_${escapeHtml(game.id)}" value="${escapeHtml(mode.id)}" ${isActiveMode ? 'checked' : ''} onchange="handleHostOptionsChange('${game.id}')">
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
    const selectedBadgeHtml = isSelected ? `
      <span class="party-selected-badge">
        <i class="bi bi-check-circle-fill"></i> Selected
      </span>
    ` : '';

    const actionBtnHtml = isSelected
      ? `<button type="button" class="btn-secondary btn-party-selected w-100" disabled>
           <i class="bi bi-check-circle-fill"></i> Selected Game
         </button>`
      : `<button type="button" class="btn-primary w-100" onclick="handleHostGameChange('${game.id}')">
           <i class="bi bi-check2-circle"></i> Select Game
         </button>`;

    const logoSrc = resolveGameLogoSrc(game);
    const titleHtml = logoSrc
      ? `<img src="${escapeHtml(logoSrc)}" alt="${escapeHtml(game.name)}" class="game-card-logo">`
      : `<h3 class="game-card-title">${escapeHtml(game.name)}</h3>`;

    return `
      <div class="game-card consolidated-card party-game-card ${isSelected ? 'party-card-selected' : ''}" id="partyGameCard_${game.id}">
        <div class="game-card-header">
          <div class="game-title-group">
            ${titleHtml}
            ${selectedBadgeHtml}
            ${adminBadgeHtml}
          </div>
          ${playerSelectHtml}
        </div>

        <p class="game-card-desc">${escapeHtml(gameDesc)}</p>

        ${modeSelectorHtml}

        <div class="game-card-actions">
          ${actionBtnHtml}
        </div>
      </div>
    `;
  }).join('');
}

/**
 * Persist active party session to localStorage
 * @param {object} group 
 * @param {object} member 
 */
export function savePartySession(group, member) {
  if (!group || !member || (group.code && group.code.startsWith('M-'))) return;
  try {
    localStorage.setItem('tfd_party_session', JSON.stringify({
      code: group.code,
      memberId: member.id,
      member: member
    }));
  } catch (e) {}
}

/**
 * Clear party session from localStorage
 */
export function clearPartySession() {
  try {
    localStorage.removeItem('tfd_party_session');
  } catch (e) {}
}

/**
 * Restore party session from localStorage on app load
 * @param {function} [onFlowSwitch]
 */
export async function restorePartySession(onFlowSwitch) {
  try {
    const raw = localStorage.getItem('tfd_party_session');
    if (!raw) return;
    const session = JSON.parse(raw);
    if (!session || !session.code || !session.memberId) {
      clearPartySession();
      return;
    }

    const res = await fetch(`/api/groups/${encodeURIComponent(session.code)}`);
    if (!res.ok) {
      clearPartySession();
      return;
    }

    const data = await res.json();
    const group = data.group;
    if (!group) {
      clearPartySession();
      return;
    }

    const member = group.members.find(m => m.id === session.memberId);
    if (!member) {
      clearPartySession();
      return;
    }

    state.currentParty = group;
    state.currentMember = member;
    savePartySession(group, member);

    if (typeof onFlowSwitch === 'function') {
      onFlowSwitch('group');
    }
    renderPartyGameOptions();
    renderActiveParty();
    startPartyPolling();
  } catch (err) {
    console.error('[PARTY RESTORE] Error restoring party session:', err);
    clearPartySession();
  }
}

/**
 * Refresh party game cards grid and selected game banner
 */
export function renderPartyGameOptions() {
  lastPartyGridSignature = '';
  const isHost = Boolean(state.currentMember && state.currentMember.isHost);
  renderPartyGamesGrid(isHost);
  updatePartyGamePreview();
}

/**
 * Update Selected Game Banner inside the Party Panel
 */
export function updatePartyGamePreview() {
  const multiplayerGames = state.games.filter(g => !isSinglePlayerGame(g));
  const gameId = (state.currentParty && state.currentParty.selectedGameId)
    || (multiplayerGames[0] ? multiplayerGames[0].id : (state.games[0] ? state.games[0].id : null));
  const game = state.games.find(g => g.id === gameId);
  const visualEl = el('partyBannerVisual');

  if (!game) {
    if (visualEl) visualEl.innerHTML = '<i class="bi bi-dice-5-fill"></i>';
    if (el('partyGameName')) el('partyGameName').textContent = 'No game selected';
    if (el('partyGameDesc')) el('partyGameDesc').textContent = 'Select a game below to get started.';
    if (el('partyGameReqs')) el('partyGameReqs').innerHTML = '<span class="party-banner-pill"><i class="bi bi-info-circle"></i> Select a game</span>';
    return;
  }

  if (visualEl) {
    const logoSrc = resolveGameLogoSrc(game);
    if (logoSrc) {
      visualEl.innerHTML = `<img src="${escapeHtml(logoSrc)}" alt="${escapeHtml(game.name)}" class="party-banner-logo">`;
    } else {
      visualEl.innerHTML = `<i class="bi ${escapeHtml(game.icon || 'bi-dice-5-fill')}"></i>`;
    }
  }

  const gameDesc = t(`catalog.descriptions.${game.id}`, { defaultValue: game.description || 'No description available.' });
  const cfg = getPartyGameConfig(game, state.currentParty);
  const countDisplay = state.currentParty
    ? t('catalog.playersCount', { count: cfg.numPlayers })
    : t('catalog.playersCount', { count: game.minPlayers === game.maxPlayers ? game.minPlayers : `${game.minPlayers}-${game.maxPlayers}` });

  const pills = [
    `<span class="party-banner-pill"><i class="bi bi-people-fill"></i> ${escapeHtml(countDisplay)}</span>`
  ];
  if (game.supportsBots) {
    pills.push(`<span class="party-banner-pill is-bots"><i class="bi bi-robot"></i> AI Bots available</span>`);
  }
  if (cfg.options.length > 0) {
    cfg.options
      .filter(opt => cfg.selectedOptions[opt.id])
      .forEach(opt => {
        const label = t(`catalog.options.${opt.id}`, { defaultValue: opt.name }).split(' (')[0];
        pills.push(`<span class="party-banner-pill"><i class="bi bi-sliders"></i> ${escapeHtml(label)}</span>`);
      });
  } else if (cfg.modes.length > 1) {
    const modeObj = cfg.modes.find(m => m.id === cfg.mode);
    if (modeObj) {
      const label = t(`catalog.modes.${modeObj.id}`, { defaultValue: modeObj.name });
      pills.push(`<span class="party-banner-pill"><i class="bi bi-sliders"></i> ${escapeHtml(label)}</span>`);
    }
  }

  if (el('partyGameName')) el('partyGameName').textContent = game.name;
  if (el('partyGameDesc')) el('partyGameDesc').textContent = gameDesc;
  if (el('partyGameReqs')) el('partyGameReqs').innerHTML = pills.join('');
}

/**
 * Create a new party lounge room
 */
export async function handleCreateGroup() {
  const nameInput = el('createPartyHostName');
  const typedName = (nameInput && nameInput.value.trim()) || '';
  if (typedName) saveGuestName(typedName);
  const hostName = typedName || getActivePlayerName();
  if (!hostName) {
    showToast('Please enter your name', 'warning');
    if (nameInput) nameInput.focus();
    return;
  }

  try {
    const res = await fetch('/api/groups/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostName,
        hostUserId: state.currentUser ? state.currentUser.id : null
      })
    });
    const data = await res.json();
    state.currentParty = data.group;
    state.currentMember = data.member;
    savePartySession(data.group, data.member);
    renderActiveParty();
    startPartyPolling();
    showToast('Party room created! Share the code.', 'success');
  } catch (err) {
    showToast('Failed to create party room', 'error');
  }
}

/**
 * Join an existing party lounge with a room code
 */
export async function handleJoinGroup() {
  const codeInput = el('inputPartyCode');
  const nameInput = el('joinPartyMemberName');
  const code = (codeInput && codeInput.value.trim().toUpperCase()) || '';
  const typedName = (nameInput && nameInput.value.trim()) || '';
  if (typedName) saveGuestName(typedName);
  const memberName = typedName || getActivePlayerName();

  if (!code) {
    showToast('Please enter a party code', 'warning');
    if (codeInput) codeInput.focus();
    return;
  }
  if (!memberName) {
    showToast('Please enter your name', 'warning');
    if (nameInput) nameInput.focus();
    return;
  }

  try {
    const res = await fetch(`/api/groups/${encodeURIComponent(code)}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberName,
        userId: state.currentUser ? state.currentUser.id : null
      })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Could not join party');
    }
    const data = await res.json();
    state.currentParty = data.group;
    state.currentMember = data.member;
    savePartySession(data.group, data.member);
    renderPartyGameOptions();
    renderActiveParty();
    startPartyPolling();
    showToast(`Joined party ${data.group.code}!`, 'success');
  } catch (err) {
    showToast(err.message || 'Failed to join party room', 'error');
  }
}

/**
 * Render active party lounge room UI
 */
export function renderActiveParty() {
  const entryArea = el('partyEntryArea');
  const loungePanel = el('activePartyLounge');
  if (!entryArea || !loungePanel) return;

  if (!state.currentParty) {
    entryArea.classList.remove('hidden');
    loungePanel.classList.add('hidden');
    return;
  }

  entryArea.classList.add('hidden');
  loungePanel.classList.remove('hidden');

  if (el('loungeRoomCode')) el('loungeRoomCode').textContent = state.currentParty.code;
  if (el('loungeMemberCount')) el('loungeMemberCount').textContent = state.currentParty.members.length;
  if (el('loungeMembersHeader')) el('loungeMembersHeader').textContent = t('party.partyMembers', { count: state.currentParty.members.length }).split('(')[0].trim();

  const isHost = Boolean(state.currentMember && state.currentMember.isHost);
  if (el('btnLaunchPartyGame')) el('btnLaunchPartyGame').style.display = isHost ? 'flex' : 'none';

  // Members list roster
  const list = el('loungeMembersList');
  if (list) {
    list.innerHTML = state.currentParty.members.map(m => {
      const isMe = Boolean(state.currentMember && m.id === state.currentMember.id);
      return `
      <div class="member-item">
        <div class="member-name-info">
          <i class="bi bi-person-circle text-gold"></i>
          <span>${escapeHtml(m.name)}</span>
        </div>
        <div class="member-role-row">
          ${m.isHost ? `<span class="host-tag">${t('party.hostTag')}</span>` : `<span class="member-role-tag">Player</span>`}
          ${isMe ? `<span class="member-you-tag">(${t('party.youTag')})</span>` : ''}
        </div>
        <span class="ready-badge ${m.isReady ? 'is-ready' : 'not-ready'}">
          ${m.isReady ? `<i class="bi bi-check"></i> ${t('party.ready')}` : t('party.notReady')}
        </span>
      </div>
    `;
    }).join('');
  }

  // Ready toggle switch state for user
  const me = state.currentParty.members.find(m => state.currentMember && m.id === state.currentMember.id);
  const isMeReady = Boolean(me && me.isReady);
  const btnReady = el('btnToggleReady');
  const readyInput = el('readySwitchInput');
  const readyLabel = el('btnToggleReadyText');
  if (readyInput) readyInput.checked = isMeReady;
  if (btnReady) btnReady.classList.toggle('active-ready', isMeReady);
  if (readyLabel) readyLabel.textContent = isMeReady ? t('party.ready') : t('party.notReady');

  // Selected game banner & host games grid
  const game = state.games.find(g => g.id === state.currentParty.selectedGameId);
  renderPartyGamesGrid(isHost);
  updatePartyGamePreview();

  // Launch button validity
  const cfg = getPartyGameConfig(game, state.currentParty);
  const targetPlayers = cfg.numPlayers;
  const minHumanPlayers = game && game.supportsBots ? 1 : targetPlayers;
  const currentCount = state.currentParty.members.length;
  const readyCount = state.currentParty.members.filter(m => m.isReady).length;
  const allReady = state.currentParty.members.every(m => m.isReady);

  const canLaunch = currentCount >= minHumanPlayers && currentCount <= targetPlayers && allReady;
  const btnLaunch = el('btnLaunchPartyGame');
  if (btnLaunch) btnLaunch.disabled = !canLaunch;

  const hintText = el('launchHintText');
  if (hintText) {
    if (!allReady) {
      hintText.textContent = t('party.launchHintWaiting', { ready: readyCount, total: currentCount });
    } else if (currentCount < minHumanPlayers) {
      hintText.textContent = `Need at least ${minHumanPlayers} players (${currentCount}/${minHumanPlayers})`;
    } else if (currentCount > targetPlayers) {
      hintText.textContent = `Too many players for ${targetPlayers}-player game (${currentCount}/${targetPlayers})`;
    } else if (game && game.supportsBots && currentCount < targetPlayers) {
      const botsNeeded = targetPlayers - currentCount;
      hintText.textContent = `Ready! Host can launch (${botsNeeded} AI ${botsNeeded === 1 ? 'bot' : 'bots'} will fill open ${botsNeeded === 1 ? 'seat' : 'seats'}).`;
    } else {
      hintText.textContent = t('party.allReadyHost');
    }
  }
}

/**
 * Toggle ready status for current user
 */
export async function handleToggleReady() {
  if (!state.currentParty || !state.currentMember) return;
  const me = state.currentParty.members.find(m => m.id === state.currentMember.id);
  const readyInput = el('readySwitchInput');
  const nextReady = readyInput ? Boolean(readyInput.checked) : (me ? !me.isReady : true);

  try {
    const res = await fetch(`/api/groups/${state.currentParty.code}/ready`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberId: state.currentMember.id,
        isReady: nextReady
      })
    });
    const data = await res.json();
    state.currentParty = data.group;
    if (state.currentMember) savePartySession(data.group, state.currentMember);
    renderActiveParty();
  } catch (err) {
    showToast('Failed to update ready status', 'error');
  }
}

/**
 * Persist host's game/options/player-count selection to the party server
 * @param {string} gameId
 * @param {object} setupData
 * @param {number} numPlayers
 */
async function syncHostGameConfig(gameId, setupData, numPlayers) {
  if (!state.currentParty || !state.currentMember || !state.currentMember.isHost) return;
  const seq = ++hostConfigSeq;

  state.currentParty = {
    ...state.currentParty,
    selectedGameId: gameId,
    setupData,
    numPlayers
  };
  renderActiveParty();

  try {
    const res = await fetch(`/api/groups/${state.currentParty.code}/select-game`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberId: state.currentMember.id,
        gameId,
        setupData,
        numPlayers
      })
    });
    const data = await res.json();
    if (seq !== hostConfigSeq) return;
    state.currentParty = data.group;
    if (state.currentMember) savePartySession(data.group, state.currentMember);
    renderActiveParty();
  } catch (err) {
    showToast('Could not update game settings: ' + err.message, 'error');
  }
}

/**
 * Read player count, mode, and boolean options from a party game card
 * @param {object} game
 */
function readPartyCardConfig(game) {
  const fallbackParty = state.currentParty && state.currentParty.selectedGameId === game.id
    ? state.currentParty
    : {
        members: state.currentParty ? state.currentParty.members : [],
        numPlayers: state.selectedPlayerCount && state.selectedPlayerCount[game.id],
        setupData: buildMatchSetupData(
          game,
          state.selectedGameMode && state.selectedGameMode[game.id],
          getSelectedGameOptions(game)
        )
      };
  const cfg = getPartyGameConfig(game, fallbackParty);

  const countSelect = el(`partyPlayerCount_${game.id}`);
  const numPlayers = countSelect ? parseInt(countSelect.value, 10) : cfg.numPlayers;

  const selectedOptions = { ...cfg.selectedOptions };
  if (cfg.options.length > 0) {
    cfg.options.forEach(opt => {
      const cb = document.querySelector(`#partyGamesGrid input[name="partyGameOpt_${CSS.escape(game.id)}_${CSS.escape(opt.id)}"]`);
      if (cb) selectedOptions[opt.id] = Boolean(cb.checked);
    });
  }

  let selectedMode = cfg.mode;
  if (cfg.options.length === 0 && cfg.modes.length > 0) {
    const radio = document.querySelector(`#partyGamesGrid input[name="partyGameMode_${CSS.escape(game.id)}"]:checked`);
    if (radio) selectedMode = radio.value;
  }

  state.selectedPlayerCount[game.id] = numPlayers;
  state.selectedGameMode[game.id] = selectedMode;
  if (cfg.options.length > 0) {
    state.selectedGameOptions[game.id] = { ...selectedOptions };
  }

  const setupData = buildMatchSetupData(game, selectedMode, selectedOptions);
  return { numPlayers, setupData };
}

/**
 * Host selects a game card for the party
 * @param {string} gameId 
 */
export async function handleHostGameChange(gameId) {
  if (!state.currentParty || !state.currentMember || !state.currentMember.isHost) return;
  const game = state.games.find(g => g.id === gameId);
  if (!game) return;
  const { numPlayers, setupData } = readPartyCardConfig(game);
  await syncHostGameConfig(game.id, setupData, numPlayers);
}

/**
 * Host changes player count, mode, or boolean options on a party game card
 * @param {string} [targetGameId]
 */
export async function handleHostOptionsChange(targetGameId) {
  if (!state.currentParty || !state.currentMember || !state.currentMember.isHost) return;
  const gameId = targetGameId || state.currentParty.selectedGameId;
  const game = state.games.find(g => g.id === gameId);
  if (!game) return;
  const { numPlayers, setupData } = readPartyCardConfig(game);
  await syncHostGameConfig(game.id, setupData, numPlayers);
}

/**
 * Host launches the selected game for all party members
 */
export async function handleLaunchPartyGame() {
  if (!state.currentParty || !state.currentMember || !state.currentMember.isHost) return;
  const gameId = state.currentParty.selectedGameId || (state.games[0] ? state.games[0].id : '');
  if (!gameId) {
    showToast('No game selected to launch', 'warning');
    return;
  }
  const game = state.games.find(g => g.id === gameId);
  const transportGameId = getTransportGameId(game || gameId);
  const cfg = getPartyGameConfig(game, state.currentParty);
  const numPlayers = cfg.numPlayers;
  const setupData = {
    ...buildMatchSetupData(game || gameId, cfg.mode, cfg.selectedOptions),
    ...(state.currentParty.setupData || {}),
    fromParty: true
  };

  try {
    showToast('Creating match on game server...', 'info');

    // 1. Create boardgame.io match
    const createRes = await fetch(`/games/${transportGameId}/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ numPlayers, setupData })
    });
    const createData = await createRes.json();
    const matchId = createData.matchID;

    // 2. Join host into slot (alternating if rematching from a 2-player match)
    const prevSeat = (state.activeMatch && state.activeMatch.playerID !== undefined) ? String(state.activeMatch.playerID) : null;
    const hostSeat = (prevSeat !== null && numPlayers === 2) ? (prevSeat === '0' ? '1' : '0') : '0';

    const joinRes = await fetch(`/games/${transportGameId}/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerID: hostSeat,
        playerName: state.currentMember.name
      })
    });
    const joinData = await joinRes.json();

    // 3. Immediately enter match so background poller doesn't race
    enterMatch({
      gameName: transportGameId,
      catalogGameId: game ? game.id : gameId,
      gameTitle: game ? game.name : gameId,
      matchID: matchId,
      playerID: hostSeat,
      credentials: joinData.playerCredentials,
      playerName: state.currentMember.name,
      mode: (setupData && setupData.mode) || '',
      setupData
    });

    // 4. Notify group server so other members are alerted to join
    await fetch(`/api/groups/${state.currentParty.code}/launch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberId: state.currentMember.id,
        matchId
      })
    });
  } catch (err) {
    showToast('Launch failed: ' + err.message, 'error');
  }
}

/**
 * Start background polling for party lounge updates
 */
export function startPartyPolling() {
  if (state.partyPollTimer) clearInterval(state.partyPollTimer);
  state.partyPollTimer = setInterval(async () => {
    if (!state.currentParty) return;

    try {
      const res = await fetch(`/api/groups/${state.currentParty.code}`);
      if (res.status === 404) {
        state.currentParty = null;
        state.currentMember = null;
        clearPartySession();
        clearInterval(state.partyPollTimer);
        renderActiveParty();
        updatePlayAgainButton();
        return;
      }
      const data = await res.json();
      const updated = data.group;

      if (state.currentMember && !updated.members.some(m => m.id === state.currentMember.id)) {
        state.currentParty = null;
        state.currentMember = null;
        clearPartySession();
        clearInterval(state.partyPollTimer);
        renderActiveParty();
        updatePlayAgainButton();
        return;
      }

      if (state.currentMember) {
        const me = updated.members.find(m => m.id === state.currentMember.id);
        if (me) {
          if (pendingRenameName) {
            me.name = pendingRenameName;
          }
          state.currentMember = me;
          savePartySession(updated, me);
        }
      }

      // Check if a new/next match was launched and we haven't entered it yet
      const joinedDuringThisMatch = Boolean(
        state.currentMember &&
        state.currentMember.joinedDuringMatchId &&
        String(state.currentMember.joinedDuringMatchId) === String(updated.matchId)
      );
      if (
        updated.status === 'IN_GAME' &&
        updated.matchId &&
        !joinedDuringThisMatch &&
        String(updated.matchId) !== state.abandonedMatchId &&
        (!state.activeMatch || state.activeMatch.matchID !== updated.matchId)
      ) {
        await transitionToNewMatch(updated);
        return;
      }

      state.currentParty = updated;
      renderActiveParty();
      updatePlayAgainButton();
    } catch (err) {
      console.warn('[POLL] Party sync error:', err.message);
    }
  }, 1200);
}

/**
 * Leave current party room
 */
export async function handleLeaveGroup() {
  if (!state.currentParty || !state.currentMember) return;
  const partyCode = state.currentParty.code || '';
  const isMatchSyncGroup = partyCode.startsWith('M-');
  const partyMatchId = state.currentParty.matchId;
  try {
    await fetch(`/api/groups/${partyCode}/leave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId: state.currentMember.id })
    });
  } catch (err) {}
  state.currentParty = null;
  state.currentMember = null;
  clearPartySession();
  clearInterval(state.partyPollTimer);

  if (!isMatchSyncGroup) {
    const activeMatchId = state.activeMatch && (state.activeMatch.matchID || state.activeMatch.matchId);
    if (activeMatchId && (!partyMatchId || String(activeMatchId) === String(partyMatchId))) {
      await abandonActiveMatch();
    } else {
      checkActiveMatchBanner();
    }
    showToast('Left party room', 'info');
  }

  renderActiveParty();
  updatePlayAgainButton();
}

/**
 * Copy party code to clipboard
 */
export function copyPartyCode() {
  if (!state.currentParty) return;
  navigator.clipboard.writeText(state.currentParty.code);
  showToast('Party code copied to clipboard!', 'success');
}
