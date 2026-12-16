window.GameModules = window.GameModules || {};

(function () {
  'use strict';

  const LAYOUT_STORAGE_KEY = 'tfd_ttt_arrange_layout_v1';

  const DEFAULT_SPOTS = {
    banner: { x: 0, y: 0, rot: 0, scale: 1 },
    players: { x: 0, y: 0, rot: 0, scale: 1 },
    board: { x: 0, y: 0, rot: 0, scale: 1 },
  };

  const DEFAULT_VIEW = { x: 0, y: 0, rot: 0 };

  const LOCAL_STRINGS = {
    en: {
      connecting: 'Connecting to match...',
      disconnected: 'Disconnected. Reconnecting...',
      socketUnavailable: 'Socket client unavailable',
      notYourTurn: "It's not your turn!",
      mustPlayInGrid: 'Must play in Grid #{{grid}}!',
      spectating: 'Spectating — {{player}}\'s Turn ({{symbol}})',
      spectatorWinner: 'Game Over. {{player}} ({{symbol}}) won!',
      playerFallback: 'Player {{num}}',
      youBadge: 'You',
      waitingSeat: 'Waiting...',
      lastMoveBtn: 'Last Move',
      resetViewBtn: 'Reset View',
      randomMoveTool: 'Play Random Move',
      resetBoardTool: 'Reset Board',
      noValidMoves: 'No valid moves available.',
      cannotActNotTurn: 'Only the active player can run board actions on their turn.',
      arrangeTitle: 'Arrange Tic Tac Toe',
      spotBanner: 'Status Banner',
      spotPlayers: 'Player Strip',
      spotBoard: 'Game Board',
      groupHud: 'HUD',
      groupBoard: 'Board',
      toggleGuidesOn: 'Guides: On',
      toggleGuidesOff: 'Guides: Off',
      savedLayout: 'Layout saved to browser.',
      resetLayout: 'Layout reset to defaults.',
      copiedLayout: 'Layout JSON copied.',
      importedLayout: 'Layout JSON loaded.',
      invalidLayout: 'Invalid layout JSON.',
    },
    ja: {
      connecting: 'マッチに接続中...',
      disconnected: '切断されました。再接続中...',
      socketUnavailable: 'ソケットクライアントを利用できません',
      notYourTurn: 'あなたの番ではありません！',
      mustPlayInGrid: 'グリッド #{{grid}} に配置してください！',
      spectating: '観戦中 — {{player}} の番 ({{symbol}})',
      spectatorWinner: 'ゲーム終了。{{player}} ({{symbol}}) の勝利！',
      playerFallback: 'プレイヤー {{num}}',
      youBadge: 'あなた',
      waitingSeat: '待機中...',
      lastMoveBtn: '直前の手',
      resetViewBtn: '表示リセット',
      randomMoveTool: 'ランダムに1手打つ',
      resetBoardTool: '盤面をリセット',
      noValidMoves: '有効な手がありません。',
      cannotActNotTurn: '手番のプレイヤーのみ実行できます。',
      arrangeTitle: 'レイアウト調整',
      spotBanner: 'ステータスバナー',
      spotPlayers: 'プレイヤー表示',
      spotBoard: 'ゲーム盤面',
      groupHud: 'HUD',
      groupBoard: '盤面',
      toggleGuidesOn: 'ガイド: 表示',
      toggleGuidesOff: 'ガイド: 非表示',
      savedLayout: 'レイアウトを保存しました。',
      resetLayout: 'レイアウトを初期化しました。',
      copiedLayout: 'JSONをコピーしました。',
      importedLayout: 'JSONを読み込みました。',
      invalidLayout: '無効なレイアウトJSONです。',
    },
    es: {
      connecting: 'Conectando a la partida...',
      disconnected: 'Desconectado. Reconectando...',
      socketUnavailable: 'Cliente de socket no disponible',
      notYourTurn: '¡No es tu turno!',
      mustPlayInGrid: '¡Debes jugar en la cuadrícula #{{grid}}!',
      spectating: 'Espectador — Turno de {{player}} ({{symbol}})',
      spectatorWinner: 'Fin de la partida. ¡Ganó {{player}} ({{symbol}})!',
      playerFallback: 'Jugador {{num}}',
      youBadge: 'Tú',
      waitingSeat: 'Esperando...',
      lastMoveBtn: 'Última jugada',
      resetViewBtn: 'Restablecer vista',
      randomMoveTool: 'Jugar movimiento aleatorio',
      resetBoardTool: 'Reiniciar tablero',
      noValidMoves: 'No hay movimientos válidos.',
      cannotActNotTurn: 'Solo el jugador activo puede ejecutar acciones en su turno.',
      arrangeTitle: 'Organizar Tic Tac Toe',
      spotBanner: 'Banner de estado',
      spotPlayers: 'Barra de jugadores',
      spotBoard: 'Tablero',
      groupHud: 'HUD',
      groupBoard: 'Tablero',
      toggleGuidesOn: 'Guías: Sí',
      toggleGuidesOff: 'Guías: No',
      savedLayout: 'Diseño guardado en el navegador.',
      resetLayout: 'Diseño restablecido.',
      copiedLayout: 'JSON de diseño copiado.',
      importedLayout: 'JSON de diseño cargado.',
      invalidLayout: 'JSON de diseño no válido.',
    },
  };

  // Active instance cleanup handle (called by unmountClient)
  let activeCleanup = null;

  function cloneDefaults(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function loadSavedLayout() {
    try {
      const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (!raw) return { spots: cloneDefaults(DEFAULT_SPOTS), view: cloneDefaults(DEFAULT_VIEW) };
      const parsed = JSON.parse(raw);
      return {
        spots: {
          banner: { ...DEFAULT_SPOTS.banner, ...(parsed.spots && parsed.spots.banner) },
          players: { ...DEFAULT_SPOTS.players, ...(parsed.spots && parsed.spots.players) },
          board: { ...DEFAULT_SPOTS.board, ...(parsed.spots && parsed.spots.board) },
        },
        view: { ...DEFAULT_VIEW, ...(parsed.view || {}) },
      };
    } catch (e) {
      return { spots: cloneDefaults(DEFAULT_SPOTS), view: cloneDefaults(DEFAULT_VIEW) };
    }
  }

  function getActiveLang() {
    if (window.lobbyI18n && typeof window.lobbyI18n.getLanguage === 'function') {
      const lang = window.lobbyI18n.getLanguage();
      if (lang) return lang;
    }
    try {
      const saved = localStorage.getItem('tfd_language');
      if (saved) return saved;
    } catch (e) {}
    return 'en';
  }

  function lt(key, vars = {}) {
    const lang = getActiveLang();
    const table = LOCAL_STRINGS[lang] || LOCAL_STRINGS.en;
    let str = table[key] !== undefined ? table[key] : (LOCAL_STRINGS.en[key] || key);
    Object.keys(vars).forEach((k) => {
      str = str.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(vars[k]));
    });
    return str;
  }

  function gt(key, opts) {
    if (window.lobbyI18n && typeof window.lobbyI18n.t === 'function') {
      return window.lobbyI18n.t(key, opts);
    }
    return (opts && opts.defaultValue) ? opts.defaultValue : key;
  }

  function notifyToast(msg, type = 'info') {
    if (typeof window.showToast === 'function') {
      window.showToast(msg, type);
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function unmountTicTacToeClient() {
    if (typeof activeCleanup === 'function') {
      const fn = activeCleanup;
      activeCleanup = null;
      try { fn(); } catch (e) {}
    }
  }

  function mountTicTacToeClient(container, config) {
    // Clean up any previous mount cleanly
    unmountTicTacToeClient();

    if (!container || typeof container === 'string') {
      container = document.getElementById(container || 'boardMountContainer');
    }
    if (!container) return;

    const matchID = config && config.matchID ? config.matchID : '';
    const isSpectator = !config || config.playerID === null || config.playerID === undefined || config.playerID === 'null';
    const playerID = isSpectator ? null : String(config.playerID);
    const credentials = config && config.credentials ? config.credentials : '';
    const gameName = config && config.gameName ? config.gameName : 'tic-tac-toe';
    const toolbar = (config && config.toolbar) || window.tfdMatchToolbar || null;
    const isUltimateInitial = (config && config.mode === 'ultimate') || (config && config.setupData && config.setupData.mode === 'ultimate');

    let currentGameState = null;
    let matchData = null;
    let socket = null;
    let matchDataPollTimer = null;
    let boardZoom = 1;
    let highlightLastMove = true;
    let prevFilledCount = 0;
    let prevBoardWinsCount = 0;
    let prevGameOver = false;

    // Audio state (synced with lobby toolbar volume/mute & tfd-audio-change)
    let audioCtx = null;
    let audioState = {
      volume: (() => {
        try {
          const v = parseFloat(localStorage.getItem('tfd_audio_volume'));
          return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
        } catch (e) {
          return 1;
        }
      })(),
      muted: (() => {
        try {
          return localStorage.getItem('tfd_audio_muted') === 'true';
        } catch (e) {
          return false;
        }
      })(),
    };

    function playTone(freq, duration, type = 'sine', gainScale = 0.14, delay = 0) {
      if (audioState.muted || audioState.volume <= 0) return;
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) return;
      try {
        if (!audioCtx || audioCtx.state === 'closed') {
          audioCtx = new AudioCtor();
        }
        if (audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }
        const now = audioCtx.currentTime + delay;
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now);
        const peak = Math.max(0.001, gainScale * audioState.volume);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(peak, now + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now);
        osc.stop(now + duration + 0.02);
      } catch (e) {}
    }

    function playSound(kind) {
      if (kind === 'x') {
        playTone(520, 0.09, 'triangle', 0.15, 0);
        playTone(680, 0.08, 'triangle', 0.12, 0.05);
      } else if (kind === 'o') {
        playTone(440, 0.09, 'sine', 0.16, 0);
        playTone(360, 0.1, 'sine', 0.12, 0.05);
      } else if (kind === 'subwin') {
        playTone(523.25, 0.11, 'triangle', 0.16, 0);
        playTone(659.25, 0.11, 'triangle', 0.16, 0.08);
        playTone(783.99, 0.16, 'triangle', 0.16, 0.16);
      } else if (kind === 'win') {
        playTone(523.25, 0.12, 'triangle', 0.18, 0);
        playTone(659.25, 0.12, 'triangle', 0.18, 0.09);
        playTone(783.99, 0.14, 'triangle', 0.18, 0.18);
        playTone(1046.5, 0.28, 'triangle', 0.2, 0.28);
      } else if (kind === 'lose') {
        playTone(392.0, 0.14, 'sawtooth', 0.1, 0);
        playTone(329.63, 0.16, 'sawtooth', 0.1, 0.12);
        playTone(261.63, 0.26, 'sawtooth', 0.1, 0.25);
      } else if (kind === 'draw') {
        playTone(440, 0.12, 'sine', 0.14, 0);
        playTone(440, 0.18, 'sine', 0.12, 0.14);
      } else if (kind === 'invalid') {
        playTone(180, 0.12, 'sawtooth', 0.09, 0);
      }
    }

    // Arrange Components state (shared admin layout tool)
    const initialLayout = loadSavedLayout();
    let arrangeActive = false;
    let arrangeGuides = true;
    let arrangeSelected = [];
    let arrangeStatus = '';
    let arrangeCopied = false;
    let arrangeSpots = initialLayout.spots;
    let arrangeView = initialLayout.view;

    function getSpotLabel(key) {
      if (key === 'banner') return lt('spotBanner');
      if (key === 'players') return lt('spotPlayers');
      if (key === 'board') return lt('spotBoard');
      return key;
    }

    function applyArrangeStyles() {
      const rootEl = container.querySelector('.ttt-board-container');
      if (!rootEl) return;
      rootEl.classList.toggle('ttt-arrange-active', arrangeActive);
      rootEl.classList.toggle('ttt-arrange-guides', arrangeActive && arrangeGuides);

      const stage = container.querySelector('#tttStage');
      if (stage) {
        const vx = Number(arrangeView.x) || 0;
        const vy = Number(arrangeView.y) || 0;
        const vrot = Number(arrangeView.rot) || 0;
        stage.style.transform = (vx || vy || vrot)
          ? `translate(${vx}%, ${vy}%) rotate(${vrot}deg)`
          : '';
      }

      ['banner', 'players', 'board'].forEach((key) => {
        const elSpot = container.querySelector(`[data-arrange-spot="${key}"]`);
        if (!elSpot) return;
        const s = arrangeSpots[key] || DEFAULT_SPOTS[key];
        const hasTransform = s.x || s.y || s.rot || (s.scale && s.scale !== 1);
        elSpot.style.transform = hasTransform
          ? `translate(${Math.round(s.x)}px, ${Math.round(s.y)}px) rotate(${Math.round(s.rot)}deg) scale(${Number(s.scale || 1).toFixed(2)})`
          : '';
        elSpot.classList.toggle('ttt-arrange-selected', arrangeActive && arrangeSelected.includes(key));
      });
    }

    function buildArrangeConfig() {
      return {
        active: arrangeActive,
        title: lt('arrangeTitle'),
        menuLabel: lt('arrangeTitle'),
        spots: arrangeSpots,
        selectedKeys: arrangeSelected,
        formatLabel: getSpotLabel,
        statusMsg: arrangeStatus,
        copied: arrangeCopied,
        onToggle: () => {
          arrangeActive = !arrangeActive;
          arrangeStatus = '';
          arrangeCopied = false;
          applyArrangeStyles();
          syncToolbar();
        },
        onSelect: (keys) => {
          arrangeSelected = Array.isArray(keys) ? keys.filter((k) => Boolean(arrangeSpots[k])) : [];
          applyArrangeStyles();
          pushArrangeUpdate();
        },
        groups: [
          { label: lt('groupHud'), keys: ['banner', 'players'] },
          { label: lt('groupBoard'), keys: ['board'] },
        ],
        toggles: [
          {
            label: arrangeGuides ? lt('toggleGuidesOn') : lt('toggleGuidesOff'),
            title: 'Toggle arrangement outlines',
            onClick: () => {
              arrangeGuides = !arrangeGuides;
              applyArrangeStyles();
              pushArrangeUpdate();
            },
          },
        ],
        onNudge: (dx, dy) => {
          arrangeSelected.forEach((k) => {
            if (!arrangeSpots[k]) return;
            arrangeSpots[k].x = (arrangeSpots[k].x || 0) + dx;
            arrangeSpots[k].y = (arrangeSpots[k].y || 0) + dy;
          });
          applyArrangeStyles();
          pushArrangeUpdate();
        },
        onRotate: (deg) => {
          arrangeSelected.forEach((k) => {
            if (!arrangeSpots[k]) return;
            arrangeSpots[k].rot = ((arrangeSpots[k].rot || 0) + deg) % 360;
          });
          applyArrangeStyles();
          pushArrangeUpdate();
        },
        onSetAngle: (val) => {
          const num = parseFloat(val);
          if (!Number.isFinite(num)) return;
          arrangeSelected.forEach((k) => {
            if (arrangeSpots[k]) arrangeSpots[k].rot = num;
          });
          applyArrangeStyles();
        },
        onGroupRotate: (deg) => {
          if (arrangeSelected.length < 2) return;
          const rad = (deg * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const cx = arrangeSelected.reduce((sum, k) => sum + (arrangeSpots[k]?.x || 0), 0) / arrangeSelected.length;
          const cy = arrangeSelected.reduce((sum, k) => sum + (arrangeSpots[k]?.y || 0), 0) / arrangeSelected.length;
          arrangeSelected.forEach((k) => {
            const s = arrangeSpots[k];
            if (!s) return;
            const dx = (s.x || 0) - cx;
            const dy = (s.y || 0) - cy;
            s.x = cx + dx * cos - dy * sin;
            s.y = cy + dx * sin + dy * cos;
            s.rot = ((s.rot || 0) + deg) % 360;
          });
          applyArrangeStyles();
          pushArrangeUpdate();
        },
        onScale: (delta) => {
          arrangeSelected.forEach((k) => {
            if (!arrangeSpots[k]) return;
            const next = Math.min(2, Math.max(0.5, Number(arrangeSpots[k].scale || 1) + delta));
            arrangeSpots[k].scale = Number(next.toFixed(2));
          });
          applyArrangeStyles();
          pushArrangeUpdate();
        },
        onSetScale: (pct) => {
          const num = parseFloat(pct);
          if (!Number.isFinite(num)) return;
          const clamped = Math.min(2, Math.max(0.5, num / 100));
          arrangeSelected.forEach((k) => {
            if (arrangeSpots[k]) arrangeSpots[k].scale = Number(clamped.toFixed(2));
          });
          applyArrangeStyles();
        },
        onSaveDraft: () => {
          try {
            localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ spots: arrangeSpots, view: arrangeView }));
            arrangeStatus = lt('savedLayout');
            pushArrangeUpdate();
          } catch (e) {}
        },
        onResetDraft: () => {
          arrangeSpots = cloneDefaults(DEFAULT_SPOTS);
          arrangeView = cloneDefaults(DEFAULT_VIEW);
          try { localStorage.removeItem(LAYOUT_STORAGE_KEY); } catch (e) {}
          arrangeStatus = lt('resetLayout');
          applyArrangeStyles();
          pushArrangeUpdate();
        },
        onCopyJson: () => {
          try {
            const payload = JSON.stringify({ spots: arrangeSpots, view: arrangeView }, null, 2);
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(payload).catch(() => {});
            }
            arrangeCopied = true;
            arrangeStatus = lt('copiedLayout');
            pushArrangeUpdate();
            setTimeout(() => {
              arrangeCopied = false;
              pushArrangeUpdate();
            }, 1500);
          } catch (e) {}
        },
        onImportJson: (raw) => {
          try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || !parsed.spots) {
              arrangeStatus = lt('invalidLayout');
              pushArrangeUpdate();
              return false;
            }
            ['banner', 'players', 'board'].forEach((k) => {
              if (parsed.spots[k] && typeof parsed.spots[k] === 'object') {
                arrangeSpots[k] = { ...DEFAULT_SPOTS[k], ...parsed.spots[k] };
              }
            });
            if (parsed.view && typeof parsed.view === 'object') {
              arrangeView = { ...DEFAULT_VIEW, ...parsed.view };
            }
            arrangeStatus = lt('importedLayout');
            applyArrangeStyles();
            pushArrangeUpdate();
            return true;
          } catch (e) {
            arrangeStatus = lt('invalidLayout');
            pushArrangeUpdate();
            return false;
          }
        },
        view: {
          label: 'Board View',
          metrics: `${arrangeView.x}%, ${arrangeView.y}% · ${arrangeView.rot}°`,
          onNudge: (dx, dy) => {
            arrangeView.x = (arrangeView.x || 0) + dx;
            arrangeView.y = (arrangeView.y || 0) + dy;
            applyArrangeStyles();
            pushArrangeUpdate();
          },
          onRotate: (deg) => {
            arrangeView.rot = ((arrangeView.rot || 0) + deg) % 360;
            applyArrangeStyles();
            pushArrangeUpdate();
          },
          onReset: () => {
            arrangeView = cloneDefaults(DEFAULT_VIEW);
            applyArrangeStyles();
            pushArrangeUpdate();
          },
        },
      };
    }

    function pushArrangeUpdate() {
      if (toolbar && typeof toolbar.updateArrange === 'function') {
        toolbar.updateArrange(buildArrangeConfig());
      }
    }

    function applyZoom(val) {
      boardZoom = Math.min(2, Math.max(0.5, Number(val) || 1));
      const rootEl = container.querySelector('.ttt-board-container');
      if (rootEl) rootEl.style.zoom = String(boardZoom);
      if (toolbar && typeof toolbar.updateZoom === 'function') {
        toolbar.updateZoom(boardZoom);
      }
    }

    function sendMove(moveName, args = []) {
      if (!currentGameState || !socket || isSpectator) return false;
      const action = {
        type: 'MAKE_MOVE',
        payload: {
          type: moveName,
          args,
          playerID: String(playerID),
          credentials,
        },
      };
      socket.emit('update', action, currentGameState._stateID, matchID, String(playerID));
      return true;
    }

    function playRandomValidMove() {
      if (!currentGameState) return;
      const { G, ctx } = currentGameState;
      if (ctx.gameover) return;
      if (isSpectator || String(ctx.currentPlayer) !== String(playerID)) {
        notifyToast(lt('cannotActNotTurn'), 'warning');
        return;
      }
      const mode = G.mode || 'normal';
      const valid = [];
      if (mode === 'ultimate') {
        for (let i = 0; i < 81; i++) {
          const bIdx = Math.floor(i / 9);
          if (G.cells[i] === null && G.boardWins[bIdx] === null && (G.activeBoard === null || G.activeBoard === bIdx)) {
            valid.push(i);
          }
        }
      } else {
        for (let i = 0; i < 9; i++) {
          if (G.cells[i] === null) valid.push(i);
        }
      }
      if (valid.length === 0) {
        notifyToast(lt('noValidMoves'), 'info');
        return;
      }
      const pick = valid[Math.floor(Math.random() * valid.length)];
      sendMove('clickCell', [pick]);
    }

    function syncToolbar() {
      if (!toolbar || typeof toolbar.configure !== 'function') return;
      toolbar.configure({
        // logo, manual, audio, language, newGame are inherited automatically from game.json
        links: [
          {
            id: 'tttToggleLastMove',
            label: lt('lastMoveBtn'),
            icon: 'bi-crosshair2',
            active: highlightLastMove,
            title: lt('lastMoveBtn'),
            onClick: () => {
              highlightLastMove = !highlightLastMove;
              syncToolbar();
              if (currentGameState) renderBoardState(currentGameState, matchData);
            },
          },
          {
            id: 'tttResetView',
            label: lt('resetViewBtn'),
            icon: 'bi-arrows-fullscreen',
            title: lt('resetViewBtn'),
            onClick: () => {
              applyZoom(1);
              arrangeView = cloneDefaults(DEFAULT_VIEW);
              applyArrangeStyles();
            },
          },
        ],
        zoom: {
          min: 0.5,
          max: 2,
          step: 0.01,
          value: boardZoom,
          defaultValue: 1,
          onChange: applyZoom,
          onReset: () => applyZoom(1),
        },
        saveLoad: {
          storageKey: 'tic-tac-toe',
          getState: () => {
            if (!currentGameState) return null;
            return {
              G: currentGameState.G,
              phase: currentGameState.G && currentGameState.G.mode === 'ultimate' ? 'Ultimate' : 'Normal',
              turn: currentGameState.ctx ? currentGameState.ctx.turn : 1,
            };
          },
          loadState: (snapshot) => {
            if (!currentGameState) throw new Error('No active match state.');
            if (isSpectator || String(currentGameState.ctx.currentPlayer) !== String(playerID)) {
              throw new Error(lt('cannotActNotTurn'));
            }
            sendMove('loadSaveState', [snapshot]);
          },
        },
        arrange: buildArrangeConfig(),
        devTools: [
          {
            label: lt('randomMoveTool'),
            icon: 'bi-shuffle',
            onClick: playRandomValidMove,
          },
          {
            label: lt('resetBoardTool'),
            icon: 'bi-arrow-counterclockwise',
            danger: true,
            divider: true,
            onClick: () => {
              if (!currentGameState) return;
              if (isSpectator || String(currentGameState.ctx.currentPlayer) !== String(playerID)) {
                notifyToast(lt('cannotActNotTurn'), 'warning');
                return;
              }
              sendMove('resetBoard', []);
            },
          },
        ],
      });
    }

    const initialGridHtml = isUltimateInitial ? `
      <div class="uttt-main-grid">
        ${[0, 1, 2, 3, 4, 5, 6, 7, 8].map(bIdx => `
          <div class="uttt-sub-board active-target" data-board="${bIdx}">
            ${[0, 1, 2, 3, 4, 5, 6, 7, 8].map(localIdx => {
              const cId = bIdx * 9 + localIdx;
              return `<div class="uttt-cell disabled" data-cell="${cId}"></div>`;
            }).join('')}
          </div>
        `).join('')}
      </div>
    ` : `
      <div class="ttt-grid">
        ${[0, 1, 2, 3, 4, 5, 6, 7, 8].map(i => `<div class="ttt-cell disabled" data-cell="${i}"></div>`).join('')}
      </div>
    `;

    // Render initial board skeleton inside Shadow DOM mountRoot
    container.innerHTML = `
      <div class="ttt-board-container">
        <div class="ttt-stage" id="tttStage">
          <div class="ttt-arrange-spot" data-arrange-spot="banner">
            <div class="ttt-status-banner" id="tttStatusBanner">
              <i class="bi bi-hourglass-split"></i> ${escapeHtml(lt('connecting'))}
            </div>
          </div>
          <div class="ttt-arrange-spot" data-arrange-spot="players">
            <div class="ttt-players-strip" id="tttPlayersStrip"></div>
          </div>
          <div class="ttt-arrange-spot" data-arrange-spot="board">
            <div id="tttGridMount">${initialGridHtml}</div>
          </div>
        </div>
      </div>
    `;

    applyArrangeStyles();
    syncToolbar();

    function handleCellClick(cellId) {
      if (!currentGameState || !socket) return;
      const { G, ctx } = currentGameState;

      if (ctx.gameover || isSpectator) return;
      if (String(ctx.currentPlayer) !== String(playerID)) {
        playSound('invalid');
        notifyToast(lt('notYourTurn'), 'warning');
        return;
      }

      const mode = G.mode || 'normal';
      if (mode === 'ultimate') {
        const bIdx = Math.floor(cellId / 9);
        if (G.cells[cellId] !== null || G.boardWins[bIdx] !== null) return;
        if (G.activeBoard !== null && G.activeBoard !== bIdx) {
          playSound('invalid');
          notifyToast(lt('mustPlayInGrid', { grid: G.activeBoard + 1 }), 'warning');
          return;
        }
      } else {
        if (G.cells[cellId] !== null) return;
      }

      sendMove('clickCell', [cellId]);
    }

    // Delegated click handler scoped to Shadow DOM container (no global window callbacks)
    const onContainerClick = (e) => {
      if (arrangeActive) {
        const spotEl = e.target.closest('[data-arrange-spot]');
        if (spotEl) {
          e.preventDefault();
          e.stopPropagation();
          const key = spotEl.getAttribute('data-arrange-spot');
          if (e.shiftKey) {
            if (arrangeSelected.includes(key)) {
              arrangeSelected = arrangeSelected.filter((k) => k !== key);
            } else {
              arrangeSelected = [...arrangeSelected, key];
            }
          } else {
            arrangeSelected = [key];
          }
          applyArrangeStyles();
          pushArrangeUpdate();
          return;
        }
      }

      const cellEl = e.target.closest('[data-cell]');
      if (!cellEl || cellEl.classList.contains('disabled')) return;
      const cellId = parseInt(cellEl.getAttribute('data-cell'), 10);
      if (Number.isInteger(cellId)) {
        handleCellClick(cellId);
      }
    };
    container.addEventListener('click', onContainerClick);

    // React to lobby language changes immediately
    const onLanguageChange = () => {
      syncToolbar();
      if (currentGameState) {
        renderBoardState(currentGameState, matchData, { silent: true });
      } else {
        const banner = container.querySelector('#tttStatusBanner');
        if (banner) {
          banner.innerHTML = `<i class="bi bi-hourglass-split"></i> ${escapeHtml(lt('connecting'))}`;
        }
      }
    };
    window.addEventListener('tfd-language-change', onLanguageChange);
    window.addEventListener('languageChanged', onLanguageChange);

    // React to lobby toolbar audio volume/mute changes
    const onAudioChange = (e) => {
      if (!e || !e.detail) return;
      if (e.detail.volume !== undefined) audioState.volume = Number(e.detail.volume);
      if (e.detail.muted !== undefined) audioState.muted = Boolean(e.detail.muted);
    };
    window.addEventListener('tfd-audio-change', onAudioChange);

    // Connect to boardgame.io game namespace
    if (typeof io !== 'undefined') {
      const nspUrl = `${window.location.origin}/${gameName}`;
      socket = io(nspUrl);

      socket.on('connect', () => {
        socket.emit('sync', matchID, isSpectator ? null : String(playerID), credentials);
      });

      socket.on('sync', (mId, syncData) => {
        if (mId === matchID && syncData && syncData.state) {
          currentGameState = syncData.state;
          matchData = syncData.filteredMetadata || syncData.matchData || matchData;
          prevFilledCount = (currentGameState.G && Array.isArray(currentGameState.G.cells))
            ? currentGameState.G.cells.filter((c) => c !== null).length
            : 0;
          prevBoardWinsCount = (currentGameState.G && Array.isArray(currentGameState.G.boardWins))
            ? currentGameState.G.boardWins.filter((w) => w !== null).length
            : 0;
          prevGameOver = Boolean(currentGameState.ctx && currentGameState.ctx.gameover);
          renderBoardState(currentGameState, matchData, { silent: true });
        }
      });

      socket.on('matchData', (mId, filteredMetadata) => {
        if (mId === matchID && filteredMetadata) {
          matchData = filteredMetadata;
          if (currentGameState) renderBoardState(currentGameState, matchData, { silent: true });
        }
      });

      socket.on('update', (mId, stateData) => {
        if (mId === matchID && stateData) {
          currentGameState = stateData;
          renderBoardState(currentGameState, matchData, { silent: false });
        }
      });

      socket.on('disconnect', () => {
        const banner = container.querySelector('#tttStatusBanner');
        if (banner) {
          banner.innerHTML = `<i class="bi bi-exclamation-triangle-fill text-warning"></i> ${escapeHtml(lt('disconnected'))}`;
        }
      });
    } else {
      const banner = container.querySelector('#tttStatusBanner');
      if (banner) {
        banner.innerHTML = `<i class="bi bi-exclamation-circle text-danger"></i> ${escapeHtml(lt('socketUnavailable'))}`;
      }
    }

    // Poll for opponent joining match until both seats are filled
    matchDataPollTimer = setInterval(async () => {
      if (!currentGameState) return;
      const playerList = extractPlayerList(matchData);
      const joined = playerList.filter((p) => p && p.name);
      if (joined.length >= 2) {
        clearInterval(matchDataPollTimer);
        matchDataPollTimer = null;
        return;
      }
      try {
        const res = await fetch(`/games/${gameName}/${matchID}`);
        if (res.ok) {
          const mRes = await res.json();
          if (mRes) {
            matchData = mRes.players || mRes.matchData || mRes;
            renderBoardState(currentGameState, matchData, { silent: true });
          }
        }
      } catch (e) {}
    }, 2500);

    function extractPlayerList(mData) {
      if (Array.isArray(mData)) return mData;
      if (mData && mData.players) {
        return Array.isArray(mData.players) ? mData.players : Object.values(mData.players);
      }
      return [];
    }

    function getPlayerDisplayName(mData, seatIdx) {
      const list = extractPlayerList(mData);
      const entry = list.find((p) => p && String(p.id) === String(seatIdx)) || list[seatIdx];
      if (entry && entry.name) return entry.name;
      return lt('playerFallback', { num: seatIdx + 1 });
    }

    function maybePlayStateSounds(gameState) {
      const { G, ctx } = gameState;
      const filledCount = Array.isArray(G.cells) ? G.cells.filter((c) => c !== null).length : 0;
      const boardWinsCount = Array.isArray(G.boardWins) ? G.boardWins.filter((w) => w !== null).length : 0;
      const isOver = Boolean(ctx.gameover);

      if (isOver && !prevGameOver) {
        if (ctx.gameover.winner !== undefined && ctx.gameover.winner !== null) {
          if (isSpectator || String(ctx.gameover.winner) === String(playerID)) {
            playSound('win');
          } else {
            playSound('lose');
          }
        } else {
          playSound('draw');
        }
      } else if (boardWinsCount > prevBoardWinsCount) {
        playSound('subwin');
      } else if (filledCount > prevFilledCount) {
        const lastVal = (G.lastMove !== null && G.lastMove !== undefined) ? G.cells[G.lastMove] : null;
        playSound(lastVal === '1' ? 'o' : 'x');
      }

      prevFilledCount = filledCount;
      prevBoardWinsCount = boardWinsCount;
      prevGameOver = isOver;
    }

    function renderPlayersStrip(gameState, mData) {
      const strip = container.querySelector('#tttPlayersStrip');
      if (!strip) return;
      const { ctx } = gameState;
      const list = extractPlayerList(mData);

      const renderPill = (seatIdx, symbol, cls) => {
        const entry = list.find((p) => p && String(p.id) === String(seatIdx)) || list[seatIdx];
        const hasJoined = Boolean(entry && entry.name);
        const name = hasJoined ? entry.name : lt('waitingSeat');
        const isTurn = !ctx.gameover && String(ctx.currentPlayer) === String(seatIdx);
        const isMe = !isSpectator && String(playerID) === String(seatIdx);
        return `
          <div class="ttt-player-pill ${cls} ${isTurn ? 'is-active' : ''} ${hasJoined ? '' : 'is-waiting'}">
            <span class="ttt-player-symbol">${symbol}</span>
            <span class="ttt-player-name">${escapeHtml(name)}</span>
            ${isMe ? `<span class="ttt-you-badge">${escapeHtml(lt('youBadge'))}</span>` : ''}
          </div>
        `;
      };

      strip.innerHTML = renderPill(0, 'X', 'is-x') + renderPill(1, 'O', 'is-o');
    }

    function renderBoardState(gameState, mData, { silent = false } = {}) {
      if (!gameState) return;
      const { G, ctx } = gameState;
      const mode = G.mode || 'normal';
      const gridMount = container.querySelector('#tttGridMount');
      if (!gridMount) return;

      if (!silent) {
        maybePlayStateSounds(gameState);
      }

      const playerList = extractPlayerList(mData);
      const joinedPlayers = playerList.filter((p) => p && p.name);
      const isWaitingForOpponent = mData && joinedPlayers.length < 2 && !ctx.gameover;
      const isMyTurn = !isSpectator && String(ctx.currentPlayer) === String(playerID) && !ctx.gameover;
      const lastMoveIdx = highlightLastMove ? G.lastMove : null;

      if (mode === 'ultimate') {
        gridMount.innerHTML = `
          <div class="uttt-main-grid">
            ${[0, 1, 2, 3, 4, 5, 6, 7, 8].map(bIdx => {
              const winStatus = G.boardWins[bIdx];
              const isTargetBoard = !ctx.gameover && (G.activeBoard === null || G.activeBoard === bIdx) && winStatus === null;
              const winClass = winStatus === '0' ? 'won-x' : winStatus === '1' ? 'won-o' : winStatus === 'draw' ? 'won-draw' : '';
              const targetClass = isTargetBoard ? 'active-target' : '';

              return `
                <div class="uttt-sub-board ${winClass} ${targetClass}" data-board="${bIdx}">
                  ${[0, 1, 2, 3, 4, 5, 6, 7, 8].map(localIdx => {
                    const cId = bIdx * 9 + localIdx;
                    const val = G.cells[cId];
                    const valClass = val === '0' ? 'x-mark' : val === '1' ? 'o-mark' : '';
                    const valText = val === '0' ? 'X' : val === '1' ? 'O' : '';
                    const cellCanClick = isMyTurn && isTargetBoard && val === null && winStatus === null;
                    const isLast = lastMoveIdx === cId;

                    return `
                      <div class="uttt-cell ${valClass} ${cellCanClick ? '' : 'disabled'} ${isLast ? 'last-move' : ''}"
                           data-cell="${cId}">
                        ${valText}
                      </div>
                    `;
                  }).join('')}
                </div>
              `;
            }).join('')}
          </div>
        `;
      } else {
        gridMount.innerHTML = `
          <div class="ttt-grid">
            ${[0, 1, 2, 3, 4, 5, 6, 7, 8].map(i => {
              const val = G.cells[i];
              const valClass = val === '0' ? 'x-mark disabled' : val === '1' ? 'o-mark disabled' : isMyTurn ? '' : 'disabled';
              const valText = val === '0' ? 'X' : val === '1' ? 'O' : '';
              const isLast = lastMoveIdx === i;

              return `
                <div class="ttt-cell ${valClass} ${isLast ? 'last-move' : ''}"
                     data-cell="${i}">
                  ${valText}
                </div>
              `;
            }).join('')}
          </div>
        `;
      }

      renderPlayersStrip(gameState, mData);

      // Render Status Banner
      const banner = container.querySelector('#tttStatusBanner');
      if (!banner) return;

      const mySymbol = String(playerID) === '0' ? 'X' : 'O';

      if (ctx.gameover) {
        if (typeof window.setMatchGameOver === 'function') window.setMatchGameOver(true);
        if (typeof window.clearActiveMatchState === 'function') window.clearActiveMatchState();

        let resultHtml = '';
        if (ctx.gameover.winner !== undefined && ctx.gameover.winner !== null) {
          const winnerSeat = parseInt(ctx.gameover.winner, 10);
          const winnerSymbol = winnerSeat === 0 ? 'X' : 'O';
          const winnerName = getPlayerDisplayName(mData, winnerSeat);
          if (isSpectator) {
            resultHtml = `<i class="bi bi-trophy-fill" style="color: #f6e05e"></i> ${escapeHtml(lt('spectatorWinner', { player: winnerName, symbol: winnerSymbol }))}`;
          } else {
            const isMeWinner = String(ctx.gameover.winner) === String(playerID);
            resultHtml = isMeWinner
              ? `<i class="bi bi-trophy-fill" style="color: #f6e05e"></i> ${escapeHtml(gt('game.victory', { defaultValue: 'Victory! You Won!' }))}`
              : `<i class="bi bi-x-circle-fill" style="color: #ef4444"></i> ${escapeHtml(gt('game.gameOverWinner', { winner: winnerSeat + 1, defaultValue: `Game Over. ${winnerName} won.` }))}`;
          }
        } else {
          resultHtml = `<i class="bi bi-dash-circle-fill"></i> ${escapeHtml(gt('game.draw', { defaultValue: 'Draw Game!' }))}`;
        }

        banner.innerHTML = resultHtml;
      } else if (isWaitingForOpponent) {
        if (typeof window.setMatchGameOver === 'function') window.setMatchGameOver(false);
        banner.innerHTML = `<i class="bi bi-person-plus-fill text-gold"></i> ${escapeHtml(gt('game.waitingOpponent', { defaultValue: 'Waiting for opponent to join match... (1/2 Players)' }))}`;
      } else {
        if (typeof window.setMatchGameOver === 'function') window.setMatchGameOver(false);
        const curSeat = parseInt(ctx.currentPlayer, 10);
        const curSymbol = curSeat === 0 ? 'X' : 'O';
        let turnText;
        if (isSpectator) {
          const curName = getPlayerDisplayName(mData, curSeat);
          turnText = `<i class="bi bi-eye-fill text-gold"></i> ${escapeHtml(lt('spectating', { player: curName, symbol: curSymbol }))}`;
        } else {
          turnText = isMyTurn
            ? `<i class="bi bi-lightning-fill text-gold"></i> ${escapeHtml(gt('game.yourTurn', { symbol: mySymbol, defaultValue: `Your Turn! (You are ${mySymbol})` }))}`
            : `<i class="bi bi-hourglass-split"></i> ${escapeHtml(gt('game.opponentsTurn', { symbol: mySymbol, defaultValue: `Opponent's Turn (You are ${mySymbol})` }))}`;
        }

        if (mode === 'ultimate') {
          const boardHint = G.activeBoard === null
            ? gt('game.freeMoveAnyGrid', { defaultValue: ' (Free Move in ANY Grid)' })
            : gt('game.playInGrid', { grid: G.activeBoard + 1, defaultValue: ` (Play in Grid #${G.activeBoard + 1})` });
          banner.innerHTML = turnText + `<span class="ttt-board-hint">${escapeHtml(boardHint)}</span>`;
        } else {
          banner.innerHTML = turnText;
        }
      }
    }

    // Register full teardown hook for unmountClient()
    activeCleanup = () => {
      container.removeEventListener('click', onContainerClick);
      window.removeEventListener('tfd-language-change', onLanguageChange);
      window.removeEventListener('languageChanged', onLanguageChange);
      window.removeEventListener('tfd-audio-change', onAudioChange);
      if (matchDataPollTimer) {
        clearInterval(matchDataPollTimer);
        matchDataPollTimer = null;
      }
      if (socket) {
        try { socket.disconnect(); } catch (e) {}
        socket = null;
      }
      if (audioCtx && audioCtx.state !== 'closed') {
        try { audioCtx.close().catch(() => {}); } catch (e) {}
        audioCtx = null;
      }
    };
  }

  window.GameModules['tic-tac-toe'] = {
    mountClient: mountTicTacToeClient,
    unmountClient: unmountTicTacToeClient,
  };
  window.mountTicTacToeClient = mountTicTacToeClient;
})();
