(function () {
  "use strict";

  const MODULE_VERSION = "0.3.8";

  const helper = window.KeepersHelper;
  if (!helper || typeof helper.registerModule !== "function") {
    console.warn("[KeepersHelper/Battle] Core module is missing.");
    return;
  }

  helper.registerModule("battle-detector", (core) => {
    const STORAGE_AUTO_ENABLED = "keepersHelper.battle.autoEnabled";
    const STORAGE_UI_SPEED_INDEX = "keepersHelper.battle.uiSpeedIndex";

    const CONFIG = {
      // Опорная скорость UI: значения в delays откалиброваны при этом множителе (x1.5).
      referenceSpeed: 1.5,
      // Нижний предел любой масштабированной задержки (мс).
      minDelayMs: 60,
      delays: {
        // [Фаза 1] Ожидание готовности UI после CARD_SELECTION.
        cardUiReady: 950,
        cardUiReadyJitter: 150,
        // [Фаза 1] Пауза перед кликом по карте (бывш. reaction).
        cardActionGap: 900,
        cardActionGapJitter: 400,
        // [Фаза 1] Пауза после клика по карте, до «В бой!» (нельзя объединять с actionGap — иначе desync).
        cardConfirm: 450,
        // [Фаза 2] Ожидание готовности UI кубиков после DICE_SELECTION.
        diceUiReady: 700,
        diceUiReadyJitter: 120,
        // [Фаза 2] Пауза перед автовыбором кубиков (бывш. reaction).
        diceActionGap: 900,
        diceActionGapJitter: 400,
        // [Фаза 2] Верхняя граница diceActionGap, когда все 6 граней уже целевые.
        diceActionGapCap: 300,
        // [ROUND_END] Задержка перед нативным skip-анимации.
        battleSkip: 450,
        // [ROUND_END] Интервал между первым и вторым click skip.
        battleSkipSecond: 140,
        // [Фаза 2] Длительность временного ускорения броска кубиков.
        diceRollBoost: 1400,
        // [UI retry] Повторная проверка DOM (кубики, overlay skip, «В бой!»).
        retryPoll: 120,
        retryPollReady: 140,
        retrySkipOverlay: 100,
        // [Старт] Задержка перед логом «Battle UI is ready».
        battleReady: 400,
        // [Фаза 1] Сколько ждать .sh_card после CARD_SELECTION.
        // Сервер уже в выборе карт, а клиент ещё крутит загрузку и «VS».
        cardDomWaitMs: 15000,
      },
      // [Фаза 2] Макс. число кубиков дополнительной стихии (гибридные комбо type: [et, other]).
      // Только вне турнира чемпионов: в ТЧ держим по оптимальной комбинации из cards.csv.
      maxSecondaryElementDice: 2,
      // [Фаза 2] Абсолютный TweenMax-scale на время анимации броска кубиков (не умножается на кнопку «Скорость»).
      diceRollAnimBoostScale: 3.2,
      // [Фаза 1] Множитель к выбранной скорости UI на время CARD_SELECTION (анимации + задержки).
      cardSelectionSpeedFactor: 1.2,
      // [Глобально] Доступные скорости анимаций для кнопки «Скорость».
      uiSpeedLevels: [1.5, 2, 3],
      // [Детектор] Частота проверки battle popup (не масштабируется).
      popupPollMs: 600,
      // [Детектор] Сколько «промахов» popup подряд считать окончанием боя.
      popupMissThreshold: 3,
    };

    function loadAutoEnabled() {
      try {
        const raw = window.localStorage.getItem(STORAGE_AUTO_ENABLED);
        if (raw === "0") return false;
        if (raw === "1") return true;
      } catch (_err) {
        // ignore
      }
      return true;
    }

    function saveAutoEnabled() {
      try {
        window.localStorage.setItem(STORAGE_AUTO_ENABLED, state.autoEnabled ? "1" : "0");
      } catch (_err) {
        // ignore
      }
    }

    function loadUiSpeedIndex() {
      const levels =
        Array.isArray(CONFIG.uiSpeedLevels) && CONFIG.uiSpeedLevels.length > 0
          ? CONFIG.uiSpeedLevels
          : [1.5];
      try {
        const raw = window.localStorage.getItem(STORAGE_UI_SPEED_INDEX);
        if (raw == null || raw === "") return 0;
        const idx = Number(raw);
        if (!Number.isInteger(idx)) return 0;
        return Math.max(0, Math.min(idx, levels.length - 1));
      } catch (_err) {
        return 0;
      }
    }

    function saveUiSpeedIndex() {
      try {
        window.localStorage.setItem(STORAGE_UI_SPEED_INDEX, String(state.uiSpeedIndex));
      } catch (_err) {
        // ignore
      }
    }

    const state = {
      battleActive: false,
      readyLogged: false,
      autoEnabled: loadAutoEnabled(),
      popupMisses: 0,
      currentPhase: null,
      currentPhaseSource: null,
      lastRecommendationKey: null,
      lastAutoCardKey: null,
      autoSelectionPendingKey: null,
      recommendationUiWaitKey: null,
      lastDiceRecommendationKey: null,
      diceRecommendationUiWaitKey: null,
      diceWarmupSkippedKey: null,
      lastAutoDiceKey: null,
      diceAutoPendingKey: null,
      lastDiceBattle: null,
      diceUiRetryTimer: null,
      diceUiRetryCount: 0,
      battleFastSkipPending: false,
      diceAnimBoostActive: false,
      diceAnimPrevScale: 1,
      diceAnimBoostTimer: null,
      uiSpeedIndex: loadUiSpeedIndex(),
      cardSelectionGen: 0,
      noContextLogged: false,
      powerErrorLogged: false,
      lastBattleSnapshotKey: null,
      noSnapshotCardsLogged: false,
      selectionIndicesLogged: false,
      cardSelectionDebugLogged: false,
      pendingPhaseCards: null,
      pendingPhaseCardsSource: null,
      cardUiWaitLogged: false,
      commandHooksInstalled: 0,
      commandHookScanTimer: null,
      pollTimer: null,
      overlay: null,
      autoButton: null,
      speedButton: null,
    };

    function log(...args) {
      core.log("[AutoBattle]", ...args);
    }

    function getSelectedUiSpeed() {
      const levels =
        Array.isArray(CONFIG.uiSpeedLevels) && CONFIG.uiSpeedLevels.length > 0
          ? CONFIG.uiSpeedLevels
          : [CONFIG.referenceSpeed || 1.5];
      const idx = Math.max(0, Math.min(state.uiSpeedIndex, levels.length - 1));
      const speed = levels[idx];
      return typeof speed === "number" && Number.isFinite(speed) && speed > 0 ? speed : 1.5;
    }

    function getCardPhaseSpeedFactor() {
      const factor = CONFIG.cardSelectionSpeedFactor;
      return typeof factor === "number" && Number.isFinite(factor) && factor > 0 ? factor : 1;
    }

    function getCurrentUiSpeed() {
      const base = getSelectedUiSpeed();
      if (state.currentPhase === "CARD_SELECTION") {
        return base * getCardPhaseSpeedFactor();
      }
      return base;
    }

    function scaleDelay(baseMs, opts = {}) {
      const base = Math.max(0, Number(baseMs) || 0);
      if (base === 0) return 0;
      const speed = Math.max(0.1, getCurrentUiSpeed());
      const ref = Math.max(0.1, CONFIG.referenceSpeed || 1.5);
      const minMs = Math.max(0, opts.min ?? CONFIG.minDelayMs ?? 60);
      const scaled = Math.round((base * ref) / speed);
      if (opts.max != null && Number.isFinite(opts.max)) {
        return Math.max(minMs, Math.min(opts.max, scaled));
      }
      return Math.max(minMs, scaled);
    }

    function scaleDelayWithJitter(baseMs, jitterMs, opts = {}) {
      const jitter = Math.max(0, Number(jitterMs) || 0);
      const extra = jitter > 0 ? Math.floor(Math.random() * (jitter + 1)) : 0;
      return scaleDelay(baseMs + extra, opts);
    }

    function cardPhaseWaitDelay() {
      return scaleDelayWithJitter(CONFIG.delays.cardUiReady, CONFIG.delays.cardUiReadyJitter);
    }

    function cardActionGapDelay() {
      return scaleDelayWithJitter(CONFIG.delays.cardActionGap, CONFIG.delays.cardActionGapJitter);
    }

    function dicePhaseWaitDelay() {
      return scaleDelayWithJitter(CONFIG.delays.diceUiReady, CONFIG.delays.diceUiReadyJitter);
    }

    function diceActionGapDelay(opts = {}) {
      const delay = scaleDelayWithJitter(CONFIG.delays.diceActionGap, CONFIG.delays.diceActionGapJitter);
      if (opts.cap) {
        return Math.min(scaleDelay(CONFIG.delays.diceActionGapCap), delay);
      }
      return delay;
    }

    function safeGetBattlePopup() {
      try {
        if (!window.app || !app.Popups) return null;
        // getByID: поверх BATTLE может лежать toast/итог/опции — getLast тогда врёт и автопилот «заканчивает» бой.
        if (typeof app.Popups.getByID === "function") {
          const byId = app.Popups.getByID("BATTLE");
          if (byId && byId.cfg && byId.cfg.id === "BATTLE") return byId;
        }
        if (typeof app.Popups.getLast !== "function") return null;
        const p = app.Popups.getLast();
        if (!p || !p.cfg) return null;
        return p.cfg.id === "BATTLE" ? p : null;
      } catch (err) {
        log("safeGetBattlePopup failed:", err);
        return null;
      }
    }

    /** Прямой Network.command(BattleCardSelected) не вызывает колбэки BattlePage — UI остаётся на выборе. Дублируем шаги клиента. */
    function listBattleCardChoiceRoots(popup) {
      const el = popup?.scroll?.el;
      if (!el) return [];
      return Array.from(el.children).filter((node) => node?.classList?.contains("sh_card"));
    }

    function findBattleCardConfirmControl(popup) {
      const root = popup?.scroll?.el;
      if (!root) return null;
      const links = root.querySelectorAll("a.btn_g, a.btn_gs, a");
      for (const a of links) {
        const t = (a.textContent || "").trim();
        if (t === "В бой!" || t.startsWith("В бой")) return a;
      }
      return null;
    }

    function listBattleDiceItems(popup) {
      const root = popup?.scroll?.el;
      if (!root) return [];
      return Array.from(root.querySelectorAll(".dice_block .dice_item"));
    }

    function isDiceItemSelected(el) {
      if (!el) return false;
      const mark = el.querySelector(".dice_item_selected");
      if (!mark) return false;
      return mark.style.display !== "none";
    }

    function countSelectedDiceItems(items) {
      if (!Array.isArray(items)) return 0;
      let n = 0;
      for (const el of items) {
        if (isDiceItemSelected(el)) n += 1;
      }
      return n;
    }

    function isControlVisible(el) {
      if (!el) return false;
      if (el.style && el.style.display === "none") return false;
      try {
        const cs = window.getComputedStyle(el);
        if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false;
      } catch (_err) {
        // ignore
      }
      return true;
    }

    function findDiceRollControl(popup) {
      const root = popup?.scroll?.el;
      if (!root) return null;
      const links = root.querySelectorAll("a.btn_g, a.btn_gs, a");
      for (const a of links) {
        if (!isControlVisible(a)) continue;
        const t = (a.textContent || "").trim();
        if (t === "Бросить" || t.startsWith("Бросить") || t === "В бой!" || t.startsWith("В бой")) return a;
      }
      return null;
    }

    function triggerBattleFastSkip(reason) {
      if (!state.autoEnabled) return;
      if (state.battleFastSkipPending) return;
      state.battleFastSkipPending = true;
      log(`Фаза BATTLE: планируем ускорение анимации. (${reason})`);

      const delay = scaleDelay(CONFIG.delays.battleSkip, { min: 0 });
      const secondMs = scaleDelay(CONFIG.delays.battleSkipSecond, { min: CONFIG.minDelayMs });
      setTimeout(() => {
        const popup = safeGetBattlePopup();
        const brd = popup?.els?.brd_r;
        if (!popup || !brd) {
          log(`Фаза BATTLE: ускорение отменено — popup/brd недоступны. (${reason})`);
          state.battleFastSkipPending = false;
          return;
        }
        const findBattleSkipOverlay = () => {
          const kids = Array.from(brd.children || []);
          return kids.reverse().find((el) => {
            if (!el || typeof el.onclick !== "function") return false;
            if (el.tagName !== "DIV") return false;
            const cs = window.getComputedStyle(el);
            if (!cs) return false;
            return cs.opacity === "0" && cs.pointerEvents !== "none";
          });
        };

        const clickOverlayTwice = (overlay) => {
          try {
            overlay.onclick();
          } catch (_e) {
            overlay.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
          }
          setTimeout(() => {
            try {
              overlay.onclick();
            } catch (_e) {
              overlay.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
            }
          }, secondMs);
        };

        const tryApply = (attempt = 0) => {
          if (!state.autoEnabled) {
            state.battleFastSkipPending = false;
            return;
          }
          const pNow = safeGetBattlePopup();
          const brdNow = pNow?.els?.brd_r;
          if (!pNow || !brdNow) {
            state.battleFastSkipPending = false;
            return;
          }
          const overlay = findBattleSkipOverlay();
          if (!overlay) {
            if (attempt < 12) {
              setTimeout(() => tryApply(attempt + 1), scaleDelay(CONFIG.delays.retrySkipOverlay));
              return;
            }
            state.battleFastSkipPending = false;
            log(`Фаза BATTLE: ускорение не применилось — не найден штатный overlay skip. (${reason})`);
            return;
          }
          clickOverlayTwice(overlay);
          state.battleFastSkipPending = false;
          log(`Фаза BATTLE: ускоряем анимацию через штатный overlay-click x2. (${reason})`);
        };

        tryApply(0);
      }, delay);
    }

    function triggerDiceRollAnimationBoost(reason) {
      if (!state.autoEnabled) return;
      if (!window.TweenMax || typeof TweenMax.globalTimeScale !== "function") return;
      if (state.diceAnimBoostActive) return;

      const boostScale = Math.max(1, CONFIG.diceRollAnimBoostScale);
      const durationMs = scaleDelay(CONFIG.delays.diceRollBoost, { min: 200 });
      state.diceAnimPrevScale = getSelectedUiSpeed();
      TweenMax.globalTimeScale(boostScale);
      state.diceAnimBoostActive = true;
      log(`Фаза DICE: ускоряем анимацию броска x${boostScale}. (${reason})`);

      if (state.diceAnimBoostTimer) {
        clearTimeout(state.diceAnimBoostTimer);
      }
      state.diceAnimBoostTimer = setTimeout(() => {
        restoreDiceAnimBoost("dice-boost-timeout");
      }, durationMs);
    }

    function restoreDiceAnimBoost(source) {
      if (state.diceAnimBoostTimer) {
        clearTimeout(state.diceAnimBoostTimer);
        state.diceAnimBoostTimer = null;
      }
      if (!state.diceAnimBoostActive) return;
      state.diceAnimBoostActive = false;
      state.diceAnimPrevScale = 1;
      applyBattleTweenScale(source || "dice-boost-end");
    }

    function cardDomWaitLimitMs() {
      const raw = Number(CONFIG.delays?.cardDomWaitMs ?? CONFIG.cardDomWaitMs);
      return Number.isFinite(raw) && raw > 0 ? raw : 15000;
    }

    function performAutobattleCardDom(bestIdx, best, sourceLabel, scoredKey, gen, deadline) {
      if (gen !== state.cardSelectionGen || !state.autoEnabled || state.currentPhase !== "CARD_SELECTION") {
        state.autoSelectionPendingKey = null;
        return;
      }
      const popup = safeGetBattlePopup();
      const roots = popup ? listBattleCardChoiceRoots(popup) : [];
      if (!roots[bestIdx]) {
        const limit = deadline || Date.now() + cardDomWaitLimitMs();
        if (Date.now() < limit) {
          if (!deadline) {
            log(
              `Фаза 1: карты ещё рисуются (idx=${bestIdx}, .sh_card=${roots.length}). Жду экран выбора до ${cardDomWaitLimitMs()}ms. (${sourceLabel})`
            );
          }
          setTimeout(
            () => performAutobattleCardDom(bestIdx, best, sourceLabel, scoredKey, gen, limit),
            scaleDelay(CONFIG.delays.retryPollReady)
          );
          return;
        }
        if (!popup) {
          log("Фаза 1: автовыбор DOM — попап BATTLE не найден.");
        } else {
          log(
            `Фаза 1: автовыбор DOM — нет карты idx=${bestIdx} (элементов .sh_card среди детей scroll: ${roots.length}). (${sourceLabel})`
          );
        }
        // Снимаем блокировку, чтобы следующий снапшот/poll мог выбрать карту снова.
        state.autoSelectionPendingKey = null;
        if (state.lastAutoCardKey === scoredKey) state.lastAutoCardKey = null;
        return;
      }

      if (state.currentPhase === "CARD_SELECTION") {
        applyBattleTweenScale("cards-dom-ready");
      }

      roots[bestIdx].click();

      const confirmMs = scaleDelay(CONFIG.delays.cardConfirm);
      const tryConfirm = (attempt = 0) => {
        if (gen !== state.cardSelectionGen) {
          state.autoSelectionPendingKey = null;
          return;
        }
        if (!state.autoEnabled) {
          state.autoSelectionPendingKey = null;
          return;
        }
        if (state.currentPhase !== "CARD_SELECTION") {
          state.autoSelectionPendingKey = null;
          return;
        }

        const p2 = safeGetBattlePopup();
        const confirm = findBattleCardConfirmControl(p2);
        if (!confirm) {
          if (attempt < 8) {
            setTimeout(() => tryConfirm(attempt + 1), scaleDelay(CONFIG.delays.retryPoll));
            return;
          }
          log("Фаза 1: автовыбор DOM — кнопка «В бой!» не найдена после клика по карте.");
          state.autoSelectionPendingKey = null;
          return;
        }
        confirm.click();
        state.lastAutoCardKey = scoredKey;
        state.autoSelectionPendingKey = null;
        log(
          `Фаза 1: автовыбор через UI (карта + «В бой!»): idx=${best.idx}, id=${best.id}, name="${best.name}", ${formatChosenCard(best)}. (${sourceLabel})`
        );
        const dicePlan = describeChamptDicePlanForCard(best);
        if (dicePlan) log(dicePlan);
      };
      setTimeout(() => tryConfirm(0), confirmMs);
    }

    function idleStatusText() {
      const version = typeof core.version === "string" ? core.version.trim() : "";
      return version ? `KH ${version}` : "KH";
    }

    function updateOverlay() {
      if (!state.overlay) return;
      const status = state.battleActive ? "BATTLE" : idleStatusText();
      state.overlay.querySelector(".ab-status").textContent = status;
      if (state.autoButton) {
        if (state.autoEnabled) {
          state.autoButton.style.background = "#0b7fff";
          state.autoButton.style.borderColor = "#60a8ff";
          state.autoButton.style.boxShadow = "0 0 8px rgba(11, 127, 255, 0.6)";
        } else {
          state.autoButton.style.background = "#2b2b2b";
          state.autoButton.style.borderColor = "#777";
          state.autoButton.style.boxShadow = "none";
        }
      }
      if (state.speedButton) {
        const levels = Array.isArray(CONFIG.uiSpeedLevels) && CONFIG.uiSpeedLevels.length > 0 ? CONFIG.uiSpeedLevels : [1.5];
        const idx = Math.max(0, Math.min(state.uiSpeedIndex, levels.length - 1));
        const speed = levels[idx];
        state.speedButton.textContent = `Скорость x${speed}`;
      }
    }

    function cardChoiceUiReady(popup) {
      return listBattleCardChoiceRoots(popup || safeGetBattlePopup()).length > 0;
    }

    function isTournamentBattlePopup(popup) {
      const p = popup || safeGetBattlePopup();
      return Boolean(p?.cfg && (p.cfg.pvpt || p.cfg.champt));
    }

    function applyBattleTweenScale(source) {
      if (!window.TweenMax || typeof TweenMax.globalTimeScale !== "function") {
        log(`Скорость UI: TweenMax.globalTimeScale недоступен. (${source})`);
        return;
      }
      if (state.diceAnimBoostActive) return;
      const base = getSelectedUiSpeed();
      // Не ускорять фазу карт, пока клиент ещё на VS/intro: в турнирах BattleUpdate
      // уже CARD_SELECTION, а .sh_card появятся только через ~1.8с. Ранний x2.4 ломает Timeline.
      const cardsReady = cardChoiceUiReady();
      const factor =
        state.currentPhase === "CARD_SELECTION" && cardsReady ? getCardPhaseSpeedFactor() : 1;
      const scale = Number((base * factor).toFixed(4));
      TweenMax.globalTimeScale(scale);
      if (factor !== 1) {
        log(`Скорость UI: x${base} × ${factor} (фаза карт) = x${scale}. (${source})`);
      } else if (state.currentPhase === "CARD_SELECTION" && !cardsReady) {
        log(`Скорость UI: x${base} (жду карты на экране, без ускорения фазы). (${source})`);
      } else {
        log(`Скорость UI: x${base}. (${source})`);
      }
    }

    function ensureOverlay() {
      if (state.overlay) return;
      const root = document.createElement("div");
      root.id = "ab-overlay";
      root.style.position = "fixed";
      root.style.top = "12px";
      root.style.right = "12px";
      root.style.zIndex = "999999";
      root.style.background = "rgba(0, 0, 0, 0.75)";
      root.style.color = "#fff";
      root.style.padding = "8px 10px";
      root.style.border = "1px solid rgba(255, 255, 255, 0.25)";
      root.style.borderRadius = "8px";
      root.style.fontFamily = "Arial, sans-serif";
      root.style.fontSize = "12px";
      root.style.display = "flex";
      root.style.flexDirection = "column";
      root.style.gap = "6px";

      const status = document.createElement("div");
      status.className = "ab-status";
      status.textContent = idleStatusText();

      const autoBtn = document.createElement("button");
      autoBtn.type = "button";
      autoBtn.textContent = "Автобой";
      autoBtn.style.cursor = "pointer";
      autoBtn.style.border = "1px solid #777";
      autoBtn.style.borderRadius = "6px";
      autoBtn.style.padding = "4px 8px";
      autoBtn.style.background = "#2b2b2b";
      autoBtn.style.color = "#fff";
      autoBtn.addEventListener("click", () => {
        state.autoEnabled = !state.autoEnabled;
        state.cardSelectionGen += 1;
        saveAutoEnabled();
        log("Автобой:", state.autoEnabled ? "вкл" : "выкл");
        updateOverlay();
      });

      const speedBtn = document.createElement("button");
      speedBtn.type = "button";
      speedBtn.textContent = "Скорость x1.5";
      speedBtn.style.cursor = "pointer";
      speedBtn.style.border = "1px solid #777";
      speedBtn.style.borderRadius = "6px";
      speedBtn.style.padding = "4px 8px";
      speedBtn.style.background = "#2b2b2b";
      speedBtn.style.color = "#fff";
      speedBtn.addEventListener("click", () => {
        const levels = Array.isArray(CONFIG.uiSpeedLevels) && CONFIG.uiSpeedLevels.length > 0 ? CONFIG.uiSpeedLevels : [1.5];
        state.uiSpeedIndex = (state.uiSpeedIndex + 1) % levels.length;
        saveUiSpeedIndex();
        if (state.diceAnimBoostActive) {
          state.diceAnimPrevScale = getSelectedUiSpeed();
        }
        applyBattleTweenScale("ui-button");
        updateOverlay();
      });

      root.appendChild(status);
      root.appendChild(autoBtn);
      root.appendChild(speedBtn);
      document.body.appendChild(root);
      state.overlay = root;
      state.autoButton = autoBtn;
      state.speedButton = speedBtn;
      applyBattleTweenScale("init");
      updateOverlay();
    }

    function getCardId(card, fallbackIdx) {
      if (!card || typeof card !== "object") return `idx:${fallbackIdx}`;
      return card.card ?? card.id ?? card.cardId ?? card.cid ?? card.card?.id ?? `idx:${fallbackIdx}`;
    }

    function isValidCardId(cardId) {
      if (typeof cardId !== "number" || !Number.isFinite(cardId)) return false;
      if (!window.app || !app.CFGUtil || typeof app.CFGUtil.getCardByID !== "function") return false;
      try {
        return Boolean(app.CFGUtil.getCardByID(cardId));
      } catch (_err) {
        return false;
      }
    }

    function getCardPower(cardId) {
      if (!isValidCardId(cardId)) return null;
      try {
        if (!window.app || !app.UserUtil || typeof app.UserUtil.getCardPower !== "function") {
          return null;
        }
        const power = app.UserUtil.getCardPower(cardId);
        return typeof power === "number" && Number.isFinite(power) ? power : null;
      } catch (err) {
        if (!state.powerErrorLogged) {
          state.powerErrorLogged = true;
          log("getCardPower failed once:", err);
        }
        return null;
      }
    }

    function getCardName(cardId) {
      if (!isValidCardId(cardId)) return `id:${cardId}`;
      try {
        const cfgCard = app.CFGUtil.getCardByID(cardId);
        if (cfgCard && typeof cfgCard.name === "string" && cfgCard.name.trim()) {
          return cfgCard.name.trim();
        }
      } catch (_err) {
        // no-op, fallback below
      }
      return `id:${cardId}`;
    }

    function isCardLike(entry) {
      if (!entry || typeof entry !== "object") return false;
      const cardId = entry.card ?? entry.id ?? entry.cardId ?? entry.cid ?? entry.card?.id;
      return typeof cardId === "number" && Number.isFinite(cardId);
    }

    function isSelectableHandLength(n) {
      return Number.isInteger(n) && n >= 1 && n <= 3;
    }

    function findCardSelectionContext(root, rootLabel) {
      const queue = [{ value: root, depth: 0, path: rootLabel }];
      const seen = new Set();
      const strictCandidates = [];
      const looseCandidates = [];

      while (queue.length > 0) {
        const { value, depth, path } = queue.shift();
        if (!value || typeof value !== "object") continue;
        if (seen.has(value)) continue;
        seen.add(value);

        const stateValue = value.state || value.s;
        const cards = value.cards || value.c || value.list;

        if (
          Array.isArray(cards) &&
          isSelectableHandLength(cards.length) &&
          cards.every((c) => c && typeof c === "object")
        ) {
          const ids = cards.map((c, idx) => getCardId(c, idx));
          const validCardCount = ids.filter((id) => isValidCardId(id)).length;
          const candidate = { cards, source: value, path, stateValue, validCardCount };
          if (stateValue === "CARD_SELECTION" && validCardCount > 0) {
            strictCandidates.push(candidate);
          } else if (
            validCardCount === cards.length &&
            isSelectableHandLength(cards.length) &&
            /battle/i.test(path)
          ) {
            looseCandidates.push(candidate);
          }
        }

        if (depth >= 7) continue;
        for (const [key, nested] of Object.entries(value)) {
          if (nested && typeof nested === "object") {
            queue.push({ value: nested, depth: depth + 1, path: `${path}.${key}` });
          }
        }
      }

      if (strictCandidates.length > 0) {
        strictCandidates.sort((a, b) => b.validCardCount - a.validCardCount);
        return strictCandidates[0];
      }
      if (looseCandidates.length > 0) {
        looseCandidates.sort((a, b) => b.validCardCount - a.validCardCount);
        return looseCandidates[0];
      }
      return null;
    }

    function getSearchRoots(popup) {
      const roots = [];
      if (!popup) return roots;
      roots.push({ value: popup, label: "popup" });
      if (popup.tmp) roots.push({ value: popup.tmp, label: "popup.tmp" });
      if (popup.cfg) roots.push({ value: popup.cfg, label: "popup.cfg" });
      if (popup.cfg && popup.cfg.options) roots.push({ value: popup.cfg.options, label: "popup.cfg.options" });
      return roots;
    }

    function normalizePhase(value) {
      if (typeof value !== "string") return null;
      const phase = value.trim().toUpperCase();
      const known = new Set([
        "INIT_BATTLE",
        "CARD_SELECTION",
        "DICE_SELECTION",
        "DICE_END",
        "ENEMY_WAIT",
        "ENEMY_READY",
        "BATTLE",
        "BATTLE_FAST",
        "ROUND_END",
        "FAST_ROUND",
        "END",
      ]);
      return known.has(phase) ? phase : null;
    }

    function detectPhase(popup) {
      const roots = getSearchRoots(popup);
      const candidates = [];

      for (const root of roots) {
        const queue = [{ value: root.value, depth: 0, path: root.label }];
        const seen = new Set();

        while (queue.length > 0) {
          const { value, depth, path } = queue.shift();
          if (!value || typeof value !== "object") continue;
          if (seen.has(value)) continue;
          seen.add(value);

          const stateVal = normalizePhase(value.state);
          const sVal = normalizePhase(value.s);
          const phase = stateVal || sVal;
          if (phase) {
            const score = /battle/i.test(path) ? 2 : 1;
            candidates.push({ phase, path, score });
          }

          if (depth >= 7) continue;
          for (const [key, nested] of Object.entries(value)) {
            if (nested && typeof nested === "object") {
              queue.push({ value: nested, depth: depth + 1, path: `${path}.${key}` });
            }
          }
        }
      }

      if (candidates.length === 0) return null;
      candidates.sort((a, b) => b.score - a.score);
      return candidates[0];
    }

    function normalizePhaseFromBattleState(phase) {
      return normalizePhase(phase);
    }

    function getBattleStateFromSnapshot(battle) {
      if (!battle || typeof battle !== "object") return null;
      return normalizePhaseFromBattleState(battle.state);
    }

    function findSmallSelectableCardArrayInObject(root, rootLabel) {
      const queue = [{ value: root, depth: 0, path: rootLabel }];
      const seen = new Set();

      while (queue.length > 0) {
        const { value, depth, path } = queue.shift();
        if (!value || typeof value !== "object") continue;
        if (seen.has(value)) continue;
        seen.add(value);

        if (Array.isArray(value) && isSelectableHandLength(value.length)) {
          const ids = value.map((card, idx) => getCardId(card, idx));
          const validCount = ids.filter((id) => isValidCardId(id)).length;
          if (validCount === value.length && validCount >= 1) {
            return { cards: value, path, validCount };
          }
        }

        if (depth >= 8) continue;
        if (Array.isArray(value)) {
          value.forEach((nested, idx) => {
            if (nested && typeof nested === "object") {
              queue.push({ value: nested, depth: depth + 1, path: `${path}[${idx}]` });
            }
          });
        } else {
          for (const [key, nested] of Object.entries(value)) {
            if (nested && typeof nested === "object") {
              queue.push({ value: nested, depth: depth + 1, path: `${path}.${key}` });
            }
          }
        }
      }

      return null;
    }

    function getSelectableCardsFromBattleSnapshot(battle) {
      if (!battle || typeof battle !== "object") return null;

      const candidates = [
        battle.cards,
        battle.m1 && battle.m1.cards,
        battle.m1 && battle.m1.c,
      ];

      for (const cards of candidates) {
        if (
          Array.isArray(cards) &&
          isSelectableHandLength(cards.length) &&
          cards.every((card) => card && typeof card === "object")
        ) {
          return { cards, path: "battle.direct" };
        }
      }

      const deepResult = findSmallSelectableCardArrayInObject(battle, "battle");
      if (deepResult) {
        return { cards: deepResult.cards, path: deepResult.path };
      }

      return null;
    }

    function debugCardSelectionSnapshot(battle, source) {
      if (state.cardSelectionDebugLogged) return;
      state.cardSelectionDebugLogged = true;

      const topKeys = Object.keys(battle || {});
      const m1Keys = Object.keys((battle && battle.m1) || {});
      const arrays = [];

      const queue = [{ value: battle, depth: 0, path: "battle" }];
      const seen = new Set();
      while (queue.length > 0) {
        const { value, depth, path } = queue.shift();
        if (!value || typeof value !== "object") continue;
        if (seen.has(value)) continue;
        seen.add(value);

        if (Array.isArray(value)) {
          arrays.push({ path, len: value.length });
        }

        if (depth >= 3) continue;
        if (Array.isArray(value)) {
          value.forEach((nested, idx) => {
            if (nested && typeof nested === "object") {
              queue.push({ value: nested, depth: depth + 1, path: `${path}[${idx}]` });
            }
          });
        } else {
          for (const [key, nested] of Object.entries(value)) {
            if (nested && typeof nested === "object") {
              queue.push({ value: nested, depth: depth + 1, path: `${path}.${key}` });
            }
          }
        }
      }

      const shortArrays = arrays
        .filter((entry) => entry.len <= 10)
        .slice(0, 30);

      log(
        `CARD_SELECTION debug (${source}): topKeys=${topKeys.join(",")}; m1Keys=${m1Keys.join(",")}; arrays<=10=`,
        shortArrays
      );
    }

    function findSelectionIndicesInBattleSnapshot(battle) {
      const deck = Array.isArray(battle?.m1?.cards) ? battle.m1.cards : null;
      if (!deck || deck.length === 0) return null;

      const queue = [{ value: battle, depth: 0, path: "battle" }];
      const seen = new Set();
      const matches = [];

      while (queue.length > 0) {
        const { value, depth, path } = queue.shift();
        if (!value || typeof value !== "object") continue;
        if (seen.has(value)) continue;
        seen.add(value);

        if (
          Array.isArray(value) &&
          isSelectableHandLength(value.length) &&
          value.every((v) => Number.isInteger(v))
        ) {
          const inRange = value.every((idx) => idx >= 0 && idx < deck.length);
          if (inRange) {
            const cards = value.map((idx) => deck[idx]).filter(Boolean);
            if (cards.length === value.length) {
              matches.push({
                indices: value.slice(),
                cards,
                path,
              });
            }
          }
        }

        if (depth >= 8) continue;
        if (Array.isArray(value)) {
          value.forEach((nested, idx) => {
            if (nested && typeof nested === "object") {
              queue.push({ value: nested, depth: depth + 1, path: `${path}[${idx}]` });
            }
          });
        } else {
          for (const [key, nested] of Object.entries(value)) {
            if (nested && typeof nested === "object") {
              queue.push({ value: nested, depth: depth + 1, path: `${path}.${key}` });
            }
          }
        }
      }

      if (matches.length === 0) return null;
      return matches[0];
    }

    function setPhase(nextPhase, source) {
      if (!nextPhase && state.currentPhase) {
        log(`Phase ended: ${state.currentPhase}`);
        if (state.currentPhase === "DICE_SELECTION") {
          restoreDiceAnimBoost("phase-end:DICE_SELECTION");
        }
        if (state.currentPhase === "CARD_SELECTION") {
          state.autoSelectionPendingKey = null;
          state.lastAutoCardKey = null;
          state.lastRecommendationKey = null;
          state.recommendationUiWaitKey = null;
          state.pendingPhaseCards = null;
          state.pendingPhaseCardsSource = null;
          state.cardUiWaitLogged = false;
          state.cardSelectionGen += 1;
        }
        if (state.currentPhase === "DICE_SELECTION") {
          state.lastDiceRecommendationKey = null;
          state.diceRecommendationUiWaitKey = null;
          state.lastAutoDiceKey = null;
          state.diceAutoPendingKey = null;
          clearDiceUiRetry();
          state.cardSelectionGen += 1;
        }
        state.currentPhase = null;
        state.currentPhaseSource = null;
        applyBattleTweenScale("phase-clear");
        return;
      }
      if (!nextPhase) return;

      if (!state.currentPhase) {
        state.currentPhase = nextPhase;
        state.currentPhaseSource = source;
        log(`Phase started: ${nextPhase} (source: ${source})`);
        applyBattleTweenScale(`phase-start:${source}`);
        // Не бустим TweenMax на старте DICE_SELECTION — UI кубиков ещё может не отрисоваться
        // (как ранний x2.4 на VS ломал .sh_card). Буст только после клика «Бросить».
        if (nextPhase === "ROUND_END") {
          triggerBattleFastSkip(`phase-start:${source}`);
        }
        return;
      }

      if (state.currentPhase !== nextPhase) {
        log(`Phase ended: ${state.currentPhase}`);
        if (state.currentPhase === "DICE_SELECTION") {
          restoreDiceAnimBoost("phase-change:DICE_SELECTION");
        }
        if (state.currentPhase === "CARD_SELECTION") {
          state.autoSelectionPendingKey = null;
          state.lastAutoCardKey = null;
          state.lastRecommendationKey = null;
          state.recommendationUiWaitKey = null;
          state.pendingPhaseCards = null;
          state.pendingPhaseCardsSource = null;
          state.cardUiWaitLogged = false;
          state.cardSelectionGen += 1;
        }
        if (state.currentPhase === "DICE_SELECTION") {
          state.lastDiceRecommendationKey = null;
          state.diceRecommendationUiWaitKey = null;
          state.lastAutoDiceKey = null;
          state.diceAutoPendingKey = null;
          clearDiceUiRetry();
          state.cardSelectionGen += 1;
        }
        state.currentPhase = nextPhase;
        state.currentPhaseSource = source;
        log(`Phase started: ${nextPhase} (source: ${source})`);
        applyBattleTweenScale(`phase-change:${source}`);
        if (nextPhase === "ROUND_END") {
          triggerBattleFastSkip(`phase-change:${source}`);
        }
      }
    }

    function isChamptBattle() {
      const popup = safeGetBattlePopup();
      return Boolean(popup && popup.cfg && popup.cfg.champt);
    }

    function comboTypes(type) {
      if (Array.isArray(type)) return type;
      if (typeof type === "string" && type) return [type];
      return [];
    }

    function weekBonus(types, value) {
      const stat = Number(value) || 0;
      if (stat <= 0) return 0;
      try {
        return Number(app.UserUtil.calculateCardComboTypesWeekBonus(comboTypes(types), stat)) || 0;
      } catch (_err) {
        return 0;
      }
    }

    function maxCardStars(cardId) {
      try {
        const stars = Number(app.CFGUtil.getCardStarsMax(cardId));
        return Number.isFinite(stars) && stars > 0 ? stars : 0;
      } catch (_err) {
        return 0;
      }
    }

    function champtBattleCard(cardId) {
      if (!isValidCardId(cardId)) return null;
      const cfg = app.CFGUtil.getCardByID(cardId);
      if (!cfg) return null;
      const stars = maxCardStars(cardId);
      const combos = Array.isArray(cfg.combos) ? cfg.combos : [];
      let power = 0;
      try {
        const levels = combos.map(() => 100);
        power = Number(app.CFGUtil.getCardPower(cardId, 100, stars, levels)) || 0;
      } catch (_err) {
        power = 0;
      }
      let hit = 0;
      let heal = 0;
      combos.forEach((combo) => {
        let scaled = combo;
        try {
          scaled = app.UserUtil.cardComboOnLevel(cfg, combo, 100, stars) || combo;
        } catch (_err) {
          scaled = combo;
        }
        const types = comboTypes(scaled.type || combo.type);
        const comboHit = Number(scaled.hit) || 0;
        const comboHeal = Number(scaled.heal) || 0;
        hit += comboHit + weekBonus(types, comboHit);
        heal += comboHeal + weekBonus(types, comboHeal);
      });
      return { power, hit, heal, output: hit + heal, stars };
    }

    function formatChosenCard(best) {
      if (best && best.champt) {
        return `pwr100=${best.power} stars=${best.stars} hit=${best.hit} heal=${best.heal}`;
      }
      return `power=${best?.power} dmgMagic=${best?.dmg?.magic} dmgNormal=${best?.dmg?.normal}`;
    }

    function pickBestFromPhaseCards(cards) {
      const getCardQualityInfo = (cardId) => {
        if (!isValidCardId(cardId)) return { quality: -1, qualityName: "?" };
        try {
          const cfgCard = app.CFGUtil.getCardByID(cardId);
          const quality = typeof cfgCard?.quality === "number" ? cfgCard.quality : -1;
          const qualityName =
            typeof app.CFGUtil.getCardQualityName === "function"
              ? app.CFGUtil.getCardQualityName(quality)
              : String(quality);
          return { quality, qualityName };
        } catch (_e) {
          return { quality: -1, qualityName: "?" };
        }
      };

      const getCardDamageStats = (card) => {
        const combos = Array.isArray(card?.combos) ? card.combos : [];
        let normal = 0;
        let magic = 0;
        for (const combo of combos) {
          const hit = typeof combo?.hit === "number" && Number.isFinite(combo.hit) ? combo.hit : 0;
          const types = Array.isArray(combo?.type) ? combo.type : [];
          if (types.includes("HIT")) normal += hit;
          if (types.includes("F") || types.includes("N") || types.includes("W")) magic += hit;
        }
        return { normal, magic, total: normal + magic };
      };

      const champt = isChamptBattle();
      const scored = cards
        .map((card, idx) => {
          const id = getCardId(card, idx);
          const entry = {
            idx,
            id,
            name: getCardName(id),
            power: getCardPower(id),
            ...getCardQualityInfo(id),
            dmg: getCardDamageStats(card),
            champt: false,
          };
          if (!champt) return entry;
          const built = champtBattleCard(id);
          if (!built) return entry;
          return {
            ...entry,
            champt: true,
            power: built.power,
            hit: built.hit,
            heal: built.heal,
            output: built.output,
            stars: built.stars,
          };
        })
        .filter((entry) => typeof entry.power === "number");

      if (scored.length === 0) {
        const keysPreview = cards.map((card, idx) => ({
          idx,
          id: getCardId(card, idx),
          keys: Object.keys(card || {}),
        }));
        log(
          `Фаза 1: есть карты для выбора (${cards.length} шт.), но не удалось посчитать мощь через app.UserUtil.getCardPower(cardId).`,
          keysPreview
        );
        return null;
      }

      scored.sort((a, b) => {
        if (a.champt || b.champt) {
          const aOut = Number(a.output) || 0;
          const bOut = Number(b.output) || 0;
          if (bOut !== aOut) return bOut - aOut;
        } else if (b.power !== a.power) {
          return b.power - a.power;
        }
        if (b.power !== a.power) return b.power - a.power;
        if (b.quality !== a.quality) return b.quality - a.quality;
        if (!a.champt && !b.champt) {
          if (b.dmg.total !== a.dmg.total) return b.dmg.total - a.dmg.total;
          if (b.dmg.magic !== a.dmg.magic) return b.dmg.magic - a.dmg.magic;
          if (b.dmg.normal !== a.dmg.normal) return b.dmg.normal - a.dmg.normal;
        }
        return a.idx - b.idx;
      });
      const best = scored[0];
      const scoredKey = scored
        .map((entry) => `${entry.id}:${entry.power}:${entry.dmg.magic}:${entry.dmg.normal}`)
        .join("|");
      return { best, scoredKey, scored };
    }

    function formatDiceSnapshot(dices) {
      if (!Array.isArray(dices)) return "[]";
      return dices.map((d, i) => `${i}:${d?.t ?? "?"}(s=${d?.s ? 1 : 0})`).join(", ");
    }

    function getBattleCardForDicePhase(battle) {
      const idx = battle?.m1?.cardIDX;
      const cards = battle?.m1?.cards;
      if (typeof idx !== "number" || idx < 0 || !Array.isArray(cards) || !cards[idx]) return null;
      return cards[idx];
    }

    function getBattleCardCfgForDicePhase(battle) {
      const card = getBattleCardForDicePhase(battle);
      if (!card) return null;
      const cid = getCardId(card, battle?.m1?.cardIDX ?? 0);
      if (typeof cid !== "number" || !isValidCardId(cid)) return null;
      try {
        return app.CFGUtil.getCardByID(cid) || null;
      } catch (_e) {
        return null;
      }
    }

    /** Доп. стихии только из гибридных комбо: в type есть и основная et, и другая F/N/W. */
    function collectSecondaryElements(card, primaryEt) {
      const secondary = [];
      const seen = new Set();
      if (!primaryEt || (primaryEt !== "F" && primaryEt !== "N" && primaryEt !== "W")) return secondary;
      const combos = Array.isArray(card?.combos) ? card.combos : [];
      for (const combo of combos) {
        const raw = Array.isArray(combo?.type)
          ? combo.type
          : typeof combo?.type === "string" && combo.type
            ? [combo.type]
            : [];
        const elems = [];
        const local = new Set();
        for (const t of raw) {
          if ((t === "F" || t === "N" || t === "W") && !local.has(t)) {
            local.add(t);
            elems.push(t);
          }
        }
        if (!elems.includes(primaryEt) || elems.length < 2) continue;
        for (const t of elems) {
          if (t !== primaryEt && !seen.has(t)) {
            seen.add(t);
            secondary.push(t);
          }
        }
      }
      return secondary;
    }

    /**
     * Оптимальные раскладки 6 кубиков из wiki/cards.csv (Σ эффект макс).
     * Только ТЧ + редкие и выше (quality>=2): не держим HIT/чужие стихии сверх целевых счётчиков.
     */
    const CHAMPT_OPTIMAL_DICE = {1:{HIT:6},2:{N:6},3:{HIT:6},4:{W:6},5:{HIT:6},6:{HIT:6},7:{HIT:6},8:{HIT:6},9:{HIT:6},10:{HIT:6},11:{HIT:6},12:{W:6},13:{HIT:6},14:{HIT:6},15:{N:6},16:{HIT:6},17:{F:6},18:{F:6},19:{HIT:6},20:{HIT:6},21:{HIT:6},22:{F:6},23:{N:6},24:{W:6},25:{N:6},26:{W:6},27:{F:6},28:{F:4,HIT:2},29:{F:2,N:2,HIT:2},30:{N:6},31:{N:3,W:3},32:{F:3,N:3},33:{N:3,W:3},34:{F:2,W:2,HIT:2},35:{F:3,W:3},36:{W:6},37:{N:6},38:{W:6},39:{N:6},40:{F:6},41:{W:6},42:{HIT:6},43:{HIT:6},44:{N:6},45:{F:6},46:{N:3,W:3},47:{F:2,N:2,HIT:2},48:{F:3,N:3},49:{F:3,W:3},50:{F:2,W:2,HIT:2},51:{W:6},52:{N:3,W:3},53:{HIT:6},54:{HIT:6},55:{F:6},56:{F:6},57:{N:6},58:{W:6},59:{F:6},60:{N:6},61:{F:2,N:2,HIT:2},62:{N:3,W:3},63:{F:3,N:3},64:{F:2,W:2,HIT:2},65:{F:3,W:3},66:{F:3,N:3},67:{F:4,HIT:2},68:{W:6},69:{N:3,W:3},70:{F:3,W:3},71:{F:6},72:{W:6},73:{N:6},74:{N:3,W:3},75:{HIT:6},76:{F:2,N:2,HIT:2},77:{N:3,W:3},78:{F:3,N:3},79:{F:2,W:2,HIT:2},80:{W:6},81:{F:6},82:{N:6},83:{F:3,W:3},84:{F:2,N:2,HIT:2},85:{N:3,W:3},86:{N:3,W:3},87:{F:2,W:2,HIT:2},88:{F:3,N:3},89:{W:6},90:{F:4,HIT:2},91:{N:6},92:{N:3,W:3},93:{F:2,N:2,HIT:2},94:{F:4,HIT:2},95:{N:3,W:3}};

    /** Канон грани: F/N/W/HIT. Учитываем cfg.dice.type.* и редкий алиас "H". */
    function normalizeDieFace(raw) {
      if (raw === "F" || raw === "N" || raw === "W" || raw === "HIT") return raw;
      if (raw === "H") return "HIT";
      try {
        const types = app.Model?.cfg?.dice?.type;
        if (!types || typeof types !== "object") return null;
        if (raw === types.HIT) return "HIT";
        if (raw === types.F) return "F";
        if (raw === types.N) return "N";
        if (raw === types.W) return "W";
      } catch (_e) {
        /* ignore */
      }
      return null;
    }

    function formatDiceTarget(target) {
      if (!target) return "";
      const labels = { F: "F", N: "N", W: "W", HIT: "HIT" };
      return ["F", "N", "W", "HIT"]
        .filter((t) => Number(target[t]) > 0)
        .map((t) => `${Number(target[t])}×${labels[t]}`)
        .join("+");
    }

    function getChamptOptimalDiceTarget(cardId) {
      const id = Number(cardId);
      if (!Number.isFinite(id)) return null;
      const raw = CHAMPT_OPTIMAL_DICE[id];
      if (!raw || typeof raw !== "object") return null;
      return {
        F: Number(raw.F) || 0,
        N: Number(raw.N) || 0,
        W: Number(raw.W) || 0,
        HIT: Number(raw.HIT) || 0,
      };
    }

    /** ТЧ: оптимум кубиков только для редких и выше (quality >= 2). */
    function shouldUseChamptOptimalDice(quality) {
      return typeof quality === "number" && quality >= 2;
    }

    function describeChamptDicePlanForCard(cardMeta) {
      if (!isChamptBattle() || !cardMeta) return null;
      const id = cardMeta.id;
      const name = typeof cardMeta.name === "string" ? cardMeta.name.trim() : "";
      const quality = cardMeta.quality;
      const qualityName =
        typeof cardMeta.qualityName === "string" && cardMeta.qualityName
          ? cardMeta.qualityName
          : String(quality);
      if (!shouldUseChamptOptimalDice(quality)) {
        return `ТЧ: «${name || "без имени"}» id=${id} rare=${qualityName}(${quality}) — оптимум только для редких+, обычная логика кубиков`;
      }
      const target = getChamptOptimalDiceTarget(id);
      if (!target || !formatDiceTarget(target)) {
        return `ТЧ: «${name || "без имени"}» id=${id} rare=${qualityName}(${quality}) — оптимум в таблице не найден, обычная логика кубиков`;
      }
      return `ТЧ: оптимум кубиков для «${name || "без имени"}» id=${id} rare=${qualityName}(${quality}): ${formatDiceTarget(target)}`;
    }

    /**
     * Держим не больше целевого числа каждой грани.
     * Сначала закрываем квоту HIT, затем F/N/W; внутри грани — уже зафиксированные (s), потом остальные.
     */
    function buildChamptOptimalDiceMask(dices, target) {
      const n = Array.isArray(dices) ? dices.length : 0;
      const mask = new Array(n).fill(0);
      if (n === 0 || !target) return { mask, taken: { F: 0, N: 0, W: 0, HIT: 0 } };

      const taken = { F: 0, N: 0, W: 0, HIT: 0 };
      const faceOrder = ["HIT", "F", "N", "W"];

      for (const face of faceOrder) {
        const need = Number(target[face]) || 0;
        if (need <= 0) continue;

        const claim = (preferLocked) => {
          for (let i = 0; i < n; i += 1) {
            if (mask[i] || taken[face] >= need) continue;
            const die = dices[i];
            if (!die) continue;
            if (preferLocked && !die.s) continue;
            if (!preferLocked && die.s) continue;
            if (normalizeDieFace(die.t) !== face) continue;
            mask[i] = 1;
            taken[face] += 1;
          }
        };

        claim(true);
        claim(false);
      }
      return { mask, taken };
    }

    /**
     * Маска для BattleDiceRoll.dices: 1 = держать кубик, 0 = отпустить (пойдёт в переброс).
     * У кубиков в бою только грани F / N / W / HIT (см. CFGUtil.getElemIMGByType).
     * — Турнир чемпионов + редкая и выше: целевые счётчики из CHAMPT_OPTIMAL_DICE (wiki/cards.csv).
     * — Простая карта (quality===0): только HIT; стихии F/N/W гоняем.
     * — Необычная и выше (вне оптимума ТЧ): HIT + все грани основной стихии et.
     * — Гибриды вне оптимума ТЧ (комбо type: [et, other]): дополнительно до maxSecondaryElementDice граней other.
     */
    function buildDiceHoldMaskFromBattle(battle, dices) {
      const n = Array.isArray(dices) ? dices.length : 0;
      if (n === 0) return { mask: [], note: "нет кубиков", cardLine: "" };

      const card = getBattleCardForDicePhase(battle);
      const cfg = getBattleCardCfgForDicePhase(battle);
      const quality = typeof cfg?.quality === "number" ? cfg.quality : 0;
      const et = typeof cfg?.et === "string" ? cfg.et.trim() : "";
      const name = cfg && typeof cfg.name === "string" ? cfg.name.trim() : "";
      const cardId = getCardId(card, battle?.m1?.cardIDX ?? 0);
      const champt = isChamptBattle();
      let optimalTarget = null;
      try {
        optimalTarget =
          champt && shouldUseChamptOptimalDice(quality) ? getChamptOptimalDiceTarget(cardId) : null;
      } catch (err) {
        log("ТЧ: не разобрал оптимум кубиков, обычная логика.", err);
        optimalTarget = null;
      }

      if (optimalTarget) {
        try {
          const { mask, taken } = buildChamptOptimalDiceMask(dices, optimalTarget);
          const held = mask.reduce((a, v) => a + (v ? 1 : 0), 0);
          const targetLine = formatDiceTarget(optimalTarget);
          const haveLine = formatDiceTarget(taken);
          const cardLine = cfg
            ? `карта хода: «${name || "без имени"}» id=${cardId} quality=${quality} et=${et || "—"} target=${targetLine}`
            : `карта хода: id=${cardId || "?"} target=${targetLine}`;
          const note = `ТЧ: цель ${targetLine}, держим ${haveLine || "ничего"} (${held}/6)`;
          const allTargetNow = mask.length > 0 && mask.every((v) => v === 1);
          return { mask, note, cardLine, allTargetNow };
        } catch (err) {
          log("ТЧ: сбой маски оптимума, обычная логика.", err);
        }
      }

      const secondaryEls = collectSecondaryElements(card, et);
      const maxSecondary = Math.max(0, Number(CONFIG.maxSecondaryElementDice) || 0);
      let champtSkipNote = "";
      if (champt) {
        champtSkipNote = shouldUseChamptOptimalDice(quality)
          ? " (оптимум ТЧ не найден — обычная логика)"
          : " (не редкая+ — обычная логика кубиков)";
      }
      const cardLine = cfg
        ? `карта хода: «${name || "без имени"}» quality=${quality} et=${et || "—"}` +
          (secondaryEls.length ? ` secondary=${secondaryEls.join(",")}` : "") +
          champtSkipNote
        : "карта хода: не удалось сопоставить m1.cardIDX + CFGUtil.getCardByID — только логика HIT";

      const mask = new Array(n).fill(0);
      for (let i = 0; i < n; i += 1) {
        if (dices[i] && normalizeDieFace(dices[i].t) === "HIT") mask[i] = 1;
      }

      const isSimple = quality === 0;
      const elemIsFNW = et === "F" || et === "N" || et === "W";

      if (!isSimple && elemIsFNW) {
        for (let i = 0; i < n; i += 1) {
          if (dices[i] && normalizeDieFace(dices[i].t) === et) mask[i] = 1;
        }
      }

      let secondaryHeld = 0;
      if (!isSimple && secondaryEls.length > 0 && maxSecondary > 0) {
        const secondarySet = new Set(secondaryEls);
        const candidates = [];
        for (let i = 0; i < n; i += 1) {
          const die = dices[i];
          const face = die ? normalizeDieFace(die.t) : null;
          if (!die || !face || !secondarySet.has(face)) continue;
          candidates.push({ i, locked: Boolean(die.s) });
        }
        // Уже зафиксированные — приоритетнее, чтобы не снимать выбор игрока/прошлого шага.
        candidates.sort((a, b) => Number(b.locked) - Number(a.locked) || a.i - b.i);
        const take = Math.min(maxSecondary, candidates.length);
        for (let k = 0; k < take; k += 1) {
          mask[candidates[k].i] = 1;
          secondaryHeld += 1;
        }
      }

      const held = mask.reduce((a, v) => a + (v ? 1 : 0), 0);
      let note;
      if (isSimple) {
        note =
          held > 0
            ? "простая карта: держим только грани HIT, F/N/W — на переброс"
            : "простая карта: HIT на столе нет — перебрасываем все кубики (ищем HIT)";
      } else if (elemIsFNW && secondaryEls.length > 0) {
        note = `гибрид: держим HIT + ${et} + до ${maxSecondary}×[${secondaryEls.join(",")}] (взято ${secondaryHeld})`;
      } else if (elemIsFNW) {
        note = `магическая карта: держим HIT и все грани стихии ${et} (остальное на переброс)`;
      } else {
        note =
          "магическая карта, но et не F/N/W — держим только HIT (как запасной вариант; при необходимости уточним правило под вашу колоду)";
      }

      const allTargetNow = mask.every((v) => v === 1);
      return { mask, note, cardLine, allTargetNow };
    }

    function clearDiceAutoLocks(snapKey) {
      state.diceAutoPendingKey = null;
      if (snapKey && state.lastDiceRecommendationKey === snapKey) {
        state.lastDiceRecommendationKey = null;
      }
      if (snapKey && state.diceRecommendationUiWaitKey === snapKey) {
        state.diceRecommendationUiWaitKey = null;
      }
    }

    function clearDiceUiRetry(resetCount = true) {
      if (state.diceUiRetryTimer) {
        clearTimeout(state.diceUiRetryTimer);
        state.diceUiRetryTimer = null;
      }
      if (resetCount) state.diceUiRetryCount = 0;
    }

    /**
     * Если UI кубиков ещё не совпал с моделью, тот же снапшот больше не придёт
     * (дедуп lastBattleSnapshotKey) — без ретрая бой зависает на DICE_SELECTION.
     */
    function scheduleDiceUiRetry(battle, sourceLabel, snapKey) {
      clearDiceUiRetry(false);
      const attempt = (state.diceUiRetryCount += 1);
      if (attempt > 12) {
        log(`Фаза 2: UI кубиков так и не готов после ${attempt - 1} попыток. (${sourceLabel})`);
        state.diceUiRetryCount = 0;
        return;
      }
      const waitMs = scaleDelay(CONFIG.delays.retryPollReady);
      state.diceUiRetryTimer = setTimeout(() => {
        state.diceUiRetryTimer = null;
        if (!state.autoEnabled || state.currentPhase !== "DICE_SELECTION") {
          state.diceUiRetryCount = 0;
          return;
        }
        if (state.diceAutoPendingKey || state.diceRecommendationUiWaitKey) return;
        if (state.lastDiceRecommendationKey === snapKey) {
          state.lastDiceRecommendationKey = null;
        }
        runPhaseTwoDiceRecommendation(battle, `${sourceLabel}:ui-retry${attempt}`);
      }, waitMs);
    }

    function runPhaseTwoDiceRecommendation(battle, sourceLabel) {
      const dices = battle?.m1?.dices;
      if (!Array.isArray(dices) || dices.length === 0) {
        log(`Фаза 2: DICE_SELECTION (${sourceLabel}), но m1.dices пуст или отсутствует.`);
        return;
      }
      state.lastDiceBattle = battle;
      const rolls = battle?.m1?.rolls;
      const rollsNum = typeof rolls === "number" && Number.isFinite(rolls) ? rolls : -1;
      /** Дедуп лога: число оставшихся бросков + для каждого кубика пара «грань t» и «уже закреплён игроком s». */
      const snapKey = `${rollsNum}|${dices.map((d) => `${d?.t ?? "?"}:${d?.s ? 1 : 0}`).join(",")}`;

      // rolls=0: клиент сам уходит в DICE_END через ~1с после анимации.
      // Нельзя жать скрытую кнопку во время rollsInProcess — ломает турнирные бои (особенно ТЧ
      // с оптимальной раскладкой, где чаще доходим до последнего броска).
      if (rollsNum <= 0) {
        if (!state.autoEnabled) return;
        if (state.lastAutoDiceKey === snapKey || state.diceAutoPendingKey === snapKey) return;
        // Отменяем отложенный клик предыдущего rolls>0 (тот же gen иначе дожимает «Бросить» в анимации).
        state.cardSelectionGen += 1;
        clearDiceUiRetry();
        state.diceRecommendationUiWaitKey = null;
        state.diceAutoPendingKey = snapKey;
        const gen = state.cardSelectionGen;
        const waitClientMs = Math.max(scaleDelay(1100, { min: 700 }), 700);
        const tryFinish = (attempt = 0) => {
          if (!state.autoEnabled || gen !== state.cardSelectionGen) {
            clearDiceAutoLocks(snapKey);
            return;
          }
          if (state.currentPhase !== "DICE_SELECTION") {
            state.lastAutoDiceKey = snapKey;
            state.diceAutoPendingKey = null;
            return;
          }
          const btn = findDiceRollControl(safeGetBattlePopup());
          const btnText = (btn?.textContent || "").trim();
          // Только видимая «В бой!» — не жать «Бросить» и не форсить skip до готовности UI.
          if (btn && btnText.startsWith("В бой")) {
            btn.click();
            state.lastAutoDiceKey = snapKey;
            state.diceAutoPendingKey = null;
            log(`Фаза 2: rolls=0, дожимаю «${btnText}» (попытка ${attempt + 1}). (${sourceLabel})`);
            setTimeout(() => {
              if (gen !== state.cardSelectionGen || !state.autoEnabled) return;
              if (state.currentPhase === "DICE_SELECTION" || state.currentPhase === "DICE_END") {
                triggerBattleFastSkip(`rolls0:${sourceLabel}`);
              }
            }, scaleDelay(CONFIG.delays.retryPollReady));
            return;
          }
          if (attempt < 8) {
            setTimeout(() => tryFinish(attempt + 1), scaleDelay(CONFIG.delays.retryPollReady));
            return;
          }
          // Клиент, скорее всего, уже ушёл в DICE_END сам — не трогаем.
          clearDiceAutoLocks(snapKey);
          log(`Фаза 2: rolls=0, жду штатный DICE_END клиента. (${sourceLabel})`);
        };
        setTimeout(() => tryFinish(0), waitClientMs);
        return;
      }

      // Первый кадр DICE_SELECTION в клиенте часто искусственный: 6xF до реального BattleDiceRoll.
      const looksLikeWarmup =
        rollsNum >= 3 && dices.length === 6 && dices.every((d) => d?.t === "F" && !d?.s);
      if (looksLikeWarmup) {
        if (state.diceWarmupSkippedKey !== snapKey) {
          state.diceWarmupSkippedKey = snapKey;
          log("Фаза 2: пропускаем стартовый прелоад кубиков (6xF до первого реального броска).");
        }
        return;
      }

      if (state.lastDiceRecommendationKey === snapKey) return;
      if (state.diceRecommendationUiWaitKey === snapKey) return;
      state.diceRecommendationUiWaitKey = snapKey;

      const waitMs = dicePhaseWaitDelay();
      const gen = (state.cardSelectionGen += 1);
      setTimeout(() => {
        state.diceRecommendationUiWaitKey = null;
        if (gen !== state.cardSelectionGen) return;
        if (state.currentPhase !== "DICE_SELECTION") return;
        if (state.lastDiceRecommendationKey === snapKey) return;
        state.lastDiceRecommendationKey = snapKey;

        const { mask, note, cardLine, allTargetNow } = buildDiceHoldMaskFromBattle(battle, dices);
        if (!state.autoEnabled) {
          log(
            `Фаза 2 РЕКОМЕНДАЦИЯ: dices=${JSON.stringify(mask)}. ${note}${allTargetNow ? " Все 6 граней уже целевые -> можно сразу жать «В бой!»." : ""}. rolls=${rollsNum >= 0 ? rollsNum : "?"}. ${cardLine}. Кубики: [${formatDiceSnapshot(
              dices
            )}]. (${sourceLabel})`
          );
          return;
        }

        if (state.lastAutoDiceKey === snapKey) return;
        if (state.diceAutoPendingKey === snapKey) return;
        state.diceAutoPendingKey = snapKey;

        const gapMs = diceActionGapDelay({ cap: allTargetNow });
        log(
          `Фаза 2: автовыбор кубиков через ${gapMs}ms (UI ~${waitMs}ms). dices=${JSON.stringify(mask)}.${allTargetNow ? " Все 6 целевые -> переходим сразу в «В бой!»." : ""} rolls=${rollsNum}. (${sourceLabel})`
        );

        setTimeout(() => {
          if (!state.autoEnabled) {
            clearDiceAutoLocks(snapKey);
            return;
          }
          if (gen !== state.cardSelectionGen) {
            clearDiceAutoLocks(snapKey);
            return;
          }
          if (state.currentPhase !== "DICE_SELECTION") {
            clearDiceAutoLocks(snapKey);
            return;
          }

          const popup = safeGetBattlePopup();
          const items = listBattleDiceItems(popup);
          if (items.length !== mask.length) {
            log(
              `Фаза 2: автовыбор кубиков отложен — в UI dice_item=${items.length}, в модели=${mask.length}.`
            );
            clearDiceAutoLocks(snapKey);
            scheduleDiceUiRetry(battle, sourceLabel, snapKey);
            return;
          }

          for (let i = 0; i < items.length; i += 1) {
            const shouldHold = mask[i] === 1;
            const selectedNow = isDiceItemSelected(items[i]);
            if (selectedNow !== shouldHold) {
              items[i].click();
            }
          }

          const applyMaskAndClick = (attempt = 0) => {
            if (gen !== state.cardSelectionGen || !state.autoEnabled || state.currentPhase !== "DICE_SELECTION") {
              clearDiceAutoLocks(snapKey);
              return;
            }
            const pNow = safeGetBattlePopup();
            const itemsNow = listBattleDiceItems(pNow);
            const rollBtnNow = findDiceRollControl(pNow);
            if (!rollBtnNow) {
              if (attempt < 8) {
                setTimeout(() => applyMaskAndClick(attempt + 1), scaleDelay(CONFIG.delays.retryPoll));
                return;
              }
              log("Фаза 2: автовыбор кубиков — кнопка броска не найдена, откладываю.");
              clearDiceAutoLocks(snapKey);
              scheduleDiceUiRetry(battle, sourceLabel, snapKey);
              return;
            }

            if (itemsNow.length !== mask.length) {
              if (attempt < 8) {
                setTimeout(() => applyMaskAndClick(attempt + 1), scaleDelay(CONFIG.delays.retryPoll));
                return;
              }
              log(
                `Фаза 2: автовыбор кубиков отложен — в UI dice_item=${itemsNow.length}, в модели=${mask.length}.`
              );
              clearDiceAutoLocks(snapKey);
              scheduleDiceUiRetry(battle, sourceLabel, snapKey);
              return;
            }

            for (let i = 0; i < itemsNow.length; i += 1) {
              const shouldHold = mask[i] === 1;
              const selectedNow = isDiceItemSelected(itemsNow[i]);
              if (selectedNow !== shouldHold) {
                itemsNow[i].click();
              }
            }

            const btnText = (rollBtnNow.textContent || "").trim();
            if (allTargetNow) {
              const selectedCount = countSelectedDiceItems(itemsNow);
              const readyForFight = selectedCount === mask.length && btnText.startsWith("В бой");
              if (!readyForFight) {
                if (attempt < 10) {
                  setTimeout(() => applyMaskAndClick(attempt + 1), scaleDelay(CONFIG.delays.retryPollReady));
                  return;
                }
                // Не бросаем ход: клики могли не пройти из‑за анимации. Жмём то, что есть.
                log(
                  `Фаза 2: все 6 целевые, UI ещё не «В бой!» (selected=${selectedCount}/${mask.length}, btn="${btnText}") — жму кнопку как есть.`
                );
              }
            }

            rollBtnNow.click();
            state.lastAutoDiceKey = snapKey;
            state.diceAutoPendingKey = null;
            clearDiceUiRetry();
            const clickedText = (rollBtnNow.textContent || "").trim() || btnText;
            log(`Фаза 2: автовыбор применён, клик по кнопке "${clickedText}".`);
            if (clickedText.startsWith("Бросить")) {
              triggerDiceRollAnimationBoost(`roll-click:${sourceLabel}`);
            }
            if (clickedText.startsWith("В бой")) {
              triggerBattleFastSkip(`after-dice-click:${sourceLabel}`);
            }
          };
          applyMaskAndClick(0);
        }, gapMs);
      }, waitMs);
    }

    function runPhaseOneCardChoice(phaseCards, sourceLabel) {
      const triple =
        Array.isArray(phaseCards) && phaseCards.length > 3
          ? phaseCards.slice(0, 3)
          : phaseCards;

      const picked = pickBestFromPhaseCards(triple);
      if (!picked) return;

      const { best, scoredKey, scored } = picked;
      const cardsListLine = scored
        .map((c) => {
          const stats = c.champt
            ? `pwr100=${c.power} stars=${c.stars} hit=${c.hit} heal=${c.heal}`
            : `power=${c.power} totalDmg=${c.dmg.total}`;
          return `idx=${c.idx} "${c.name}" rare=${c.qualityName}(${c.quality}) ${stats}`;
        });
      log(`Фаза 1 карты:\n${cardsListLine.join("\n")}\n(${sourceLabel})`);

      if (state.autoEnabled && (!Array.isArray(triple) || triple.length < 1)) {
        log(`Фаза 1: автовыбор пропущен — нет карт в снапшоте. (${sourceLabel})`);
        return;
      }

      const waitMs = cardPhaseWaitDelay();

      if (!state.autoEnabled) {
        if (state.lastRecommendationKey === scoredKey) return;
        if (state.recommendationUiWaitKey === scoredKey) return;
        state.recommendationUiWaitKey = scoredKey;
        const gen = (state.cardSelectionGen += 1);
        setTimeout(() => {
          state.recommendationUiWaitKey = null;
          if (gen !== state.cardSelectionGen) return;
          if (state.currentPhase !== "CARD_SELECTION") return;
          if (state.autoEnabled) return;
          if (state.lastRecommendationKey === scoredKey) return;
          state.lastRecommendationKey = scoredKey;
          log(
            `Фаза 1 рекомендация (после ~${waitMs}ms анимации UI): выбрать карту idx=${best.idx}, id=${best.id}, name="${best.name}", ${formatChosenCard(best)}. (${sourceLabel})`
          );
          const dicePlan = describeChamptDicePlanForCard(best);
          if (dicePlan) log(dicePlan);
        }, waitMs);
        return;
      }

      if (state.lastAutoCardKey === scoredKey) return;
      if (state.autoSelectionPendingKey === scoredKey) return;
      state.autoSelectionPendingKey = scoredKey;

      const gen = (state.cardSelectionGen += 1);
      setTimeout(() => {
        if (!state.autoEnabled) {
          state.autoSelectionPendingKey = null;
          return;
        }
        if (gen !== state.cardSelectionGen) {
          state.autoSelectionPendingKey = null;
          return;
        }
        if (state.currentPhase !== "CARD_SELECTION") {
          state.autoSelectionPendingKey = null;
          return;
        }

        const gapMs = cardActionGapDelay();
        log(
          `Фаза 1: автовыбор — UI ~${waitMs}ms + пауза ${gapMs}ms — idx=${best.idx}, name="${best.name}", ${formatChosenCard(best)}. (${sourceLabel})`
        );

        setTimeout(() => {
          if (!state.autoEnabled) {
            state.autoSelectionPendingKey = null;
            return;
          }
          if (gen !== state.cardSelectionGen) {
            state.autoSelectionPendingKey = null;
            return;
          }
          if (state.currentPhase !== "CARD_SELECTION") {
            state.autoSelectionPendingKey = null;
            return;
          }

          performAutobattleCardDom(best.idx, best, sourceLabel, scoredKey, gen);
        }, gapMs);
      }, waitMs);
    }

    function extractPhaseOneCards(battle, source) {
      const m1Cards = Array.isArray(battle?.m1?.cards) ? battle.m1.cards : null;
      if (m1Cards && m1Cards.length >= 1) {
        return {
          cards: m1Cards.slice(0, 3),
          label: `${source} -> m1.cards[0..2]`,
        };
      }

      const cardContext = getSelectableCardsFromBattleSnapshot(battle);
      if (cardContext) {
        return {
          cards: cardContext.cards,
          label: `${source} -> ${cardContext.path}`,
        };
      }

      debugCardSelectionSnapshot(battle, source);
      const idxSelection = findSelectionIndicesInBattleSnapshot(battle);
      if (idxSelection) {
        state.selectionIndicesLogged = true;
        log(
          `Фаза 1: найден выбор по индексам (${idxSelection.path}) -> [${idxSelection.indices.join(", ")}].`
        );
        return {
          cards: idxSelection.cards,
          label: `${source} -> ${idxSelection.path}`,
        };
      }

      if (!state.noSnapshotCardsLogged) {
        state.noSnapshotCardsLogged = true;
        const m1DeckLen = Array.isArray(battle?.m1?.cards) ? battle.m1.cards.length : 0;
        log(
          `Фаза 1: state=CARD_SELECTION (${source}), но карты для выбора не извлечены из snapshot. m1.cards=${m1DeckLen}`
        );
      }

      const fullDeck = Array.isArray(battle?.m1?.cards) ? battle.m1.cards : null;
      if (fullDeck && fullDeck.length > 0) {
        return {
          cards: fullDeck,
          label: `${source} -> m1.cards(full-deck fallback)`,
        };
      }
      return null;
    }

    function queuePhaseOneWhenUiReady(phaseCards, sourceLabel) {
      state.pendingPhaseCards = phaseCards;
      state.pendingPhaseCardsSource = sourceLabel;
      if (!cardChoiceUiReady()) {
        if (!state.cardUiWaitLogged) {
          state.cardUiWaitLogged = true;
          const kind = isTournamentBattlePopup() ? "турнирный бой" : "бой";
          log(
            `Фаза 1: сервер уже CARD_SELECTION, UI ещё без карт (${kind}). Жду .sh_card, скорость не трогаю. (${sourceLabel})`
          );
          // Если poll не увидит карты (раскладка DOM), всё равно пробуем через DOM-wait автоклика.
          const pending = phaseCards;
          const label = sourceLabel;
          setTimeout(() => {
            if (state.pendingPhaseCards !== pending) return;
            if (state.currentPhase !== "CARD_SELECTION") return;
            log(`Фаза 1: карты так и не появились в poll, пробую автовыбор с DOM-ожиданием. (${label})`);
            state.pendingPhaseCards = null;
            state.pendingPhaseCardsSource = null;
            state.cardUiWaitLogged = false;
            runPhaseOneCardChoice(pending, `${label} [ui-timeout]`);
          }, cardDomWaitLimitMs());
        }
        return;
      }
      flushPendingPhaseOne("ui-ready");
    }

    function flushPendingPhaseOne(reason) {
      const phaseCards = state.pendingPhaseCards;
      const sourceLabel = state.pendingPhaseCardsSource || reason;
      if (!phaseCards || !Array.isArray(phaseCards) || phaseCards.length < 1) return;
      if (state.currentPhase !== "CARD_SELECTION") return;
      if (!cardChoiceUiReady()) return;
      state.pendingPhaseCards = null;
      state.pendingPhaseCardsSource = null;
      state.cardUiWaitLogged = false;
      state.noSnapshotCardsLogged = false;
      state.selectionIndicesLogged = false;
      state.noContextLogged = false;
      applyBattleTweenScale(`cards-ready:${reason}`);
      runPhaseOneCardChoice(phaseCards, `${sourceLabel} [${reason}]`);
    }

    function handleBattleSnapshot(battle, source) {
      if (!battle || typeof battle !== "object") return;

      const phase = getBattleStateFromSnapshot(battle);
      if (phase) {
        setPhase(phase, source);
      }

      if (phase === "DICE_SELECTION") {
        state.pendingPhaseCards = null;
        state.pendingPhaseCardsSource = null;
        state.cardUiWaitLogged = false;
        runPhaseTwoDiceRecommendation(battle, source);
      }

      if (phase !== "CARD_SELECTION") return;

      // BattlePage: u.m1.model.cards[0], [1], [2] if present; idx в BattleCardSelected совпадает с позицией в этом срезе (0..2).
      const extracted = extractPhaseOneCards(battle, source);
      if (!extracted) return;
      queuePhaseOneWhenUiReady(extracted.cards, extracted.label);
    }

    /** Не затирать фазу в null: detectPhase часто не видит состояние в DOM, а фаза уже выставлена из снапшота боя (сокет/command). */
    function updatePhaseTracking(popup) {
      const detected = detectPhase(popup);
      if (!detected) return;
      // Глубокий обход popup иногда находит чужой END/INIT и срывает автовыбор на старте турнирного боя.
      if (
        (state.currentPhase === "CARD_SELECTION" || state.currentPhase === "DICE_SELECTION") &&
        (detected.phase === "END" ||
          detected.phase === "INIT_BATTLE" ||
          detected.phase === "NONE" ||
          detected.phase === "ENEMY_WAIT" ||
          detected.phase === "ENEMY_READY")
      ) {
        return;
      }
      setPhase(detected.phase, detected.path || "popup");
      if (detected.phase === "CARD_SELECTION") {
        flushPendingPhaseOne("phase-track");
      }
    }

    function onBattleDetected(source, popup) {
      if (!popup) return;
      if (state.battleActive) {
        state.popupMisses = 0;
        flushPendingPhaseOne("battle-poll");
        return;
      }

      state.battleActive = true;
      state.readyLogged = false;
      state.popupMisses = 0;
      if (typeof core.pauseBackgroundAutomation === "function") {
        core.pauseBackgroundAutomation("battle-ui");
      }
      /* Не сбрасывать currentPhase: ответ BattleUpdate мог уже выставить CARD_SELECTION через handleBattleSnapshot;
         обнуление здесь ломает отложенный автовыбор (таймер видит фазу не CARD_SELECTION). Фазу обнуляет onBattleEnded. */
      // Если снапшот уже запустил выбор карт — не сбрасываем pending, иначе турнирный бой теряет автовыбор.
      const preserveCardAuto =
        state.currentPhase === "CARD_SELECTION" &&
        (state.autoSelectionPendingKey || state.pendingPhaseCards);
      if (!preserveCardAuto) {
        state.lastRecommendationKey = null;
        state.lastAutoCardKey = null;
        state.autoSelectionPendingKey = null;
        state.recommendationUiWaitKey = null;
      }
      state.lastDiceRecommendationKey = null;
      state.diceRecommendationUiWaitKey = null;
      state.diceWarmupSkippedKey = null;
      state.lastAutoDiceKey = null;
      state.diceAutoPendingKey = null;
      clearDiceUiRetry();
      state.battleFastSkipPending = false;
      if (state.diceAnimBoostTimer) {
        clearTimeout(state.diceAnimBoostTimer);
        state.diceAnimBoostTimer = null;
      }
      state.diceAnimBoostActive = false;
      state.diceAnimPrevScale = 1;
      /* Не делаем cardSelectionGen += 1 здесь: CARD_SELECTION часто приходит из сокета/command раньше первого
         обнаружения попапа; инкремент отменял бы уже запланированный автовыбор карты в начале боя. */
      state.noContextLogged = false;
      state.powerErrorLogged = false;
      state.lastBattleSnapshotKey = null;
      state.noSnapshotCardsLogged = false;
      state.selectionIndicesLogged = false;
      state.cardSelectionDebugLogged = false;
      updateOverlay();
      log(`Battle detected from "${source}".`);

      const delay = scaleDelay(CONFIG.delays.battleReady);
      setTimeout(() => {
        const stillInBattle = state.battleActive && safeGetBattlePopup();
        if (!stillInBattle) {
          return;
        }
        if (!state.readyLogged) {
          state.readyLogged = true;
          log("Battle UI is ready. Automation can start now.");
        }
      }, delay);
    }

    function onBattleEnded() {
      if (!state.battleActive) return;
      state.battleActive = false;
      state.readyLogged = false;
      state.popupMisses = 0;
      if (typeof core.resumeBackgroundAutomation === "function") {
        core.resumeBackgroundAutomation("battle-ui");
      }
      if (state.currentPhase) {
        log(`Phase ended: ${state.currentPhase}`);
      }
      state.currentPhase = null;
      state.currentPhaseSource = null;
      state.lastRecommendationKey = null;
      state.lastAutoCardKey = null;
      state.autoSelectionPendingKey = null;
      state.recommendationUiWaitKey = null;
      state.lastDiceRecommendationKey = null;
      state.diceRecommendationUiWaitKey = null;
      state.diceWarmupSkippedKey = null;
      state.lastAutoDiceKey = null;
      state.diceAutoPendingKey = null;
      state.lastDiceBattle = null;
      clearDiceUiRetry();
      state.battleFastSkipPending = false;
      if (state.diceAnimBoostTimer) {
        clearTimeout(state.diceAnimBoostTimer);
        state.diceAnimBoostTimer = null;
      }
      state.diceAnimBoostActive = false;
      state.diceAnimPrevScale = 1;
      applyBattleTweenScale("battle-end");
      state.cardSelectionGen += 1;
      state.noContextLogged = false;
      state.powerErrorLogged = false;
      state.lastBattleSnapshotKey = null;
      state.noSnapshotCardsLogged = false;
      state.selectionIndicesLogged = false;
      state.cardSelectionDebugLogged = false;
      state.pendingPhaseCards = null;
      state.pendingPhaseCardsSource = null;
      state.cardUiWaitLogged = false;
      updateOverlay();
      log("Battle ended or popup closed.");
    }

    function startPopupPolling() {
      if (state.pollTimer) return;
      state.pollTimer = setInterval(() => {
        const popup = safeGetBattlePopup();
        if (popup) {
          state.popupMisses = 0;
          onBattleDetected("popup-poll", popup);
          updatePhaseTracking(popup);
          return;
        }

        if (!state.battleActive) return;
        state.popupMisses += 1;
        if (state.popupMisses >= CONFIG.popupMissThreshold) {
          onBattleEnded();
        }
      }, CONFIG.popupPollMs);
    }

    function hookEventDispatcher() {
      if (!app.EventDispatcher || !app.EventDispatcher.on) {
        log("EventDispatcher not available.");
        return;
      }

      app.EventDispatcher.on("battle begin", (payload) => {
        log("EventDispatcher battle begin:", payload || {});
        const popup = safeGetBattlePopup();
        if (popup) onBattleDetected("event:battle begin", popup);
      });
    }

    function hookProcessEvent() {
      if (!app.EventUtil || typeof app.EventUtil.PROCESS_EVENT !== "function") {
        log("EventUtil.PROCESS_EVENT not available.");
        return;
      }

      const original = app.EventUtil.PROCESS_EVENT.bind(app.EventUtil);
      app.EventUtil.PROCESS_EVENT = function patchedProcessEvent(event) {
        if (event && event.type === "BATTLE") {
          log("Socket event BATTLE received.");
          if (event.battle) {
            handleBattleSnapshot(event.battle, "event:BATTLE");
          }
        }
        return original(event);
      };
    }

    function wrapCommandFunction(owner, ownerPath) {
      if (!owner || typeof owner.command !== "function") return false;
      if (owner.command.__abHooked) return false;

      const originalCommand = owner.command.bind(owner);
      const wrapped = function patchedCommand(payload, callback) {
        const cmdName = payload?.cmd || "unknown";
        const isBattleCmd = cmdName.startsWith("Battle");

        if (isBattleCmd) {
          log(`Command sent: ${cmdName} (via ${ownerPath}.command)`);
        }

        const wrappedCallback = typeof callback === "function"
          ? function wrappedResponse(response) {
              try {
                if (response && response.battle) {
                  const snapshotKey = JSON.stringify({
                    state: response.battle.state,
                    st: response.battle.st,
                    cardIDX: response.battle?.m1?.cardIDX,
                    rolls: response.battle?.m1?.rolls,
                    cards: (getSelectableCardsFromBattleSnapshot(response.battle)?.cards || [])
                      .map((card, idx) => getCardId(card, idx)),
                    dices: (Array.isArray(response.battle?.m1?.dices) ? response.battle.m1.dices : []).map((d) => ({
                      t: d?.t ?? "?",
                      s: d?.s ? 1 : 0,
                    })),
                  });
                  if (snapshotKey !== state.lastBattleSnapshotKey) {
                    state.lastBattleSnapshotKey = snapshotKey;
                    handleBattleSnapshot(response.battle, `command:${cmdName}`);
                  }
                }
              } catch (err) {
                log("battle snapshot parse failed:", err);
              }
              return callback(response);
            }
          : callback;

        return originalCommand(payload, wrappedCallback);
      };

      wrapped.__abHooked = true;
      wrapped.__abOriginal = originalCommand;
      owner.command = wrapped;
      state.commandHooksInstalled += 1;
      log(`Command hook installed on ${ownerPath}.command`);
      return true;
    }

    function hookCommandResponses() {
      if (!window.app || typeof app !== "object") {
        log("app object not available for command hooks.");
        return;
      }

      const queue = [{ value: app, path: "app", depth: 0 }];
      const seen = new Set();

      while (queue.length > 0) {
        const { value, path, depth } = queue.shift();
        if (!value || typeof value !== "object") continue;
        if (seen.has(value)) continue;
        seen.add(value);

        wrapCommandFunction(value, path);

        if (depth >= 2) continue;
        for (const [key, nested] of Object.entries(value)) {
          if (nested && typeof nested === "object") {
            queue.push({ value: nested, path: `${path}.${key}`, depth: depth + 1 });
          }
        }
      }

      if (!state.commandHookScanTimer) {
        state.commandHookScanTimer = setInterval(() => {
          hookCommandResponses();
        }, 2000);
      }
    }

    ensureOverlay();
    hookEventDispatcher();
    hookProcessEvent();
    hookCommandResponses();
    startPopupPolling();
    log("Battle detector initialized.");
  }, MODULE_VERSION);
})();
