const fs = require('fs');
const path = require('path');

class GameLoader {
  constructor(gameModulesDir, configPath) {
    this.gameModulesDir = gameModulesDir || path.join(__dirname, '../game_modules');
    this.configPath = configPath || path.join(__dirname, '../games.config.json');
    this.games = [];
    this.gameMetadata = [];
  }

  loadConfig() {
    if (this.configPath && fs.existsSync(this.configPath)) {
      try {
        return JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      } catch (err) {
        console.error(`[GAME-LOADER] Error reading config file ${this.configPath}:`, err.message);
      }
    }
    return {};
  }

  getGameConfigEntry(config, dirName, manifestId) {
    if (!config || typeof config !== 'object') return undefined;

    const keysToCheck = [
      manifestId,
      manifestId ? manifestId.toLowerCase() : null,
      dirName,
      dirName ? dirName.toLowerCase() : null
    ].filter(Boolean);

    for (const key of keysToCheck) {
      if (Object.prototype.hasOwnProperty.call(config, key)) {
        return config[key];
      }
    }

    for (const [confKey, val] of Object.entries(config)) {
      const lowerConfKey = confKey.toLowerCase();
      if (keysToCheck.some(k => k.toLowerCase() === lowerConfKey)) {
        return val;
      }
    }

    return undefined;
  }

  isGameEnabled(config, dirName, manifestId) {
    const val = this.getGameConfigEntry(config, dirName, manifestId);
    if (typeof val === 'boolean') return val;
    if (typeof val === 'object' && val !== null && typeof val.enabled === 'boolean') {
      return val.enabled;
    }
    // Unlisted games default to private (Admin Only) until explicitly enabled in games.config.json
    return false;
  }

  loadAll() {
    this.games = [];
    this.gameMetadata = [];

    const config = this.loadConfig();

    if (!fs.existsSync(this.gameModulesDir)) {
      console.warn(`[GAME-LOADER] Directory ${this.gameModulesDir} does not exist`);
      return { games: [], metadata: [] };
    }

    const entries = fs.readdirSync(this.gameModulesDir, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;

      const dirName = entry.name;
      const gameDir = path.join(this.gameModulesDir, dirName);
      const manifestPath = path.join(gameDir, 'game.json');

      if (!fs.existsSync(manifestPath)) {
        console.warn(`[GAME-LOADER] Skipping ${dirName}: No game.json found`);
        continue;
      }

      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

        if (manifest.status === 'inactive') {
          console.log(`[GAME-LOADER] Skipping ${manifest.name || dirName}: marked inactive`);
          continue;
        }

        const isEnabled = this.isGameEnabled(config, dirName, manifest.id);

        let gameDef = null;
        const candidates = [
          path.join(gameDir, 'game.cjs'),
          path.join(gameDir, 'game.js'),
          path.join(gameDir, 'index.cjs'),
          path.join(gameDir, 'index.js')
        ];

        for (const candidate of candidates) {
          if (fs.existsSync(candidate)) {
            try {
              gameDef = require(candidate);
              if (gameDef) break;
            } catch (loadErr) {
              console.error(`[GAME-LOADER] Error requiring ${candidate}:`, loadErr.message);
            }
          }
        }

        if (!gameDef) {
          console.warn(`[GAME-LOADER] Skipping ${manifest.name || dirName}: No valid game definition found (game.cjs, game.js, index.js)`);
          continue;
        }

        const game = gameDef.default || gameDef;
        
        if (!game.name && manifest.id) {
          game.name = manifest.id;
        }

        const supportsBots = Boolean(
          manifest.supportsBots ||
          manifest.bots ||
          fs.existsSync(path.join(gameDir, 'bot-runner.cjs'))
        );

        this.games.push(game);
        this.gameMetadata.push({
          id: manifest.id || game.name || dirName,
          name: manifest.name || dirName,
          dirName: dirName,
          description: manifest.description || '',
          playerCounts: manifest.playerCounts || (manifest.minPlayers ? [manifest.minPlayers] : [2]),
          minPlayers: manifest.minPlayers || (manifest.playerCounts ? manifest.playerCounts[0] : 2),
          maxPlayers: manifest.maxPlayers || (manifest.playerCounts ? manifest.playerCounts[manifest.playerCounts.length - 1] : 2),
          supportsBots,
          icon: manifest.icon || 'bi-dice-5',
          logo: (manifest.toolbar && manifest.toolbar.logo) || manifest.logo || (manifest.navbar && manifest.navbar.logo) || null,
          manual: (manifest.toolbar && manifest.toolbar.manual) || manifest.manual || (manifest.navbar && manifest.navbar.manual) || null,
          links: (manifest.toolbar && manifest.toolbar.links) || manifest.links || (manifest.navbar && manifest.navbar.links) || [],
          zoom: (manifest.toolbar && manifest.toolbar.zoom !== undefined)
            ? manifest.toolbar.zoom
            : (manifest.zoom !== undefined ? manifest.zoom : undefined),
          audio: Boolean(manifest.toolbar && (manifest.toolbar.audio || manifest.toolbar.volume)),
          language: Boolean(manifest.toolbar && manifest.toolbar.language),
          saveLoad: Boolean(manifest.toolbar && manifest.toolbar.saveLoad),
          newGame: Boolean(manifest.toolbar && manifest.toolbar.newGame),
          tags: manifest.tags || [],
          version: manifest.version || '1.0.0',
          modes: manifest.modes || [],
          options: manifest.options || [],
          devTools: manifest.devTools || manifest.tools || manifest.dev_tools || [],
          testModes: manifest.testModes || manifest.test_modes || [],
          hidden: Boolean(manifest.hidden || manifest.internal),
          enabled: isEnabled
        });

        console.log(`[GAME-LOADER] Successfully loaded game: ${manifest.name} (${manifest.id || game.name})${isEnabled ? '' : ' [Config: Disabled for regular users]'}`);
      } catch (err) {
        console.error(`[GAME-LOADER] Error loading game module ${dirName}:`, err.message);
      }
    }

    return {
      games: this.games,
      metadata: this.gameMetadata
    };
  }

  getGames() {
    return this.games;
  }

  getMetadata({ isAdmin = false } = {}) {
    const config = this.loadConfig();
    return this.gameMetadata
      .filter(meta => !meta.hidden)
      .map(meta => {
        const enabled = this.isGameEnabled(config, meta.dirName || meta.id, meta.id);
        if (!isAdmin) {
          const { devTools, testModes, hidden, ...safeMeta } = meta;
          return {
            ...safeMeta,
            enabled
          };
        }
        const { hidden, ...adminMeta } = meta;
        return {
          ...adminMeta,
          enabled
        };
      })
      .filter(meta => isAdmin || meta.enabled !== false);
  }
}

module.exports = GameLoader;
