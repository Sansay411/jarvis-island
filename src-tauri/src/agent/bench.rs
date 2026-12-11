//! Reproducible Track 3 benchmark: prompt/tool token footprint, fast-path
//! coverage & latency, TTS first-clause flush threshold, and live Jarvis Cloud
//! TTFT / total latency.
//!
//! Run offline deterministic metrics:
//!   cargo test --lib track3_bench_local -- --nocapture
//! Run live Jarvis Cloud online benchmark (uses default jarvis-cloud preset):
//!   cargo test --lib track3_bench_cloud -- --ignored --nocapture

use std::time::Instant;

use super::fast::{self, Fast};
use super::prompt::{self, PromptInputs};
use crate::ai::types::{ChatMessage, Role, StreamDelta, ToolSpec};
use crate::ai::OpenAiCompatible;
use crate::store::settings::Settings;
use crate::store::Memory;
use crate::tools::{builtin_specs, compact_offline_spec, compact_online_spec, COMPACT_OFFLINE_TOOLS};
use crate::voice::phrases::PhraseSplitter;

/// Rough token estimate (~3.5 UTF-8 bytes per token for mixed EN/RU + JSON).
fn est_tokens(bytes: usize) -> usize {
    (bytes + 3) / 4
}

fn specs_json_bytes(specs: &[ToolSpec]) -> usize {
    let tools: Vec<serde_json::Value> = specs
        .iter()
        .map(|s| {
            serde_json::json!({
                "type": "function",
                "function": {
                    "name": s.name,
                    "description": s.description,
                    "parameters": s.parameters,
                }
            })
        })
        .collect();
    serde_json::to_string(&tools).map(|s| s.len()).unwrap_or(0)
}

#[test]
fn track3_bench_local() {
    let settings = Settings::default();
    let all_specs = builtin_specs();
    let all_names: Vec<&str> = all_specs.iter().map(|s| s.name.as_str()).collect();

    let mut compact_specs: Vec<ToolSpec> = all_specs
        .iter()
        .filter(|s| COMPACT_OFFLINE_TOOLS.contains(&s.name.as_str()))
        .cloned()
        .collect();
    for s in &mut compact_specs {
        compact_offline_spec(s);
    }
    let compact_names: Vec<&str> = compact_specs.iter().map(|s| s.name.as_str()).collect();

    let mem_0: Vec<Memory> = vec![];
    let mem_20: Vec<Memory> = (0..20)
        .map(|i| Memory {
            id: i + 1,
            text: format!("Пользователь работает над проектом Jarvis #{i} и предпочитает короткие ответы"),
            created_at: "2026-12-01".into(),
        })
        .collect();
    let mem_120: Vec<Memory> = (0..120)
        .map(|i| Memory {
            id: i + 1,
            text: format!("Пользователь работает над проектом Jarvis #{i} и предпочитает короткие ответы"),
            created_at: "2026-12-01".into(),
        })
        .collect();

    let sys_full_0 = prompt::system_prompt(&PromptInputs {
        settings: &settings,
        memories: &mem_0,
        lessons: &[],
        skills: &[],
        tools: &all_names,
        home: None,
        voice: false,
        compact: false,
    });
    let sys_full_20 = prompt::system_prompt(&PromptInputs {
        settings: &settings,
        memories: &mem_20,
        lessons: &[],
        skills: &[],
        tools: &all_names,
        home: None,
        voice: false,
        compact: false,
    });
    let sys_full_120 = prompt::system_prompt(&PromptInputs {
        settings: &settings,
        memories: &mem_120,
        lessons: &[],
        skills: &[],
        tools: &all_names,
        home: None,
        voice: false,
        compact: false,
    });
    let sys_compact = prompt::system_prompt(&PromptInputs {
        settings: &settings,
        memories: &mem_20,
        lessons: &[],
        skills: &[],
        tools: &compact_names,
        home: None,
        voice: false,
        compact: true,
    });
    let sys_smalltalk = prompt::smalltalk_system_prompt(&settings, true);
    let sys_knowledge = prompt::knowledge_system_prompt(&settings, &mem_0, true);
    let sys_knowledge_12 = prompt::knowledge_system_prompt(&settings, &mem_20, true);

    let full_tools_bytes = specs_json_bytes(&all_specs);
    let mut online_compact_specs = all_specs.clone();
    for s in &mut online_compact_specs {
        compact_online_spec(s);
    }
    let online_compact_bytes = specs_json_bytes(&online_compact_specs);
    let compact_tools_bytes = specs_json_bytes(&compact_specs);

    println!("\n=== TRACK 3 LOCAL BENCHMARK ===");
    println!("Built-in tools count: {} (compact offline: {})", all_specs.len(), compact_specs.len());
    println!("System prompt (full, 0 mem):   {} B (~{} tok)", sys_full_0.len(), est_tokens(sys_full_0.len()));
    println!("System prompt (full, 20 mem):  {} B (~{} tok)", sys_full_20.len(), est_tokens(sys_full_20.len()));
    println!("System prompt (full, 120 mem): {} B (~{} tok)", sys_full_120.len(), est_tokens(sys_full_120.len()));
    println!("System prompt (compact, 20m):  {} B (~{} tok)", sys_compact.len(), est_tokens(sys_compact.len()));
    println!("System prompt (knowledge):     {} B (~{} tok)", sys_knowledge.len(), est_tokens(sys_knowledge.len()));
    println!("System prompt (knowledge, 12 recent mem): {} B (~{} tok)", sys_knowledge_12.len(), est_tokens(sys_knowledge_12.len()));
    println!("System prompt (smalltalk):     {} B (~{} tok)", sys_smalltalk.len(), est_tokens(sys_smalltalk.len()));
    println!("Tool schemas (raw all {}):     {} B (~{} tok)", all_specs.len(), full_tools_bytes, est_tokens(full_tools_bytes));
    println!("Tool schemas (online compact {}): {} B (~{} tok)", online_compact_specs.len(), online_compact_bytes, est_tokens(online_compact_bytes));
    println!("Tool schemas (offline compact {}): {} B (~{} tok)", compact_specs.len(), compact_tools_bytes, est_tokens(compact_tools_bytes));
    println!(
        "Total fixed overhead (online compact, 20 mem + all tools): {} B (~{} tok)",
        sys_full_20.len() + online_compact_bytes,
        est_tokens(sys_full_20.len() + online_compact_bytes)
    );

    // Representative Russian scenarios: quick commands, math/time, smalltalk, questions, multi-step.
    let scenarios = [
        ("quick_cmd", "громкость 30"),
        ("quick_cmd", "поставь на паузу"),
        ("quick_cmd", "следующий трек"),
        ("quick_cmd", "таймер на 5 минут"),
        ("quick_cmd", "который час"),
        ("quick_cmd", "какое сегодня число"),
        ("quick_math", "сколько будет 15 * 24"),
        ("quick_math", "сколько будет 15 процентов от 2400"),
        ("quick_math", "128 + 256"),
        ("smalltalk", "привет"),
        ("smalltalk", "спасибо"),
        ("question", "что такое квантовая запутанность?"),
        ("question", "объясни разницу между REST и GraphQL"),
        ("question", "как сварить гречку?"),
        ("multi_step", "найди PDF в загрузках и поставь таймер на 5 минут"),
        ("multi_step", "открой браузер и проверь погоду"),
    ];

    let t0 = Instant::now();
    let mut zero_token_hits = 0usize;
    let mut smalltalk_hits = 0usize;
    for (cat, phrase) in scenarios {
        let route = match fast::command(phrase) {
            Some(Fast::Reply(_)) => {
                zero_token_hits += 1;
                "fast_reply (0 tok)"
            }
            Some(Fast::Call(_)) => {
                zero_token_hits += 1;
                "fast_tool (0 tok)"
            }
            Some(Fast::SmallTalk(_)) => {
                smalltalk_hits += 1;
                "smalltalk (~250 tok)"
            }
            None if fast::is_pure_knowledge_question(phrase) => "knowledge (0 tools)",
            None => "full_llm",
        };
        println!("  [{cat:10}] {phrase:<48} -> {route}");
    }
    let elapsed_us = t0.elapsed().as_micros();
    println!(
        "Fast-path routing: {}/{} zero-token, {} smalltalk, total {} us ({} us/phrase)",
        zero_token_hits,
        scenarios.len(),
        smalltalk_hits,
        elapsed_us,
        elapsed_us / scenarios.len() as u128
    );

    // TTS streaming first-clause flush latency (chars before first chunk emits).
    let sample = "Квантовая запутанность, если коротко, это связь двух частиц на любом расстоянии.";
    let mut sp = PhraseSplitter::default();
    let mut first_flush_chars = None;
    let mut fed = 0usize;
    for ch in sample.chars() {
        fed += 1;
        let mut s = String::new();
        s.push(ch);
        if !sp.push(&s).is_empty() && first_flush_chars.is_none() {
            first_flush_chars = Some(fed);
        }
    }
    println!("TTS PhraseSplitter first-clause flush: {:?} chars", first_flush_chars);
}

#[tokio::test]
#[ignore]
async fn track3_bench_cloud() {
    let token = crate::cloud::token().await.expect("jarvis cloud token");
    let client = OpenAiCompatible::new(
        crate::cloud::API.to_string(),
        Some(token),
        "deepseek-flash".to_string(),
        false,
        0.3,
    );
    let settings = Settings::default();
    let all_specs = builtin_specs();
    let all_names: Vec<&str> = all_specs.iter().map(|s| s.name.as_str()).collect();
    let sys_full = prompt::system_prompt(&PromptInputs {
        settings: &settings,
        memories: &[],
        lessons: &[],
        skills: &[],
        tools: &all_names,
        home: None,
        voice: true,
        compact: false,
    });
    let cancel = tokio_util::sync::CancellationToken::new();

    println!("\n=== TRACK 3 LIVE JARVIS CLOUD BENCHMARK (deepseek-flash) ===");

    // 1. Full prompt + all tools on a knowledge question (voice)
    let msgs_full = vec![
        ChatMessage::text(Role::System, sys_full),
        ChatMessage::text(Role::User, format!("Что такое квантовая запутанность? Объясни кратко.\n\n{}", prompt::voice_note())),
    ];
    let t0 = Instant::now();
    let mut ttft_ms = None;
    let res = client
        .complete(&msgs_full, &all_specs, &cancel, Some(512), |d| {
            if matches!(d, StreamDelta::Text(_)) && ttft_ms.is_none() {
                ttft_ms = Some(t0.elapsed().as_millis());
            }
        })
        .await
        .expect("cloud full");
    let total_ms = t0.elapsed().as_millis();
    println!(
        "[full_prompt + {} tools] TTFT={:?}ms total={}ms reply_chars={}",
        all_specs.len(),
        ttft_ms,
        total_ms,
        res.message.joined_text().chars().count()
    );

    // 2. Smalltalk / lightweight prompt with 0 tools on the same question
    let msgs_light = vec![
        ChatMessage::text(Role::System, prompt::smalltalk_system_prompt(&settings, true)),
        ChatMessage::text(Role::User, "Что такое квантовая запутанность? Объясни кратко."),
    ];
    let t1 = Instant::now();
    let mut ttft_light = None;
    let res_light = client
        .complete(&msgs_light, &[], &cancel, Some(512), |d| {
            if matches!(d, StreamDelta::Text(_)) && ttft_light.is_none() {
                ttft_light = Some(t1.elapsed().as_millis());
            }
        })
        .await
        .expect("cloud light");
    let total_light = t1.elapsed().as_millis();
    println!(
        "[light_prompt + 0 tools]  TTFT={:?}ms total={}ms reply_chars={}",
        ttft_light,
        total_light,
        res_light.message.joined_text().chars().count()
    );
}
