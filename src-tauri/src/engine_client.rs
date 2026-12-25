// Veenara editor integration. Source: Veenara Studio/scripts.
use crate::engine::Ticket;
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};
type Owners = HashMap<(String, String), Ticket>;
static OWNERS: LazyLock<Mutex<Owners>> = LazyLock::new(Default::default);
pub fn release(label: &str) {
    if let Ok(mut owners) = OWNERS.lock() {
        owners.retain(|(w, _), _| w != label)
    }
}
#[tauri::command]
pub async fn engine_job(
    window: tauri::Window,
    key: String,
    action: String,
    engine: Option<String>,
    percent: Option<u8>,
) -> Result<bool, String> {
    let label = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let mut owners = OWNERS.lock().map_err(|e| e.to_string())?;
        let id = (label, key);
        if action == "join" {
            if owners.contains_key(&id) {
                return Err("Duplicate engine ticket".into());
            }
            let name = engine.ok_or("Missing engine")?;
            if !matches!(
                name.as_str(),
                "Film render" | "ComfyUI" | "Speech" | "Audio mix"
            ) {
                return Err("Unknown engine".into());
            }
            owners.insert(id.clone(), Ticket::new(&name)?);
        }
        let job = owners.get_mut(&id).ok_or("Engine ticket unavailable")?;
        match action.as_str() {
            "join" | "poll" => job.claim(),
            "progress" => job
                .progress(percent.ok_or("Missing progress")?)
                .map(|_| true),
            "completed" | "cancelled" | "failed" => {
                let mut ticket = owners.remove(&id).unwrap();
                ticket.finish(&action)?;
                Ok(true)
            }
            _ => Err("Unknown queue action".into()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
