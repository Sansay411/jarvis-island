//! Google Gemini with the user's own AI Studio key: one key for the chat
//! model (through Google's OpenAI-compatible endpoint), the Gemini voices
//! (`voice/gemini_tts.rs`) and models listing. The key lives in the
//! credential store as `JARVIS/gemini-key` and is only ever sent to
//! `generativelanguage.googleapis.com`.

use crate::store::secrets;

pub const ORIGIN: &str = "https://generativelanguage.googleapis.com";
/// OpenAI-compatible Chat Completions base of the Gemini API.
pub const OPENAI_BASE: &str = "https://generativelanguage.googleapis.com/v1beta/openai";
/// Native REST base (TTS, models).
pub const NATIVE_BASE: &str = "https://generativelanguage.googleapis.com/v1beta";

pub fn key() -> Option<String> {
    secrets::get(secrets::GEMINI_KEY).ok().flatten().map(|k| k.trim().to_string()).filter(|k| !k.is_empty())
}

pub fn configured() -> bool {
    key().is_some()
}

/// Whether `base_url` is Google's Gemini API (so the Gemini key may go there).
pub fn is_gemini_url(base_url: &str) -> bool {
    super::origin_of(base_url) == ORIGIN
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_google_origin_is_gemini() {
        assert!(is_gemini_url("https://generativelanguage.googleapis.com/v1beta/openai"));
        assert!(is_gemini_url("https://generativelanguage.googleapis.com/v1beta/openai/"));
        assert!(!is_gemini_url("https://generativelanguage.googleapis.com.evil.io/v1beta/openai"));
        assert!(!is_gemini_url("http://generativelanguage.googleapis.com/v1beta/openai"));
        assert!(!is_gemini_url("https://api.openai.com/v1"));
    }

    /// Dev helper: store a key from the environment in the credential store,
    /// `JARVIS_GEMINI_KEY=… cargo test --lib save_gemini_key -- --ignored`.
    #[test]
    #[ignore]
    fn save_gemini_key() {
        let k = std::env::var("JARVIS_GEMINI_KEY").expect("JARVIS_GEMINI_KEY");
        secrets::set(secrets::GEMINI_KEY, k.trim()).unwrap();
        assert!(configured());
    }

    /// Two agent steps on the real API through our client: a tool call
    /// (its thought signature must travel back) and the final answer.
    /// `cargo test --lib gemini_agent_live -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn gemini_agent_live() {
        use crate::ai::types::{ChatMessage, Role, ToolSpec};
        let client = crate::ai::OpenAiCompatible::new(OPENAI_BASE.into(), key(), "gemini-3.1-flash-lite".into(), false, 0.3);
        let tools = vec![ToolSpec {
            name: "weather".into(),
            description: "Погода в городе".into(),
            parameters: serde_json::json!({"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}),
        }];
        let cancel = tokio_util::sync::CancellationToken::new();
        let mut msgs = vec![ChatMessage::text(Role::User, "Какая погода в Алматы и Астане? Вызови инструмент для каждого города.")];
        let first = client.complete(&msgs, &tools, &cancel, None, |_| {}).await.unwrap();
        println!("calls: {:?}", first.message.tool_calls.iter().map(|c| (&c.name, &c.arguments, c.extra.is_some())).collect::<Vec<_>>());
        assert!(!first.message.tool_calls.is_empty());
        assert!(first.message.tool_calls[0].extra.is_some(), "thought signature kept");
        let calls = first.message.tool_calls.clone();
        msgs.push(first.message);
        for c in &calls {
            msgs.push(ChatMessage::tool_result(&c.id, if c.arguments.contains("Алмат") || c.arguments.contains("Almaty") { "Солнечно, +5" } else { "Снег, -12" }));
        }
        let second = client.complete(&msgs, &tools, &cancel, None, |_| {}).await.unwrap();
        println!("answer: {}", second.message.joined_text());
        assert!(!second.message.joined_text().is_empty());
    }
}
