use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::{
    audio,
    commands::settings::emit_output_changed,
    dictation_hotkey::{self, PillPayload},
    settings_store,
    state::AppState,
    stt, window,
};

#[tauri::command]
pub async fn start_recording(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    // A blur handled before this command arrived already ran its cancel, so
    // without this check the mic would open behind a hidden popup.
    let focused = app
        .get_webview_window(window::POPUP_LABEL)
        .and_then(|w| w.is_focused().ok())
        .unwrap_or(false);
    if !focused {
        return Err("Grabación cancelada".to_string());
    }
    audio::start(&state).await
}

/// Stops the recording and returns its transcript, with the direction to
/// translate it in. `None` means nothing worth keeping (too short, or no
/// speech) — the popup appends nothing.
#[tauri::command]
pub async fn stop_and_transcribe(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<stt::Transcript>, String> {
    let wav = audio::stop(&state).await?;
    if wav.is_empty() {
        return Ok(None);
    }
    let settings = settings_store::load(&app)?;
    let transcript = stt::transcribe(&app, &settings, wav).await?;
    Ok(Some(transcript).filter(|t| !t.text.is_empty()))
}

#[tauri::command]
pub fn cancel_recording(state: State<'_, AppState>) {
    audio::cancel(&state);
}

/// The pill's commands steer the dictation shortcut's session; no other
/// window may call them.
fn require_pill(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == window::PILL_LABEL {
        Ok(())
    } else {
        Err("not allowed from this window".to_string())
    }
}

/// The pill's check mark: stop the recording, transcribe and paste.
#[tauri::command]
pub fn dictation_pill_accept(window: WebviewWindow) -> Result<(), String> {
    require_pill(&window)?;
    dictation_hotkey::pill_accept(window.app_handle());
    Ok(())
}

/// The pill's cross: discard the recording, or abandon the running job.
#[tauri::command]
pub fn dictation_pill_cancel(window: WebviewWindow) -> Result<(), String> {
    require_pill(&window)?;
    dictation_hotkey::pill_cancel(window.app_handle());
    Ok(())
}

/// What the pill shows right now. The pill asks on mount, in case the
/// `pill-state` event that matters fired before its listener was ready.
#[tauri::command]
pub fn dictation_pill_state(window: WebviewWindow) -> Result<Option<PillPayload>, String> {
    require_pill(&window)?;
    Ok(dictation_hotkey::pill_state(window.app_handle()))
}

/// The pill's output chip: toggle between translating and the direct output
/// chosen in Settings (improved or original; the pill never picks which),
/// persist it and tell every window. The new value is computed under the
/// settings lock, so two quick clicks never lose one. Returns the value now in
/// force.
#[tauri::command]
pub fn dictation_pill_toggle_output(window: WebviewWindow) -> Result<String, String> {
    require_pill(&window)?;
    let app = window.app_handle();
    let saved = settings_store::update(app, |s| {
        s.dictation_output =
            settings_store::toggled_dictation_output(&s.dictation_output, &s.direct_output)
                .to_string();
        Ok(())
    })?;
    emit_output_changed(app, &saved.dictation_output);
    Ok(saved.dictation_output)
}
