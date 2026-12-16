const fs = require("node:fs");
const path = require("node:path");

const MARKER = "// Refract: a LiveKit call owns the recording session, including while video is paused.";
const ANCHOR = "    let audioSession = AVAudioSession.sharedInstance()";

/**
 * A LiveKit call's microphone stops if expo-video reconfigures iOS's shared
 * session. expo-video 58 keeps a recording session's category itself, but it
 * still activates the session for a playing video. Leave an existing recording
 * session entirely to its owner when the video mixes or is idle.
 */
function preserveCallAudio(source) {
  if (source.includes(MARKER)) return source;
  if (!source.includes(ANCHOR)) {
    throw new Error("expo-video's iOS audio manager changed; review the call audio compatibility patch.");
  }
  return source.replace(
    ANCHOR,
    `${ANCHOR}\n\n    ${MARKER}\n` +
      "    if audioSession.category == .playAndRecord\n" +
      "      && !videoPlayers.allObjects.contains(where: { $0.isPlaying && $0.audioMixingMode != .mixWithOthers }) {\n" +
      "      return\n" +
      "    }",
  );
}

function patchExpoVideo(projectRoot) {
  const packageFile = require.resolve("expo-video/package.json", { paths: [projectRoot] });
  const manager = path.join(path.dirname(packageFile), "ios", "VideoManager.swift");
  const source = fs.readFileSync(manager, "utf8");
  const patched = preserveCallAudio(source);
  if (patched === source) return false;
  fs.writeFileSync(manager, patched);
  return true;
}

module.exports = { preserveCallAudio, patchExpoVideo };

if (require.main === module) {
  try {
    patchExpoVideo(path.resolve(__dirname, ".."));
  } catch (error) {
    console.error(`expo-video call audio patch failed: ${error.message}`);
    process.exitCode = 1;
  }
}
