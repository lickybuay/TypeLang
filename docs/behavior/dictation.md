## Dictate without installing anything

**Status:** agreed 2026-12-30

### Why
- **Who**: someone who has just installed TypeLang and speaks Spanish and English.
- **Job**: "I speak and the text appears where I am writing."
- **Done for them when**: the first dictation works with no server, model or script.
- **If it fails**: they conclude that dictation is broken and go back to typing.

### How the person does it
1. Any app: hold the dictation shortcut, speak in either language of the pair, release. The text is pasted.
2. Popup: click the mic, speak, click again, review the text, press Enter.
3. Settings → Dictation → "Use my Whisper server" (off by default), for whoever runs one.

### What must happen
- **DICT-1** WHEN the Whisper toggle was never touched THE SYSTEM SHALL transcribe with the built-in engine, for new and existing installs alike.
- **DICT-2** WHEN the built-in engine hears the target language of the pair THE SYSTEM SHALL swap the direction for that dictation only; saved settings do not change.
- **DICT-3** WHEN the output is "keep my language" THE SYSTEM SHALL keep the language that was spoken, whichever of the two it is.
- **DICT-4** WHEN the recording holds no speech THE SYSTEM SHALL paste nothing and show no error.
- **DICT-5** WHEN the "from" language is one the built-in engine does not have (French, German) THE SYSTEM SHALL say so in Settings and when dictating, and name the way out.
- **DICT-6** WHEN the Whisper toggle is on THE SYSTEM SHALL send the audio to the configured server, in the "from" language, as before.
- **DICT-7** WHEN the toggle is turned on and the server does not answer THE SYSTEM SHALL say so next to the URL and keep the toggle on (the server may start later).
- **DICT-8** WHEN a dictation lands in an empty popup THE SYSTEM SHALL show the direction that will be used; in a popup that already has text the direction stays.
- **DICT-9** WHEN the direction shown in the popup is wrong THE SYSTEM SHALL let the person swap it with one click, for that message only.
- **DICT-10** WHEN the pill shows its output chip THE SYSTEM SHALL label it `ES→EN` while translating and `ES` while keeping the spoken language, with or without language detection.

### Examples
| Id | Given | When | Then |
|---|---|---|---|
| DICT-1.a | no settings file | settings load | Whisper is off |
| DICT-1.b | a 0.2.1 settings file with a server URL | settings load | Whisper is off, the URL is kept |
| DICT-2.a | Spanish → English | "Necesito que me mandes el informe antes del viernes" | transcript in Spanish, direction Spanish → English |
| DICT-2.b | Spanish → English | "Can you check whether the customer received the invoice" | transcript in English, direction English → Spanish |
| DICT-2.c | Spanish → French | anything | no detection, Spanish → French |
| DICT-4.a | Spanish → English | two seconds of silence | empty transcript |
| DICT-5.a | French → English | dictate | an error that names French and the Whisper option |
| DICT-6.a | Whisper on | dictate | `manual` |
| DICT-7.a | Whisper on, nothing listening on the URL | check the server | "not answering" |
| DICT-8.a | empty popup, Spanish → English | dictate in English, Enter | header reads English → Spanish; pasted in Spanish — `manual` |
| DICT-9.a | dictated in English, text replaced with Spanish | click the direction | header reads Spanish → English and is what gets sent — `manual` |
| DICT-10.a | Spanish → English, translating | click the chip | it goes from `ES→EN` to `ES`, and back on the next click — `manual` |
