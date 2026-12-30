//! Built-in speech recognition (TinyASR): runs in this process with the model
//! files bundled in the app, so dictation needs no server.

use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::{path::BaseDirectory, AppHandle, Manager};
use tinyasr::{lid, Models, Transcription, SAMPLE_RATE};

/// More threads than performance cores make it slower; 4 is what every Apple
/// Silicon Mac has at least.
const THREADS: usize = 4;
/// Wider than the library's default 4: fewer errors for ~3 ms more.
const BEAM: usize = 8;
const GREEDY: usize = 1;
/// Silence added on both ends. The recognizer drops words, or everything, when
/// the audio starts or ends mid-speech, which is how hold-to-talk sounds.
const PADDING_SAMPLES: usize = SAMPLE_RATE as usize / 2;

pub struct Engine {
    models: Models,
    language_id: lid::Model,
}

impl Engine {
    fn load(dir: &Path) -> Result<Self, String> {
        let vad_path = dir.join("silero_vad.onnx");
        let mut models = Models::load_file(dir.join("en-es-it-pt.tzf"), &vad_path)?;
        models.set_threads(THREADS);
        let mut language_id = lid::Model::from_file(dir.join("tinylid.bin"))?;
        language_id.set_vad(&std::fs::read(&vad_path).map_err(|e| e.to_string())?)?;
        language_id.set_threads(THREADS);
        Ok(Self { models, language_id })
    }

    /// The transcript of `wav` and the code it was recognized in: the only one
    /// of `candidates`, or the one that is heard. Empty text means no speech.
    fn transcribe(
        &self,
        wav: &[u8],
        candidates: &[&str],
        vocabulary: &[String],
    ) -> Result<(String, String), String> {
        let first = candidates.first().ok_or("no dictation language given")?;
        let audio = decode(wav)?;
        let language = match candidates {
            [only] => (*only).to_string(),
            _ => match self.language_id.detect(&audio, candidates) {
                Some((language, _)) => language,
                None => return Ok((String::new(), (*first).to_string())),
            },
        };

        let mut padded = vec![0.0; PADDING_SAMPLES];
        padded.extend_from_slice(&audio);
        padded.resize(padded.len() + PADDING_SAMPLES, 0.0);
        let mut text = self.recognize(&padded, &language, BEAM, vocabulary)?;
        if text.is_empty() {
            // The beam search can lose a whole stretch of fast speech that the
            // greedy one gets right.
            text = self.recognize(&padded, &language, GREEDY, &[])?;
        }
        Ok((text, language))
    }

    fn recognize(
        &self,
        audio: &[f32],
        language: &str,
        beam: usize,
        vocabulary: &[String],
    ) -> Result<String, String> {
        let mut job = Transcription::new(&self.models, language, beam)?;
        let terms: Vec<&str> = vocabulary.iter().map(String::as_str).collect();
        job.set_context_phrases(&terms, tinyasr::DEFAULT_CONTEXT_SCORE);
        job.push(audio);
        job.finish();
        let words: Vec<String> = job.flatten().map(|word| word.text).collect();
        Ok(words.join(" ").trim().to_string())
    }
}

/// Our own mono 16-bit WAV (see `audio::encode_wav`) as 16 kHz samples.
fn decode(wav: &[u8]) -> Result<Vec<f32>, String> {
    let mut reader = hound::WavReader::new(Cursor::new(wav)).map_err(|e| e.to_string())?;
    let rate = reader.spec().sample_rate;
    let samples = reader
        .samples::<i16>()
        .map(|s| s.map(|s| f32::from(s) / 32768.0))
        .collect::<Result<Vec<f32>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(if rate == SAMPLE_RATE { samples } else { lid::resample(&samples, rate, SAMPLE_RATE) })
}

/// Loaded on first use and kept: loading takes longer than a transcription.
static ENGINE: Mutex<Option<Arc<Engine>>> = Mutex::new(None);

fn engine(dir: &Path) -> Result<Arc<Engine>, String> {
    let mut slot = ENGINE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(engine) = slot.as_ref() {
        return Ok(Arc::clone(engine));
    }
    let engine = Arc::new(Engine::load(dir)?);
    *slot = Some(Arc::clone(&engine));
    Ok(engine)
}

fn models_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().resolve("models", BaseDirectory::Resource).map_err(|e| e.to_string())
}

/// Loads the models in the background so the first dictation doesn't wait.
pub fn preload(app: &AppHandle) {
    let dir = models_dir(app);
    std::thread::spawn(move || {
        if let Err(e) = dir.and_then(|dir| engine(&dir).map(drop)) {
            eprintln!("[dictation] could not load the built-in engine: {e}");
        }
    });
}

/// Frees the models (about 100 MB) once the Whisper server takes over.
pub fn unload() {
    *ENGINE.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
}

pub async fn transcribe(
    app: &AppHandle,
    wav: Vec<u8>,
    candidates: Vec<&'static str>,
    vocabulary: Vec<String>,
) -> Result<(String, String), String> {
    let dir = models_dir(app)?;
    tauri::async_runtime::spawn_blocking(move || {
        engine(&dir)?.transcribe(&wav, &candidates, &vocabulary)
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|result| result)
    .map_err(|e| {
        eprintln!("[dictation] built-in engine: {e}");
        "Falló el dictado integrado. Probá de nuevo o reinstalá TypeLang.".to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn test_engine() -> Arc<Engine> {
        engine(&Path::new(env!("CARGO_MANIFEST_DIR")).join("models")).expect("run `npm run models`")
    }

    /// Speech at 48 kHz, the rate a Mac's microphone delivers.
    fn say(name: &str, voice: &str, text: &str) -> Vec<u8> {
        let path = std::env::temp_dir().join(format!("typelang-{}-{name}.wav", std::process::id()));
        let status = Command::new("say")
            .args(["-v", voice, "--data-format=LEI16@48000", "-o"])
            .arg(&path)
            .arg(text)
            .status()
            .unwrap();
        assert!(status.success(), "the {voice} voice is not installed");
        let wav = std::fs::read(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        wav
    }

    /// DICT-2.a, DICT-2.b
    #[test]
    fn recognizes_the_spoken_language_of_the_pair() {
        let cases = [
            ("es", "Paulina", "Necesito que me mandes el informe antes del viernes.", "informe antes del viernes"),
            ("en", "Samantha", "Can you check whether the customer received the invoice?", "customer received the invoice"),
        ];
        for (code, voice, spoken, expected) in cases {
            let wav = say(code, voice, spoken);
            let (text, language) = test_engine().transcribe(&wav, &["es", "en"], &[]).unwrap();
            assert_eq!(language, code, "{text}");
            assert!(text.contains(expected), "{text}");
        }
    }

    /// DICT-4.a
    #[test]
    fn silence_is_an_empty_transcript() {
        let mut wav = Cursor::new(Vec::new());
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 48_000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::new(&mut wav, spec).unwrap();
        for i in 0..96_000 {
            writer.write_sample((i % 7) as i16).unwrap();
        }
        writer.finalize().unwrap();
        let wav = wav.into_inner();
        for candidates in [&["es", "en"][..], &["es"][..]] {
            let (text, language) = test_engine().transcribe(&wav, candidates, &[]).unwrap();
            assert_eq!((text.as_str(), language.as_str()), ("", "es"), "{candidates:?}");
        }
    }
}
