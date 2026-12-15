import { answerSurface, cardNote } from './core/answer-card.js';
import { pickFixture, pickWall } from './core/pick.js';
import { layerShown } from './app/show-layers.js';
import { WorkspaceMarks, type AimRay } from './ui/workspace-marks.js';
import { say } from './app/say.js';
import { NO_SCAN_HINT, alignedCapture } from './plan/diminished-view.js';
import { attachmentKind, readAttachment, MAX_FILES, type AIFileAttachment } from './ai/attachments.js';
import { type Proposal, type ProposalRequestState } from './core/proposal.js';
import { copyArtifactProposal } from './core/chat-artifacts.js';
import { SpatialAIPresence } from './ui/spatial-ai-presence.js';
import { elementAnchor } from './core/aiSpatial.js';
import { statusBus } from './app/status-bus.js';
import { feedback } from './input/feedback.js';
import { editTarget } from './app/edit-target.js';
import { registerSpatialTool, type ToolContext } from './tools/tool-host.js';
import { isLiveAI, loadAIConfig, redactAISecrets } from './ai/config.js';
import {
  aiService,
  HISTORY_LIMIT,
  rememberOlderTurn,
  type AIProgress,
  type AIResult,
  type AITurn,
} from './ai/service.js';
import { captureService } from './capture/capture-service.js';
import { drawFrameMarks } from './capture/mark-frame.js';
import {
  createSystem,
  Euler,
  Quaternion,
  Vector3,
  XRPlane,
  XRMesh,
  DepthSensingSystem,
  Follower,
  InputComponent,
  FollowBehavior,
  type Entity,
  type UIKit,
  type UIKitMLAsset,
} from '@iwsdk/core';
import { AppState, Tool } from './app-state-component.js';
import { appContext } from './app/context.js';
import type { PlanSession } from './app/planSession.js';
import { roomState } from './app/plan-space.js';
import { saveWorkspacePreferences, workspacePreferences } from './app/workspace-preferences.js';
import { buildPhotoContext, buildViewerContext, type AIPhotoContext } from './core/aiContext.js';
import { VoiceRecorder, VoicePlayback, recordingToWav, transcribe } from './ai/voice.js';
import { faceAt, findRoomFaces } from './core/rooms.js';
import { RightSelectTracker } from './input/right-select.js';
import { headsetText } from './ui/chat-format.js';
import { setPanelActive } from './ui/panel-active.js';
import { WorkspaceChat } from './ui/workspace-chat.js';
import { WorkspaceKeyboard } from './ui/workspace-keyboard.js';
import { interaction } from './input/interaction-router.js';
import { placePanelInFront, WORKSPACE_PLACEMENT } from './ui/spatial-panel.js';
import { CameraViewfinder } from './ui/camera-viewfinder.js';
import { HeadGazeSurfaces } from './capture/head-gaze.js';
import {
  compressAttachmentImage,
  disposeWorkspacePhoto,
  makeWorkspacePhoto,
  MAX_PHOTOS,
  paintWorkspacePhotos,
  type WorkspacePhoto,
} from './ui/workspace-photos.js';
import { PROPOSAL_ACTIONS, runProposalAction } from './ui/proposal-actions.js';
import { SpatialSurfaceSystem } from './ui/spatial-surface-system.js';
import { resolveSpatialSurface, readSurfaceParam, type SpatialSurface } from './core/spatialUI.js';
import { previewSpatialMaterial, setSpatialParam } from './app/spatial-surface-actions.js';

/** Left-controller buttons that, held, ask about what you point at. Menu only where the browser passes it on. */
const ASK_BUTTONS = [InputComponent.Y_Button, InputComponent.Menu] as const;

const PROGRESS: Record<AIProgress, string> = {
  prepare: 'Preparing context',
  waiting: 'Thinking...',
  checking: 'Checking clearances',
  compiling: 'Building 3D model',
  repairing: 'Rechecking changes',
};

export class WorkspaceSystem extends createSystem({
  app: { required: [AppState] },
  planes: { required: [XRPlane] },
  meshes: { required: [XRMesh] },
}) {
  private undoAvailable?: boolean;
  private redoAvailable?: boolean;
  private panel?: Entity;
  private following = false;
  private doc?: UIKitMLAsset;
  private markings!: WorkspaceMarks;
  /** Ask here in progress: listening (presence shows it), Y held, and where it was asked. */
  private panelShown = false;
  private askListening = false;
  private askHeld = false;
  private askedHere?: { pointed: { x: number; y: number; z: number } | null };
  private baseId = '';
  private open = false;
  private marking = false;
  private readonly cameraTracker = new RightSelectTracker();
  private readonly viewfinder = new CameraViewfinder();
  private readonly headSurfaces = new HeadGazeSurfaces();
  private readonly headPosition = new Vector3();
  private readonly headDirection = new Vector3();
  private readonly headRotation = new Quaternion();
  private readonly headEuler = new Euler();
  private readonly headHeading = new Vector3();
  private readonly headGaze = { origin: this.headPosition, dir: this.headDirection };
  private cameraMode = false;
  private flashUntil = 0;
  private cameraRequest: AbortController | null = null;
  private cameraPreview?: AbortController;
  private cameraVideo?: HTMLVideoElement;
  private cameraPreviewReady?: Promise<HTMLVideoElement | undefined>;
  private voiceRequest: AbortController | null = null;
  private recorder = new VoiceRecorder();
  private readonly playback = new VoicePlayback(
    () => {
      if (this.open) this.refreshChatControls(isLiveAI(loadAIConfig()));
    },
    (status) => {
      if (this.open) this.say(status.message, status.route === 'error' ? 'error' : 'info');
    },
  );
  private voiceReplies = false;
  private transcribing = false;
  private requestSession?: PlanSession;
  private aiRequest: AbortController | null = null;
  private pendingMessage?: ReturnType<WorkspaceChat['append']>;
  private chat?: WorkspaceChat;
  private progress?: AIProgress;
  private resetChatUntil = 0;
  private startedAt = 0;
  private elapsed = -1;
  private readonly history: AITurn[] = [];
  private olderHistory = '';
  private readonly photos: WorkspacePhoto[] = [];
  private readonly files: AIFileAttachment[] = [];
  private attachRequest?: AbortController;
  private compact = false;
  private refineVisible = false;
  private reviewCountKey = '';
  private shownBrief?: string;
  private closeBrief?: () => void;
  private inspectorSelection?: { kind: string; id: string };
  private readonly micProps = [{ height: 8 }, { height: 8 }, { height: 8 }];
  private micShown = false;
  private micBars: (UIKit.Component<any> | undefined)[] = [];
  private transcript = '';
  private keyboard?: WorkspaceKeyboard;
  private pendingDraft: { text: string; photos: WorkspacePhoto[]; files: AIFileAttachment[] } | null = null;
  private retryDraft: string | null = null;
  private placed = false;
  private reviewKey = '';
  private selectedKind = '';
  private selectedId = '';
  private paintedMarks = -1;
  private loadedDraft = '';
  private paintedPhotoCount = -1;
  private paintedFileCount = -1;

  private presence!: SpatialAIPresence;
  private readonly audioSource = new Vector3();
  private readonly audioListener = new Vector3();
  private readonly audioForward = new Vector3();
  private readonly audioUp = new Vector3();
  private readonly audioOrientation = new Quaternion();
  private tapDown = false;
  init(): void {
    this.presence = new SpatialAIPresence();
    const presenceEntity = this.world.createTransformEntity(this.presence.root);
    this.playback.enableSpatial();
    this.cleanupFuncs.push(() => {
      this.presence.dispose();
      presenceEntity.dispose();
      this.playback.dispose();
    });
    this.cleanupFuncs.push(
      registerSpatialTool(this.world, ['workspace-mark'], {
        id: 'workspace-mark',
        onUpdate: ({ app }) =>
          this.markings.update(
            app,
            this.input.xr,
            this.world.renderer.xr.getSession(),
            !!this.aiRequest || !!this.voiceRequest,
          ),
        onExit: (ctx) => {
          this.markings.exit();
          if (!roomState.ready) ctx.app.setValue(AppState, 'workspaceMarking', false);
        },
      }),
    );
    this.cleanupFuncs.push(
      registerSpatialTool(this.world, ['workspace-camera'], {
        id: 'workspace-camera',
        onUpdate: (ctx, dt) => this.updateCamera(ctx, dt),
        onExit: () => this.cancelCamera(),
      }),
    );

    this.panel = this.world.getSceneEntity('workspace');
    this.doc = this.world.getSceneObject<UIKitMLAsset>('workspace');
    if (this.doc)
      this.chat = new WorkspaceChat(this.doc, (text) => this.editMessage(text), {
        replay: (text) => {
          this.playback.unlock();
          void this.playback.play(loadAIConfig(), text);
        },
        revise: (text) => this.editMessage('Revise this reply: ' + text.slice(0, 400)),
        preview: (snapshot) => {
          try {
            const { session } = appContext();
            if (session.review.isCurrent(session.store.plan)) {
              this.say('Apply or discard the current preview first.');
              return;
            }
            session.review.propose(session.store.plan, snapshot);
            this.say('Review the saved proposal');
            return session.review.activeProposal!;
          } catch (error) {
            this.say('Cannot preview: ' + redactAISecrets(String(error)), 'error');
          }
        },
        copy: (snapshot) => this.placeArtifactCopy(snapshot),
      });
    setPanelActive(this.panel, false);
    this.markings = new WorkspaceMarks();
    this.world.createTransformEntity(this.viewfinder.mesh);
    const on = (id: string, handler: (app: Entity) => void) => {
      const target = this.doc?.getElementById(id);
      if (!target) return;
      target.name = id;
      const click = () => {
        feedback.unlock();
        const app = this.queries.app.entities.values().next().value;
        if (app) handler(app);
      };
      target.addEventListener('click', click);
      this.cleanupFuncs.push(() => target.removeEventListener('click', click));
    };
    this.setCompact(workspacePreferences().compact);
    this.micBars = [0, 1, 2].map((i) => this.doc?.getElementById('ai-mic-' + i) ?? undefined);
    on('ai-size-toggle', () => {
      this.setCompact(!this.compact);
      saveWorkspacePreferences({ compact: this.compact });
      this.keyboard?.blur();
    });
    const fileInput = document.createElement('input');
    fileInput.id = 'ai-file-input';
    fileInput.type = 'file';
    fileInput.accept = 'image/*,.pdf,.txt,.md,.json,.csv';
    fileInput.multiple = true;
    fileInput.hidden = true;
    document.body.append(fileInput);
    const fileChange = () => {
      const selected = Array.from(fileInput.files ?? []);
      fileInput.value = '';
      void this.attachFiles(selected);
    };
    fileInput.addEventListener('change', fileChange);
    this.cleanupFuncs.push(() => {
      fileInput.removeEventListener('change', fileChange);
      fileInput.remove();
    });
    on('ai-attach', () => {
      if (!this.aiRequest && !this.voiceRequest && !this.attachRequest && !this.cameraRequest) fileInput.click();
    });
    for (let i = 0; i < MAX_FILES; i++)
      on('ai-file-remove-' + i, () => {
        if (!this.aiRequest && !this.voiceRequest && !this.attachRequest) {
          this.files.splice(i, 1);
          this.paintPhotos();
        }
      });
    on('ai-follow', () => this.setFollowing(!this.following));
    on('ai-voice', () => {
      this.playback.unlock();
      this.voiceReplies = !this.voiceReplies;
      saveWorkspacePreferences({ voiceReplies: this.voiceReplies });
      if (!this.voiceReplies) this.playback.stop();
      this.refreshChatControls(isLiveAI(loadAIConfig()));
    });
    on('ai-speak', (app) => {
      this.playback.unlock();
      void this.speak(app);
    });
    on('ai-brief', () => this.editBrief());
    on('ai-refine', (app) => {
      if (appContext().session.review.outcome === 'edited')
        void this.send(
          app,
          'Refine around my edits. Preserve my manually adjusted preview and improve surrounding clearances, rugs and alignment.',
        );
    });
    on('ai-voice-send', () => this.recorder.finish());
    on('ai-voice-cancel', () => {
      this.cancelVoice();
      this.say('Recording cancelled.');
    });
    on('ai-close', (app) => this.closeWorkspace(app));
    on('ai-mark', (app) => this.beginMark(app));
    on('ai-clear', () => this.markings.pop());
    on('ai-demo', (app) => {
      if (!isLiveAI(loadAIConfig())) this.propose(app);
    });
    on('ai-new-chat', () => {
      const now = performance.now();
      if (now > this.resetChatUntil) {
        this.resetChatUntil = now + 4500;
        this.setText('ai-new-chat-label', 'Tap again');
        this.say('Tap New chat again to clear this conversation and its attachments.');
        return;
      }
      this.resetConversation();
    });
    on('ai-earlier', () => this.chat?.scroll(-1));
    on('ai-later', () => this.chat?.scroll(1));
    on('ai-stop', () => {
      this.cancelAIRequest();
      this.cancelVoice();
      this.say('Stopped. You can send another request.');
    });
    on('ai-look', (app) => this.look(app));
    on('ai-photo-add', (app) => this.look(app));
    for (let i = 0; i < MAX_PHOTOS; i++)
      on('ai-photo-remove-' + i, () => {
        if (this.aiRequest || this.voiceRequest) return;
        const photo = this.photos.splice(i, 1)[0];
        if (photo) {
          disposeWorkspacePhoto(photo);
          this.paintPhotos();
        }
      });
    if (this.doc?.getElementById('ai-transcript')) {
      this.keyboard = new WorkspaceKeyboard(
        this.world.getSceneEntity('keyboard'),
        this.world.getSceneObject<UIKitMLAsset>('keyboard'),
        this.panel?.object3D,
        (value) => {
          this.updateTranscript(value);
          saveWorkspacePreferences({ draft: value });
          this.loadedDraft = value;
        },
        () => {
          const app = this.queries.app.entities.values().next().value;
          if (app) void this.send(app);
        },
      );
      this.cleanupFuncs.push(() => this.keyboard?.dispose());
      on('ai-transcript', () => {
        if (this.aiRequest || this.voiceRequest) return;
        this.keyboard?.focus(this.transcript);
      });
    }
    const starters = [
      ['furnish', 'Furnish this room'],
      ['clearances', 'Check clearances'],
      ['takeoff', 'Material takeoff'],
    ] as const;
    for (const [key, prompt] of starters)
      on(`ai-start-${key}`, (app) => {
        void this.send(app, prompt);
      });
    for (const action of PROPOSAL_ACTIONS)
      on(`ai-proposal-${action}`, (app) => {
        const status = runProposalAction(app, action);
        if (status) this.say(status);
      });
    on('ai-proposal-undo', (app) => {
      if (!appContext().session.review.activeProposal) return;
      const label = editTarget().undo();
      if (label) {
        say(app, `Undid: ${label}`);
        this.say(`Undid: ${label}`);
      }
    });
    on('ai-proposal-redo', (app) => {
      if (!appContext().session.review.activeProposal) return;
      const label = editTarget().redo();
      if (label) {
        say(app, `Redid: ${label}`);
        this.say(`Redid: ${label}`);
      }
    });
    on('ai-draft-clear', () => {
      if (!this.aiRequest && !this.voiceRequest) this.clearTranscript();
    });
    on('ai-send', (app) => {
      this.playback.unlock();
      void this.send(app);
    });
    on('ai-retry', (app) => {
      if (this.retryDraft !== null) {
        this.playback.unlock();
        void this.send(app, this.retryDraft);
      }
    });
    const xr = this.world.renderer.xr;
    const end = () => this.hideInput();
    xr.addEventListener('sessionend', end);
    this.cleanupFuncs.push(
      () => xr.removeEventListener('sessionend', end),
      appContext().session.onStartOver(() => this.resetConversation()),
    );
    this.cleanupFuncs.push(() => {
      this.stopInput();
      this.chat?.clear();
      this.viewfinder.dispose();
      this.markings.dispose();
    });
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    if (this.resetChatUntil && performance.now() > this.resetChatUntil) this.resetNewChatButton();
    const { session } = appContext();
    const current = session.store.plan;
    if (session.review.activeProposal && !session.review.isCurrent(current)) {
      session.review.discard();
      this.markings.draw();
      this.say('The plan changed. Create a fresh proposal.', 'error');
    }
    const xrSession = this.world.renderer.xr.getSession();
    // Keep the draft alive until the immersive session actually ends.
    const inXR = xrSession !== null;
    if (!inXR && (this.open || session.review.activeProposal || app.getValue(AppState, 'tool') === Tool.Workspace)) {
      session.review.discard();
      this.markings.marks.length = 0;
      app.setValue(AppState, 'workspaceOpen', false);
      app.setValue(AppState, 'workspaceMarking', false);
      app.setValue(AppState, 'workspaceCamera', false);
      app.setValue(AppState, 'tool', Tool.None);
    }
    if (this.baseId !== current.createdAt) {
      this.baseId = current.createdAt;
      this.markings.clear();
    }
    const show = inXR && !!app.getValue(AppState, 'workspaceOpen') && app.getValue(AppState, 'tool') === Tool.Workspace;
    const pressed = this.input.xr.getSelectState('right').active || this.input.xr.getSelectState('left').active;
    if (pressed && !this.tapDown) this.presence.clearFocus();
    this.tapDown = pressed;
    // Closing the panel puts its callouts away; Ask here's stay with the panel closed (a tap clears them).
    if (this.panelShown && !show) this.presence.clearFocus();
    this.panelShown = show;
    const voiceState = this.voiceRequest
      ? this.transcribing
        ? 'waiting'
        : 'recording'
      : this.aiRequest
        ? 'waiting'
        : this.playback.active
          ? 'playing'
          : '';
    if (app.getValue(AppState, 'workspaceVoiceState') !== voiceState)
      app.setValue(AppState, 'workspaceVoiceState', voiceState);
    const background = !show && this.aiRequest ? PROGRESS[this.progress ?? 'waiting'] : '';
    if (app.getValue(AppState, 'workspaceAIProgress') !== background)
      app.setValue(AppState, 'workspaceAIProgress', background);
    const command = app.getValue(AppState, 'workspaceVoiceCommand');
    if (command) {
      app.setValue(AppState, 'workspaceVoiceCommand', '');
      if (command === 'stop') {
        this.cancelVoice();
        this.cancelAIRequest();
      }
      // ask-here:<text> asks with typed text in place of speech (scenarios, debugging).
      if (command === 'ask-here' || command.startsWith('ask-here:'))
        void this.askHere(app, false, command.startsWith('ask-here:') ? command.slice(9) : undefined);
    }
    // Hold left Y (or Menu, where the browser passes it on) to ask about what you point at.
    const left = this.input.xr.gamepads.left;
    if (inXR && roomState.ready && left) {
      if (ASK_BUTTONS.some((b) => left.getButtonDown(b))) void this.askHere(app, true);
      else if (this.askHeld && !ASK_BUTTONS.some((b) => left.getButtonPressed(b))) {
        this.askHeld = false;
        this.recorder.finish();
      }
    }
    this.presence.update(
      current,
      session.review,
      appContext().transform,
      inXR && roomState.ready,
      this.aiRequest
        ? PROGRESS[this.progress ?? 'waiting']
        : this.askListening
          ? this.transcribing
            ? 'Transcribing...'
            : 'Listening...'
          : '',
      interaction.objectDrag,
      performance.now(),
      this.player.head,
    );
    if (this.panel?.object3D) {
      this.panel.object3D.getWorldPosition(this.audioSource);
      this.player.head.getWorldPosition(this.audioListener);
      this.player.head.getWorldQuaternion(this.audioOrientation);
      this.audioForward.set(0, 0, -1).applyQuaternion(this.audioOrientation);
      this.audioUp.set(0, 1, 0).applyQuaternion(this.audioOrientation);
      this.playback.spatialPose(this.audioSource, this.audioListener, this.audioForward, this.audioUp);
    }
    const camera = show && !!app.getValue(AppState, 'workspaceCamera');
    const marking = show && !camera && !!app.getValue(AppState, 'workspaceMarking');
    if (!show && app.getValue(AppState, 'workspaceCamera')) app.setValue(AppState, 'workspaceCamera', false);
    if (!show && app.getValue(AppState, 'workspaceMarking')) app.setValue(AppState, 'workspaceMarking', false);
    if (interaction.gripPanel && interaction.gripPanel === this.panel?.object3D && this.keyboard?.isVisible)
      this.keyboard.blur();
    if (this.following && interaction.gripPanel === this.panel?.object3D) this.setFollowing(false);
    this.syncFollower(this.following && show && !marking && !camera);
    if (show !== this.open) {
      this.open = show;
      setPanelActive(this.panel, show && !marking && !camera);
      if (show) {
        this.ensurePlacement();
        const preferences = workspacePreferences();
        this.voiceReplies = preferences.voiceReplies;
        this.setCompact(preferences.compact);
        const draft = preferences.draft;
        if (draft !== this.loadedDraft) {
          this.loadedDraft = draft;
          this.updateTranscript(draft);
        }
        this.keyboard?.open(this.transcript);
        this.say(session.review.activeProposal ? 'Review the proposed changes below' : '');
        this.refreshChatControls(isLiveAI(loadAIConfig()));
        this.setText('ai-demo-label', session.review.activeProposal ? 'Try alternative' : 'Preview demo');
      } else {
        this.markings.clearTrace();
        this.hideInput();
      }
    }
    if (marking !== this.marking) {
      this.keyboard?.setEnabled(!marking && !camera && !this.aiRequest && !this.voiceRequest);
      this.marking = marking;
      this.markings.clearTrace();
      setPanelActive(this.panel, show && !marking && !camera);
    }
    if (camera !== this.cameraMode) {
      this.keyboard?.setEnabled(!marking && !camera && !this.aiRequest && !this.voiceRequest);
      this.cameraMode = camera;
      this.cameraTracker.reset();
      setPanelActive(this.panel, show && !marking && !camera);
      if (!camera) this.stopCameraPreview();
      if (!camera && show) {
        this.cameraRequest?.abort();
        this.cameraRequest = null;
        this.paintPhotos();
        this.say('Camera cancelled.');
      }
    }
    if (app.getValue(AppState, 'workspaceClearMarks')) {
      app.setValue(AppState, 'workspaceClearMarks', false);
      this.markings.clear();
    }
    if (!camera || !show) this.viewfinder.update(this.player.head, false, false);
    if (app.getValue(AppState, 'workspacePhotoCount') !== this.photos.length)
      app.setValue(AppState, 'workspacePhotoCount', this.photos.length);
    if (app.getValue(AppState, 'workspaceMarkCount') !== this.markings.marks.length)
      app.setValue(AppState, 'workspaceMarkCount', this.markings.marks.length);
    this.markings.show(!camera && inXR && roomState.ready);
    const mic = !!this.voiceRequest && !this.transcribing;
    if (mic !== this.micShown) {
      this.micShown = mic;
      this.doc?.getElementById('ai-mic-meter')?.setProperties({ display: mic ? 'flex' : 'none' });
    }
    if (mic)
      for (let i = 0; i < 3; i++) {
        const p = this.micProps[i];
        p.height = 8 + Math.min(22, this.recorder.level * 180 * (i === 1 ? 1 : 0.65));
        this.micBars[i]?.setProperties(p);
      }
    if (!show) return;
    if (camera) return;
    const reviewKey = session.review.activeProposal ? session.review.previewCompareMode : '';
    if (reviewKey !== this.reviewKey) {
      this.reviewKey = reviewKey;
      this.doc?.getElementById('ai-review')?.setProperties({ display: reviewKey ? 'flex' : 'none' });
      this.setText('ai-proposal-compare-label', reviewKey === 'before' ? 'Show after' : 'Show before');
    }
    const count = session.review.changeCount,
      kept = session.review.keptCount;
    const countKey = count ? kept + ':' + count : '';
    if (countKey !== this.reviewCountKey) {
      this.reviewCountKey = countKey;
      this.setText('ai-proposal-apply-label', count ? 'Apply ' + kept + ' of ' + count : 'Apply');
      this.doc?.getElementById('ai-proposal-apply')?.setProperties({ disabled: !kept });
    }
    if (this.shownBrief !== current.designBrief) {
      this.shownBrief = current.designBrief;
      this.setText(
        'ai-brief-label',
        current.designBrief
          ? 'Brief: ' + headsetText(current.designBrief).replace(/\s+/g, ' ').slice(0, 40)
          : 'Add a design brief',
      );
    }
    const refine = !!reviewKey && session.review.outcome === 'edited';
    if (refine !== this.refineVisible) {
      this.refineVisible = refine;
      this.doc?.getElementById('ai-refine')?.setProperties({ display: refine ? 'flex' : 'none' });
    }
    const undo = !!reviewKey && editTarget().canUndo;
    const redo = !!reviewKey && editTarget().canRedo;
    if (undo !== this.undoAvailable) {
      this.undoAvailable = undo;
      this.doc?.getElementById('ai-proposal-undo')?.setProperties({ disabled: !undo });
    }
    if (redo !== this.redoAvailable) {
      this.redoAvailable = redo;
      this.doc?.getElementById('ai-proposal-redo')?.setProperties({ disabled: !redo });
    }

    this.chat?.syncArtifacts(
      session.review.activeProposal,
      session.review.lastAppliedProposal,
      session.review.lastAppliedSelection,
    );
    this.chat?.update(performance.now());
    this.renderProgress();
    const kind = app.getValue(AppState, 'selectedKind') ?? '';
    const id = app.getValue(AppState, 'selectedId') ?? '';
    if (
      id !== this.selectedId ||
      kind !== this.selectedKind ||
      this.paintedMarks !== this.markings.marks.length ||
      this.paintedPhotoCount !== this.photos.length ||
      this.paintedFileCount !== this.files.length
    ) {
      this.selectedId = id;
      this.selectedKind = kind;
      this.paintedMarks = this.markings.marks.length;
      this.paintedPhotoCount = this.photos.length;
      this.paintedFileCount = this.files.length;
      const context: string[] = [];
      if (id && kind !== 'none')
        context.push(
          'Selected ' + (session.review.effectivePlan(current).fixtures.find((f) => f.id === id)?.category ?? kind),
        );
      if (this.markings.marks.length)
        context.push(this.markings.marks.length + (this.markings.marks.length === 1 ? ' mark' : ' marks'));
      if (this.photos.length) context.push(this.photos.length + (this.photos.length === 1 ? ' photo' : ' photos'));
      if (this.files.length) context.push(this.files.length + (this.files.length === 1 ? ' file' : ' files'));
      this.setText('ai-context', context.join(' / '));
      this.doc?.getElementById('ai-clear')?.setProperties({ display: this.markings.marks.length ? 'flex' : 'none' });
    }
  }

  private updateCamera({ app }: ToolContext, delta: number): void {
    const xr = this.world.renderer.xr;
    const session = xr.getSession(),
      frame = xr.getFrame(),
      reference = xr.getReferenceSpace();
    let tracked = false;
    if (session?.visibilityState === 'visible' && frame && reference)
      for (const source of session.inputSources) {
        if (source.handedness !== 'right') continue;
        const space = source.gripSpace ?? source.hand?.get('wrist');
        if (space && frame.getPose(space, reference)) tracked = true;
        break;
      }
    this.viewfinder.update(
      this.player.head,
      true,
      performance.now() < this.flashUntil,
      tracked ? this.player.gripSpaces.right : undefined,
      delta,
    );
    const event = this.cameraTracker.update(this.input.xr, this.world.renderer.xr.getSession());
    // Cancel may run in the same release frame as the camera tool. Never
    // interpret that release as a new shutter after the camera was closed.
    if (event && !event.pressedUi && !this.cameraRequest && app.getValue(AppState, 'workspaceCamera'))
      void this.capturePhoto(app);
  }

  private beginMark(app: Entity): void {
    if (this.aiRequest || this.voiceRequest || app.getValue(AppState, 'workspaceCamera')) return;
    this.keyboard?.blur();
    this.markings.clearTrace();
    app.setValue(AppState, 'workspaceMarking', true);
    say(app, 'Mark surfaces: point and pinch. Hold and drag to draw. Raise your wrist to finish.');
  }

  private propose(app: Entity): void {
    const { store, review } = appContext().session;
    const plan = store.plan;
    const id = app.getValue(AppState, 'selectedId');
    const marked = this.markings.marks.at(-1);
    const faces = findRoomFaces(plan);
    const p =
      marked?.kind === 'point'
        ? marked
        : marked?.kind === 'area'
          ? { x: marked.points[0]![0], y: marked.points[0]![1] }
          : null;
    const face = p ? faceAt(faces, p) : null;
    const room =
      plan.rooms.find((r) => r.id === id) ??
      (face ? plan.rooms.find((r) => faceAt(faces, r.seed)?.key === face.key) : undefined);
    const wall = plan.walls.find((w) => w.id === id && w.kind === 'new' && !w.demolish);
    try {
      if (room) {
        const previous = review.activeProposal?.changes.find((c) => c.kind === 'patchRoom' && c.id === room.id);
        const before = previous?.kind === 'patchRoom' ? previous.patch.finish : undefined;
        const alternatives = ['lvp', 'carpet', 'tile'] as const;
        const finish = alternatives.find((option) => option !== room.finish && option !== before)!;
        review.propose(plan, {
          summary: `Demo: ${finish === 'lvp' ? 'vinyl plank' : finish} in ${room.name}.`,
          changes: [{ kind: 'patchRoom', id: room.id, patch: { finish } }],
        });
      } else if (wall) {
        const previous = review.activeProposal?.changes.find((c) => c.kind === 'patchWall' && c.id === wall.id);
        const before = previous?.kind === 'patchWall' ? previous.patch.height : undefined;
        const height =
          before !== undefined ? before + (before > wall.height ? -3 : 3) : wall.height + (wall.height > 234 ? -6 : 6);
        review.propose(plan, {
          summary: `Demo: set planned wall height to ${height} in.`,
          changes: [{ kind: 'patchWall', id: wall.id, patch: { height } }],
        });
      } else
        return this.say(
          'For this demo, select a planned wall or a named room. You can also mark a point in a named room.',
        );
      this.markings.draw();
      this.chat?.append('assistant', review.activeProposal!.summary);
      this.refreshChatControls(false);
      this.say('Review the proposed changes below');
      this.setText('ai-demo-label', 'Try alternative');
    } catch (error) {
      this.say(error instanceof Error ? error.message : 'The preview could not be prepared.', 'error');
    }
  }

  private setFollowing(enabled: boolean): void {
    const panel = this.panel;
    if (!panel || this.following === enabled) return;
    this.following = enabled;
    this.syncFollower(enabled);
    this.doc?.getElementById('ai-follow')?.setProperties({ variant: enabled ? 'primary' : 'tertiary' });
    this.setText('ai-follow-label', enabled ? 'Follow on' : 'Follow off');
  }

  private syncFollower(enabled: boolean): void {
    const panel = this.panel;
    if (!panel || panel.hasComponent(Follower) === enabled) return;
    if (enabled) {
      panel.addComponent(Follower, {
        target: this.player.head,
        behavior: FollowBehavior.PivotY,
        offsetPosition: [WORKSPACE_PLACEMENT.lateral, WORKSPACE_PLACEMENT.elevation, -WORKSPACE_PLACEMENT.distance],
        tolerance: 0.35,
        maxAngle: 32,
        speed: 2.5,
      });
    } else panel.removeComponent(Follower);
  }

  private ensurePlacement(): void {
    if (!this.placed) {
      this.place();
      this.placed = true;
    }
  }

  private place(): void {
    const object = this.panel?.object3D;
    if (object) placePanelInFront(object, this.player.head, WORKSPACE_PLACEMENT);
  }

  /**
   * The panel's own status line, under the thread. An error shows in red,
   * buzzes and also reaches the wrist status, as say() does for tools.
   */
  private say(text: string, kind: 'info' | 'error' = 'info'): void {
    this.setText('ai-status', text);
    if (kind !== this.statusKind) {
      this.statusKind = kind;
      this.doc?.getElementById('ai-status')?.setProperties({ color: kind === 'error' ? '#f87171' : '#b8bbc0' });
    }
    if (kind === 'error') {
      feedback.emit('error');
      statusBus.error(text, performance.now());
    }
  }
  private statusKind: 'info' | 'error' = 'info';

  private setText(id: string, text: string): void {
    this.doc?.getElementById<UIKit.Text>(id)?.setProperties({ text });
  }

  private refreshChatControls(live: boolean): void {
    const busy = this.aiRequest !== null;
    const recording = this.voiceRequest !== null;
    this.setText('ai-voice-label', this.voiceReplies ? 'Voice on' : 'Voice off');
    this.doc?.getElementById('ai-voice-mute')?.setProperties({ display: this.voiceReplies ? 'none' : 'flex' });
    this.doc?.getElementById('ai-voice-unmute')?.setProperties({ display: this.voiceReplies ? 'flex' : 'none' });
    const config = loadAIConfig();
    const canSpeak = config.provider !== 'custom' || !!config.sttModel;
    this.doc
      ?.getElementById('ai-speak')
      ?.setProperties({ display: live && canSpeak && !recording && !busy ? 'flex' : 'none' });
    this.doc
      ?.getElementById('ai-voice-send')
      ?.setProperties({ display: recording && !this.transcribing ? 'flex' : 'none' });
    this.doc?.getElementById('ai-voice-cancel')?.setProperties({ display: recording ? 'flex' : 'none' });
    this.doc?.getElementById('ai-demo')?.setProperties({ display: live ? 'none' : 'flex' });
    this.doc?.getElementById('ai-new-chat')?.setProperties({ display: this.chat?.hasMessages ? 'flex' : 'none' });
    this.paintRetry(live);
    this.doc?.getElementById('ai-stop')?.setProperties({ display: busy || this.playback.active ? 'flex' : 'none' });
    this.doc?.getElementById('ai-transcript')?.setProperties({ disabled: busy || recording });
    this.updateDraftClear();
    this.doc?.getElementById('ai-mark')?.setProperties({ disabled: busy || recording });
    this.keyboard?.setEnabled(!busy && !recording && !this.marking && !this.cameraMode);
    this.paintPhotos();
    this.doc?.getElementById<UIKit.Text>('ai-transcript-label')?.setProperties({
      text: recording
        ? this.transcribing
          ? 'Transcribing...'
          : 'Listening...'
        : busy
          ? 'Waiting for reply...'
          : headsetText(this.transcript) || 'Type or dictate a request',
      color: busy ? '#a5a7ad' : '#f4f4f5',
    });
  }

  private setProgress(stage: AIProgress): void {
    this.progress = stage;
    this.elapsed = -1;
    this.renderProgress();
  }

  private renderProgress(): void {
    if (!this.progress) return;
    const seconds = Math.floor((performance.now() - this.startedAt) / 1000);
    if (seconds === this.elapsed) return;
    this.elapsed = seconds;
    this.chat?.updateThought(PROGRESS[this.progress], seconds);
    this.say(PROGRESS[this.progress] + (seconds > 0 ? ` | ${seconds}s` : ''));
  }

  private cancelAIRequest(): void {
    this.playback.stop();
    this.aiRequest?.abort();
    if (this.requestSession) this.requestSession.aiRequestPending = false;
    this.requestSession = undefined;
    this.chat?.popPendingTurn(this.pendingMessage);
    this.pendingMessage = undefined;
    this.aiRequest = null;
    this.restorePendingDraft();
    this.progress = undefined;
    this.refreshChatControls(isLiveAI(loadAIConfig()));
  }

  private restorePendingDraft(): void {
    const draft = this.pendingDraft;
    if (!draft) return;
    this.pendingDraft = null;
    this.photos.push(...draft.photos);
    this.files.push(...draft.files);
    this.keyboard?.write(draft.text);
    this.updateTranscript(draft.text);
    saveWorkspacePreferences({ draft: draft.text });
    this.loadedDraft = draft.text;
    this.paintPhotos();
  }

  private takePendingDraft(text: string): NonNullable<WorkspaceSystem['pendingDraft']> {
    const pending = { text, photos: this.photos.splice(0), files: this.files.splice(0) };
    for (const photo of pending.photos) photo.image.removeFromParent();
    this.pendingDraft = pending;
    this.paintPhotos();
    return pending;
  }

  private disposePendingDraft(): void {
    const pending = this.pendingDraft;
    this.pendingDraft = null;
    if (pending) for (const photo of pending.photos) disposeWorkspacePhoto(photo);
  }

  private updateTranscript(value: string): void {
    if (this.transcript === value) return;
    if (this.retryDraft !== null && value !== this.retryDraft) {
      this.retryDraft = null;
      this.paintRetry(isLiveAI(loadAIConfig()));
    }
    this.transcript = value;
    this.keyboard?.write(value);
    this.updateDraftClear();
    // Keep the most recent text in view even for drafts longer than the composer.
    const characters = Array.from(value);
    const preview = characters.length > 340 ? '...' + characters.slice(-340).join('') : value;
    this.setText('ai-transcript-label', headsetText(preview) || 'Type or dictate a request');
  }

  private paintRetry(live: boolean): void {
    const available = !this.aiRequest && !this.voiceRequest && !this.playback.active;
    const retry = available && live && this.retryDraft !== null;
    this.doc?.getElementById('ai-send')?.setProperties({ display: available && !retry ? 'flex' : 'none' });
    this.doc?.getElementById('ai-retry')?.setProperties({ display: retry ? 'flex' : 'none' });
  }

  private updateDraftClear(): void {
    this.doc
      ?.getElementById('ai-draft-clear')
      ?.setProperties({ display: this.transcript && !this.aiRequest && !this.voiceRequest ? 'flex' : 'none' });
  }

  private editMessage(text: string): void {
    if (!this.open || this.marking || this.aiRequest || this.voiceRequest) return;
    this.updateTranscript(text);
    saveWorkspacePreferences({ draft: text });
    this.loadedDraft = text;
    this.keyboard?.focus(text);
    this.say('Edit this request and send it again.');
  }

  private clearTranscript(): void {
    this.keyboard?.write('');
    this.updateTranscript('');
    saveWorkspacePreferences({ draft: '' });
    this.loadedDraft = '';
  }

  private resetNewChatButton(): void {
    this.resetChatUntil = 0;
    this.setText('ai-new-chat-label', 'New chat');
  }

  private resetConversation(): void {
    this.world.getSystem(SpatialSurfaceSystem)?.dismiss();
    this.resetNewChatButton();
    this.presence.clearFocus();
    this.cancelAIRequest();
    this.cancelVoice();
    this.history.length = 0;
    this.olderHistory = '';
    this.retryDraft = null;
    this.cancelCamera();
    this.clearPhotos();
    this.clearTranscript();
    this.chat?.clear();
    this.refreshChatControls(isLiveAI(loadAIConfig()));
    this.say('');
  }

  private async send(app: Entity, starter?: string): Promise<void> {
    if (this.attachRequest) return this.say('Wait for attachments to finish loading.');
    if (this.aiRequest || this.voiceRequest || this.cameraRequest) return;
    this.playback.stop();
    const config = loadAIConfig();
    const live = isLiveAI(config);
    this.refreshChatControls(live);

    const draft = starter ?? this.transcript;
    const prompt = redactAISecrets(draft.trim());
    if (!prompt) return this.say(live ? 'Enter a request first.' : 'Enter a request first, or try the demo.');
    this.keyboard?.blur();
    this.retryDraft = null;
    const userMessage = this.chat?.append('user', prompt, this.photos.length, this.files.length);
    if (!live) {
      this.chat?.append(
        'assistant',
        'You are in Local demo. Try Preview demo, or connect a provider in AI Setup on the companion page.',
      );
      this.refreshChatControls(false);
      this.clearTranscript();
      this.clearPhotos();
      return this.say('');
    }
    const { session } = appContext();
    const base = session.store.plan;
    const review = session.review;
    const proposal = review.isCurrent(base) ? review.selectedProposal : null;
    const adjustedPreviewPlan = proposal ? review.previewPlan : null;
    const requestState = review.requestState(base);
    const kind = this.inspectorSelection?.kind ?? app.getValue(AppState, 'selectedKind');
    const id = this.inspectorSelection?.id ?? app.getValue(AppState, 'selectedId');
    this.inspectorSelection = undefined;
    const request = new AbortController();
    const marks = structuredClone(this.markings.marks);
    const head = this.player.head;
    const orientation = head.getWorldQuaternion(new Quaternion());
    const gaze = {
      origin: head.getWorldPosition(new Vector3()),
      dir: new Vector3(0, 0, -1).applyQuaternion(orientation),
    };
    const heading = new Euler().setFromQuaternion(orientation, 'YXZ').y;
    const viewer = buildViewerContext(base, appContext().transform, gaze, {
      x: -Math.sin(heading),
      y: 0,
      z: -Math.cos(heading),
    });
    this.presence.clearFocus();
    const mark = marks.at(-1);
    const anchor =
      mark?.kind === 'point'
        ? { x: mark.x, y: mark.y, z: mark.z }
        : mark?.kind === 'area'
          ? {
              x: mark.points.reduce((n, p) => n + p[0], 0) / mark.points.length,
              y: mark.points.reduce((n, p) => n + p[1], 0) / mark.points.length,
              z: mark.points.reduce((n, p) => n + p[2], 0) / mark.points.length,
            }
          : kind && id
            ? elementAnchor(base, kind, id)
            : undefined;
    this.presence.think(anchor ?? { x: viewer.inFrontPoint[0], y: viewer.inFrontPoint[1], z: 0 });
    this.pendingMessage = userMessage;
    this.aiRequest = request;
    this.requestSession = session;
    session.aiRequestPending = true;
    const pending = this.takePendingDraft(draft);
    this.clearTranscript();
    this.refreshChatControls(true);
    this.startedAt = performance.now();
    this.chat?.beginAssistantTurn();
    this.setProgress('prepare');
    const voiceMode = this.voiceReplies;
    let openCamera = false;
    try {
      const result = await aiService.ask({
        config,
        voiceMode,
        plan: base,
        marks,
        selection: kind && kind !== 'none' && id ? { kind, id } : null,
        prompt,
        viewer,
        hasCapture: !!captureService.current?.meta.hasSplat && !!captureService.current?.meta.pose && roomState.ready,
        detectedObjects: this.headSurfaces.detectedObjects(this.queries.meshes.entities, appContext().transform),
        history: this.history,
        olderHistory: this.olderHistory,
        activeProposal: proposal,
        previousProposalOutcome: review.outcome,
        adjustedPreviewPlan,
        photos: pending.photos,
        files: pending.files,
        signal: request.signal,
        onThought: (full, preview) => {
          if (this.aiRequest === request)
            this.chat?.updateThought(PROGRESS[this.progress ?? 'waiting'], this.elapsed, full, preview);
        },
        onProgress: (stage) => {
          if (this.aiRequest === request) {
            this.setProgress(stage);
          }
        },
      });
      if (this.aiRequest !== request || request.signal.aborted) return;
      const reply = result.issue ? `${result.reply} ${result.issue}` : result.reply;
      this.history.push({ prompt, reply });
      if (this.history.length > HISTORY_LIMIT)
        this.olderHistory = rememberOlderTurn(this.olderHistory, this.history.shift()!);
      this.finishAIReply(session, result, requestState);
      this.disposePendingDraft();
      this.paintPhotos();
      openCamera = result.action === 'openCamera';
      if (voiceMode) void this.playback.play(config, result.reply);
    } catch (error) {
      if (this.aiRequest === request && !request.signal.aborted) {
        this.chat?.popPendingTurn(this.pendingMessage);
        this.restorePendingDraft();
        this.retryDraft = this.transcript;
        const reason =
          error instanceof Error ? redactAISecrets(error.message) : 'The AI request could not be completed.';
        this.say('Could not send: ' + reason + ' Retry or edit your message.', 'error');
      }
    } finally {
      if (this.aiRequest === request) {
        this.aiRequest = null;
        session.aiRequestPending = false;
        this.requestSession = undefined;
        this.pendingMessage = undefined;
        this.progress = undefined;
        this.refreshChatControls(true);
        if (openCamera && this.open && app.getValue(AppState, 'workspaceOpen')) this.look(app);
      }
    }
  }

  // Requests may finish after committed edits. Keep the answer and its saved
  // artifact even if the proposal no longer fits the latest plan.
  private finishAIReply(
    session: Pick<PlanSession, 'store' | 'review'>,
    result: AIResult,
    requestState: ProposalRequestState,
  ): void {
    const { store, review } = session;
    let artifact = result.proposal;
    let warning = '';
    if ((result.proposal || result.surface) && !review.matchesRequest(store.plan, requestState)) {
      warning =
        'The preview changed while AI was thinking. Your edits are preserved; apply or discard the preview before trying the saved reply.';
    }
    if (result.proposal && !warning) {
      try {
        review.propose(store.plan, result.proposal);
        artifact = review.activeProposal!;
      } catch {
        warning = 'The plan changed while AI was thinking; tap Preview in room or ask again.';
      }
    }
    // What the answer is about, and what the plan check flags, pointed out in the room.
    const flagged = (result.warningFixtures ?? []).map((id) => ({ kind: 'fixture' as const, id, label: 'Check' }));
    if ((result.focus || flagged.length) && !warning)
      this.presence.setFocus(
        [
          ...flagged,
          ...(result.proposal
            ? (result.focus ?? []).map((focus) => ({ ...focus, id: review.resolveReference(focus.kind, focus.id) }))
            : (result.focus ?? [])),
        ].slice(0, 4),
      );
    const check = result.warnings?.length ? `Check: ${result.warnings.join(' ')}` : '';
    const reply = [result.reply, result.issue, check].filter(Boolean).join('\n\n');
    this.chat?.finishAssistantTurn(
      reply,
      (performance.now() - this.startedAt) / 1000,
      artifact,
      !warning && result.proposal ? review.previewPlan?.materials : store.plan.materials,
    );
    if (result.surface) {
      // Preserve the card even when concurrent edits invalidate its anchor.
      const surface = result.surface;
      let snapshot = surface;
      const binding = { owner: !warning && review.isCurrent(store.plan) ? review.activeProposal : null };
      if (!warning)
        try {
          snapshot = resolveSpatialSurface(
            surface,
            review.isCurrent(store.plan) ? review.previewPlan! : store.plan,
            (kind, id) => review.resolveReference(kind, id),
            review.changeCount,
          );
          this.showSurface(snapshot, binding);
        } catch {
          warning = 'The spatial panel target changed. Re-open it or ask again.';
        }
      const failedProposal = !!warning;
      this.chat?.addSurfaceCard(snapshot, () => {
        if (failedProposal) {
          this.say('This panel belongs to a proposal that could not be previewed. Ask again for a new panel.', 'error');
          return;
        }
        this.showSurface(snapshot, binding);
      });
    }
    // Asked here: the answer goes where you asked, not only into the chat.
    const asked = this.askedHere;
    this.askedHere = undefined;
    if (asked && !warning) {
      // Problems lead, so they survive the card's length limit.
      const note = cardNote([check, result.reply, result.issue].filter(Boolean).join(' '));
      const binding = { owner: review.isCurrent(store.plan) ? review.activeProposal : null };
      if (result.surface) this.showSurface(result.surface, binding, note);
      else {
        const focus = result.focus?.map((f) => ({ kind: f.kind, id: review.resolveReference(f.kind, f.id) }));
        this.showSurface(
          answerSurface(
            { proposal: result.proposal && binding.owner ? binding.owner : undefined, focus },
            asked.pointed,
          ),
          binding,
          note,
        );
      }
    }
    this.say(
      warning ||
        (result.proposal?.changes.some((c) => c.kind === 'hideRealRegion')
          ? !alignedCapture()
            ? NO_SCAN_HINT
            : 'Review visual removal. Physical objects remain.'
          : result.proposal
            ? 'Review the proposed changes below'
            : ''),
    );
  }

  private showSurface(surface: SpatialSurface, binding: { owner: Proposal | null }, note?: string): void {
    const system = this.world.getSystem(SpatialSurfaceSystem);
    if (!system) return;
    const { session } = appContext(),
      { store, review } = session;
    try {
      if (review.isCurrent(store.plan) && binding.owner !== review.activeProposal)
        throw Error('A different preview is open. Apply or discard it first.');
      if (binding.owner && binding.owner !== review.activeProposal)
        throw Error('This panel belongs to a different preview.');
      const plan = review.isCurrent(store.plan) ? review.previewPlan! : store.plan;
      const resolved = resolveSpatialSurface(
        surface,
        plan,
        undefined,
        review.changeCount,
        binding.owner === review.activeProposal && !!binding.owner,
      );
      system.show(
        resolved,
        (action) => {
          const app = this.queries.app.entities.values().next().value;
          if (!app) return 'The planner is unavailable.';
          if (action.kind === 'previewMaterial') {
            // A saved surface never silently edits a different active proposal.
            if (review.isCurrent(store.plan) && binding.owner !== review.activeProposal)
              return 'A different preview is open. Apply or discard it first.';
            const message = previewSpatialMaterial(session, editTarget(), action);
            binding.owner = review.activeProposal;
            if (action.target.kind === 'room-floor' || action.target.kind === 'default-floor')
              app.setValue(AppState, 'showFloorFinishes', true);
            if (action.target.kind === 'room-ceiling') app.setValue(AppState, 'showCeilings', true);
            feedback.emit('commit');
            return message;
          }
          if (action.kind === 'setParam') {
            if (review.isCurrent(store.plan) && binding.owner !== review.activeProposal)
              return 'A different preview is open. Apply or discard it first.';
            const message = setSpatialParam(session, editTarget(), action);
            binding.owner = review.activeProposal;
            if (action.bind.kind === 'hidden-region') app.setValue(AppState, 'showHiddenRegions', true);
            return message;
          }
          if (action.kind === 'toggleProposalChange') {
            if (!binding.owner || review.activeProposal !== binding.owner) return 'No matching active proposal.';
            const before = review.keptCount;
            review.toggleChange(store.plan, action.changeIndex, action.checked);
            const dependentDrops = before - review.keptCount - 1;
            return (
              review.keptCount +
              ' of ' +
              review.changeCount +
              ' changes kept.' +
              (dependentDrops > 0
                ? ' ' +
                  dependentDrops +
                  ' dependent ' +
                  (dependentDrops === 1 ? 'change also dropped.' : 'changes also dropped.')
                : '')
            );
          }
          if (action.kind === 'applyProposal' || action.kind === 'discardProposal') {
            if (!binding.owner || review.activeProposal !== binding.owner) return 'No matching active preview.';
            const message = runProposalAction(app, action.kind === 'applyProposal' ? 'apply' : 'discard');
            if (!review.activeProposal) binding.owner = null;
            return message ?? undefined;
          }
          if (action.kind === 'sendPrompt') {
            if (this.aiRequest || this.voiceRequest || this.cameraRequest || this.attachRequest)
              return 'Finish the current request first.';
            if (resolved.anchor.kind === 'element')
              this.inspectorSelection = { kind: resolved.anchor.targetKind, id: resolved.anchor.id };
            void this.send(app, action.prompt);
            return 'Thinking...';
          }
          if (action.kind === 'openChat') {
            app.setValue(AppState, 'workspaceOpen', true);
            app.setValue(AppState, 'tool', Tool.Workspace);
            system.dismiss();
            return;
          }
          if (action.kind === 'openCamera') {
            if (!workspacePreferences().camera) return 'Enable Camera in headset Settings first.';
            if (this.aiRequest || this.voiceRequest || this.cameraRequest || app.getValue(AppState, 'workspaceMarking'))
              return 'Finish the current request first.';
            app.setValue(AppState, 'workspaceOpen', true);
            app.setValue(AppState, 'tool', Tool.Workspace);
            this.look(app);
            if (app.getValue(AppState, 'workspaceCamera')) system.dismiss();
            return;
          }
          return 'This control is not available yet.';
        },
        {
          param: (bind) => {
            if (review.isCurrent(store.plan) && binding.owner !== review.activeProposal) return undefined;
            if (bind.kind === 'proposal' && !review.isCurrent(store.plan)) return undefined;
            return readSurfaceParam(
              review.isCurrent(store.plan) ? review.previewPlan! : store.plan,
              bind,
              review.comparisonFade ?? (review.previewCompareMode === 'after' ? 1 : 0),
            );
          },
          included: (index) =>
            !!binding.owner && binding.owner === review.activeProposal && review.includesChange(index),
          count: () => (binding.owner === review.activeProposal ? review.changeCount : 0),
          kept: () => (binding.owner === review.activeProposal ? review.keptCount : 0),
          subscribe: (fn) => review.subscribe(fn),
        },
        note,
      );
    } catch (error) {
      this.say(
        'Cannot open panel: ' + redactAISecrets(error instanceof Error ? error.message : String(error)),
        'error',
      );
    }
  }

  private hideInput(): void {
    this.closeBrief?.();
    this.syncFollower(false);
    this.presence.clearFocus();
    this.cancelCamera();
    this.keyboard?.close();
  }

  private stopInput(): void {
    this.hideInput();
    this.cancelAIRequest();
    this.cancelVoice();
    this.clearPhotos();
  }

  private cancelVoice(): void {
    this.voiceRequest?.abort();
    this.voiceRequest = null;
    this.transcribing = false;
    this.inspectorSelection = undefined;
    this.playback.stop();
    this.refreshChatControls(isLiveAI(loadAIConfig()));
  }

  private async speak(_app: Entity): Promise<void> {
    if (this.aiRequest || this.voiceRequest || this.attachRequest || this.cameraRequest) return;
    const config = loadAIConfig();
    if (!isLiveAI(config)) return this.say('Connect a live AI provider in AI Setup to use Speak.');
    if (config.provider === 'custom' && !config.sttModel)
      return this.say('Set a transcription model in AI Setup to use Speak.');
    this.keyboard?.blur();
    const controller = new AbortController();
    this.voiceRequest = controller;
    this.refreshChatControls(true);
    this.say('Listening. Pause when finished.');
    try {
      const recorder = (this.recorder = new VoiceRecorder());
      const recorded = await recorder.record(controller.signal);
      if (controller.signal.aborted) return;
      this.transcribing = true;
      this.refreshChatControls(true);
      this.say('Transcribing...');
      const wav = await recordingToWav(recorded, controller.signal);
      const text = await transcribe(config, wav, controller.signal);
      if (controller.signal.aborted || this.voiceRequest !== controller) return;
      this.voiceRequest = null;
      this.transcribing = false;
      this.refreshChatControls(true);
      if (!text) this.say("Didn't catch that - try speaking again.", 'error');
      else {
        this.updateTranscript(text);
        this.keyboard?.write(text);
        saveWorkspacePreferences({ draft: text });
        this.loadedDraft = text;
        this.say('Review your transcript, then send it.');
      }
    } catch (error) {
      if (!controller.signal.aborted && this.voiceRequest === controller) {
        this.say(
          error instanceof Error && error.name === 'NotAllowedError'
            ? 'Microphone permission denied. Enable it or type your request.'
            : 'Could not record or transcribe. Check microphone permission and the speech model in AI Setup.',
          'error',
        );
      }
    } finally {
      if (this.voiceRequest === controller) {
        this.voiceRequest = null;
        this.transcribing = false;
        this.refreshChatControls(true);
      }
    }
  }

  /**
   * Ask here: talk about what you point at, without the panel. The thing
   * under the right ray becomes the selection and a mark goes where the ray
   * lands; the answer shows as a card there (see finishAIReply). hold: the
   * left Y button is held and its release sends; otherwise a pause does.
   * typed: the request as text, in place of recording it.
   */
  private async askHere(app: Entity, hold: boolean, typed?: string): Promise<void> {
    if (this.aiRequest || this.voiceRequest || this.attachRequest || this.cameraRequest)
      return say(app, 'Finish the current request first.', 'error');
    const config = loadAIConfig();
    if (!isLiveAI(config)) return say(app, 'Connect a live AI provider in AI Setup to use Ask here.', 'error');
    if (config.provider === 'custom' && !config.sttModel && typed === undefined)
      return say(app, 'Set a transcription model in AI Setup to use Ask here.', 'error');
    this.playback.unlock();
    // What the right hand points at; with the hand on the wrist button, where you look.
    const aim = interaction.roomPointerActive ? interaction.ray : this.gazeRay();
    const element = this.pointedElement(app, aim);
    const markId = this.markings.markAtRay(app, aim);
    const mark = this.markings.marks.find((m) => m.id === markId);
    const pointed = mark?.kind === 'point' ? { x: mark.x, y: mark.y, z: mark.z } : null;
    const controller = new AbortController();
    this.voiceRequest = controller;
    this.askListening = true;
    this.askHeld = hold;
    this.refreshChatControls(true);
    if (pointed) this.presence.think(pointed);
    feedback.emit('tap', 'left');
    if (typed === undefined) say(app, hold ? 'Listening. Let go of Y to send.' : 'Listening. Pause when finished.');
    try {
      let text = typed?.trim() ?? '';
      if (typed === undefined) {
        const recorder = (this.recorder = new VoiceRecorder());
        const recorded = await recorder.record(controller.signal, { hold });
        if (controller.signal.aborted) return;
        this.transcribing = true;
        say(app, 'Transcribing...');
        const wav = await recordingToWav(recorded, controller.signal);
        text = await transcribe(config, wav, controller.signal);
      }
      if (controller.signal.aborted || this.voiceRequest !== controller) return;
      this.voiceRequest = null;
      this.transcribing = false;
      this.askListening = false;
      if (!text) return say(app, "Didn't catch that. Try again.", 'error');
      say(app, `"${text}"`);
      this.inspectorSelection = element ?? undefined;
      this.askedHere = { pointed };
      await this.send(app, text);
    } catch (error) {
      if (!controller.signal.aborted && this.voiceRequest === controller)
        say(
          app,
          error instanceof Error && error.name === 'NotAllowedError'
            ? 'Microphone permission denied. Enable it in the browser to use Ask here.'
            : 'Could not record or transcribe. Check the microphone and the speech model in AI Setup.',
          'error',
        );
    } finally {
      if (this.voiceRequest === controller) {
        this.voiceRequest = null;
        this.transcribing = false;
      }
      this.askListening = false;
      this.askHeld = false;
      this.askedHere = undefined;
      if (markId) this.markings.remove(markId);
      this.refreshChatControls(isLiveAI(loadAIConfig()));
    }
  }

  /** The head's gaze as a world ray (reuses the head vectors). */
  private gazeRay(): AimRay {
    const head = this.player.head;
    head.getWorldPosition(this.headPosition);
    this.headDirection.set(0, 0, -1).applyQuaternion(head.getWorldQuaternion(this.headRotation));
    return { origin: this.headPosition, direction: this.headDirection };
  }

  /** The wall, door or fixture along a ray, if any. */
  private pointedElement(app: Entity, aim: AimRay): { kind: string; id: string } | null {
    const { session, transform } = appContext();
    const plan = session.review.effectivePlan(session.store.plan);
    const ray = { origin: aim.origin, dir: aim.direction };
    const wall = pickWall(
      plan,
      transform,
      ray,
      15,
      false,
      layerShown(app, 'planWalls') ? undefined : (w) => w.kind === 'existing',
    );
    const fixture = pickFixture(plan, transform, ray, wall?.distance ?? 15, (f) => f.shape !== 'point');
    if (fixture) return { kind: 'fixture', id: fixture.fixture.id };
    if (wall?.opening) return { kind: 'door', id: wall.opening.id };
    return wall ? { kind: 'wall', id: wall.wall.id } : null;
  }

  openFromInspector(app: Entity, mode: 'ask' | 'speak' | 'prompt', prompt?: string): void {
    if (this.aiRequest || this.voiceRequest || this.cameraRequest || this.attachRequest)
      return this.say('Finish the current request first.');
    const kind = app.getValue(AppState, 'selectedKind'),
      id = app.getValue(AppState, 'selectedId');
    this.inspectorSelection = kind && id ? { kind, id } : undefined;
    app.setValue(AppState, 'workspaceOpen', true);
    app.setValue(AppState, 'tool', Tool.Workspace);
    if (mode === 'speak') {
      this.playback.unlock();
      void this.speak(app);
    } else if (mode === 'prompt' && prompt) void this.send(app, prompt);
    else this.inspectorSelection = undefined;
  }
  private closeWorkspace(app: Entity): void {
    app.setValue(AppState, 'workspaceOpen', false);
    app.setValue(AppState, 'workspaceMarking', false);
    app.setValue(AppState, 'workspaceCamera', false);
    this.inspectorSelection = undefined;
    if (!appContext().session.review.activeProposal) app.setValue(AppState, 'tool', Tool.Select);
  }
  private editBrief(): void {
    const anchor = this.panel?.object3D;
    if (!anchor || !this.keyboard || this.closeBrief || this.aiRequest || this.voiceRequest) return;
    const { session } = appContext(),
      baseId = session.store.plan.createdAt;
    this.closeBrief = this.keyboard.roomName(anchor, session.store.plan.designBrief, {
      commit: (value) => {
        if (value.length > 600) {
          this.say('Keep the design brief to 600 characters.', 'error');
          return false;
        }
        if (appContext().session !== session || session.store.plan.createdAt !== baseId) {
          this.say('The plan changed. Re-open the brief.', 'error');
          return true;
        }
        const previous = session.store.plan;
        session.store.edit('Design brief', (draft) => {
          draft.designBrief = value.trim();
        });
        session.review.rebaseDesignBrief(previous, session.store.plan);
        session.flush();
        this.say('Design brief saved for future AI requests.');
        return true;
      },
      close: () => {
        this.closeBrief = undefined;
        this.keyboard?.open(this.transcript);
      },
    });
  }

  private setCompact(compact: boolean): void {
    this.compact = compact;
    this.doc?.getElementById('workspace-root')?.setProperties({ width: compact ? 700 : 920 });
    this.doc?.getElementById('ai-thread')?.setProperties({ height: compact ? 310 : 390 });
    this.setText('ai-size-label', compact ? 'Wide' : 'Compact');
    this.doc?.getElementById('ai-size-compact')?.setProperties({ display: compact ? 'none' : 'flex' });
    this.doc?.getElementById('ai-size-wide')?.setProperties({ display: compact ? 'flex' : 'none' });
  }

  private async attachFiles(selected: File[]): Promise<void> {
    if (!this.open || this.aiRequest || this.voiceRequest || this.cameraRequest || this.attachRequest) return;
    const request = (this.attachRequest = new AbortController());
    this.paintPhotos();
    let rejected = 0;
    try {
      for (const file of selected) {
        request.signal.throwIfAborted();
        try {
          const kind = attachmentKind(file);
          if (kind === 'image' && this.photos.length < MAX_PHOTOS) {
            const jpeg = await compressAttachmentImage(file, request.signal);
            const photo = await makeWorkspacePhoto(jpeg, undefined, request.signal);
            if (request.signal.aborted) {
              disposeWorkspacePhoto(photo);
              break;
            }
            this.photos.push(photo);
          } else if ((kind === 'text' || kind === 'pdf') && this.files.length < MAX_FILES) {
            const attachment = await readAttachment(file);
            request.signal.throwIfAborted();
            this.files.push(attachment);
          } else rejected++;
        } catch {
          if (request.signal.aborted) break;
          rejected++;
        }
      }
      if (!request.signal.aborted)
        this.say(
          rejected ? 'Some attachments were unsupported, too large, or exceeded the limit.' : 'Attachments ready.',
        );
    } finally {
      if (this.attachRequest === request) {
        this.attachRequest = undefined;
        this.paintPhotos();
      }
    }
  }

  private placeArtifactCopy(snapshot: Proposal): void {
    const { session, transform } = appContext();
    if (session.review.activeProposal) {
      this.say('Apply or discard the active preview before placing a copy.');
      return;
    }
    try {
      const head = this.player.head,
        orientation = head.getWorldQuaternion(new Quaternion());
      const gaze = {
        origin: head.getWorldPosition(new Vector3()),
        dir: new Vector3(0, 0, -1).applyQuaternion(orientation),
      };
      const yaw = new Euler().setFromQuaternion(orientation, 'YXZ').y;
      const plan = session.store.plan,
        viewer = buildViewerContext(plan, transform, gaze, { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) });
      const copy = copyArtifactProposal(plan, snapshot, viewer);
      if (!copy) throw new Error('No custom furniture in this artifact.');
      session.review.propose(plan, copy);
      this.say('Review the furniture copy before applying.');
    } catch (error) {
      this.say('Cannot place copy: ' + redactAISecrets(String(error)), 'error');
    }
  }

  private paintPhotos(): void {
    const busy = !!this.aiRequest || !!this.voiceRequest || !!this.cameraRequest || !!this.attachRequest;
    paintWorkspacePhotos(this.doc, this.photos, busy, this.files.length > 0, workspacePreferences().camera);
    this.doc
      ?.getElementById('ai-attach')
      ?.setProperties({ disabled: busy || (this.files.length >= MAX_FILES && this.photos.length >= MAX_PHOTOS) });
    for (let i = 0; i < MAX_FILES; i++) {
      const f = this.files[i];
      this.doc?.getElementById('ai-file-slot-' + i)?.setProperties({ display: f ? 'flex' : 'none' });
      this.doc?.getElementById('ai-file-remove-' + i)?.setProperties({ disabled: busy });
      this.setText(
        'ai-file-label-' + i,
        f
          ? f.name.slice(0, 32) +
              ' · ' +
              Math.ceil(f.size / 1024) +
              ' KB' +
              (f.kind === 'text' && f.truncated ? ' (trimmed)' : '')
          : '',
      );
    }
  }

  private clearPhotos(): void {
    this.disposePendingDraft();
    this.attachRequest?.abort();
    this.attachRequest = undefined;
    this.files.length = 0;
    for (const photo of this.photos) disposeWorkspacePhoto(photo);
    this.photos.length = 0;
    this.paintPhotos();
  }

  private stopCameraPreview(): void {
    this.cameraPreview?.abort();
    this.cameraPreview = undefined;
    this.cameraVideo = undefined;
    this.cameraPreviewReady = undefined;
    this.viewfinder.setVideo(undefined);
  }

  private cancelCamera(): void {
    this.stopCameraPreview();
    this.cameraRequest?.abort();
    this.cameraRequest = null;
    this.cameraTracker.reset();
    this.viewfinder.mesh.visible = false;
    this.queries.app.entities.values().next().value?.setValue(AppState, 'workspaceCamera', false);
  }

  private look(app: Entity): void {
    if (!workspacePreferences().camera) {
      const message = 'Enable Camera in headset Settings first.';
      this.say(message);
      return;
    }
    if (this.photos.length >= MAX_PHOTOS) {
      const message = 'Four photos attached. Open chat to remove one before taking another.';
      this.say(message);
      return;
    }
    if (this.cameraRequest || this.aiRequest || this.voiceRequest || app.getValue(AppState, 'workspaceMarking')) return;
    this.keyboard?.blur();
    this.cameraTracker.reset();
    this.flashUntil = 0;
    setPanelActive(this.panel, false);
    app.setValue(AppState, 'workspaceCamera', true);
    this.stopCameraPreview();
    const preview = (this.cameraPreview = new AbortController());
    this.cameraPreviewReady = captureService
      .openPhotoPreview(preview.signal)
      .then((video) => {
        if (preview.signal.aborted || this.cameraPreview !== preview) return undefined;
        this.cameraVideo = video;
        this.viewfinder.setVideo(video);
        return video;
      })
      .catch(() => undefined);
  }

  private photoContext(): AIPhotoContext {
    const { session, transform } = appContext();
    const head = this.player.head;
    head.getWorldPosition(this.headPosition);
    head.getWorldQuaternion(this.headRotation);
    this.headDirection.set(0, 0, -1).applyQuaternion(this.headRotation);
    const yaw = this.headEuler.setFromQuaternion(this.headRotation, 'YXZ').y;
    this.headHeading.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    const env = this.headSurfaces.hit(
      this.queries.planes.entities,
      this.headPosition,
      this.headDirection,
      transform,
      this.queries.meshes.entities,
      this.world.getSystem(DepthSensingSystem)?.cpuDepthData[0],
    );
    return buildPhotoContext(session.store.plan, transform, this.headGaze, this.headHeading, env);
  }

  private async capturePhoto(app: Entity): Promise<void> {
    const request = new AbortController();
    this.cameraRequest = request;
    feedback.emit('shutter');
    this.flashUntil = performance.now() + 140;
    let status = 'Photo attached.';
    let statusKind: 'info' | 'error' = 'info';
    let photo: WorkspacePhoto | undefined;
    try {
      let context = this.photoContext();
      const video = this.cameraVideo ?? (await this.cameraPreviewReady);
      request.signal.throwIfAborted();
      const blob = await captureService.takePhoto(
        request.signal,
        (ctx) => {
          // Read the head pose at the actual camera frame, not the hand ray.
          context = this.photoContext();
          drawFrameMarks(
            ctx,
            this.world.renderer.xr.getCamera().cameras[0] ?? this.world.camera,
            appContext().transform,
            this.markings.marks,
          );
        },
        video,
      );
      request.signal.throwIfAborted();
      photo = await makeWorkspacePhoto(blob, context, request.signal);
      const remaining = this.flashUntil - performance.now();
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
      request.signal.throwIfAborted();
      this.photos.push(photo);
      photo = undefined;
      status = `${this.photos.length}/4 photos attached. Add another angle or send your request.`;
    } catch {
      if (!request.signal.aborted)
        status = 'The browser could not provide a camera frame. Check camera permission and try again.';
      statusKind = 'error';
    } finally {
      if (photo) disposeWorkspacePhoto(photo);
      if (this.cameraRequest === request) {
        this.stopCameraPreview();
        this.cameraRequest = null;
        this.cameraMode = false;
        this.keyboard?.setEnabled(!this.aiRequest && !this.voiceRequest);
        this.cameraTracker.reset();
        app.setValue(AppState, 'workspaceCamera', false);
        this.viewfinder.mesh.visible = false;
        this.paintPhotos();
        if (this.open) {
          setPanelActive(this.panel, true);
          this.say(status, statusKind);
        }
      }
    }
  }
}
