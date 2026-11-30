// ==UserScript==
// @name         Keepers Helper
// @namespace    https://keepers.local/
// @version      0.3.13
// @description		Automation of actions for the game Keepers
// @description:en	Automation of actions for the game Keepers
// @description:ru	Автоматизация рутинных действий в игре Keepers
// @author          anonymous
// @match        https://keepers.mobi/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  "use strict";

  // Версия сборки. Должна совпадать с // @version в шапке.
  // PATCH — исправление, MINOR — новое поведение, MAJOR — ломающее изменение API или ключей хранения.
  const VERSION = "0.3.13";

  const helper = {
    version: VERSION,
    config: {
      debug: true,
      appReadyPollMs: 500,
    },
    state: {
      appReady: false,
      modulesInitialized: false,
      /** reason → untilMs (Infinity = пока не снимут). Пауза арены/квестов, пока бой ещё без попапа. */
      backgroundPauseUntil: Object.create(null),
    },
    modules: [],
    log(...args) {
      if (!this.config.debug) return;
      console.log("[KeepersHelper]", ...args);
    },
    registerModule(name, initFn, version) {
      if (typeof initFn !== "function") return;
      const moduleVersion = typeof version === "string" && version.trim() ? version.trim() : "";
      this.modules.push({ name, initFn, version: moduleVersion });
      this.log(`Module registered: ${name}`);
      if (this.state.appReady) {
        this.initModules();
      }
    },
    initModules() {
      if (this.state.modulesInitialized) return;
      this.state.modulesInitialized = true;

      for (const mod of this.modules) {
        try {
          mod.initFn(this);
          const versionLabel = mod.version ? ` ${mod.version}` : "";
          this.log(`Module initialized: ${mod.name}${versionLabel}`);
        } catch (err) {
          this.log(`Module init failed: ${mod.name}`, err);
        }
      }
    },
    isAppReady() {
      return Boolean(
        window.app &&
          app.EventDispatcher &&
          app.EventUtil &&
          app.Popups
      );
    },
    isBattleOpen() {
      try {
        if (!window.app || !app.Popups) return false;
        if (typeof app.Popups.getByID === "function") {
          return Boolean(app.Popups.getByID("BATTLE"));
        }
        const last = typeof app.Popups.getLast === "function" ? app.Popups.getLast() : null;
        return Boolean(last && last.cfg && last.cfg.id === "BATTLE");
      } catch (_err) {
        return false;
      }
    },
    /**
     * Мягкая пауза фоновых модулей (арена и т.п.), пока попап BATTLE ещё не в Popups
     * (поиск соперника ТЧ/Френы, restoreBattle, battle begin).
     * @param {string} reason
     * @param {number} [ms] если >0 — автоснятие через ms; иначе держать до resume.
     */
    pauseBackgroundAutomation(reason, ms) {
      const key = String(reason || "lock");
      const holdMs = Number(ms);
      this.state.backgroundPauseUntil[key] =
        Number.isFinite(holdMs) && holdMs > 0 ? Date.now() + holdMs : Infinity;
    },
    resumeBackgroundAutomation(reason) {
      delete this.state.backgroundPauseUntil[String(reason || "lock")];
    },
    hasBackgroundPauseLocks() {
      const map = this.state.backgroundPauseUntil || Object.create(null);
      const now = Date.now();
      let active = false;
      for (const key of Object.keys(map)) {
        const until = map[key];
        if (until === Infinity || (typeof until === "number" && until > now)) {
          active = true;
          continue;
        }
        delete map[key];
      }
      return active;
    },
    shouldPauseBackgroundAutomation() {
      return this.isBattleOpen() || this.hasBackgroundPauseLocks();
    },
    boot() {
      const timer = setInterval(() => {
        if (!this.isAppReady()) return;

        clearInterval(timer);
        this.state.appReady = true;
        this.log("Core initialized.");
        this.initModules();
      }, this.config.appReadyPollMs);
    },
  };

  window.KeepersHelper = helper;
  helper.boot();
})();
