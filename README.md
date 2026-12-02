# Aether Companion (Android APK)

Минималистичный мобильный AI-ассистент с поддержкой **3D VRM**, **Spine 2D**, кастомного **OpenAI-compatible API** (`relay.fast` и др.) и озвучки через **Google Gemini TTS** с эффектами голоса и липсинком в реальном времени.

## Возможности
- **3D VRM / GLB** (`Three.js` + `@pixiv/three-vrm`): расслабленная стойка, дыхание, моргание, слежение взглядом, мимика по тегам `[happy]`, `[angry]`, `[sad]`, `[surprised]`, `[relaxed]`, липсинк по гласным (`aa`, `oh`, `ih`).
- **Spine 2D** (`@esotericsoftware/spine-webgl`): импорт `.zip` (`.json`/`.skel` + `.atlas` + `.png`), переключение анимаций, липсинк.
- **Встроенный 3D-маскот**: работает сразу после запуска, даже без скачанных моделей.
- **Локальное хранилище (IndexedDB)** + скачивание по прямой ссылке + редактируемый `catalog.json`.
- **Кастомный LLM провайдер**: любой OpenAI-compatible `Base URL`, ключ, стриминг SSE, загрузка списка моделей `/models`, обход CORS через `CapacitorHttp`.
- **Озвучка и Voice FX**:
  - **Google Gemini TTS** (свой Google API Key, редактируемый Model ID и Base URL под прокси/relay, выбор голоса и стиля речи, встроенный декодер PCM16 24kHz).
  - **OpenAI-compatible TTS** (`/v1/audio/speech`).
  - **Системный офлайн TTS**.
  - **Web Audio FX**: скорость, питч (`-6..+6` полутонов), фильтры (Bright/Anime, Тактическая рация, Эхо).
- **Передача настроек в 1 тап**: вкладка *Конфиг* генерирует строку `AETHER1:...`, которую можно скинуть другу в мессенджер.

## Как собрать готовый APK без Android Studio (через GitHub Actions)

1. Создай новый репозиторий на GitHub (можно приватный).
2. Залей туда содержимое этой папки:
   ```bash
   git init
   git add .
   git commit -m "Initial Aether Companion"
   git branch -M main
   git remote add origin https://github.com/<ТВОЙ_НИК>/<РЕПО>.git
   git push -u origin main
   ```
3. Открой вкладку **Actions** в репозитории -> подожди ~2-3 минуты, пока завершится **Build Android APK**.
4. Открой успешный запуск -> внизу в разделе **Artifacts** скачай **Aether-Companion-APK** (внутри `app-debug.apk`).

## Локальный тест в браузере (ПК)
```bash
npm install
npm run dev
```
Открой `http://localhost:5173` (в DevTools включи мобильный вид).
