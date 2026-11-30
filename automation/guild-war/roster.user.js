(function () {
  "use strict";

  const MODULE_VERSION = "0.1.3";

  const helper = window.KeepersHelper;
  if (!helper || typeof helper.registerModule !== "function") {
    console.warn("[KeepersHelper/GuildRoster] Core module is missing.");
    return;
  }

  // Консоль: gwLists()
  // Соперники: строение, имя, жизнь, мощь (текущие данные битвы).
  // Свои: имя, мощь боевой колоды. Жизнь персонажа не запрашивается.
  const COMMAND_TIMEOUT_MS = 15000;

  const BUILDINGS = [
    { type: 2, code: "ВБ" },
    { type: 1, code: "ЗБ" },
    { type: 4, code: "Куз" },
    { type: 3, code: "Мел" },
    { type: 5, code: "Кап" },
  ];

  let busy = false;

  function isReady() {
    return Boolean(
      window.app &&
        app.Model &&
        app.Model.user &&
        app.Network &&
        typeof app.Network.command === "function"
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

  function roundNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(n) : null;
  }

  function playerName(user) {
    if (!user) return "?";
    const raw = user.n != null && user.n !== "" ? user.n : user.id != null ? String(user.id) : "?";
    try {
      if (app.UserUtil && typeof app.UserUtil.getUserNameUpper0 === "function") {
        return app.UserUtil.getUserNameUpper0(raw);
      }
    } catch (_err) {
      // keep raw
    }
    return raw;
  }

  function findTower(guild, type) {
    const towers = guild && Array.isArray(guild.t) ? guild.t : [];
    for (let i = 0; i < towers.length; i++) {
      if (towers[i] && towers[i].t === type) return towers[i];
    }
    return null;
  }

  function findMember(guild, userId) {
    const members = guild && Array.isArray(guild.m) ? guild.m : [];
    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      if (member && member.u && member.u.id === userId) return member;
    }
    return null;
  }

  function slotMemberId(slot) {
    if (!slot || typeof slot !== "object") return null;
    const marker = slot.m;
    if (marker == null || marker === 0 || marker === "") return null;
    if (typeof marker === "object") {
      return marker.id == null || marker.id === "" ? null : marker.id;
    }
    return marker;
  }

  function enemyGuild(battle, ownGuildId) {
    if (!battle || ownGuildId == null) return null;
    const g1 = battle.g1;
    const g2 = battle.g2;
    if (g1 && g1.id === ownGuildId) return g2 || null;
    if (g2 && g2.id === ownGuildId) return g1 || null;
    return null;
  }

  function enemyRows(battle, ownGuildId) {
    const enemy = enemyGuild(battle, ownGuildId);
    if (!enemy) return null;
    const rows = [];
    for (let i = 0; i < BUILDINGS.length; i++) {
      const building = BUILDINGS[i];
      const tower = findTower(enemy, building.type);
      const slots = tower && tower.slots && Array.isArray(tower.slots.list) ? tower.slots.list : [];
      for (let s = 0; s < slots.length; s++) {
        const userId = slotMemberId(slots[s]);
        if (userId == null) continue;
        const member = findMember(enemy, userId);
        const name = member ? playerName(member.u) : String(userId);
        const health = member ? roundNumber(member.h) : null;
        const power = member && member.d ? roundNumber(member.d.p) : null;
        rows.push([building.code, name, health == null ? "" : health, power == null ? "" : power]);
      }
    }
    return rows;
  }

  function selfDeckPower() {
    try {
      if (app.UserUtil && typeof app.UserUtil.getDeckCardsPower === "function") {
        return roundNumber(app.UserUtil.getDeckCardsPower());
      }
    } catch (_err) {
      return null;
    }
    return null;
  }

  function profileDeckPower(info) {
    return info ? roundNumber(info.deck_power) : null;
  }

  function formatCell(value) {
    return value == null || value === "" ? "" : String(value);
  }

  function formatLists(enemies, guild) {
    const lines = ["Соперники", "строение, имя, жизнь, мощь"];
    if (enemies == null) {
      lines.push("Нет текущей битвы");
    } else if (!enemies.length) {
      lines.push("Защитников нет");
    } else {
      for (let i = 0; i < enemies.length; i++) {
        lines.push(enemies[i].join(", "));
      }
    }
    lines.push("");
    lines.push("Гильдия");
    lines.push("имя, мощь");
    if (!guild.length) {
      lines.push("Состав гильдии пуст");
    } else {
      for (let i = 0; i < guild.length; i++) {
        const row = guild[i];
        lines.push([row.name, formatCell(row.power)].join(", "));
      }
    }
    return lines.join("\n");
  }

  async function collect() {
    const user = app.Model.user;
    const ownGuildId = user.guild ? user.guild.id : null;
    const battle = user.gw && user.gw.b;
    const enemies = ownGuildId == null ? null : enemyRows(battle, ownGuildId);

    await sendCommand({ cmd: "GuildMembersRefresh" });
    const guildState = app.Model.user.guild;
    const entries = guildState && Array.isArray(guildState.e) ? guildState.e : [];
    const guild = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const member = entry && entry.u;
      if (!member || member.id == null) continue;
      const name = playerName(member);
      if (member.id === app.Model.user.id) {
        guild.push({ name, power: selfDeckPower() });
        continue;
      }
      const response = await sendCommand({ cmd: "UserInfo", user: member.id });
      const info = response && !response.error ? response.info || response : null;
      guild.push({ name, power: profileDeckPower(info) });
    }
    guild.sort((a, b) => (Number(b.power) || 0) - (Number(a.power) || 0) || a.name.localeCompare(b.name, "ru"));
    return formatLists(enemies, guild);
  }

  function gwLists() {
    if (!isReady()) return "Игра ещё не загружена";
    if (busy) return "Список уже собирается";
    busy = true;
    collect()
      .then((report) => {
        console.log(report);
      })
      .catch((err) => {
        console.log("Не удалось собрать списки", err);
      })
      .finally(() => {
        busy = false;
      });
  }

  helper.gwLists = gwLists;
  window.gwLists = gwLists;

  helper.registerModule("guild-roster", (core) => {
    core.gwLists = gwLists;
    window.gwLists = gwLists;
  }, MODULE_VERSION);
})();
