import { describe, expect, it } from "vitest";
import { offlineVoiceAfterPackDownload } from "./offlineVoice";

describe("offline voice after pack download", () => {
  it("upgrades fallback and cloud voices to Supertonic only for offline profiles", () => {
    for (const fallback of ["piper-ru-ruslan", "windows:Microsoft Dmitry", "sapi:0", "edge:ru-RU-DmitryNeural", ""]) {
      expect(offlineVoiceAfterPackDownload("jarvis-qwen3.5:2b", fallback, "supertonic-3:6", "supertonic-3")).toBe("supertonic-3:6");
    }
    expect(offlineVoiceAfterPackDownload("jarvis-qwen3.5:2b", "supertonic-3:1", "supertonic-3:6", "supertonic-3")).toBe("supertonic-3:1");
    expect(offlineVoiceAfterPackDownload("qwen3.5:2b", "piper-ru-ruslan", "supertonic-3:6", "supertonic-3")).toBe("piper-ru-ruslan");
    expect(offlineVoiceAfterPackDownload("jarvis-qwen3.5:2b", "piper-ru-ruslan", undefined, "supertonic-3")).toBe("piper-ru-ruslan");
    expect(offlineVoiceAfterPackDownload("jarvis-qwen3.5:2b", "piper-ru-ruslan", "supertonic-3:6", "gigaam-v4")).toBe("piper-ru-ruslan");
    expect(offlineVoiceAfterPackDownload("jarvis-qwen3.5:2b", "windows:Microsoft Dmitry", "supertonic-3:6", "piper-ru-ruslan")).toBe("windows:Microsoft Dmitry");
  });
});
