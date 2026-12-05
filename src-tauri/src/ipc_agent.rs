//! IPC for the agent, settings, secrets, memories and history.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::agent::{Agent, AgentStatus, HistoryItem, SendResult};
use crate::ai::{self, types::{ChatMessage, Completion, Role}};
use crate::error::{AppError, AppResult};
use crate::platform;
use crate::state::AppState;
use crate::store::{
    secrets,
    settings::{should_auto_open_onboarding, ProviderPreset, Settings, ONBOARDING_VERSION, PRESETS},
    Memory, TaskRecord,
};

// ---------- agent ----------

#[tauri::command]
pub async fn agent_status(agent: State<'_, Arc<Agent>>) -> AppResult<AgentStatus> {
    let agent = agent.inner().clone();
    platform::blocking(move || Ok(agent.status())).await
}

#[tauri::command]
pub async fn agent_send(agent: State<'_, Arc<Agent>>, text: String, attachments: Vec<String>, turn_id: Option<uuid::Uuid>) -> AppResult<SendResult> {
    let agent = agent.inner().clone();
    platform::blocking(move || agent.send(text, attachments, turn_id)).await
}

#[tauri::command]
pub fn agent_cancel(agent: State<'_, Arc<Agent>>) {
    agent.cancel();
}

#[tauri::command]
pub fn agent_confirm(agent: State<'_, Arc<Agent>>, call_id: String, approved: bool) -> AppResult<()> {
    agent.confirm(&call_id, approved)
}

#[tauri::command]
pub async fn agent_new_conversation(agent: State<'_, Arc<Agent>>) -> AppResult<()> {
    let agent = agent.inner().clone();
    platform::blocking(move || agent.new_conversation()).await
}

#[tauri::command]
pub async fn agent_history(agent: State<'_, Arc<Agent>>) -> AppResult<Vec<HistoryItem>> {
    let agent = agent.inner().clone();
    platform::blocking(move || Ok(agent.history())).await
}

#[tauri::command]
pub fn agent_set_full_control(app: AppHandle, state: State<'_, AppState>, enabled: bool) -> AppResult<bool> {
    let mut settings = state.store.settings();
    settings.agent.full_control = enabled;
    state.store.save_settings(&settings)?;
    let _ = app.emit("settings:changed", ());
    Ok(enabled)
}

// ---------- settings ----------

static SECRET_EDIT: parking_lot::Mutex<()> = parking_lot::const_mutex(());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    pub settings: Settings,
    pub presets: &'static [ProviderPreset],
    pub has_llm_key: bool,
    pub llm_key_matches_origin: bool,
    pub has_voice_key: bool,
    pub has_azure_key: bool,
    pub azure_region: String,
    pub has_elevenlabs_key: bool,
    pub has_yandex_key: bool,
    pub has_gemini_key: bool,
    pub gemini_usage: Option<crate::voice::gemini_live::Usage>,
    pub log_path: Option<String>,
    pub data_path: Option<String>,
}

#[tauri::command]
pub async fn settings_get(app: AppHandle, state: State<'_, AppState>) -> AppResult<SettingsView> {
    let store = state.store.clone();
    platform::blocking(move || Ok(settings_view(&app, &store))).await
}

#[tauri::command]
pub async fn settings_read(state: State<'_, AppState>) -> AppResult<Settings> {
    let store = state.store.clone();
    platform::blocking(move || Ok(store.settings())).await
}

fn settings_view(app: &AppHandle, store: &crate::store::Store) -> SettingsView {
    let settings = store.settings();
    let has_llm_key = secrets::exists(secrets::LLM_API_KEY);
    let active_origin = ai::origin_of(&settings.provider.effective_base_url());
    let key_origin = store.kv_get(ai::KEY_ORIGIN).unwrap_or_default();
    let llm_key_matches_origin = has_llm_key && (key_origin.is_empty() || key_origin == active_origin);
    let azure_region = secrets::get(secrets::AZURE_SPEECH_REGION).ok().flatten().unwrap_or_default();
    let log_file = dirs::data_local_dir().map(|d| d.join("dev.jarvis.desktop").join("logs").join("jarvis.log").display().to_string());
    SettingsView {
        settings,
        presets: PRESETS,
        has_llm_key,
        llm_key_matches_origin,
        has_voice_key: secrets::exists(secrets::VOICE_API_KEY),
        has_azure_key: crate::voice::azure::configured(),
        azure_region,
        has_elevenlabs_key: crate::voice::elevenlabs::configured(),
        has_yandex_key: crate::voice::yandex::key().is_some(),
        has_gemini_key: crate::ai::gemini::configured(),
        gemini_usage: app.state::<Arc<crate::voice::VoiceManager>>().gemini_usage.lock().clone(),
        log_path: log_file,
        data_path: app.path().app_local_data_dir().ok().map(|p| p.display().to_string()),
    }
}

#[tauri::command]
pub async fn settings_save(app: AppHandle, state: State<'_, AppState>, settings: Settings) -> AppResult<()> {
    let store = state.store.clone();
    platform::blocking(move || save_settings(app, &store, settings)).await
}

fn save_settings(app: AppHandle, store: &crate::store::Store, settings: Settings) -> AppResult<()> {
    static SETTINGS_EDIT: parking_lot::Mutex<()> = parking_lot::const_mutex(());
    let _edit = SETTINGS_EDIT.lock();
    let old = store.settings();
    if old.launch_at_startup != settings.launch_at_startup {
        crate::sync_autostart(&app, settings.launch_at_startup)
            .map_err(|e| AppError::platform(format!("Автозапуск: {e}")))?;
    }
    store.save_settings(&settings)?;
    if old.shortcuts.workspace != settings.shortcuts.workspace
        || old.shortcuts.voice != settings.shortcuts.voice
        || old.shortcuts.clipboard != settings.shortcuts.clipboard
        || old.shortcuts.area != settings.shortcuts.area
        || !crate::shortcuts::problems().is_empty()
    {
        crate::shortcuts::apply(&app, &settings.shortcuts);
    }
    crate::learn::set_enabled(settings.agent.self_learning);
    app.state::<Arc<crate::area::AreaManager>>().sync_settings(&settings);
    if settings.clipboard.max_items < old.clipboard.max_items || settings.clipboard.keep_days < old.clipboard.keep_days {
        app.state::<Arc<crate::clips::Clips>>().prune_now();
    }
    let voice_changed = serde_json::to_value(&old.voice).ok() != serde_json::to_value(&settings.voice).ok()
        || old.persona.address != settings.persona.address;
    let _ = app.emit("settings:changed", ());
    if voice_changed {
        app.state::<Arc<crate::voice::VoiceManager>>().apply_settings();
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SecretKind {
    Llm,
    Voice,
    /// Azure Speech key; `base_url` carries its region.
    Azure,
    Elevenlabs,
    Yandex,
    /// Google AI Studio key: the Gemini chat preset and Gemini voices.
    Gemini,
}

fn target(kind: &SecretKind) -> &'static str {
    match kind {
        SecretKind::Llm => secrets::LLM_API_KEY,
        SecretKind::Voice => secrets::VOICE_API_KEY,
        SecretKind::Azure => secrets::AZURE_SPEECH_KEY,
        SecretKind::Elevenlabs => secrets::ELEVENLABS_KEY,
        SecretKind::Yandex => secrets::YANDEX_SPEECH_KEY,
        SecretKind::Gemini => secrets::GEMINI_KEY,
    }
}

/// `base_url`: the API address shown in Settings when the key is saved; the
/// LLM key is bound to its origin and never sent anywhere else.
#[tauri::command]
pub async fn secret_set(app: AppHandle, state: State<'_, AppState>, kind: SecretKind, value: String, base_url: Option<String>) -> AppResult<()> {
    let store = state.store.clone();
    platform::blocking(move || save_secret(&app, &store, kind, &value, base_url)).await
}

fn save_secret(app: &AppHandle, store: &crate::store::Store, kind: SecretKind, value: &str, base_url: Option<String>) -> AppResult<()> {
    let _edit = SECRET_EDIT.lock();
    let v = value.trim();
    if v.is_empty() {
        return Err(AppError::invalid("Пустой ключ"));
    }
    if matches!(kind, SecretKind::Azure) {
        let region = base_url.as_deref().unwrap_or("").trim().to_lowercase();
        if region.is_empty() || !region.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Err(AppError::invalid("Укажите регион ресурса Azure, например westeurope"));
        }
        secrets::set(secrets::AZURE_SPEECH_REGION, &region)?;
    }
    if matches!(kind, SecretKind::Llm) {
        let url = base_url.filter(|u| !u.trim().is_empty()).unwrap_or_else(|| store.settings().provider.effective_base_url());
        if url.trim().is_empty() {
            return Err(AppError::invalid("Сначала укажите адрес API провайдера"));
        }
        store.kv_set(ai::KEY_ORIGIN, &ai::origin_of(&url))?;
    }
    secrets::set(target(&kind), v)?;
    if matches!(kind, SecretKind::Yandex) {
        crate::voice::yandex::forget_refusal();
    }
    if matches!(kind, SecretKind::Gemini) {
        crate::voice::gemini_tts::forget_refusal();
    }
    if matches!(kind, SecretKind::Yandex | SecretKind::Azure | SecretKind::Elevenlabs) {
        app.state::<Arc<crate::voice::VoiceManager>>().invalidate_tts_caches();
    }
    let _ = app.emit("settings:changed", ());
    Ok(())
}

#[tauri::command]
pub async fn secret_clear(app: AppHandle, state: State<'_, AppState>, kind: SecretKind) -> AppResult<()> {
    let store = state.store.clone();
    platform::blocking(move || clear_secret(&app, &store, kind)).await
}

fn clear_secret(app: &AppHandle, store: &crate::store::Store, kind: SecretKind) -> AppResult<()> {
    let _edit = SECRET_EDIT.lock();
    secrets::delete(target(&kind))?;
    if matches!(kind, SecretKind::Azure) {
        let _ = secrets::delete(secrets::AZURE_SPEECH_REGION);
    }
    if matches!(kind, SecretKind::Llm) {
        store.kv_set(ai::KEY_ORIGIN, "")?;
    }
    if matches!(kind, SecretKind::Yandex | SecretKind::Azure | SecretKind::Elevenlabs) {
        app.state::<Arc<crate::voice::VoiceManager>>().invalidate_tts_caches();
    }
    let _ = app.emit("settings:changed", ());
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderTest {
    pub ok: bool,
    pub latency_ms: u64,
    pub model: String,
    pub reply: Option<String>,
}

/// Send a tiny request to verify endpoint, key and model.
#[tauri::command]
pub async fn provider_test(state: State<'_, AppState>) -> AppResult<ProviderTest> {
    let settings = state.store.settings();
    let client = ai::client_from_settings(&settings, &state.store)?;
    let started = Instant::now();
    let cancel = tokio_util::sync::CancellationToken::new();
    let msgs = vec![ChatMessage::text(Role::User, "Ответь одним словом: «готов».")];
    let gemini = ai::gemini::is_gemini_url(&client.base_url);
    let budget = if gemini { 256 } else { 16 };
    let c = client.complete(&msgs, &[], &cancel, Some(budget), |_| {}).await?;
    Ok(ProviderTest {
        ok: true,
        latency_ms: started.elapsed().as_millis() as u64,
        model: client.model.clone(),
        reply: provider_probe_reply(&c, !gemini)?,
    })
}

fn provider_probe_reply(completion: &Completion, allow_length: bool) -> AppResult<Option<String>> {
    let reply = completion.message.joined_text();
    if !reply.trim().is_empty() {
        return Ok(Some(reply.chars().take(80).collect()));
    }
    if allow_length && completion.finish_reason.as_deref() == Some("length") {
        return Ok(None);
    }
    Err(AppError::Provider("Модель не вернула текст в ответ на проверочный запрос".into()))
}

fn effective_probe_url(preset: &str, base_url: &str) -> String {
    let trimmed = base_url.trim();
    if trimmed.is_empty() {
        crate::store::settings::preset(preset).base_url.to_string()
    } else {
        trimmed.trim_end_matches('/').to_string()
    }
}

/// Probe a local or custom model for vision, tool-calling, and context window.
#[tauri::command]
pub async fn model_probe(
    state: State<'_, AppState>,
    agent: State<'_, Arc<Agent>>,
    preset: String,
    base_url: String,
    model: String,
    active: Option<bool>,
    refresh: Option<bool>,
) -> AppResult<ai::probe::ModelProbe> {
    let url = effective_probe_url(&preset, &base_url);
    ai::probe::probe_model(&state, agent.registry(), &preset, &url, &model, active.unwrap_or(false), refresh.unwrap_or(false)).await
}

/// List models exposed by a local or custom OpenAI-compatible server.
#[tauri::command]
pub async fn models_list(
    state: State<'_, AppState>,
    agent: State<'_, Arc<Agent>>,
    preset: String,
    base_url: String,
) -> AppResult<ai::probe::ModelsListResult> {
    let url = effective_probe_url(&preset, &base_url);
    ai::probe::list_models(&state, agent.registry(), &preset, &url).await
}

// ---------- memory & history ----------

fn norm_memory(t: &str) -> String {
    t.to_lowercase()
        .replace('ё', "е")
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

#[tauri::command]
pub async fn memories_list(state: State<'_, AppState>) -> AppResult<Vec<Memory>> {
    let store = state.store.clone();
    platform::blocking(move || store.memories()).await
}

#[tauri::command]
pub async fn memory_add(state: State<'_, AppState>, text: String) -> AppResult<Memory> {
    let store = state.store.clone();
    platform::blocking(move || add_memory(&store, &text)).await
}

fn add_memory(store: &crate::store::Store, text: &str) -> AppResult<Memory> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(AppError::invalid("Пустая заметка"));
    }
    let key = norm_memory(trimmed);
    let existing = store.memories()?;
    if let Some(known) = existing.into_iter().find(|m| norm_memory(&m.text) == key) {
        return Ok(known);
    }
    let id = store.add_memory(trimmed)?;
    store.memories()?
        .into_iter()
        .find(|m| m.id == id)
        .ok_or_else(|| AppError::internal("Не удалось сохранить заметку"))
}

#[tauri::command]
pub async fn memory_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    let store = state.store.clone();
    platform::blocking(move || store.delete_memory(id)).await
}

/// What JARVIS learned about working with the user (Settings → «Память»).
#[tauri::command]
pub async fn lessons_list(state: State<'_, AppState>) -> AppResult<Vec<crate::learn::Lesson>> {
    let store = state.store.clone();
    platform::blocking(move || crate::learn::list(&store)).await
}

#[tauri::command]
pub async fn lesson_delete(app: AppHandle, state: State<'_, AppState>, id: i64) -> AppResult<()> {
    let store = state.store.clone();
    platform::blocking(move || {
        crate::learn::forget(&store, id)?;
        let _ = app.emit(crate::learn::EVT, ());
        Ok(())
    }).await
}

/// «Разобрать разговоры сейчас»: the daily review on demand. Returns how
/// many lessons and facts changed.
#[tauri::command]
pub async fn learn_reflect_now(app: AppHandle) -> AppResult<usize> {
    crate::learn::reflect::run_now(&app).await
}

#[tauri::command]
pub async fn history_clear(state: State<'_, AppState>, agent: State<'_, Arc<Agent>>) -> AppResult<()> {
    let store = state.store.clone();
    let agent = agent.inner().clone();
    platform::blocking(move || {
        store.clear_history()?;
        let _ = agent.new_conversation();
        Ok(())
    }).await
}

#[tauri::command]
pub async fn tasks_recent(state: State<'_, AppState>) -> AppResult<Vec<TaskRecord>> {
    let store = state.store.clone();
    platform::blocking(move || store.recent_tasks(50)).await
}

#[tauri::command]
pub async fn open_url(url: String) -> AppResult<()> {
    let u = url.trim().to_string();
    let parsed = url::Url::parse(&u).map_err(|_| AppError::invalid("Некорректный адрес ссылки"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::PermissionDenied("Разрешены только http/https ссылки".into()));
    }
    crate::platform::blocking(move || crate::platform::apps::shell_open(&u, None, None)).await
}

// ---------- windows ----------

#[tauri::command]
pub async fn settings_open(app: AppHandle) -> AppResult<()> {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.unminimize();
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App("index.html".into()))
        .title("JARVIS — настройки")
        .inner_size(960.0, 700.0)
        .min_inner_size(780.0, 560.0)
        .center()
        .theme(Some(tauri::Theme::Dark))
        .background_color(tauri::webview::Color(8, 8, 10, 255))
        // Our own title band (TitleBar.tsx) in the page's colour; the
        // shadow keeps Windows' rounded corners and resize edges.
        .decorations(false)
        .shadow(true)
        .build()?;
    Ok(())
}

// ---------- welcome (onboarding) ----------

pub const WELCOME_LABEL: &str = "welcome";

static WELCOME_AUTO_CHECKED: AtomicBool = AtomicBool::new(false);
static WELCOME_HANDLED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WelcomeGreeting {
    pub title: String,
    pub sub: String,
    pub chat_line: String,
}

pub(crate) fn welcome_greeting(user_name: &str, address: &str, shortcut: &str) -> WelcomeGreeting {
    let name = user_name.trim();
    let vy = address == "vy";
    let key = if shortcut.trim().is_empty() { "Ctrl+Alt+J" } else { shortcut.trim() };
    let title = if name.is_empty() {
        "Приятно познакомиться!".to_string()
    } else if vy {
        format!("Рад знакомству, {name}!")
    } else {
        format!("Привет, {name}!")
    };
    let sub = format!("Я всё запомнил · чат по {key}");
    let chat_line = if name.is_empty() {
        if vy {
            format!("Приятно познакомиться! Я готов к работе — нажмите {key} или просто позовите меня, когда понадоблюсь.")
        } else {
            format!("Приятно познакомиться! Я готов к работе — нажми {key} или просто позови меня, когда понадоблюсь.")
        }
    } else if vy {
        format!("Рад знакомству, {name}! Я всё запомнил — нажмите {key} или просто позовите меня, когда понадоблюсь.")
    } else {
        format!("Привет, {name}! Я всё запомнил — нажми {key} или просто позови меня, когда понадоблюсь.")
    };
    WelcomeGreeting { title, sub, chat_line }
}

pub fn open_welcome_window(app: &AppHandle) -> AppResult<()> {
    if let Some(w) = app.get_webview_window(WELCOME_LABEL) {
        let _ = w.unminimize();
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    WELCOME_HANDLED.store(false, Ordering::Release);
    WebviewWindowBuilder::new(app, WELCOME_LABEL, WebviewUrl::App("index.html".into()))
        .title("JARVIS — знакомство")
        .inner_size(640.0, 560.0)
        .min_inner_size(580.0, 520.0)
        .center()
        .theme(Some(tauri::Theme::Dark))
        .background_color(tauri::webview::Color(8, 8, 10, 255))
        .decorations(false)
        .shadow(true)
        .build()?;
    Ok(())
}

/// Open the first-run «Знакомство» window once per launch if the user has not
/// completed it, dismissed it fewer than 3 times, and has no existing name or
/// saved memories.
pub fn maybe_open_welcome(app: &AppHandle) {
    if WELCOME_AUTO_CHECKED.swap(true, Ordering::AcqRel) {
        return;
    }
    let state = app.state::<AppState>();
    let settings = state.store.settings();
    let memories_count = state.store.memories().map(|m| m.len()).unwrap_or(0);
    if !should_auto_open_onboarding(&settings, memories_count) {
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(650)).await;
        if let Err(e) = open_welcome_window(&handle) {
            tracing::warn!("welcome window not opened: {e}");
        }
    });
}

fn record_welcome_dismiss(app: &AppHandle, store: &crate::store::Store) {
    if WELCOME_HANDLED.swap(true, Ordering::AcqRel) {
        return;
    }
    let mut settings = store.settings();
    if settings.onboarding.done {
        return;
    }
    settings.onboarding.dismissed_count = settings.onboarding.dismissed_count.saturating_add(1);
    if let Err(e) = store.save_settings(&settings) {
        tracing::warn!("onboarding dismiss not saved: {e}");
    } else {
        let _ = app.emit("settings:changed", ());
    }
}

pub fn on_welcome_destroyed(app: &AppHandle) {
    record_welcome_dismiss(app, &app.state::<AppState>().store);
}

#[tauri::command]
pub async fn welcome_open(app: AppHandle) -> AppResult<()> {
    open_welcome_window(&app)
}

#[tauri::command]
pub fn welcome_dismiss(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    record_welcome_dismiss(&app, &state.store);
    if let Some(w) = app.get_webview_window(WELCOME_LABEL) {
        let _ = w.close();
    }
    Ok(())
}

#[tauri::command]
pub fn welcome_complete(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    WELCOME_HANDLED.store(true, Ordering::Release);
    let mut settings = state.store.settings();
    settings.onboarding.done = true;
    settings.onboarding.version = ONBOARDING_VERSION;
    state.store.save_settings(&settings)?;
    let _ = app.emit("settings:changed", ());

    let greeting = welcome_greeting(&settings.persona.user_name, &settings.persona.address, &settings.shortcuts.workspace);
    let _ = app.emit_to(crate::platform::island::LABEL, "island:emote", "heart");
    let _ = app.emit_to(
        crate::platform::island::LABEL,
        "island:greet",
        serde_json::json!({ "title": greeting.title, "sub": greeting.sub }),
    );
    app.state::<Arc<Agent>>().post_report(greeting.chat_line, true);

    if let Some(w) = app.get_webview_window(WELCOME_LABEL) {
        let _ = w.close();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_probe_accepts_a_token_limited_reasoning_reply_but_not_an_empty_stop() {
        let mut completion = Completion {
            message: ChatMessage::text(Role::Assistant, ""),
            usage: None,
            finish_reason: Some("length".into()),
            first_token_ms: None,
        };
        assert_eq!(provider_probe_reply(&completion, true).unwrap(), None);
        assert!(provider_probe_reply(&completion, false).is_err());
        completion.finish_reason = Some("stop".into());
        assert!(provider_probe_reply(&completion, true).is_err());
        completion.message = ChatMessage::text(Role::Assistant, "готов");
        assert_eq!(provider_probe_reply(&completion, true).unwrap().as_deref(), Some("готов"));
    }

    #[test]
    fn welcome_greeting_uses_name_and_address() {
        let ty = welcome_greeting("Алексей", "ty", "Ctrl+Alt+J");
        assert_eq!(ty.title, "Привет, Алексей!");
        assert!(ty.chat_line.contains("нажми Ctrl+Alt+J"));

        let vy = welcome_greeting("Мария", "vy", "Alt+Space");
        assert_eq!(vy.title, "Рад знакомству, Мария!");
        assert!(vy.chat_line.contains("нажмите Alt+Space"));

        let anon = welcome_greeting("  ", "ty", "");
        assert_eq!(anon.title, "Приятно познакомиться!");
        assert!(anon.sub.contains("Ctrl+Alt+J"));
    }

    #[test]
    fn memory_normalization_deduplicates_yo_and_punctuation() {
        assert_eq!(norm_memory("Пользователь — студент, изучает Rust!"), norm_memory("пользователь студент изучает rust"));
        assert_eq!(norm_memory("Учёба и режим"), norm_memory("учеба и режим"));
    }
}
