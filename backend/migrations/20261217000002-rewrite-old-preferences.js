"use strict";

// the voice filter's characters, as the controls they became
const CHARACTERS = {
  granny: { pitch: 2, warmth: -3, breathiness: 43, quaver: 50 },
  oldMan: { warmth: -5, breathiness: 67, quaver: 70 },
  alien: { pitch: 3, resonance: 1.25, warmth: -1.5, robot: 100 },
  kid: { pitch: 4, warmth: -1.5 },
  robot: { pitch: -6, resonance: -1.5, warmth: -2, robot: 33 },
};
const KEYS = ["voiceFilter", "flickEnabled", "pushDuringDnd"];

/**
 * Preferences saved in forms the apps no longer read: a voice character becomes its controls under Custom,
 * `flickEnabled` becomes `beamEnabled`, and `pushDuringDnd`, which Do Not Disturb always overrode, goes.
 */
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const q = (name) => queryInterface.quoteIdentifier(name);
    const rows = await queryInterface.sequelize.query(
      `SELECT ${q("id")}, ${q("preferences")} FROM ${q("Users")} WHERE ${KEYS.map(() => `${q("preferences")} LIKE ?`).join(" OR ")}`,
      { replacements: KEYS.map((key) => `%"${key}"%`), type: Sequelize.QueryTypes.SELECT },
    );
    for (const row of rows) {
      let preferences;
      try {
        preferences = JSON.parse(row.preferences);
      } catch {
        continue;
      }
      if (!preferences || typeof preferences !== "object" || Array.isArray(preferences)) continue;
      const before = JSON.stringify(preferences);

      const audio = preferences.livekitAudioConfig;
      const character = audio && Object.hasOwn(CHARACTERS, audio.voiceFilter) ? CHARACTERS[audio.voiceFilter] : null;
      if (character) Object.assign(audio, { voiceFilter: "custom", voiceFilterOptions: { ...character } });
      if (preferences.beamEnabled == null && typeof preferences.flickEnabled === "boolean")
        preferences.beamEnabled = preferences.flickEnabled;
      delete preferences.flickEnabled;
      delete preferences.pushDuringDnd;

      const after = JSON.stringify(preferences);
      if (after !== before) await queryInterface.bulkUpdate("Users", { preferences: after }, { id: row.id });
    }
  },

  async down() {},
};
