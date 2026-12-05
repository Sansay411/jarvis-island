// End-to-end test of the agent loop in the running app, against the scripted
// mock LLM (scripts/mock-llm.mjs). Real tools run for real; only the model is
// simulated. Settings are backed up and restored.
//
//   node scripts/e2e-agent.mjs <path-to-jarvis.exe> [port]

import { DatabaseSync } from "node:sqlite";
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const exe = process.argv[2];
const port = Number(process.argv[3] ?? 18080);
const dbPath = path.join(process.env.LOCALAPPDATA, "dev.jarvis.desktop", "jarvis.db");
const logPath = path.join(os.tmpdir(), `jarvis-mock-${Date.now()}.jsonl`);

const db = new DatabaseSync(dbPath);
const backup = db.prepare("SELECT value FROM kv WHERE key = 'settings'").get()?.value ?? null;
const settings = backup ? JSON.parse(backup) : {};
settings.provider = { ...(settings.provider ?? {}), preset: "ollama", baseUrl: `http://127.0.0.1:${port}`, model: "mock-model", visionModel: "", temperature: 0.3 };
// allowClipboardRead: the clipboard-history scenario must run without a question.
settings.privacy = { ...(settings.privacy ?? {}), storeHistory: true, allowClipboardRead: true };
db.prepare("INSERT INTO kv(key, value) VALUES('settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(settings));

// Run in a conversation of its own and put the user back in theirs after:
// test turns must never become part of the user's chat or the model's context.
const testStart = new Date().toISOString();
const userConversation = db.prepare("SELECT conversation_id AS id FROM messages ORDER BY id DESC LIMIT 1").get()?.id ?? null;
execFileSync(exe, ["--command", "new-conversation"]);
function restoreConversation() {
  const ids = db
    .prepare("SELECT DISTINCT conversation_id AS id FROM messages WHERE created_at >= ?")
    .all(testStart)
    .map((r) => r.id)
    .filter((id) => id !== userConversation);
  for (const id of ids) {
    db.prepare("DELETE FROM messages WHERE conversation_id = ?").run(id);
    db.prepare("DELETE FROM tasks WHERE conversation_id = ?").run(id);
    db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
  }
  execFileSync(exe, userConversation ? ["--conversation", userConversation] : ["--command", "new-conversation"]);
}

const server = spawn(process.execPath, [path.join(import.meta.dirname, "mock-llm.mjs"), String(port), logPath], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(text) {
  const started = new Date().toISOString();
  execFileSync(exe, ["--ask", text, "--quiet"]);
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    const task = db.prepare("SELECT * FROM tasks WHERE request = ? AND started_at >= ? ORDER BY started_at DESC LIMIT 1").get(text, started);
    if (task && task.status !== "running") {
      const msgs = db
        .prepare("SELECT payload, tool_title, tool_ok FROM messages WHERE conversation_id = ? AND created_at >= ? ORDER BY id")
        .all(task.conversation_id, started)
        .map((m) => ({ ...JSON.parse(m.payload), toolTitle: m.tool_title, toolOk: m.tool_ok }));
      return { task, msgs, ms: Date.parse(task.finished_at) - Date.parse(task.started_at) };
    }
  }
  throw new Error(`timeout: ${text}`);
}

const text = (m) => (m.parts ?? []).filter((p) => p.type === "text").map((p) => p.text).join("");
const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail });
}

try {
  await sleep(600);

  // 1. Exact native command bypasses the model completely.
  let r = await ask("какая сейчас громкость");
  let tools = r.msgs.filter((m) => m.role === "tool");
  let final = r.msgs.filter((m) => m.role === "assistant").pop();
  check("single tool: status", r.task.status === "completed", r.task.status);
  check("single tool: ran and verified", tools.length === 1 && tools[0].toolOk === 1, tools.map((t) => t.toolTitle));
  // The summary depends on the machine: "Громкость N%" or "Звук выключен" when muted.
  const volumeSummary = /^(Громкость|Звук выключен)/;
  check("single tool: answer from verified result", volumeSummary.test(text(final)), text(final));
  check("single tool: one native step", r.task.steps === 1, r.task.steps);

  // 2. Parallel independent tools in one step.
  r = await ask("покажи громкость и яркость");
  tools = r.msgs.filter((m) => m.role === "tool");
  final = r.msgs.filter((m) => m.role === "assistant").pop();
  check("parallel: two tools", tools.length === 2 && tools.every((t) => t.toolOk === 1), tools.map((t) => `${t.toolTitle}:${t.toolOk}`));
  check("parallel: combined answer", /Громкость|Звук выключен/.test(text(final)) && text(final).includes("Яркость"), text(final));

  // 3. Non-fast tool → second model round with the tool result.
  r = await ask("осмотрись");
  final = r.msgs.filter((m) => m.role === "assistant").pop();
  check("observe: second step", r.task.steps === 2, r.task.steps);
  check("observe: model saw verified result", text(final).startsWith("Проверил: Активное окно"), text(final));

  // 4. Recovery path: unknown tool → error returned to the model, turn still completes.
  r = await ask("вызови сломанный инструмент");
  tools = r.msgs.filter((m) => m.role === "tool");
  final = r.msgs.filter((m) => m.role === "assistant").pop();
  check("recover: tool error captured", tools.length === 1 && tools[0].toolOk === 0, text(tools[0] ?? {}));
  check("recover: model informed", text(final).includes("ошибка"), text(final));

  // 5. The clipboard history is a tool of its own: it runs unasked when the
  //    user allowed clipboard reading, and the model sees its verified result.
  r = await ask("покажи историю буфера");
  tools = r.msgs.filter((m) => m.role === "tool");
  final = r.msgs.filter((m) => m.role === "assistant").pop();
  check("clipboard history: tool ran without a question", tools.length === 1 && tools[0].toolOk === 1, tools.map((t) => `${t.toolTitle}:${t.toolOk}`));
  check("clipboard history: model saw the result", /^Проверил: (Записей из истории буфера|История буфера пуста)/.test(text(final)), text(final));

  // Request shape sent to the provider.
  const reqs = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l))
    .filter((q) => q.url.endsWith("/chat/completions"));
  check("single tool: zero network requests", reqs.every((q) => q.body.messages.filter((m) => m.role === "user").at(-1)?.content !== "какая сейчас громкость"), "");
  const first = reqs[0].body;
  check("request: streaming + tools", first.stream === true && Array.isArray(first.tools) && first.tools.length >= 20, `${first.tools?.length} tools`);
  // The context block rides on the user's turn (the system prompt stays stable).
  const lastUser = String(first.messages.filter((m) => m.role === "user").at(-1)?.content ?? "");
  check("request: system prompt, context on the user turn", first.messages[0].role === "system" && lastUser.includes("[Контекст запроса]\n- Local time:"), "");
  check("request: no auth header for keyless preset", reqs.every((q) => q.auth === null), "");
} catch (e) {
  results.push({ name: "harness", ok: false, detail: String(e) });
} finally {
  restoreConversation();
  if (backup === null) db.prepare("DELETE FROM kv WHERE key = 'settings'").run();
  else db.prepare("UPDATE kv SET value = ? WHERE key = 'settings'").run(backup);
  server.kill();
}

for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.ok ? "" : `  →  ${JSON.stringify(r.detail)}`}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
