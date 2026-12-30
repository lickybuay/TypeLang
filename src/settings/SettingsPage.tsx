import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import ShortcutRecorder from "./ShortcutRecorder";
import {
  LANGUAGE_OPTIONS,
  TRANSLATION_LANGUAGES,
  parseDictationOutput,
  parseDirectOutput,
  t,
} from "../i18n";
import type { DictKey, DictationOutput, DirectOutput, Lang } from "../i18n";
import "./settings.css";

const PROVIDERS = [
  { id: "anthropic", label: "Anthropic (Claude)" },
  { id: "openai", label: "OpenAI" },
  { id: "gemini", label: "Google Gemini" },
  { id: "lmstudio", label: "Local LLM" },
];

// Small inline icons for each card heading — same stroke style as the
// popup's gear icon, sized to sit inline with the uppercase section
// labels. aria-hidden since the label text already names the section.
const iconProps = {
  width: 13,
  height: 13,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

function IconLanguages() {
  return (
    <svg {...iconProps}>
      <path d="M8 3 4 7l4 4" />
      <path d="M4 7h16" />
      <path d="M16 21l4-4-4-4" />
      <path d="M20 17H4" />
    </svg>
  );
}

function IconKeyboard() {
  return (
    <svg {...iconProps}>
      <rect x="2" y="6" width="20" height="12" rx="2" />
      <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h12" />
    </svg>
  );
}

function IconTone() {
  return (
    <svg {...iconProps}>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function IconServer() {
  return (
    <svg {...iconProps}>
      <rect x="3" y="4" width="18" height="7" rx="1.5" />
      <rect x="3" y="13" width="18" height="7" rx="1.5" />
      <path d="M7 8h.01M7 17h.01" />
    </svg>
  );
}

function IconSnippets() {
  return (
    <svg {...iconProps}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M8 13h8M8 17h5" />
    </svg>
  );
}

function IconPower() {
  return (
    <svg {...iconProps}>
      <path d="M12 2v10" />
      <path d="M18.4 6.6a9 9 0 1 1-12.8 0" />
    </svg>
  );
}

function IconMic() {
  return (
    <svg {...iconProps}>
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M12 18v4" />
    </svg>
  );
}

function IconTrash({ size = 14 }: { size?: number }) {
  const trashProps = { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  return (
    <svg {...trashProps}>
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    </svg>
  );
}

// Show/hide toggle for the API key field — the one field on this page that
// actually hides its value (type="password"), so a reveal affordance has
// real use, unlike Server URL/Model which are already plain text.
function IconEye({ open }: { open: boolean }) {
  const eyeProps = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  return open ? (
    <svg {...eyeProps}>
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  ) : (
    <svg {...eyeProps}>
      <path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a20.3 20.3 0 0 1 4.22-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a20.4 20.4 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24" />
      <path d="M1 1l22 22" />
    </svg>
  );
}

type SettingsView = {
  provider: string;
  lmstudio_base_url: string;
  local_model: string;
  ui_language: string;
  source_lang: string;
  target_lang: string;
  shortcut: string;
  tone: string;
  snippet_shortcut: string;
  dictation_shortcut: string;
  dictation_output: string;
  direct_output: string;
  autostart_enabled: boolean;
  autostart_command: string;
  use_whisper: boolean;
  dictation_langs: string[];
  stt_base_url: string;
  vocabulary: string;
  has_api_key: boolean;
};

type WhisperStatus = "checking" | "reachable" | "unreachable";

type Snippet = {
  id: string;
  label: string;
  text: string;
};

const WHISPER_STATUS_TEXT: Record<WhisperStatus, DictKey> = {
  checking: "whisperChecking",
  reachable: "whisperReachable",
  unreachable: "whisperUnreachable",
};

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]", "::1"];

// Host of the dictation URL when it points off this machine, else null. An
// empty or unparseable value is left alone (the default is loopback).
function remoteHost(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const { hostname } = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
    return LOOPBACK_HOSTS.includes(hostname) ? null : hostname;
  } catch {
    return null;
  }
}

function SettingsPage() {
  const [lang, setLang] = useState<Lang>("en");
  const [provider, setProvider] = useState("anthropic");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [localModel, setLocalModel] = useState("");
  const [sourceLang, setSourceLang] = useState("Spanish");
  const [targetLang, setTargetLang] = useState("English");
  const [shortcut, setShortcut] = useState("Alt+Shift+T");
  const [tone, setTone] = useState("professional");
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [snippetShortcut, setSnippetShortcut] = useState("Alt+Shift+S");
  const [dictationShortcut, setDictationShortcut] = useState("Alt+Shift+D");
  const [dictationOutput, setDictationOutput] = useState<DictationOutput>("translate");
  const [directOutput, setDirectOutput] = useState<DirectOutput>("improve");
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  const [newSnippetLabel, setNewSnippetLabel] = useState("");
  const [newSnippetText, setNewSnippetText] = useState("");
  const [autostartEnabled, setAutostartEnabled] = useState(false);
  const [autostartCommand, setAutostartCommand] = useState("");
  const [useWhisper, setUseWhisper] = useState(false);
  const [whisperStatus, setWhisperStatus] = useState<WhisperStatus>("checking");
  const whisperCheckRef = useRef(0);
  const [dictationLangs, setDictationLangs] = useState<string[]>([]);
  const [sttUrl, setSttUrl] = useState("");
  const [vocabulary, setVocabulary] = useState("");

  const refresh = async () => {
    try {
      const [s, snippetList] = await Promise.all([
        invoke<SettingsView>("get_settings"),
        invoke<Snippet[]>("get_snippets"),
      ]);
      setProvider(s.provider);
      setBaseUrl(s.lmstudio_base_url);
      setLocalModel(s.local_model);
      setLang(s.ui_language === "es" ? "es" : "en");
      setSourceLang(s.source_lang);
      setTargetLang(s.target_lang);
      setShortcut(s.shortcut);
      setTone(s.tone === "casual" ? "casual" : "professional");
      setSnippetShortcut(s.snippet_shortcut);
      setDictationShortcut(s.dictation_shortcut);
      setDictationOutput(parseDictationOutput(s.dictation_output));
      setDirectOutput(parseDirectOutput(s.direct_output));
      setAutostartEnabled(s.autostart_enabled);
      setAutostartCommand(s.autostart_command);
      setUseWhisper(s.use_whisper);
      setDictationLangs(s.dictation_langs);
      setSttUrl(s.stt_base_url);
      setVocabulary(s.vocabulary);
      setHasKey(s.has_api_key);
      setSnippets(snippetList);
    } catch (e) {
      setStatus(`${t(lang, "settingsReadError")}: ${e}`);
    }
  };

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const checkWhisper = async () => {
    whisperCheckRef.current += 1;
    const check = whisperCheckRef.current;
    setWhisperStatus("checking");
    const reachable = await invoke<boolean>("check_whisper").catch(() => false);
    // A newer check (the URL changed) owns the status now.
    if (check !== whisperCheckRef.current) return;
    setWhisperStatus(reachable ? "reachable" : "unreachable");
  };

  useEffect(() => {
    if (useWhisper) checkWhisper();
  }, [useWhisper]);

  // The recording pill's chip changes the same setting.
  useEffect(() => {
    const unlisten = listen<{ output: string }>("dictation-output-changed", (event) => {
      setDictationOutput(parseDictationOutput(event.payload.output));
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  const changeUiLanguage = async (next: Lang) => {
    setLang(next);
    try {
      await invoke("save_ui_language", { language: next });
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  // Which languages can be dictated depends on the pair and the engine.
  const refreshDictationLangs = async () => {
    const s = await invoke<SettingsView>("get_settings");
    setDictationLangs(s.dictation_langs);
  };

  const changeUseWhisper = async (enabled: boolean) => {
    setUseWhisper(enabled);
    try {
      await invoke("save_use_whisper", { enabled });
    } catch (e) {
      setUseWhisper(!enabled);
      setStatus(`Error: ${e}`);
      return;
    }
    setStatus(t(lang, "whisperSaved"));
    // Already saved: a failure here must not flip the toggle back.
    await refreshDictationLangs().catch((e) => setStatus(`Error: ${e}`));
  };

  const changeTranslationLangs = async (next: { from?: string; to?: string }) => {
    const nextSource = next.from ?? sourceLang;
    const nextTarget = next.to ?? targetLang;
    setSourceLang(nextSource);
    setTargetLang(nextTarget);
    try {
      await invoke("save_translation_langs", {
        sourceLang: nextSource,
        targetLang: nextTarget,
      });
      await refreshDictationLangs();
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  const changeTone = async (next: string) => {
    setTone(next);
    try {
      await invoke("save_tone", { tone: next });
      setStatus(t(lang, "toneSaved"));
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  const saveShortcut = async (next: string) => {
    try {
      await invoke("save_shortcut", { shortcut: next });
      setShortcut(next);
      setStatus(t(lang, "shortcutSaved"));
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  const saveSnippetShortcut = async (next: string) => {
    try {
      await invoke("save_snippet_shortcut", { shortcut: next });
      setSnippetShortcut(next);
      setStatus(t(lang, "shortcutSaved"));
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  const saveDictationShortcut = async (next: string) => {
    try {
      await invoke("save_dictation_shortcut", { shortcut: next });
      setDictationShortcut(next);
      setStatus(t(lang, "shortcutSaved"));
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  // "translate", or keep the language (which pastes the direct choice).
  const changeDictationOutput = async (next: "translate" | "direct") => {
    const previous = dictationOutput;
    const effective: DictationOutput = next === "translate" ? "translate" : directOutput;
    setDictationOutput(effective);
    try {
      await invoke("save_dictation_output", { output: effective });
      setStatus(t(lang, "dictationOutputSaved"));
    } catch (e) {
      setDictationOutput(previous);
      setStatus(`Error: ${e}`);
    }
  };

  // The backend also moves the effective output when it is not "translate".
  const changeDirectOutput = async (next: DirectOutput) => {
    const previousDirect = directOutput;
    const previousOutput = dictationOutput;
    setDirectOutput(next);
    if (dictationOutput !== "translate") setDictationOutput(next);
    try {
      await invoke("save_direct_output", { output: next });
      setStatus(t(lang, "dictationOutputSaved"));
    } catch (e) {
      setDirectOutput(previousDirect);
      setDictationOutput(previousOutput);
      setStatus(`Error: ${e}`);
    }
  };

  const updateLocalSnippet = (id: string, patch: Partial<Snippet>) => {
    setSnippets((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  // Auto-save on blur, same pattern as the rest of this page — `snippets`
  // here is the current render's state, already updated by onChange, so
  // this always persists what's actually on screen.
  const persistSnippet = async (id: string) => {
    const snippet = snippets.find((s) => s.id === id);
    if (!snippet || !snippet.label.trim() || !snippet.text.trim()) return;
    try {
      await invoke("update_snippet", { id, label: snippet.label, text: snippet.text });
      setStatus(t(lang, "snippetUpdated"));
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  const deleteSnippetRow = async (id: string) => {
    setSnippets((prev) => prev.filter((s) => s.id !== id));
    try {
      await invoke("delete_snippet", { id });
      setStatus(t(lang, "snippetDeleted"));
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  const addSnippetRow = async () => {
    if (!newSnippetLabel.trim() || !newSnippetText.trim()) return;
    try {
      const created = await invoke<Snippet>("save_snippet", {
        label: newSnippetLabel,
        text: newSnippetText,
      });
      setSnippets((prev) => [...prev, created]);
      setNewSnippetLabel("");
      setNewSnippetText("");
      setStatus(t(lang, "snippetSaved"));
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  const changeProvider = async (next: string) => {
    setProvider(next);
    setApiKey("");
    setStatus(null);
    try {
      await invoke("save_provider", { provider: next });
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
    await refresh();
  };

  // Every other field on this page already saves itself on blur — this is
  // the one exception, since typing an API key then losing focus (e.g. to
  // check something) shouldn't silently persist a half-typed secret. The
  // button used to be scoped (and named) to just that, but it reads as a
  // general "save my changes" action, so it always confirms now instead of
  // sitting disabled whenever the key field happens to be empty.
  const updateSettings = async () => {
    if (apiKey.trim()) {
      try {
        await invoke("save_api_key", { provider, key: apiKey });
        setApiKey("");
        setStatus(t(lang, "keySaved"));
        await refresh();
      } catch (e) {
        setStatus(`Error: ${e}`);
      }
      return;
    }
    setStatus(t(lang, "settingsUpdated"));
  };

  const clearKey = async () => {
    try {
      await invoke("clear_api_key", { provider });
      setStatus(t(lang, "keyDeleted"));
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
    await refresh();
  };

  const saveBaseUrl = async () => {
    try {
      await invoke("save_lmstudio_base_url", { url: baseUrl });
      setStatus(t(lang, "urlSaved"));
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  const saveLocalModel = async () => {
    try {
      await invoke("save_local_model", { model: localModel });
      setStatus(t(lang, "modelSaved"));
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  const saveSttUrl = async () => {
    try {
      await invoke("save_stt_base_url", { url: sttUrl });
      setStatus(t(lang, "urlSaved"));
      await checkWhisper();
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  const saveVocabulary = async () => {
    try {
      await invoke("save_vocabulary", { vocabulary });
      setStatus(t(lang, "vocabularySaved"));
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  // Unlike the blur-saved fields above, this applies immediately (starts or
  // stops the services), so the command gets an explicit Save button and the
  // checkbox saves with whatever command is currently in the field.
  const saveAutostart = async (enabled: boolean) => {
    try {
      await invoke("save_autostart", { enabled, command: autostartCommand });
      setAutostartEnabled(enabled);
      setStatus(t(lang, "autostartSaved"));
    } catch (e) {
      setStatus(`Error: ${e}`);
    }
  };

  const isLocalLlm = provider === "lmstudio";
  const twoWay = dictationLangs.length === 2;
  const translating = dictationOutput === "translate";
  const withLangs = (key: DictKey) =>
    t(lang, key).split("{source}").join(sourceLang).split("{target}").join(targetLang);
  const builtinHint: DictKey = twoWay
    ? "whisperOffTwoWay"
    : dictationLangs.length === 1
      ? "whisperOffOneWay"
      : "whisperOffUnsupported";
  const oneWayOutputHint: DictKey = translating ? "dictationOutputTranslateHint" : "dictationOutputKeepHint";
  const twoWayOutputHint: DictKey = translating
    ? "dictationOutputTranslateTwoWayHint"
    : "dictationOutputKeepTwoWayHint";

  return (
    <div className="settings">
      <header className="settings-header">
        <div className="settings-header-top">
          <h1>{t(lang, "appTitle")}</h1>
          {/* App language is a one-time preference, not part of what the
              app does day to day — a compact corner control instead of
              its own card, same treatment macOS System Settings gives
              locale. */}
          <select
            className="pill header-lang-toggle"
            value={lang}
            onChange={(e) => changeUiLanguage(e.target.value as Lang)}
            aria-label={t(lang, "uiLanguageSection")}
          >
            {LANGUAGE_OPTIONS.map((o) => (
              <option key={o.code} value={o.code}>
                {o.code.toUpperCase()}
              </option>
            ))}
          </select>
        </div>
        {/* Live readout of the actual translation direction, not just a
            static wordmark — the header earns its color by saying what
            the app is about to do, the same "X → Y" language the popup
            uses for the same purpose. */}
        <p className="settings-tagline">
          {sourceLang} <span aria-hidden="true">→</span> {targetLang}
        </p>
      </header>

      <main className="settings-body">
        <div className="card">
        <section className="card-section">
          <h2>
            <IconLanguages />
            {t(lang, "translationLangsSection")}
          </h2>
          <div className="lang-pair">
            <div className="lang-pair-field">
              <span className="lang-pair-label">{t(lang, "from")}</span>
              <select
                className="pill"
                value={sourceLang}
                onChange={(e) => changeTranslationLangs({ from: e.target.value })}
              >
                {TRANSLATION_LANGUAGES.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <div className="lang-pair-field">
              <span className="lang-pair-label">{t(lang, "to")}</span>
              <select
                className="pill"
                value={targetLang}
                onChange={(e) => changeTranslationLangs({ to: e.target.value })}
              >
                {TRANSLATION_LANGUAGES.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>

        <section className="card-section">
          <h2>
            <IconTone />
            {t(lang, "toneSection")}
          </h2>
          <div className="tone-toggle" role="group" aria-label={t(lang, "toneSection")}>
            <button
              type="button"
              className={`tone-toggle-button${tone === "professional" ? " active" : ""}`}
              onClick={() => changeTone("professional")}
            >
              {t(lang, "toneProfessional")}
            </button>
            <button
              type="button"
              className={`tone-toggle-button${tone === "casual" ? " active" : ""}`}
              onClick={() => changeTone("casual")}
            >
              {t(lang, "toneCasual")}
            </button>
          </div>
          <p className="hint">{t(lang, "toneHint")}</p>
        </section>

        <section className="card-section">
          <h2>
            <IconKeyboard />
            {t(lang, "shortcutSection")}
          </h2>
          <label className="field-label">{t(lang, "shortcutLabel")}</label>
          <ShortcutRecorder lang={lang} value={shortcut} onSave={saveShortcut} />
          <p className="hint">{t(lang, "shortcutHint")}</p>
        </section>

        <section className="card-section">
          <h2>
            <IconServer />
            {t(lang, "providerSection")}
          </h2>
          <select
            className="pill"
            value={provider}
            onChange={(e) => changeProvider(e.target.value)}
          >
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>

          {isLocalLlm && (
            <>
              <label className="field-label">{t(lang, "lmstudioUrlLabel")}</label>
              <input
                className="pill pill-mono"
                type="text"
                placeholder="http://localhost:1234/v1"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                onBlur={saveBaseUrl}
              />

              <label className="field-label">{t(lang, "localModelLabel")}</label>
              <input
                className="pill pill-mono"
                type="text"
                placeholder="e.g. gemma-4-e4b-mlx, llama3.2"
                value={localModel}
                onChange={(e) => setLocalModel(e.target.value)}
                onBlur={saveLocalModel}
              />
              <p className="hint">{t(lang, "localModelHint")}</p>
            </>
          )}

          <div className="field-label-row">
            <label className="field-label">
              {t(lang, "apiKeyLabel")}
              {isLocalLlm ? t(lang, "localApiKeyOptional") : ""}
            </label>
            <span className={`status-badge ${hasKey ? "ok" : "warn"}`}>
              {hasKey ? t(lang, "statusConfigured") : t(lang, "statusNotConfigured")}
            </span>
          </div>
          <div className="field-with-action">
            <input
              className="pill"
              type={showKey ? "text" : "password"}
              placeholder={isLocalLlm ? "sk-… (opcional)" : "sk-..."}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
            <button
              type="button"
              className="field-action-button"
              onClick={() => setShowKey((v) => !v)}
              aria-label={showKey ? "Hide API key" : "Show API key"}
            >
              <IconEye open={showKey} />
            </button>
          </div>
          {hasKey && (
            <div className="settings-actions">
              <button
                className="pill pill-button pill-button-secondary"
                onClick={clearKey}
              >
                {t(lang, "delete")}
              </button>
            </div>
          )}
        </section>

        <section className="card-section">
          <h2>
            <IconSnippets />
            {t(lang, "snippetsSection")}
          </h2>
          <label className="field-label">{t(lang, "snippetShortcutLabel")}</label>
          <ShortcutRecorder lang={lang} value={snippetShortcut} onSave={saveSnippetShortcut} />
          <p className="hint">{t(lang, "snippetsHint")}</p>

          {snippets.length === 0 ? (
            <p className="hint">{t(lang, "snippetsEmptyList")}</p>
          ) : (
            <div className="snippet-list">
              {snippets.map((s) => (
                <div className="snippet-row" key={s.id}>
                  <div className="snippet-row-top">
                    <input
                      className="pill pill-mono snippet-label-input"
                      value={s.label}
                      onChange={(e) => updateLocalSnippet(s.id, { label: e.target.value })}
                      onBlur={() => persistSnippet(s.id)}
                      placeholder={t(lang, "snippetLabelPlaceholder")}
                    />
                    <button
                      type="button"
                      className="snippet-delete-button"
                      onClick={() => deleteSnippetRow(s.id)}
                      aria-label={t(lang, "delete")}
                    >
                      <IconTrash />
                    </button>
                  </div>
                  <textarea
                    className="pill snippet-text-input"
                    value={s.text}
                    onChange={(e) => updateLocalSnippet(s.id, { text: e.target.value })}
                    onBlur={() => persistSnippet(s.id)}
                    placeholder={t(lang, "snippetTextPlaceholder")}
                    rows={2}
                  />
                </div>
              ))}
            </div>
          )}

          <div className="snippet-row snippet-row-new">
            <input
              className="pill pill-mono"
              value={newSnippetLabel}
              onChange={(e) => setNewSnippetLabel(e.target.value)}
              placeholder={t(lang, "snippetLabelPlaceholder")}
            />
            <textarea
              className="pill"
              value={newSnippetText}
              onChange={(e) => setNewSnippetText(e.target.value)}
              placeholder={t(lang, "snippetTextPlaceholder")}
              rows={2}
            />
            <button
              type="button"
              className="pill pill-button pill-button-secondary"
              onClick={addSnippetRow}
              disabled={!newSnippetLabel.trim() || !newSnippetText.trim()}
            >
              {t(lang, "addSnippet")}
            </button>
          </div>
        </section>

        <section className="card-section">
          <h2>
            <IconMic />
            {t(lang, "dictationSection")}
          </h2>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={useWhisper}
              onChange={(e) => changeUseWhisper(e.target.checked)}
            />
            <span>{t(lang, "whisperToggle")}</span>
          </label>
          {useWhisper ? (
            <>
              <p className="hint">{withLangs("whisperOnHint")}</p>
              <label className="field-label" htmlFor="whisper-url">
                {t(lang, "dictationUrlLabel")}
              </label>
              <input
                id="whisper-url"
                className="pill pill-mono"
                type="text"
                placeholder="http://127.0.0.1:8178/v1"
                value={sttUrl}
                onChange={(e) => setSttUrl(e.target.value)}
                onBlur={saveSttUrl}
              />
              <p className={`hint${whisperStatus === "unreachable" ? " hint-warn" : ""}`} role="status">
                {t(lang, WHISPER_STATUS_TEXT[whisperStatus])}
              </p>
              {remoteHost(sttUrl) && (
                <p className="hint hint-warn">
                  {t(lang, "dictationRemoteWarning").replace("{host}", remoteHost(sttUrl) ?? "")}
                </p>
              )}
            </>
          ) : (
            <p className={`hint${dictationLangs.length === 0 ? " hint-warn" : ""}`}>{withLangs(builtinHint)}</p>
          )}
          <p className="hint">{t(lang, "dictationHint")}</p>
          <label className="field-label">{t(lang, "dictationShortcutLabel")}</label>
          <ShortcutRecorder lang={lang} value={dictationShortcut} onSave={saveDictationShortcut} />
          <label className="field-label">{t(lang, "dictationOutputLabel")}</label>
          <select
            className="pill"
            value={dictationOutput === "translate" ? "translate" : "direct"}
            onChange={(e) => changeDictationOutput(e.target.value === "translate" ? "translate" : "direct")}
          >
            <option value="translate">{withLangs(twoWay ? "dictationOutputTranslateTwoWay" : "dictationOutputTranslate")}</option>
            <option value="direct">{withLangs(twoWay ? "dictationOutputKeepTwoWay" : "dictationOutputKeep")}</option>
          </select>
          <p className="hint">{withLangs(twoWay ? twoWayOutputHint : oneWayOutputHint)}</p>
          <label className="field-label">{t(lang, "dictationDirectLabel")}</label>
          <select
            className="pill"
            value={directOutput}
            onChange={(e) => changeDirectOutput(parseDirectOutput(e.target.value))}
          >
            <option value="improve">{t(lang, "dictationDirectImprove")}</option>
            <option value="original">{t(lang, "dictationDirectOriginal")}</option>
          </select>
          <p className="hint">
            {t(lang, directOutput === "improve" ? "dictationDirectImproveHint" : "dictationDirectOriginalHint")}
          </p>
          <p className="hint">{t(lang, "dictationHotkeyHint")}</p>
          <label className="field-label">{t(lang, "vocabularyLabel")}</label>
          <textarea
            className="pill pill-mono vocabulary-input"
            value={vocabulary}
            onChange={(e) => setVocabulary(e.target.value)}
            onBlur={saveVocabulary}
            placeholder={t(lang, "vocabularyPlaceholder")}
            rows={3}
          />
          <p className="hint">{t(lang, "vocabularyHint")}</p>
        </section>

        <section className="card-section">
          <h2>
            <IconPower />
            {t(lang, "autostartSection")}
          </h2>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={autostartEnabled}
              onChange={(e) => saveAutostart(e.target.checked)}
            />
            <span>{t(lang, "autostartLabel")}</span>
          </label>
          <label className="field-label">{t(lang, "autostartCommandLabel")}</label>
          <input
            className="pill pill-mono"
            type="text"
            placeholder="zsh ~/bin/start-local-ai.sh"
            value={autostartCommand}
            onChange={(e) => setAutostartCommand(e.target.value)}
          />
          <div className="settings-actions">
            <button
              type="button"
              className="pill pill-button pill-button-secondary"
              onClick={() => saveAutostart(autostartEnabled)}
            >
              {t(lang, "save")}
            </button>
          </div>
          <p className="hint">{t(lang, "autostartHint")}</p>
        </section>
        </div>
      </main>

      <footer className="settings-footer">
        <button className="cta-button" onClick={updateSettings}>
          {t(lang, "updateSettings")}
          <span aria-hidden="true">→</span>
        </button>
        <p className="footer-caption">🔒 {t(lang, "savedLocally")}</p>
        {status && <p className="settings-message">{status}</p>}
      </footer>
    </div>
  );
}

export default SettingsPage;
