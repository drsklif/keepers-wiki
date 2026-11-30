(function () {
  "use strict";

  const MODULE_VERSION = "0.1.0";

  const helper = window.KeepersHelper;
  if (!helper || typeof helper.registerModule !== "function") {
    console.warn("[KeepersHelper/GuildAttendance] Core module is missing.");
    return;
  }

  // Консоль: gwAttendance()
  // Прогул — игрок не атаковал, а в журнале к концу боя остался живой защитник.
  // Если всех добитых врагов больше нет, молчание не прогул: бить было некого.
  const COMMAND_TIMEOUT_MS = 15000;

  let busy = false;

  function isReady() {
    return Boolean(
      window.app &&
        app.Model &&
        app.Model.user &&
        app.Network &&
        typeof app.Network.command === "function" &&
        app.TimeUtil &&
        typeof app.TimeUtil._getMoscowTime === "function"
    );
  }

  function sendCommand(body) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ error: { code: "timeout" } });
      }, COMMAND_TIMEOUT_MS);
      try {
        app.Network.command(body, (response) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(response || {});
        });
      } catch (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ error: { code: "throw", message: String(err && err.message ? err.message : err) } });
      }
    });
  }

  function plural(n, one, few, many) {
    const n10 = n % 10;
    const n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return one;
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
    return many;
  }

  function playerName(user) {
    if (!user) return "?";
    const raw = user.n != null && user.n !== "" ? user.n : String(user.id);
    try {
      if (app.UserUtil && typeof app.UserUtil.getUserNameUpper0 === "function") {
        return app.UserUtil.getUserNameUpper0(raw);
      }
    } catch (_err) {
      // keep raw
    }
    return raw;
  }

  function formatDate(ct) {
    const date = app.TimeUtil._getMoscowTime(ct);
    const day = String(date.getDate()).padStart(2, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    return day + "." + month;
  }

  function readRoster() {
    const roster = new Map();
    const list = app.Model.user.guild && Array.isArray(app.Model.user.guild.e) ? app.Model.user.guild.e : [];
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      const user = entry && entry.u;
      if (!user || user.id == null) continue;
      roster.set(user.id, { id: user.id, name: playerName(user), attacks: 0, skips: 0 });
    }
    return roster;
  }

  const BUILDING_CODES = { 1: "ЗБ", 2: "ВБ", 3: "Мел", 4: "Куз", 5: "Кап" };

  // Журнал атаки нашей гильдии. Живой — враг, которого так и не победили
  // и чьё здание не отмечено как захваченное.
  // Здание без единой записи не доказывает, что защитники там были.
  function readAttackLog(logs, ourGuildId) {
    const attackers = new Map();
    const buildings = new Map();
    const list = Array.isArray(logs) ? logs : [];
    for (let i = 0; i < list.length; i++) {
      const log = list[i];
      if (!log || log.g1 !== ourGuildId) continue;
      let building = buildings.get(log.t);
      if (!building) {
        building = { captured: false, defenders: new Map() };
        buildings.set(log.t, building);
      }
      if (log.s === 2) building.captured = true;
      const attacker = log.u1;
      const defender = log.u2;
      if (!attacker || attacker.id == null || !defender || defender.id == null) continue;
      let stats = attackers.get(attacker.id);
      if (!stats) {
        stats = { id: attacker.id, name: playerName(attacker), attacks: 0 };
        attackers.set(attacker.id, stats);
      } else if (attacker.n) {
        stats.name = playerName(attacker);
      }
      stats.attacks += 1;
      let state = building.defenders.get(defender.id);
      if (!state) state = { killed: false };
      if (log.s === 1 || log.r === attacker.id) state.killed = true;
      building.defenders.set(defender.id, state);
    }
    let alive = 0;
    const missing = [];
    for (let type = 1; type <= 5; type++) {
      const building = buildings.get(type);
      if (!building) {
        missing.push(BUILDING_CODES[type]);
        continue;
      }
      if (building.captured) continue;
      for (const state of building.defenders.values()) {
        if (!state.killed) alive += 1;
      }
    }
    return { attackers, alive, missing };
  }

  function ensurePlayer(roster, id, name) {
    let player = roster.get(id);
    if (!player) {
      player = { id, name: name || String(id), attacks: 0, skips: 0 };
      roster.set(id, player);
    } else if (name) {
      player.name = name;
    }
    return player;
  }

  function formatReport(roster, days) {
    const lines = [];
    const players = Array.from(roster.values());
    players.sort((a, b) => b.skips - a.skips || a.attacks - b.attacks || a.name.localeCompare(b.name, "ru"));
    lines.push("Участие, битв " + days.length);
    if (!players.length) {
      lines.push("Состав гильдии пуст, в журнале атак тоже нет имён");
    }
    for (let i = 0; i < players.length; i++) {
      const player = players[i];
      lines.push(
        player.name +
          " — " +
          player.attacks +
          " " +
          plural(player.attacks, "атака", "атаки", "атак") +
          ", " +
          player.skips +
          " " +
          plural(player.skips, "прогул", "прогула", "прогулов")
      );
    }
    lines.push("");
    for (let i = 0; i < days.length; i++) {
      const day = days[i];
      if (day.broken) {
        lines.push(day.date + " журнал не загрузился");
      } else if (day.alive > 0) {
        const names = day.missed.length ? day.missed.join(", ") : "все били";
        lines.push(day.date + " живых " + day.alive + ", не били: " + names);
      } else if (day.missing && day.missing.length) {
        lines.push(day.date + " нет журнала: " + day.missing.join(", "));
      } else {
        lines.push(day.date + " добили, атак " + day.attackCount);
      }
    }
    return lines.join("\n");
  }

  async function collect() {
    await sendCommand({ cmd: "GuildMembersRefresh" });
    const ownGuildId = app.Model.user.guild ? app.Model.user.guild.id : null;
    if (ownGuildId == null) return "Нет данных гильдии";
    const history = await sendCommand({ cmd: "GuildWarHistory" });
    if (history.error) return "История битв недоступна";
    const battles = Array.isArray(history.list) ? history.list.slice() : [];
    if (!battles.length) return "История битв пуста";
    battles.sort((a, b) => (Number(a.ct) || 0) - (Number(b.ct) || 0));

    const roster = readRoster();
    const days = [];
    for (let i = 0; i < battles.length; i++) {
      const battle = battles[i];
      if (!battle || battle.id == null) continue;
      const response = await sendCommand({ cmd: "GuildWarHistoryLogs", id: battle.id });
      if (response.error) {
        days.push({
          date: formatDate(battle.ct),
          alive: 0,
          attackCount: 0,
          missed: [],
          broken: true,
        });
        continue;
      }
      const parsed = readAttackLog(response.logs, ownGuildId);
      let attackCount = 0;
      for (const attacker of parsed.attackers.values()) {
        const player = ensurePlayer(roster, attacker.id, attacker.name);
        player.attacks += attacker.attacks;
        attackCount += attacker.attacks;
      }
      const missed = [];
      if (parsed.alive > 0) {
        for (const player of roster.values()) {
          if (!parsed.attackers.has(player.id)) {
            player.skips += 1;
            missed.push(player.name);
          }
        }
        missed.sort((a, b) => a.localeCompare(b, "ru"));
      }
      days.push({
        date: formatDate(battle.ct),
        alive: parsed.alive,
        attackCount,
        missed,
        missing: parsed.missing,
      });
    }
    return formatReport(roster, days);
  }

  function gwAttendance() {
    if (!isReady()) return "Игра ещё не загружена";
    if (busy) return "Отчёт уже собирается";
    busy = true;
    collect()
      .then((report) => {
        console.log(report);
      })
      .catch((err) => {
        console.log("Не удалось собрать участие", err);
      })
      .finally(() => {
        busy = false;
      });
  }

  helper.gwAttendance = gwAttendance;
  window.gwAttendance = gwAttendance;

  helper.registerModule("guild-attendance", (core) => {
    core.gwAttendance = gwAttendance;
    window.gwAttendance = gwAttendance;
  }, MODULE_VERSION);
})();
