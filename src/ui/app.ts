import type {
  AppSettings,
  ChatMessage,
  GestureTag,
  StageBgPreset,
  TtsProvider,
  VoiceFxPreset,
} from '../types';
import {
  exportSettingsCode,
  importSettingsCode,
  loadHistory,
  loadSettings,
  PERSONA_PRESETS,
  saveHistory,
  saveSettings,
} from '../storage/settings';
import {
  deleteStoredModel,
  downloadModelToDb,
  fetchCatalog,
  getStoredModel,
  listStoredModels,
  prepareImportedModel,
  saveStoredModel,
} from '../storage/modelDb';
import { AudioEngine } from '../services/audioEngine';
import { getLocalVoices, openLocalTtsInstaller, SpeechQueue } from '../services/tts';
import { fetchAvailableModels, sendChatCompletion } from '../services/llm';
import { VoiceInput } from '../services/stt';
import { StageManager } from '../renderers/stageManager';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class AetherApp {
  private settings: AppSettings;
  private history: ChatMessage[];
  private audio: AudioEngine;
  private speech: SpeechQueue;
  private stt: VoiceInput;
  private stage: StageManager;
  private abortController: AbortController | null = null;
  private toastTimer = 0;

  constructor() {
    this.settings = loadSettings();
    this.history = loadHistory();
    this.audio = new AudioEngine();
    this.audio.setMuted(this.settings.tts.muted);
    this.stt = new VoiceInput();
    this.stage = new StageManager($('stage-container'), this.audio);

    this.speech = new SpeechQueue(
      this.audio,
      () => this.settings,
      (speaking) => {
        if (speaking) {
          this.setStatus('Говорит...');
        } else if (!this.abortController) {
          this.setStatus(null);
        }
      },
      (err) => this.toast(err)
    );

    this.bindEvents();
    this.applySettingsToUi();
    this.renderHistory();
    void this.initAvatar();
    void this.refreshModelsSheet();
    void this.populateLocalVoicesList();
  }

  private async initAvatar(): Promise<void> {
    const id = this.settings.ui.activeModelId;
    if (!id || id === 'builtin-mascot') {
      this.stage.loadMascot();
      $('current-model-label').textContent = 'Aether Core 3D';
      this.renderSpineAnimBar([]);
      return;
    }

    try {
      const model = await getStoredModel(id);
      if (!model) {
        this.settings.ui.activeModelId = 'builtin-mascot';
        saveSettings(this.settings);
        this.stage.loadMascot();
        $('current-model-label').textContent = 'Aether Core 3D';
        this.renderSpineAnimBar([]);
        return;
      }
      this.setStatus('Загрузка аватара...');
      const anims = await this.stage.loadStoredModel(model);
      $('current-model-label').textContent = model.name;
      this.renderSpineAnimBar(anims);
      this.setStatus(null);
    } catch (err) {
      this.setStatus(null);
      this.toast(`Ошибка модели: ${err instanceof Error ? err.message : String(err)}`);
      this.stage.loadMascot();
      $('current-model-label').textContent = 'Aether Core 3D';
      this.renderSpineAnimBar([]);
    }
  }

  private renderSpineAnimBar(anims: string[]): void {
    const bar = $('spine-anim-bar');
    bar.innerHTML = '';
    if (anims.length <= 1) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    anims.slice(0, 16).forEach((name, idx) => {
      const btn = document.createElement('button');
      btn.className = 'anim-chip' + (idx === 0 ? ' active' : '');
      btn.textContent = name;
      btn.onclick = () => {
        bar.querySelectorAll('.anim-chip').forEach((c) => c.classList.remove('active'));
        btn.classList.add('active');
        this.stage.playSpineAnimation(name);
      };
      bar.appendChild(btn);
    });
  }

  private async populateLocalVoicesList(): Promise<void> {
    const select = $<HTMLSelectElement>('set-local-voice');
    const voices = await getLocalVoices();
    const saved = this.settings.tts.localVoiceURI;
    select.innerHTML = '<option value="">По умолчанию (авто русский)</option>';
    for (const v of voices) {
      const opt = document.createElement('option');
      opt.value = v.voiceURI;
      const prefix = v.lang.toLowerCase().startsWith('ru') ? '🇷🇺 ' : '';
      opt.textContent = `${prefix}${v.name} (${v.lang || 'auto'})`;
      select.appendChild(opt);
    }
    select.value = saved;
  }

  private bindEvents(): void {
    $('btn-models').onclick = () => {
      void this.refreshModelsSheet();
      this.openSheet('sheet-models');
    };
    $('btn-settings').onclick = () => {
      this.populateSettingsForm();
      void this.populateLocalVoicesList();
      this.openSheet('sheet-settings');
    };
    $('btn-history').onclick = () => {
      this.renderHistory();
      this.openSheet('sheet-history');
    };
    $('btn-mute').onclick = () => {
      this.settings.tts.muted = !this.settings.tts.muted;
      this.audio.setMuted(this.settings.tts.muted);
      if (this.settings.tts.muted) this.speech.stop();
      saveSettings(this.settings);
      this.updateMuteIcon();
      this.toast(this.settings.tts.muted ? 'Звук выключен (липсинк по тексту активен)' : 'Звук включён');
    };

    $('btn-hide-subtitle').onclick = () => {
      $('subtitle-card').classList.add('hidden');
    };

    $('btn-clear-chat').onclick = () => {
      this.history = [];
      saveHistory([]);
      this.renderHistory();
      $('subtitle-card').classList.add('hidden');
      this.toast('История очищена');
    };

    $('sheet-backdrop').onclick = () => this.closeAllSheets();
    document.querySelectorAll('[data-close]').forEach((el) => {
      (el as HTMLElement).onclick = () => this.closeAllSheets();
    });

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      (btn as HTMLElement).onclick = () => {
        const tab = (btn as HTMLElement).dataset.tab!;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-panel').forEach((p) => {
          p.classList.toggle('active', (p as HTMLElement).dataset.panel === tab);
        });
      };
    });

    // Test procedural gesture buttons
    document.querySelectorAll('[data-test-gesture]').forEach((btn) => {
      (btn as HTMLElement).onclick = () => {
        const g = (btn as HTMLElement).dataset.testGesture as GestureTag;
        this.closeAllSheets();
        this.stage.playGesture(g);
        this.audio.feedTextLipSync('Привет! Смотри, как я теперь умею двигаться!');
      };
    });

    const input = $<HTMLTextAreaElement>('chat-input');
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = `${Math.min(110, input.scrollHeight)}px`;
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        $('chat-form').dispatchEvent(new Event('submit'));
      }
    });

    $('chat-form').onsubmit = (e) => {
      e.preventDefault();
      if (this.abortController) {
        this.abortController.abort();
        this.speech.stop();
        return;
      }
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      input.style.height = 'auto';
      void this.sendMessage(text);
    };

    $('btn-mic').onclick = () => {
      this.audio.ensureContext();
      this.speech.stop();
      this.stt.toggle(
        (transcript, isFinal) => {
          input.value = transcript;
          if (isFinal && transcript) {
            input.value = '';
            void this.sendMessage(transcript);
          }
        },
        (active) => {
          $('btn-mic').classList.toggle('recording', active);
          this.setStatus(active ? 'Слушаю...' : null);
        },
        (err) => this.toast(err)
      );
    };

    $<HTMLInputElement>('set-llm-temp').oninput = (e) => {
      $('val-temp').textContent = (e.target as HTMLInputElement).value;
    };
    $<HTMLInputElement>('set-voice-speed').oninput = (e) => {
      $('val-speed').textContent = `${(e.target as HTMLInputElement).value}x`;
    };
    $<HTMLInputElement>('set-voice-pitch').oninput = (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      $('val-pitch').textContent = `${v > 0 ? '+' : ''}${v} st`;
    };
    $<HTMLSelectElement>('set-tts-provider').onchange = () => this.updateTtsProviderBoxes();

    $('btn-refresh-local-voices').onclick = async () => {
      await this.populateLocalVoicesList();
      this.toast('Список голосов обновлён');
    };

    $('btn-install-local-tts').onclick = async () => {
      try {
        const msg = await openLocalTtsInstaller();
        this.toast(msg);
      } catch (err) {
        this.toast(err instanceof Error ? err.message : String(err));
      }
    };

    $<HTMLSelectElement>('set-persona-preset').onchange = (e) => {
      const key = (e.target as HTMLSelectElement).value;
      if (key && PERSONA_PRESETS[key]) {
        $<HTMLInputElement>('set-persona-name').value = PERSONA_PRESETS[key].name;
        $<HTMLTextAreaElement>('set-persona-prompt').value = PERSONA_PRESETS[key].prompt;
      }
    };

    $('btn-fetch-models').onclick = async () => {
      this.readSettingsFromForm();
      this.toast('Загружаю список моделей...');
      try {
        const models = await fetchAvailableModels(this.settings);
        const dl = $('llm-models-datalist');
        dl.innerHTML = '';
        models.forEach((id) => {
          const opt = document.createElement('option');
          opt.value = id;
          dl.appendChild(opt);
        });
        this.toast(`Найдено моделей: ${models.length}`);
      } catch (err) {
        this.toast(`Ошибка /models: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    $('btn-test-tts').onclick = () => {
      this.readSettingsFromForm();
      saveSettings(this.settings);
      this.audio.ensureContext();
      this.speech.stop();
      this.closeAllSheets();
      this.stage.playGesture('wave');
      const phrase = 'Привет! Связь установлена, голос, жесты и липсинк работают отлично.';
      if (this.settings.tts.provider === 'off' || this.settings.tts.muted) {
        this.audio.feedTextLipSync(phrase);
      } else {
        this.speech.enqueue(phrase);
      }
    };

    $('btn-save-settings').onclick = () => {
      this.readSettingsFromForm();
      saveSettings(this.settings);
      this.applySettingsToUi();
      this.closeAllSheets();
      this.toast('Настройки сохранены');
    };

    $('btn-export-config').onclick = async () => {
      this.readSettingsFromForm();
      const code = exportSettingsCode(this.settings);
      try {
        await navigator.clipboard.writeText(code);
        this.toast('Код конфига скопирован в буфер!');
      } catch {
        $<HTMLTextAreaElement>('import-config-area').value = code;
        this.toast('Код вставлен в поле ниже — скопируй вручную');
      }
    };

    $('btn-import-config').onclick = () => {
      const code = $<HTMLTextAreaElement>('import-config-area').value;
      if (!code.trim()) return;
      try {
        this.settings = importSettingsCode(code);
        saveSettings(this.settings);
        this.populateSettingsForm();
        this.applySettingsToUi();
        this.toast('Конфиг успешно применён!');
      } catch {
        this.toast('Неверный формат кода конфига');
      }
    };

    $<HTMLInputElement>('file-model-input').onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      this.toast('Обработка файла...');
      try {
        const prepared = await prepareImportedModel(file);
        const id = `local_${Date.now()}`;
        const record = {
          id,
          name: prepared.name,
          type: prepared.type,
          size: prepared.blob.size,
          addedAt: Date.now(),
          blob: prepared.blob,
        };
        await saveStoredModel(record);
        this.settings.ui.activeModelId = id;
        saveSettings(this.settings);
        await this.initAvatar();
        await this.refreshModelsSheet();
        this.closeAllSheets();
        this.toast(`Модель "${record.name}" загружена`);
      } catch (err) {
        this.toast(`Ошибка импорта: ${err instanceof Error ? err.message : String(err)}`);
      }
      (e.target as HTMLInputElement).value = '';
    };

    $('btn-download-url').onclick = async () => {
      const url = $<HTMLInputElement>('url-model-input').value.trim();
      if (!url) return;
      const name = $<HTMLInputElement>('url-model-name').value.trim();
      const type = $<HTMLSelectElement>('url-model-type').value as 'vrm' | 'spine';
      await this.downloadAndActivate(url, name, type);
    };

    $('btn-refresh-catalog').onclick = () => {
      this.settings.ui.catalogUrl = $<HTMLInputElement>('catalog-url-input').value.trim() || './catalog.json';
      saveSettings(this.settings);
      void this.refreshCatalogList();
    };
  }

  private async downloadAndActivate(url: string, name: string, type: 'vrm' | 'spine'): Promise<void> {
    const progress = $('download-progress');
    progress.classList.remove('hidden');
    progress.textContent = 'Подключение...';
    try {
      const rec = await downloadModelToDb(url, name, type, (loaded, total) => {
        const mb = (loaded / (1024 * 1024)).toFixed(1);
        progress.textContent =
          total > 0
            ? `Скачивание: ${mb} / ${(total / (1024 * 1024)).toFixed(1)} МБ (${Math.round((loaded / total) * 100)}%)`
            : `Скачивание: ${mb} МБ...`;
      });
      this.settings.ui.activeModelId = rec.id;
      saveSettings(this.settings);
      progress.classList.add('hidden');
      await this.initAvatar();
      await this.refreshModelsSheet();
      this.closeAllSheets();
      this.toast(`Установлена модель "${rec.name}"`);
    } catch (err) {
      progress.textContent = `Ошибка: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private async refreshModelsSheet(): Promise<void> {
    $<HTMLInputElement>('catalog-url-input').value = this.settings.ui.catalogUrl;
    const savedList = $('saved-models-list');
    savedList.innerHTML = '';

    savedList.appendChild(
      this.createModelRow(
        'Aether Core 3D',
        'Встроенный 3D-маскот (офлайн)',
        this.settings.ui.activeModelId === 'builtin-mascot',
        async () => {
          this.settings.ui.activeModelId = 'builtin-mascot';
          saveSettings(this.settings);
          await this.initAvatar();
          await this.refreshModelsSheet();
          this.closeAllSheets();
        }
      )
    );

    const models = await listStoredModels();
    for (const m of models) {
      const sizeMb = (m.size / (1024 * 1024)).toFixed(1);
      const badge = m.type === 'vrm' ? '3D VRM' : 'Spine 2D';
      savedList.appendChild(
        this.createModelRow(
          m.name,
          `${badge} · ${sizeMb} МБ`,
          this.settings.ui.activeModelId === m.id,
          async () => {
            this.settings.ui.activeModelId = m.id;
            saveSettings(this.settings);
            await this.initAvatar();
            await this.refreshModelsSheet();
            this.closeAllSheets();
          },
          async () => {
            await deleteStoredModel(m.id);
            if (this.settings.ui.activeModelId === m.id) {
              this.settings.ui.activeModelId = 'builtin-mascot';
              saveSettings(this.settings);
              await this.initAvatar();
            }
            await this.refreshModelsSheet();
          }
        )
      );
    }

    await this.refreshCatalogList();
  }

  private async refreshCatalogList(): Promise<void> {
    const list = $('catalog-models-list');
    list.innerHTML = '<div class="hint">Загрузка каталога...</div>';
    try {
      const items = await fetchCatalog(this.settings.ui.catalogUrl);
      list.innerHTML = '';
      if (items.length === 0) {
        list.innerHTML = '<div class="hint">Каталог пуст</div>';
        return;
      }
      for (const item of items) {
        const row = document.createElement('div');
        row.className = 'model-item';
        row.innerHTML = `
          <div class="model-meta">
            <strong>${this.escapeHtml(item.name)}</strong>
            <span>${item.type.toUpperCase()} ${item.sizeHint ? '· ' + this.escapeHtml(item.sizeHint) : ''} ${item.description ? '— ' + this.escapeHtml(item.description) : ''}</span>
          </div>
        `;
        const btn = document.createElement('button');
        btn.className = 'btn-secondary';
        btn.textContent = 'Скачать';
        btn.onclick = () => void this.downloadAndActivate(item.url, item.name, item.type);
        row.appendChild(btn);
        list.appendChild(row);
      }
    } catch {
      list.innerHTML = '<div class="hint">Не удалось загрузить каталог (проверь ссылку или сеть)</div>';
    }
  }

  private createModelRow(
    title: string,
    subtitle: string,
    isActive: boolean,
    onSelect: () => void,
    onDelete?: () => void
  ): HTMLElement {
    const row = document.createElement('div');
    row.className = 'model-item' + (isActive ? ' active' : '');
    row.innerHTML = `
      <div class="model-meta">
        <strong>${this.escapeHtml(title)}</strong>
        <span>${this.escapeHtml(subtitle)}</span>
      </div>
    `;
    const actions = document.createElement('div');
    actions.className = 'row-gap';

    const selectBtn = document.createElement('button');
    selectBtn.className = isActive ? 'btn-ghost' : 'btn-secondary';
    selectBtn.textContent = isActive ? 'Активна' : 'Выбрать';
    selectBtn.onclick = onSelect;
    actions.appendChild(selectBtn);

    if (onDelete) {
      const delBtn = document.createElement('button');
      delBtn.className = 'btn-ghost danger';
      delBtn.textContent = '✕';
      delBtn.onclick = onDelete;
      actions.appendChild(delBtn);
    }

    row.appendChild(actions);
    return row;
  }

  private async sendMessage(userText: string): Promise<void> {
    this.audio.ensureContext();
    this.speech.stop();

    this.history.push({ role: 'user', content: userText });
    saveHistory(this.history);
    this.renderHistory();

    this.abortController = new AbortController();
    this.setGeneratingUi(true);
    this.setStatus('Думает...');

    const subtitleCard = $('subtitle-card');
    const subtitleText = $('subtitle-text');
    $('subtitle-sender').textContent = this.settings.persona.name || 'Aether';
    subtitleCard.classList.remove('hidden');
    subtitleText.textContent = '...';

    const isAudioDisabled = this.settings.tts.provider === 'off' || this.settings.tts.muted;
    let receivedGesture = false;

    try {
      const fullReply = await sendChatCompletion(
        this.settings,
        this.history,
        {
          onDelta: (cleanDelta, fullClean) => {
            subtitleText.textContent = fullClean;
            subtitleCard.scrollTop = subtitleCard.scrollHeight;
            if (isAudioDisabled && this.settings.tts.silentLipSync) {
              this.audio.feedTextLipSync(cleanDelta);
            }
          },
          onSentence: (sentence) => {
            this.speech.enqueue(sentence);
          },
          onEmotion: (emotion) => {
            this.stage.setEmotion(emotion);
          },
          onGesture: (gesture) => {
            receivedGesture = true;
            this.stage.playGesture(gesture);
          },
        },
        this.abortController.signal
      );

      if (fullReply) {
        subtitleText.textContent = fullReply;
        this.history.push({ role: 'assistant', content: fullReply });
        saveHistory(this.history);
        this.renderHistory();
        // If LLM didn't emit a gesture tag, add a subtle natural reaction on reply
        if (!receivedGesture && this.settings.persona.enableEmotions) {
          this.stage.playGesture(/[?!]/.test(fullReply) ? 'tilt' : 'nod');
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : String(err);
        subtitleText.textContent = `Ошибка: ${msg}`;
        this.toast(msg);
      }
    } finally {
      this.abortController = null;
      this.setGeneratingUi(false);
      if (!this.audio.isSpeaking()) {
        this.setStatus(null);
      }
    }
  }

  private renderHistory(): void {
    const container = $('history-list');
    container.innerHTML = '';
    if (this.history.length === 0) {
      container.innerHTML =
        '<div class="hint" style="text-align:center;margin-top:24px;">Сообщений пока нет. Напиши что-нибудь или открой Настройки, чтобы вставить API-ключ.</div>';
      return;
    }
    for (const msg of this.history) {
      if (msg.role === 'system') continue;
      const div = document.createElement('div');
      div.className = `msg-bubble ${msg.role}`;
      div.textContent = msg.content;
      container.appendChild(div);
    }
    container.scrollTop = container.scrollHeight;
  }

  private populateSettingsForm(): void {
    const s = this.settings;
    $<HTMLInputElement>('set-llm-url').value = s.llm.baseUrl;
    $<HTMLInputElement>('set-llm-key').value = s.llm.apiKey;
    $<HTMLInputElement>('set-llm-model').value = s.llm.model;
    $<HTMLInputElement>('set-llm-temp').value = String(s.llm.temperature);
    $('val-temp').textContent = String(s.llm.temperature);
    $<HTMLInputElement>('set-llm-stream').checked = s.llm.stream;
    $<HTMLInputElement>('set-llm-native-http').checked = s.llm.useNativeHttp;

    $<HTMLSelectElement>('set-tts-provider').value = s.tts.provider;
    $<HTMLInputElement>('set-silent-lipsync').checked = s.tts.silentLipSync;
    $<HTMLSelectElement>('set-local-voice').value = s.tts.localVoiceURI;
    $<HTMLInputElement>('set-gemini-key').value = s.tts.geminiApiKey;
    $<HTMLInputElement>('set-gemini-url').value = s.tts.geminiBaseUrl;
    $<HTMLInputElement>('set-gemini-model').value = s.tts.geminiModel;
    $<HTMLSelectElement>('set-gemini-voice').value = s.tts.geminiVoice;
    $<HTMLInputElement>('set-gemini-style').value = s.tts.geminiStyle;

    $<HTMLInputElement>('set-oai-tts-url').value = s.tts.openaiBaseUrl;
    $<HTMLInputElement>('set-oai-tts-key').value = s.tts.openaiApiKey;
    $<HTMLInputElement>('set-oai-tts-model').value = s.tts.openaiModel;
    $<HTMLInputElement>('set-oai-tts-voice').value = s.tts.openaiVoice;

    $<HTMLInputElement>('set-voice-speed').value = String(s.tts.speed);
    $('val-speed').textContent = `${s.tts.speed}x`;
    $<HTMLInputElement>('set-voice-pitch').value = String(s.tts.pitchSemitones);
    $('val-pitch').textContent = `${s.tts.pitchSemitones > 0 ? '+' : ''}${s.tts.pitchSemitones} st`;
    $<HTMLSelectElement>('set-voice-fx').value = s.tts.fx;

    $<HTMLInputElement>('set-persona-name').value = s.persona.name;
    $<HTMLTextAreaElement>('set-persona-prompt').value = s.persona.systemPrompt;
    $<HTMLInputElement>('set-persona-emotions').checked = s.persona.enableEmotions;
    $<HTMLSelectElement>('set-stage-bg').value = s.ui.bg;

    this.updateTtsProviderBoxes();
  }

  private readSettingsFromForm(): void {
    const s = this.settings;
    s.llm.baseUrl = $<HTMLInputElement>('set-llm-url').value.trim();
    s.llm.apiKey = $<HTMLInputElement>('set-llm-key').value.trim();
    s.llm.model = $<HTMLInputElement>('set-llm-model').value.trim();
    s.llm.temperature = Number($<HTMLInputElement>('set-llm-temp').value);
    s.llm.stream = $<HTMLInputElement>('set-llm-stream').checked;
    s.llm.useNativeHttp = $<HTMLInputElement>('set-llm-native-http').checked;

    s.tts.provider = $<HTMLSelectElement>('set-tts-provider').value as TtsProvider;
    s.tts.silentLipSync = $<HTMLInputElement>('set-silent-lipsync').checked;
    s.tts.localVoiceURI = $<HTMLSelectElement>('set-local-voice').value;
    s.tts.geminiApiKey = $<HTMLInputElement>('set-gemini-key').value.trim();
    s.tts.geminiBaseUrl = $<HTMLInputElement>('set-gemini-url').value.trim() || 'https://generativelanguage.googleapis.com';
    s.tts.geminiModel = $<HTMLInputElement>('set-gemini-model').value.trim();
    s.tts.geminiVoice = $<HTMLSelectElement>('set-gemini-voice').value;
    s.tts.geminiStyle = $<HTMLInputElement>('set-gemini-style').value;

    s.tts.openaiBaseUrl = $<HTMLInputElement>('set-oai-tts-url').value.trim();
    s.tts.openaiApiKey = $<HTMLInputElement>('set-oai-tts-key').value.trim();
    s.tts.openaiModel = $<HTMLInputElement>('set-oai-tts-model').value.trim();
    s.tts.openaiVoice = $<HTMLInputElement>('set-oai-tts-voice').value.trim();

    s.tts.speed = Number($<HTMLInputElement>('set-voice-speed').value);
    s.tts.pitchSemitones = Number($<HTMLInputElement>('set-voice-pitch').value);
    s.tts.fx = $<HTMLSelectElement>('set-voice-fx').value as VoiceFxPreset;

    s.persona.name = $<HTMLInputElement>('set-persona-name').value.trim() || 'Aether';
    s.persona.systemPrompt = $<HTMLTextAreaElement>('set-persona-prompt').value;
    s.persona.enableEmotions = $<HTMLInputElement>('set-persona-emotions').checked;
    s.ui.bg = $<HTMLSelectElement>('set-stage-bg').value as StageBgPreset;
  }

  private updateTtsProviderBoxes(): void {
    const provider = $<HTMLSelectElement>('set-tts-provider').value;
    $('tts-local-box').classList.toggle('hidden', provider !== 'browser');
    $('tts-gemini-box').classList.toggle('hidden', provider !== 'gemini');
    $('tts-openai-box').classList.toggle('hidden', provider !== 'openai');
  }

  private applySettingsToUi(): void {
    document.body.dataset.bg = this.settings.ui.bg;
    this.updateMuteIcon();
  }

  private updateMuteIcon(): void {
    $('icon-vol-on').classList.toggle('hidden', this.settings.tts.muted);
    $('icon-vol-off').classList.toggle('hidden', !this.settings.tts.muted);
  }

  private setGeneratingUi(generating: boolean): void {
    $('icon-send').classList.toggle('hidden', generating);
    $('icon-stop').classList.toggle('hidden', !generating);
  }

  private setStatus(text: string | null): void {
    const pill = $('status-pill');
    if (!text) {
      pill.classList.add('hidden');
    } else {
      $('status-text').textContent = text;
      pill.classList.remove('hidden');
    }
  }

  private openSheet(id: string): void {
    this.closeAllSheets();
    $('sheet-backdrop').classList.remove('hidden');
    $(id).classList.remove('hidden');
  }

  private closeAllSheets(): void {
    $('sheet-backdrop').classList.add('hidden');
    document.querySelectorAll('.sheet').forEach((s) => s.classList.add('hidden'));
  }

  private toast(msg: string): void {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el.classList.add('hidden'), 3200);
  }

  private escapeHtml(str: string): string {
    return str.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
  }
}
