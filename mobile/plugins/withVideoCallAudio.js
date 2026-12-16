const { withDangerousMod } = require("expo/config-plugins");
const { preserveCallAudio, patchExpoVideo } = require("../scripts/patch-expo-video.cjs");

module.exports = (config) =>
  withDangerousMod(config, [
    "ios",
    (mod) => {
      patchExpoVideo(mod.modRequest.projectRoot);
      return mod;
    },
  ]);

module.exports.preserveCallAudio = preserveCallAudio;
