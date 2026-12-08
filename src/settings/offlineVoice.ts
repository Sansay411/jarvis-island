export const LOCAL_TTS_ID = /^(supertonic-|piper-|windows:|sapi:)/;

/** Voice draft after the offline speech pack finishes downloading. */
export function offlineVoiceAfterPackDownload(model: string, currentVoice: string, supertonicVoice: string | undefined): string {
  if (!supertonicVoice) return currentVoice;
  if (!model.trim().toLowerCase().startsWith("jarvis-qwen")) return currentVoice;
  if (currentVoice.startsWith("supertonic-3:")) return currentVoice;
  return supertonicVoice;
}
