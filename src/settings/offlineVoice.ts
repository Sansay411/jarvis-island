export const LOCAL_TTS_ID = /^(supertonic-|piper-|windows:|sapi:)/;

/** Voice draft after Supertonic itself finishes downloading. */
export function offlineVoiceAfterPackDownload(model: string, currentVoice: string, supertonicVoice: string | undefined, progressId: string): string {
  if (!supertonicVoice || progressId !== "supertonic-3") return currentVoice;
  if (!model.trim().toLowerCase().startsWith("jarvis-qwen")) return currentVoice;
  if (currentVoice.startsWith("supertonic-3:")) return currentVoice;
  return supertonicVoice;
}
