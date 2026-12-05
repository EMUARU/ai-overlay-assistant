//! LLM calls via the Claude Messages API.
//!
//! Reads the API key from the ANTHROPIC_API_KEY environment variable.
//! TODO: switch to streaming (`"stream": true`) so answers appear token by token.

use serde_json::{json, Value};

const API_URL: &str = "https://api.anthropic.com/v1/messages";
const MODEL: &str = "claude-sonnet-5-5";

const SYSTEM_PROMPT: &str = "你是會議與面試的即時助理。根據逐字稿與使用者的問題，\
用繁體中文給出簡短、可以直接說出口的回答。";

pub async fn ask(prompt: &str, transcript: &str) -> Result<String, Box<dyn std::error::Error>> {
    let key = std::env::var("ANTHROPIC_API_KEY")
        .map_err(|_| "找不到 ANTHROPIC_API_KEY 環境變數")?;

    let body = json!({
        "model": MODEL,
        "max_tokens": 1024,
        "system": SYSTEM_PROMPT,
        "messages": [{
            "role": "user",
            "content": format!("逐字稿：\n{transcript}\n\n問題：{prompt}")
        }]
    });

    let res: Value = reqwest::Client::new()
        .post(API_URL)
        .header("x-api-key", key)
        .header("anthropic-version", "2023-06-01")
        .json(&body)
        .send()
        .await?
        .json()
        .await?;

    if let Some(err) = res.get("error") {
        return Err(format!("API 錯誤：{err}").into());
    }

    let text = res["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("");
    Ok(text)
}
