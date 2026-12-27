import { Quaternion, Vector3, type Object3D, type UIKit, type UIKitMLAsset } from '@iwsdk/core';
import { VoicePlayback, VoiceRecorder, recordingToWav, transcribe, type VoicePlaybackStatus } from '../ai/voice.js';
import type { AIConfig } from '../ai/config.js';
import { BrowserSpeech, browserSpeech, canTranscribe, SpeechUnavailable } from '../ai/browser-speech.js';
import { debugLog } from '../app/debug-report.js';

/**
 * The workspace's voice: recording and transcribing a request, the mic level
 * meter on the panel, and spoken replies played from the panel's position.
 */
export class WorkspaceVoice {
  readonly playback: VoicePlayback;
  /** Recording or transcribing. */
  transcribing = false;
  private recorder: VoiceRecorder | BrowserSpeech = new VoiceRecorder();
  /** The talk button was let go, so a recorder that takes over has nothing left to hear. */
  private finished = false;
  private request: AbortController | null = null;
  private readonly micProps = [{ height: 8 }, { height: 8 }, { height: 8 }];
  private micShown = false;
  private micBars: (UIKit.Component<any> | undefined)[] = [];
  private readonly source = new Vector3();
  private readonly listener = new Vector3();
  private readonly forward = new Vector3();
  private readonly up = new Vector3();
  private readonly orientation = new Quaternion();

  constructor(onChange: () => void, onStatus: (status: VoicePlaybackStatus) => void) {
    this.playback = new VoicePlayback(onChange, onStatus);
  }

  /** Listening or transcribing a request. */
  get busy(): boolean {
    return !!this.request;
  }

  /**
   * Listen until a pause (or, with hold, until finish()) and return the words.
   * The browser's own speech recognition comes first; if it cannot listen, this
   * records for the provider's transcription model instead, now and until a reload.
   * Resolves to the text, or null when cancelled; throws when recording or
   * transcribing fails. busy is true from the call until it settles.
   */
  async listen(config: AIConfig, hold: boolean, onTranscribing?: () => void, askHere = false, onRetry?: () => void): Promise<string | null> {
    this.playback.stop();
    const controller = new AbortController();
    this.request = controller;
    const current = () => !controller.signal.aborted && this.request === controller;
    this.finished = false;
    try {
      if (browserSpeech.ready) {
        const speech = (this.recorder = new BrowserSpeech());
        try {
          debugLog.live.voiceInput = 'browser';
          const text = await speech.listen(controller.signal, { hold, askHere });
          browserSpeech.heard(text);
          return current() ? text : null;
        } catch (error) {
          if (!(error instanceof SpeechUnavailable) || !current()) throw error;
          browserSpeech.fail(error.message);
          if (!canTranscribe(config)) throw error;
          if (this.finished) return '';
          onRetry?.();
        }
      }
      debugLog.live.voiceInput = 'provider' + (browserSpeech.problem ? ' (browser: ' + browserSpeech.problem + ')' : '');
      const recorder = (this.recorder = new VoiceRecorder());
      const recorded = await recorder.record(controller.signal, { hold, askHere });
      if (!current()) return null;
      this.transcribing = true;
      onTranscribing?.();
      const wav = await recordingToWav(recorded, controller.signal);
      const text = await transcribe(config, wav, controller.signal);
      return current() ? text : null;
    } catch (error) {
      if (!current()) return null;
      throw error;
    } finally {
      if (this.request === controller) {
        this.request = null;
        this.transcribing = false;
      }
    }
  }

  /** End a held recording and use what was said. */
  finish(): void {
    this.finished = true;
    this.recorder.finish();
  }

  /** Stop listening and any reply being spoken. */
  cancel(): void {
    this.request?.abort();
    this.request = null;
    this.transcribing = false;
    this.playback.stop();
  }

  bindMeter(doc: UIKitMLAsset | undefined): void {
    this.micBars = [0, 1, 2].map((i) => doc?.getElementById('ai-mic-' + i) ?? undefined);
  }

  /** Show the mic level while recording (not while transcribing). */
  paintMeter(doc: UIKitMLAsset | undefined): void {
    const mic = this.busy && !this.transcribing;
    if (mic !== this.micShown) {
      this.micShown = mic;
      doc?.getElementById('ai-mic-meter')?.setProperties({ display: mic ? 'flex' : 'none' });
    }
    if (mic)
      for (let i = 0; i < 3; i++) {
        const p = this.micProps[i]!;
        p.height = 8 + Math.min(22, this.recorder.level * 180 * (i === 1 ? 1 : 0.65));
        this.micBars[i]?.setProperties(p);
      }
  }

  /** Play spoken replies from the panel, heard from the head. */
  follow(panel: Object3D, head: Object3D): void {
    panel.getWorldPosition(this.source);
    head.getWorldPosition(this.listener);
    head.getWorldQuaternion(this.orientation);
    this.forward.set(0, 0, -1).applyQuaternion(this.orientation);
    this.up.set(0, 1, 0).applyQuaternion(this.orientation);
    this.playback.spatialPose(this.source, this.listener, this.forward, this.up);
  }
}
