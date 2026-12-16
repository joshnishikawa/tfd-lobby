const { INVALID_MOVE } = require('boardgame.io/core');

// Check 3-in-a-row for 9 cells (returns '0', '1', or null)
function isSubBoardVictory(cells, offset = 0) {
  const lines = [
    [0, 1, 2],
    [3, 4, 5],
    [6, 7, 8],
    [0, 3, 6],
    [1, 4, 7],
    [2, 5, 8],
    [0, 4, 8],
    [2, 4, 6],
  ];
  for (let [a, b, c] of lines) {
    const valA = cells[offset + a];
    const valB = cells[offset + b];
    const valC = cells[offset + c];
    if (valA !== null && valA !== 'draw' && valA === valB && valA === valC) {
      return valA;
    }
  }
  return null;
}

function isSubBoardDraw(cells, offset = 0) {
  for (let i = 0; i < 9; i++) {
    if (cells[offset + i] === null) return false;
  }
  return true;
}

function createInitialState(mode) {
  if (mode === 'ultimate') {
    return {
      mode: 'ultimate',
      cells: Array(81).fill(null), // 9 sub-boards * 9 cells
      boardWins: Array(9).fill(null), // '0', '1', or 'draw' for each sub-board
      activeBoard: null, // null = any sub-board; 0..8 = mandatory target sub-board
      lastMove: null,
    };
  }
  return {
    mode: 'normal',
    cells: Array(9).fill(null),
    lastMove: null,
  };
}

function sanitizeCellValue(val) {
  if (val === '0' || val === 0) return '0';
  if (val === '1' || val === 1) return '1';
  return null;
}

function sanitizeBoardWinValue(val) {
  if (val === '0' || val === 0) return '0';
  if (val === '1' || val === 1) return '1';
  if (val === 'draw') return 'draw';
  return null;
}

const TicTacToe = {
  name: 'tic-tac-toe',
  setup: (pluginsOrCtx, setupData) => {
    const data = setupData || (pluginsOrCtx && pluginsOrCtx.setupData) || pluginsOrCtx || {};
    const mode = (data && data.mode) ? data.mode : 'normal';
    return createInitialState(mode);
  },
  turn: {
    minMoves: 1,
    maxMoves: 1,
  },
  moves: {
    clickCell: ({ G, ctx }, id) => {
      const mode = G.mode || 'normal';
      const cellId = Number(id);
      if (!Number.isInteger(cellId)) return INVALID_MOVE;

      if (mode === 'ultimate') {
        if (cellId < 0 || cellId >= 81) return INVALID_MOVE;
        const boardIndex = Math.floor(cellId / 9);
        const localIndex = cellId % 9;

        // Validation 1: cell must be empty
        if (G.cells[cellId] !== null) return INVALID_MOVE;

        // Validation 2: target sub-board must not already be won/tied
        if (G.boardWins[boardIndex] !== null) return INVALID_MOVE;

        // Validation 3: if activeBoard restriction is set, must play in activeBoard
        if (G.activeBoard !== null && G.activeBoard !== boardIndex) return INVALID_MOVE;

        // Execute Move
        G.cells[cellId] = String(ctx.currentPlayer);
        G.lastMove = cellId;

        // Check if this move wins or draws the sub-board
        const offset = boardIndex * 9;
        const subWinner = isSubBoardVictory(G.cells, offset);
        if (subWinner !== null) {
          G.boardWins[boardIndex] = subWinner;
        } else if (isSubBoardDraw(G.cells, offset)) {
          G.boardWins[boardIndex] = 'draw';
        }

        // Set activeBoard for next player
        // If the target sub-board (localIndex) is already won/drawn, player gets free choice (activeBoard = null)
        if (G.boardWins[localIndex] !== null) {
          G.activeBoard = null;
        } else {
          G.activeBoard = localIndex;
        }
      } else {
        // Normal 3x3 Tic Tac Toe
        if (cellId < 0 || cellId >= 9) return INVALID_MOVE;
        if (G.cells[cellId] !== null) {
          return INVALID_MOVE;
        }
        G.cells[cellId] = String(ctx.currentPlayer);
        G.lastMove = cellId;
      }
    },

    // Shared Lobby Save / Load Game State handler (does not consume the turn's move)
    loadSaveState: {
      noLimit: true,
      move: ({ G }, snapshot) => {
        if (!snapshot || typeof snapshot !== 'object') return INVALID_MOVE;
        const src = (snapshot.G && typeof snapshot.G === 'object') ? snapshot.G : snapshot;
        const targetMode = src.mode === 'ultimate' ? 'ultimate' : (src.mode === 'normal' ? 'normal' : (G.mode || 'normal'));
        const expectedLen = targetMode === 'ultimate' ? 81 : 9;

        if (!Array.isArray(src.cells) || src.cells.length !== expectedLen) {
          return INVALID_MOVE;
        }

        const sanitizedCells = src.cells.map(sanitizeCellValue);
        const rawLastMove = Number(src.lastMove);
        const sanitizedLastMove = (src.lastMove !== null && src.lastMove !== undefined && Number.isInteger(rawLastMove) && rawLastMove >= 0 && rawLastMove < expectedLen)
          ? rawLastMove
          : null;

        G.mode = targetMode;
        G.cells = sanitizedCells;
        G.lastMove = sanitizedLastMove;

        if (targetMode === 'ultimate') {
          if (Array.isArray(src.boardWins) && src.boardWins.length === 9) {
            G.boardWins = src.boardWins.map(sanitizeBoardWinValue);
          } else {
            G.boardWins = Array.from({ length: 9 }, (_, bIdx) => {
              const w = isSubBoardVictory(sanitizedCells, bIdx * 9);
              if (w !== null) return w;
              return isSubBoardDraw(sanitizedCells, bIdx * 9) ? 'draw' : null;
            });
          }
          const rawActive = Number(src.activeBoard);
          G.activeBoard = (src.activeBoard !== null && src.activeBoard !== undefined && Number.isInteger(rawActive) && rawActive >= 0 && rawActive < 9 && G.boardWins[rawActive] === null)
            ? rawActive
            : null;
        } else {
          delete G.boardWins;
          delete G.activeBoard;
        }
      },
    },

    // Admin DevTools: reset the board in-place without recreating the match
    resetBoard: {
      noLimit: true,
      move: ({ G }) => {
        const fresh = createInitialState(G.mode || 'normal');
        G.mode = fresh.mode;
        G.cells = fresh.cells;
        G.lastMove = fresh.lastMove;
        if (fresh.mode === 'ultimate') {
          G.boardWins = fresh.boardWins;
          G.activeBoard = fresh.activeBoard;
        } else {
          delete G.boardWins;
          delete G.activeBoard;
        }
      },
    },
  },
  endIf: ({ G, ctx }) => {
    const mode = G.mode || 'normal';

    if (mode === 'ultimate') {
      // Win main game by getting 3 sub-board wins in a row
      const winner = isSubBoardVictory(G.boardWins, 0);
      if (winner !== null) {
        return { winner };
      }
      // Draw main game if all 9 sub-boards are complete
      if (G.boardWins.every(w => w !== null)) {
        return { draw: true };
      }
    } else {
      // Normal game win/draw check
      const winner = isSubBoardVictory(G.cells, 0);
      if (winner !== null) {
        return { winner };
      }
      if (isSubBoardDraw(G.cells, 0)) {
        return { draw: true };
      }
    }
  },
  ai: {
    enumerate: (G, ctx) => {
      const moves = [];
      const mode = G.mode || 'normal';

      if (mode === 'ultimate') {
        for (let i = 0; i < 81; i++) {
          const bIdx = Math.floor(i / 9);
          if (G.cells[i] === null && G.boardWins[bIdx] === null) {
            if (G.activeBoard === null || G.activeBoard === bIdx) {
              moves.push({ move: 'clickCell', args: [i] });
            }
          }
        }
      } else {
        for (let i = 0; i < 9; i++) {
          if (G.cells[i] === null) {
            moves.push({ move: 'clickCell', args: [i] });
          }
        }
      }
      return moves;
    },
  },
};

module.exports = TicTacToe;
