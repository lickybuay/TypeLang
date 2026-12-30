//! Speech to text for dictation: the built-in engine (see `builtin_stt.rs`) or,
//! if the user turned it on, their own OpenAI-compatible server (whisper.cpp's
//! `whisper-server`).

use std::time::Duration;

use reqwest::multipart::{Form, Part};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::{builtin_stt, settings_store::AppSettings};

pub const DEFAULT_BASE_URL: &str = "http://127.0.0.1:8178/v1";

/// Transcription time grows with the audio: a fixed base plus one second per
/// second of audio, capped.
const BASE_TIMEOUT_SECS: u64 = 60;
const MAX_TIMEOUT_SECS: u64 = 360;
const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);

fn request_timeout(audio_secs: u64) -> Duration {
    Duration::from_secs(BASE_TIMEOUT_SECS.saturating_add(audio_secs).min(MAX_TIMEOUT_SECS))
}

/// Length of a WAV in whole seconds; 0 when it cannot be read.
fn wav_secs(wav: &[u8]) -> u64 {
    hound::WavReader::new(std::io::Cursor::new(wav)).map_or(0, |reader| {
        u64::from(reader.duration()) / u64::from(reader.spec().sample_rate.max(1))
    })
}

#[derive(Deserialize)]
struct TranscriptionResponse {
    text: String,
}

/// Same `/v1` normalization as the local LLM provider (see `llm::lmstudio`);
/// an empty setting falls back to the default server.
fn normalize_base_url(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        DEFAULT_BASE_URL.to_string()
    } else if trimmed.ends_with("/v1") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/v1")
    }
}

/// ISO 639-1 code Whisper expects for the languages in TRANSLATION_LANGUAGES.
fn language_code(source_lang: &str) -> Option<&'static str> {
    match source_lang {
        "Spanish" => Some("es"),
        "English" => Some("en"),
        "French" => Some("fr"),
        "German" => Some("de"),
        "Italian" => Some("it"),
        "Portuguese" => Some("pt"),
        _ => None,
    }
}

/// Whisper prints non-speech markers like "[BLANK_AUDIO]" or "(silence)" for
/// audio with nothing to transcribe; those must not end up in the textarea.
fn is_non_speech_marker(text: &str) -> bool {
    (text.starts_with('[') && text.ends_with(']')) || (text.starts_with('(') && text.ends_with(')'))
}

/// Whether the bundled model recognizes this language code.
fn is_builtin(code: &str) -> bool {
    matches!(code, "es" | "en" | "it" | "pt")
}

/// The codes the built-in engine chooses between for this pair: the source
/// language, and the target too when the engine knows it, so the user can speak
/// either one.
fn builtin_candidates(source_lang: &str, target_lang: &str) -> Result<Vec<&'static str>, String> {
    let known = |lang| language_code(lang).filter(|code| is_builtin(code));
    let source = known(source_lang).ok_or_else(|| {
        format!(
            "El dictado integrado no reconoce {source_lang}. Activá \"Usar mi servidor Whisper\" \
             en Configuración > Dictado o cambiá el idioma de origen."
        )
    })?;
    let mut codes = vec![source];
    codes.extend(known(target_lang).filter(|target| *target != source));
    Ok(codes)
}

/// The languages the user can dictate in right now, as Settings names them:
/// both of the pair, only the source, or none when the built-in engine does
/// not know the source.
pub fn dictation_langs(settings: &AppSettings) -> Vec<String> {
    let (source, target) = (&settings.source_lang, &settings.target_lang);
    if settings.use_whisper {
        return vec![source.clone()];
    }
    match builtin_candidates(source, target).map(|codes| codes.len()) {
        Ok(2) => vec![source.clone(), target.clone()],
        Ok(_) => vec![source.clone()],
        Err(_) => Vec::new(),
    }
}

/// A transcript and the direction it should be translated in.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Transcript {
    pub text: String,
    pub source_lang: String,
    pub target_lang: String,
}

/// Speaking the target language swaps the pair, for this dictation only.
fn directed(text: String, spoken: &str, source_lang: &str, target_lang: &str) -> Transcript {
    let swapped = language_code(source_lang) != Some(spoken) && language_code(target_lang) == Some(spoken);
    let (source, target) = if swapped { (target_lang, source_lang) } else { (source_lang, target_lang) };
    Transcript {
        text,
        source_lang: source.to_string(),
        target_lang: target.to_string(),
    }
}

/// Transcribes a dictation with the engine chosen in Settings.
pub async fn transcribe(app: &AppHandle, settings: &AppSettings, wav: Vec<u8>) -> Result<Transcript, String> {
    let (source, target) = (&settings.source_lang, &settings.target_lang);
    let vocabulary = settings.vocabulary_terms();
    if settings.use_whisper {
        let text = transcribe_on_server(&settings.stt_base_url, wav, source, &vocabulary).await?;
        return Ok(Transcript { text, source_lang: source.clone(), target_lang: target.clone() });
    }
    let candidates = builtin_candidates(source, target)?;
    let (text, spoken) = builtin_stt::transcribe(app, wav, candidates, vocabulary).await?;
    Ok(directed(text, &spoken, source, target))
}

/// Whether anything answers HTTP at the dictation URL. Any status counts:
/// whisper-server has no health endpoint under `/v1`.
pub async fn server_responds(base_url: &str) -> bool {
    let Ok(client) = reqwest::Client::builder().timeout(PROBE_TIMEOUT).build() else {
        return false;
    };
    client.get(normalize_base_url(base_url)).send().await.is_ok()
}

/// Sends `wav` for transcription and returns the trimmed text (empty when the
/// audio held no speech). `vocabulary` biases Whisper toward those spellings.
async fn transcribe_on_server(
    base_url: &str,
    wav: Vec<u8>,
    source_lang: &str,
    vocabulary: &[String],
) -> Result<String, String> {
    let base_url = normalize_base_url(base_url);
    let url = format!("{base_url}/audio/transcriptions");
    let timeout = request_timeout(wav_secs(&wav));

    let file = Part::bytes(wav)
        .file_name("audio.wav")
        .mime_str("audio/wav")
        .map_err(|e| e.to_string())?;
    let mut form = Form::new()
        .part("file", file)
        .text("response_format", "json");
    if let Some(code) = language_code(source_lang) {
        form = form.text("language", code);
    }
    if !vocabulary.is_empty() {
        form = form.text("prompt", vocabulary.join(", "));
    }

    let client = reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .post(&url)
        .multipart(form)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                format!("El servicio de dictado ({base_url}) tardó demasiado en responder")
            } else {
                format!("No se pudo conectar al servicio de dictado ({base_url}). ¿Está levantado?")
            }
        })?;

    if !response.status().is_success() {
        let status = response.status();
        let raw = response.text().await.unwrap_or_default();
        return Err(format!("Error del servicio de dictado ({status}): {raw}"));
    }

    let raw = response
        .text()
        .await
        .map_err(|e| format!("failed to read dictation response: {e}"))?;
    let parsed: TranscriptionResponse = serde_json::from_str(&raw).map_err(|e| {
        let snippet: String = raw.chars().take(500).collect();
        format!("failed to parse dictation response: {e}\nraw body: {snippet}")
    })?;

    let text = parsed.text.trim();
    if is_non_speech_marker(text) {
        return Ok(String::new());
    }
    Ok(text.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// DICT-2.c, DICT-5.a
    #[test]
    fn builtin_engine_listens_for_the_languages_of_the_pair_it_knows() {
        assert_eq!(builtin_candidates("Spanish", "English").unwrap(), ["es", "en"]);
        assert_eq!(builtin_candidates("Spanish", "French").unwrap(), ["es"]);
        assert_eq!(builtin_candidates("Spanish", "Spanish").unwrap(), ["es"]);
        let error = builtin_candidates("French", "English").unwrap_err();
        assert!(error.contains("French") && error.contains("Whisper"), "{error}");
    }

    #[test]
    fn dictation_langs_follow_the_engine_and_the_pair() {
        let langs = |use_whisper, source: &str, target: &str| {
            dictation_langs(&AppSettings {
                use_whisper,
                source_lang: source.to_string(),
                target_lang: target.to_string(),
                ..AppSettings::default()
            })
        };
        assert_eq!(langs(false, "Spanish", "English"), ["Spanish", "English"]);
        assert_eq!(langs(false, "Spanish", "French"), ["Spanish"]);
        assert!(langs(false, "French", "English").is_empty());
        assert_eq!(langs(true, "French", "English"), ["French"]);
    }

    #[test]
    fn speaking_the_target_language_swaps_the_direction() {
        let direction = |spoken| {
            let t = directed("hola".to_string(), spoken, "Spanish", "English");
            (t.source_lang, t.target_lang)
        };
        assert_eq!(direction("es"), ("Spanish".to_string(), "English".to_string()));
        assert_eq!(direction("en"), ("English".to_string(), "Spanish".to_string()));
    }

    /// DICT-7.a
    #[test]
    fn probe_tells_a_listening_server_from_a_closed_port() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            use std::io::{Read, Write};
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.read(&mut [0; 1024]);
            stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n").unwrap();
        });
        assert!(tauri::async_runtime::block_on(server_responds(&url)));
        server.join().unwrap();
        // The listener is gone with its thread, so the port is closed now.
        assert!(!tauri::async_runtime::block_on(server_responds(&url)));
    }
}
