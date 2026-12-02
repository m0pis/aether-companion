type SpeechRecognitionCtor = new () => {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: any) => void) | null;
  onerror: ((ev: any) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

export class VoiceInput {
  private rec: InstanceType<SpeechRecognitionCtor> | null = null;
  private active = false;

  public isSupported(): boolean {
    const w = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
  }

  public isActive(): boolean {
    return this.active;
  }

  public toggle(
    onText: (text: string, isFinal: boolean) => void,
    onStateChange: (active: boolean) => void,
    onError: (msg: string) => void
  ): void {
    if (this.active && this.rec) {
      this.rec.stop();
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) {
      onError('Голосовой ввод не поддерживается в этом WebView');
      return;
    }

    const rec = new Ctor();
    rec.lang = 'ru-RU';
    rec.interimResults = true;
    rec.continuous = false;

    rec.onresult = (event: any) => {
      let transcript = '';
      let isFinal = false;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
        if (event.results[i].isFinal) isFinal = true;
      }
      onText(transcript.trim(), isFinal);
    };

    rec.onerror = (event: any) => {
      if (event?.error !== 'no-speech' && event?.error !== 'aborted') {
        onError(`Микрофон: ${event?.error || 'ошибка'}`);
      }
    };

    rec.onend = () => {
      this.active = false;
      this.rec = null;
      onStateChange(false);
    };

    try {
      this.rec = rec;
      this.active = true;
      onStateChange(true);
      rec.start();
    } catch {
      this.active = false;
      this.rec = null;
      onStateChange(false);
      onError('Нет доступа к микрофону');
    }
  }
}
