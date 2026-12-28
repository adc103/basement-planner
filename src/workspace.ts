import { PALETTE } from './ui/palette.js';
import {readingTitle,saveSpans} from './ui/room-assistant.js';
import {RightSelectTracker} from './input/right-select.js';
import {worldToPlan} from './core/alignment.js';
import {INCH_M} from './core/units.js';
import {sizeAtHit} from './core/local-size.js';
import { CameraDepthField } from './ui/camera-depth-field.js';
import { RecentHits } from './capture/recent-hits.js';
import { discardCapture, newChat, recordExchange, type Exchange } from './capture/photo-diagnostics.js';
import { clearDebugReply, debugLog, recordDebugReply } from './app/debug-report.js';
import { surfaceProbe } from './tools/surface-probe.js';
import { CameraBounds } from './ui/camera-bounds.js';
import { shutterPlanes } from './plan/space-setup.js';
import { spatialFrame } from './capture/spatial-frame.js';
import { PlannerTurn } from './ai/planner-tools.js';
import { general, startersFor } from './core/ai-starters.js';
import { PreviewConversation } from './app/preview-conversation.js';
import { singlePreviewSubject, validSubject } from './core/ai-followup.js';
import { WorkspaceAttachments, type AttachmentSet } from './ui/workspace-attachments.js';
import { answerSurface, cardNote } from './core/answer-card.js';
import type { AISelection, AIViewer } from './core/aiContext.js';
import { WorkspaceMarks, type AimRay } from './ui/workspace-marks.js';
import { say } from './app/say.js';
import { NO_SCAN_HINT, alignedCapture } from './plan/diminished-view.js';
import { MAX_FILES } from './ai/attachments.js';
import { type Proposal, type ProposalRequestState } from './core/proposal.js';
import { copyArtifactProposal } from './core/chat-artifacts.js';
import { SpatialAIPresence } from './ui/spatial-ai-presence.js';
import { statusBus } from './app/status-bus.js';
import { feedback } from './input/feedback.js';
import { editTarget } from './app/edit-target.js';
import { registerSpatialTool, type ToolContext } from './tools/tool-host.js';
import { isLiveAI, loadAIConfig, redactAISecrets } from './ai/config.js';
import { aiService, type AIProgress, type AIResult } from './ai/service.js';
import { captureService } from './capture/capture-service.js';
import { drawFrameMarks } from './capture/mark-frame.js';
import {
  createSystem,
  Euler,
  Quaternion,
  Vector3,
  XRPlane,
  XRMesh,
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
import { faceAt, findRoomFaces } from './core/rooms.js';
import { headsetText } from './ui/chat-format.js';
import { setPanelActive } from './ui/panel-active.js';
import { WorkspaceChat } from './ui/workspace-chat.js';
import { WorkspaceKeyboard } from './ui/workspace-keyboard.js';
import { interaction } from './input/interaction-router.js';
import { isPanelOutOfRange, PanelCompanion, placePanelInFront, WORKSPACE_PLACEMENT } from './ui/spatial-panel.js';
import { WorkspaceCamera } from './ui/workspace-camera.js';
import { WorkspaceVoice } from './ui/workspace-voice.js';
import { canSpeak } from './ai/browser-speech.js';
import { WorkspaceRequest } from './ui/workspace-request.js';
import { HeadGazeSurfaces } from './capture/head-gaze.js';
import { disposeWorkspacePhoto, MAX_PHOTOS } from './ui/workspace-photos.js';
import { applyLabel, PROPOSAL_ACTIONS, runProposalAction, singleFurnitureMove, syncFurnitureSelection, viewProposalInRoom } from './ui/proposal-actions.js';
import { SpatialSurfaceSystem } from './ui/spatial-surface-system.js';
import { resolveSpatialSurface, readSurfaceParam, type SpatialSurface } from './core/spatialUI.js';
import { setSpatialParam } from './app/spatial-surface-actions.js';

/** Left-controller buttons that, held, ask about what you point at. Menu only where the browser passes it on. */
const ASK_BUTTONS = [InputComponent.Y_Button, InputComponent.Menu] as const;

const PROGRESS: Record<AIProgress, string> = {
  viewPhoto: 'Looking closer',
  measurePhoto: 'Measuring the photo',
  probeSurface: 'Checking the physical surface',
  inspectPhotoRegion: 'Finding visible edges',
  measureLandmarks: 'Measuring the outline',
  runCode: 'Checking dimensions',
  inspectObject: 'Comparing object dimensions',
  measureBetween: 'Measuring between points',
  inspectSpace: 'Checking nearby objects',
  inspectPlan: 'Inspecting your layout',
  findPlacements: 'Finding places that fit',
  measure: 'Measuring dimensions',
  checkClearances: 'Checking clearances',
  highlight: 'Locating the item',
  moveObject: 'Testing placement',
  setObjectHidden: 'Previewing furniture visibility',
  modifyElement: 'Adjusting the preview',
  previewMaterial: 'Trying a finish',
  revertChange: 'Restoring the original',
  prepare: 'Getting ready',
  waiting: 'Working...',
  checking: 'Checking clearances',
  compiling: 'Building your preview',
  repairing: 'Refining your preview',
};

// Keep the destination on the request. A canceled turn cannot redirect a later reply.
interface RoomQuestion {
  viewer: AIViewer;
  selection: AISelection | null;
  pointed: { x: number; y: number; z: number } | null;
  pointId?: string;
}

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
  /** Release the held Y button to finish voice input. */
  private panelShown = false;

  private askHeld = false;
  private readonly conversation = new PreviewConversation();
  private passiveSelection: AISelection | null = null;
  private lastSubject: AISelection | null = null;
  private baseId = '';
  private open = false;
  private marking = false;
  private readonly cameraHits=new RecentHits();
  private readonly depthField=new CameraDepthField();
  private readonly cameraBounds=new CameraBounds();
  private readonly photoCamera = new WorkspaceCamera();
  private readonly headSurfaces = new HeadGazeSurfaces();
  private readonly headPosition = new Vector3();
  private readonly headDirection = new Vector3();
  private readonly headRotation = new Quaternion();
  private readonly headEuler = new Euler();
  private readonly headHeading = new Vector3();
  private readonly headGaze = { origin: this.headPosition, dir: this.headDirection };
  private readonly voice = new WorkspaceVoice(
    () => {
      if (this.open) this.refreshChatControls(isLiveAI(loadAIConfig()));
    },
    (status) => {
      if (this.open) this.say(status.message, status.route === 'error' ? 'error' : 'info');
    },
  );
  private voiceReplies = false;
  private chat?: WorkspaceChat;
  private readonly request = new WorkspaceRequest<ReturnType<WorkspaceChat['append']>>();
  private resetChatUntil = 0;
  private readonly attachments = new WorkspaceAttachments();
  private compact = false;
  private optionsOpen = false;
  private starterPlan?: Parameters<typeof startersFor>[0];
  private starters = general;
  private refineVisible = false;
  private reviewCountKey = '';
  private shownBrief?: string;
  private closeBrief?: () => void;
  private inspectorSelection?: { kind: string; id: string };
  private transcript = '';
  private keyboard?: WorkspaceKeyboard;
  /** The text a request took, restored with its attachments if it fails. */
  private pendingDraft: { text: string } | null = null;
  private retryDraft: string | null = null;
  private placed = false;
  private reviewKey = '';
  private selectedKind = '';
  private selectedId = '';
  private paintedMarks = -1;
  private readonly sizing=new RightSelectTracker();
  private readonly sizePoint=new Vector3();
  private sizeHit=false;
  private sizeRequest?:AbortController;
  private readonly sizeStart=()=>{
    this.sizeHit=interaction.roomPointerActive&&surfaceProbe.hit;
    if(this.sizeHit)this.sizePoint.copy(surfaceProbe.p);
  };
  private endSize(){
    this.sizing.reset();
    this.sizeHit=false;
    this.sizeRequest?.abort();
    this.sizeRequest=undefined;
  }
  private async sizeSurface(app:Entity){
    this.sizeRequest?.abort();
    const request=this.sizeRequest=new AbortController();
    const {transform}=appContext(),epoch=roomState.alignmentEpoch,plan=this.baseId;
    const hit={...worldToPlan(transform,this.sizePoint),z:this.sizePoint.y/INCH_M};
    const preview=this.markings.preview;
    preview.set();
    try{
      const shot=await spatialFrame(this.world.renderer,transform,undefined,request.signal,false,
        (frame,ref)=>shutterPlanes(this.queries.planes.entities,frame,ref));
      if(request.signal.aborted||!roomState.ready||roomState.alignmentEpoch!==epoch||this.baseId!==plan||
        app.getValue(AppState,'tool')!==Tool.Size||app.getValue(AppState,'settingsOpen'))return;
      if(!shot)return say(app,'No verified depth. Hold steady and try again.');
      const shape=sizeAtHit(shot.frame,hit);
      preview.set(shape);
      say(app,shape.height?'Approximate bounds to nearby support.':'Visible face only. Depth behind it is unknown.');
    }catch(e){
      if(!request.signal.aborted)say(app,e instanceof Error?e.message:'Try another angle.');
    }finally{if(this.sizeRequest===request)this.sizeRequest=undefined;}
  }
  private measurementRevision=-1;
  private depthCheck?:AbortController;
  private checkRevision=-1;
  private readonly checkedFrom=new Vector3();
  private checkAfter=0;
  private attempts=0;

  private checkOutline(enabled:boolean){
    const preview=this.markings.preview;
    if(!enabled||!preview.rechecking||this.checkRevision!==preview.revision){
      this.depthCheck?.abort();
      this.depthCheck=undefined;
      if(!enabled||!preview.rechecking)return;
      this.checkRevision=preview.revision;
      this.player.head.getWorldPosition(this.checkedFrom);
      this.attempts=0;
      this.checkAfter=performance.now()+500;
      return;
    }
    if(this.depthCheck||this.attempts>=4||performance.now()<this.checkAfter)return;
    this.player.head.getWorldPosition(this.headPosition);
    if(this.headPosition.distanceToSquared(this.checkedFrom)<.16*.16)return;
    this.checkedFrom.copy(this.headPosition);
    this.checkAfter=performance.now()+750;
    this.attempts++;
    const request=this.depthCheck=new AbortController(),revision=preview.revision;
    void spatialFrame(this.world.renderer,appContext().transform,undefined,request.signal,false,
      (frame,ref)=>shutterPlanes(this.queries.planes.entities,frame,ref)).then(snapshot=>{
        if(snapshot&&!request.signal.aborted&&roomState.ready&&preview.revision===revision)
          preview.observe(snapshot.frame);
      }).finally(()=>{if(this.depthCheck===request)this.depthCheck=undefined;});
  }
  private loadedDraft = '';
  private paintedPhotoCount = -1;
  private paintedFileCount = -1;

  private presence!: SpatialAIPresence;
  private tapDown = false;
  init(): void {
    this.voiceReplies = workspacePreferences().voiceReplies;
    this.presence = new SpatialAIPresence();
    const syncReview = () => {
      const {store,review} = appContext().session;
      this.presence.syncReview(store.plan,review);
      if (!review.activeProposal) this.conversation.reset();
    };
    this.cleanupFuncs.push(appContext().session.review.subscribe(syncReview));
    syncReview();
    const presenceEntity = this.world.createTransformEntity(this.presence.root);
    this.voice.playback.enableSpatial();
    this.cleanupFuncs.push(() => {
      this.presence.dispose();
      presenceEntity.dispose();
      this.voice.playback.dispose();
    });
    this.cleanupFuncs.push(
      registerSpatialTool(this.world,['size'],{
        id:'size',
        onEnter:()=>{this.markings.preview.set();},
        onUpdate:({app})=>{
          const event=this.sizing.update(this.input.xr,this.world.renderer.xr.getSession(),this.sizeStart);
          if(!event||event.pressedUi||!interaction.roomPointerActive)return;
          if(!this.sizeHit)return say(app,'Aim the dot at a real surface.');
          void this.sizeSurface(app);
        },
        onExit:()=>this.endSize(),
      }),
      registerSpatialTool(this.world, ['workspace-mark'], {
        id: 'workspace-mark',
        onUpdate: ({ app }) =>{
          if (this.pointing) {
            if (!this.input.xr.getSelectState('right').start || !interaction.roomPointerActive) return;
            this.pointing = false;
            // The panel comes back with Finish and Cancel while it listens.
            app.setValue(AppState, 'workspaceMarking', false);
            void this.askHere(app, false);
            return;
          }
          this.markings.update(
            app,
            this.input.xr,
            this.world.renderer.xr.getSession(),
            this.request.busy || this.voice.busy,
          );

        },
        onExit: (ctx) => {
          this.pointing = false;
          this.markings.exit();
          if (!roomState.ready) ctx.app.setValue(AppState, 'workspaceMarking', false);
        },
      }),
    );
    this.cleanupFuncs.push(
      registerSpatialTool(this.world, ['workspace-camera'], {
        id: 'workspace-camera',
        onUpdate: (ctx) => this.updateCamera(ctx),
        onExit: () => this.cancelCamera(),
      }),
    );

    this.panel = this.world.getSceneEntity('workspace');
    this.doc = this.world.getSceneObject<UIKitMLAsset>('workspace');
    if (this.doc)
      this.chat = new WorkspaceChat(this.doc, (text) => this.editMessage(text), {
        replay: (text) => {
          this.voice.playback.unlock();
          void this.voice.playback.play(loadAIConfig(), text);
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
    const depthEntity=this.world.createTransformEntity(this.depthField.points);
    this.cleanupFuncs.push(()=>{this.depthField.dispose();depthEntity.dispose();});
    const boundsEntity=this.world.createTransformEntity(this.cameraBounds.root);
    this.cleanupFuncs.push(()=>{this.cameraBounds.dispose();boundsEntity.dispose();});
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
    this.voice.bindMeter(this.doc);
    on('room-chat',()=>this.setRoomMode(false));
    on('room-close',app=>this.closeWorkspace(app));
    on('room-adjust',app=>this.beginMark(app,true));
    on('room-hide',()=>{if(!this.busy){this.markings.preview.set();this.say('');this.setRoomMode(false);}});
    on('room-save',()=>{
      const {store,review}=appContext().session;
      const reading=this.markings.preview.context();
      if(this.busy||!reading||review.activeProposal||!roomState.ready)return;
      const blocked=store.blocked.count;
      const linked=store.edit('Save measured spans',d=>saveSpans(d,reading));
      if(store.blocked.count!==blocked)return this.say('Could not save the measurements.','error');
      this.noteRevision=this.markings.preview.revision;
      this.roomNote=linked?'Saved and linked to this room object.':'Saved as tape lines in this plan.';
      feedback.emit('tap','right');
    });
    on('room-finish',()=>this.voice.finish());
    on('room-stop',()=>{this.cancelAIRequest();this.cancelVoice();this.say('Stopped.');});
    on('room-camera',app=>this.openRoomCamera(app));
    on('ai-retake',app=>this.openRoomCamera(app));
    on('room-measure',app=>this.submitRoom(app));
    on('ai-photo-measure',app=>this.submitRoom(app));
    on('ai-more', () => this.setOptions(!this.optionsOpen));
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
      if (!this.busy) fileInput.click();
    });
    for (let i = 0; i < MAX_FILES; i++)
      on('ai-file-remove-' + i, () => {
        if (!this.busy) {
          this.attachments.removeFile(i);
          this.paintPhotos();
        }
      });
    on('ai-follow', () => this.setFollowing(!this.following));
    on('ai-voice', () => {
      this.voice.playback.unlock();
      this.voiceReplies = !this.voiceReplies;
      saveWorkspacePreferences({ voiceReplies: this.voiceReplies });
      if (!this.voiceReplies) this.voice.playback.stop();
      this.refreshChatControls(isLiveAI(loadAIConfig()));
    });
    on('ai-speak', (app) => {
      this.voice.playback.unlock();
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
    on('ai-voice-send', () => this.voice.finish());
    on('ai-voice-cancel', () => {
      this.cancelVoice();
      this.say('Recording cancelled.');
    });
    on('ai-close', (app) => this.closeWorkspace(app));
    on('ai-adjust',app=>this.beginMark(app,true));
    on('ai-recall',()=>{
      if(!this.request.busy&&!this.voice.busy)this.markings.preview.recall();
    });
    on('ai-measure-undo',()=>{
      if(!this.request.busy&&!this.voice.busy)this.markings.preview.undo();
    });
    on('ai-measure-hide',()=>{
      if(!this.request.busy&&!this.voice.busy)this.markings.preview.set();
    });
    on('ai-mark', (app) => this.beginMark(app));
    on('ai-point', (app) => {
      this.beginMark(app);
      if (!app.getValue(AppState, 'workspaceMarking')) return;
      this.pointing = true;
      this.voice.playback.unlock();
      say(app, interaction.rightIsHand ? 'Point at something, pinch, and say what you want.' : 'Point at something, pull the trigger, and say what you want.');
    });
    on('ai-clear', () => this.markings.pop());
    on('ai-demo', (app) => {
      if (!isLiveAI(loadAIConfig())) this.propose(app);
    });
    on('ai-new-chat', () => {
      const now = performance.now();
      if (now > this.resetChatUntil) {
        this.resetChatUntil = now + 4500;
        this.setText('ai-new-chat-label', 'Tap again');
        this.say('Tap again to clear chat, marks and attachments. Saved measurements stay.');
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
        if (this.request.busy || this.voice.busy) return;
        const photo = this.attachments.photos.splice(i, 1)[0];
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
        if (this.request.busy || this.voice.busy) return;
        this.keyboard?.focus(this.transcript);
      });
    }
    for (const [index, key] of ['furnish', 'clearances', 'takeoff'].entries())
      on(`ai-start-${key}`, (app) => {
        if (this.busy || this.chat?.hasMessages) return;
        if (this.transcript.trim()) return this.say('Send or clear your draft first.');
        void this.send(app, this.starters.actions[index]);
      });
    for (const action of PROPOSAL_ACTIONS)
      on(`ai-proposal-${action}`, (app) => {
        const status = runProposalAction(app, action);
        if (status) this.say(status);
      });
    on('ai-proposal-undo', (app) => {
      if (!appContext().session.review.activeProposal) return;
      const editor = editTarget(), before = editor.plan;
      const label = editor.undo();
      if (label) {
        syncFurnitureSelection(app, before, editor.plan);
        say(app, `Undid: ${label}`);
        this.say(`Undid: ${label}`);
      }
    });
    on('ai-proposal-redo', (app) => {
      if (!appContext().session.review.activeProposal) return;
      const editor = editTarget(), before = editor.plan;
      const label = editor.redo();
      if (label) {
        syncFurnitureSelection(app, before, editor.plan);
        say(app, `Redid: ${label}`);
        this.say(`Redid: ${label}`);
      }
    });
    on('ai-draft-clear', () => {
      if (!this.request.busy && !this.voice.busy) this.clearTranscript();
    });
    on('ai-send', (app) => {
      this.voice.playback.unlock();
      void this.send(app);
    });
    on('ai-retry', (app) => {
      if (this.retryDraft !== null) {
        this.voice.playback.unlock();
        void this.send(app, this.retryDraft);
      }
    });
    const xr = this.world.renderer.xr;
    const end = () => {this.depthCheck?.abort();this.markings.preview.reset();this.hideInput();};
    xr.addEventListener('sessionend', end);
    this.cleanupFuncs.push(
      () => xr.removeEventListener('sessionend', end),
      appContext().session.store.subscribe((_plan, reason) => {
        if (reason === 'load') {
          this.conversation.reset();
          this.lastSubject = null;
          this.request.forget();
          clearDebugReply();discardCapture();
          if (this.request.busy) this.cancelAIRequest();
          this.markings.clear();
        }
      }),
      appContext().session.onStartOver(() => this.resetConversation()),
    );
    this.cleanupFuncs.push(() => {
      this.stopInput();
      this.chat?.clear();
      this.photoCamera.dispose();
      this.depthCheck?.abort();
      this.endSize();
      this.markings.dispose();
    });
  }

  update(delta = 0): void {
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
      this.markings.clear();
      app.setValue(AppState, 'workspaceOpen', false);
      app.setValue(AppState, 'workspaceMarking', false);
      app.setValue(AppState, 'workspaceCamera', false);
      app.setValue(AppState, 'tool', Tool.None);
    }
    if (this.baseId !== current.createdAt) {
      this.conversation.reset();
      this.lastSubject = null;
      this.baseId = current.createdAt;
      this.markings.preview.usePlan(this.baseId);
      this.markings.clear();
    }
    const walking = app.getValue(AppState, 'tool') === Tool.Walkthrough;
    const show = inXR && !!app.getValue(AppState, 'workspaceOpen') && app.getValue(AppState, 'tool') === Tool.Workspace;
    const pressed = this.input.xr.getSelectState('right').active || this.input.xr.getSelectState('left').active;
    if (pressed && !this.tapDown) this.presence.clearFocus();
    this.tapDown = pressed;
    // Closing the panel puts its callouts away; Ask here's stay with the panel closed (a tap clears them).
    if (this.panelShown && !show) this.presence.clearFocus();
    this.panelShown = show;
    const voiceState = this.voice.busy
      ? this.voice.transcribing
        ? 'waiting'
        : 'recording'
      : this.request.busy
        ? 'waiting'
        : this.voice.playback.active
          ? 'playing'
          : '';
    if (app.getValue(AppState, 'workspaceVoiceState') !== voiceState)
      app.setValue(AppState, 'workspaceVoiceState', voiceState);
    const background = show ? '' : this.voice.busy
      ? this.voice.transcribing ? 'Transcribing...' : 'Listening...'
      : this.request.busy ? PROGRESS[this.request.progress ?? 'waiting']
      : this.voice.playback.active ? 'Speaking...' : '';
    if (app.getValue(AppState, 'workspaceAIProgress') !== background)
      app.setValue(AppState, 'workspaceAIProgress', background);
    const command = app.getValue(AppState, 'workspaceVoiceCommand');
    if (command) {
      app.setValue(AppState, 'workspaceVoiceCommand', '');
      if (command === 'finish' && this.voice.busy && !this.voice.transcribing) this.voice.finish();
      if (command === 'stop') {
        this.cancelVoice();
        if (this.request.busy) this.cancelAIRequest();
      }
      // ask-here:<text> asks with typed text in place of speech (scenarios, debugging).
      if (command === 'ask-here' || command.startsWith('ask-here:'))
        void this.askHere(app, false, command.startsWith('ask-here:') ? command.slice(9) : undefined);
    }
    // Hold left Y (or Menu, where the browser passes it on) to ask about what you point at.
    const left = this.input.xr.gamepads.left;
    if (inXR && roomState.ready && left && !session.comparison) {
      if (ASK_BUTTONS.some((b) => left.getButtonDown(b))) void this.askHere(app, true);
      else if (this.askHeld && !ASK_BUTTONS.some((b) => left.getButtonPressed(b))) {
        this.askHeld = false;
        this.voice.finish();
      }
    }
    this.presence.update(
      current,
      session.review,
      appContext().transform,
      inXR && roomState.ready && !walking,
      interaction.objectDrag,
      performance.now(),
      this.player.head,
      delta,
      (xrSession as {frameRate?:number} | null)?.frameRate ?? 90,
    );
    if (this.panel?.object3D) this.voice.follow(this.panel.object3D, this.player.head);
    const camera = show && !!app.getValue(AppState, 'workspaceCamera');
    const marking = show && !camera && !!app.getValue(AppState, 'workspaceMarking');
    if (!show && app.getValue(AppState, 'workspaceCamera')) app.setValue(AppState, 'workspaceCamera', false);
    if (!show && app.getValue(AppState, 'workspaceMarking')) app.setValue(AppState, 'workspaceMarking', false);
    if (interaction.gripPanel && interaction.gripPanel === this.panel?.object3D && this.keyboard?.isVisible)
      this.keyboard.blur();
    if (this.following && interaction.gripPanel === this.panel?.object3D) this.setFollowing(false);
    this.syncFollower(this.following && show && !marking && !camera);
    this.keepWithYou(show && !marking && !camera, delta);
    if (show !== this.open) {
      this.open = show;
      if (!show) {this.setOptions(false);this.setRoomMode(false);}
      setPanelActive(this.panel, show && !marking && !camera);
      if (show) {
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
      this.keyboard?.setEnabled(!marking && !camera && !this.request.busy && !this.voice.busy);
      this.marking = marking;
      this.markings.clearTrace();
      setPanelActive(this.panel, show && !marking && !camera);
    }
    if (camera !== this.photoCamera.mode) {
      this.keyboard?.setEnabled(!marking && !camera && !this.request.busy && !this.voice.busy);
      this.photoCamera.mode = camera;
      this.photoCamera.resetShutter();
      setPanelActive(this.panel, show && !marking && !camera);
      if (!camera) this.photoCamera.stopPreview();
      if (!camera && show) {
        this.replacing=undefined;
        this.photoCamera.abortShot();
        this.paintPhotos();
        this.say('Camera cancelled.');
      }
    }
    if (app.getValue(AppState, 'workspaceClearMarks')) {
      app.setValue(AppState, 'workspaceClearMarks', false);
      this.markings.clear();
    }
    if (!camera || !show) {
      if(this.cameraBounds.root.visible)this.cameraBounds.hide();
      if(this.depthField.points.visible)this.depthField.hide();
    }
    if (app.getValue(AppState, 'workspacePhotoCount') !== this.attachments.photos.length)
      app.setValue(AppState, 'workspacePhotoCount', this.attachments.photos.length);
    if (app.getValue(AppState, 'workspaceMarkCount') !== this.markings.marks.length)
      app.setValue(AppState, 'workspaceMarkCount', this.markings.marks.length);
    this.markings.show(!walking && !camera && inXR && roomState.ready);
    const measurement=this.markings.preview;
    const sizing=inXR&&app.getValue(AppState,'tool')===Tool.Size&&measurement.bounds;
    const showing=(show||sizing)&&!camera&&roomState.ready&&!app.getValue(AppState,'settingsOpen');
    const xr=this.world.renderer.xr;
    measurement.update(showing,marking&&this.markings.adjusting,this.player.head,
      inXR?xr.getFrame():undefined,inXR?xr.getReferenceSpace():undefined);
    this.checkOutline(showing&&!marking&&!this.request.busy&&!this.voice.busy&&!session.review.activeProposal);
    if(this.measurementRevision!==measurement.revision){
      this.measurementRevision=measurement.revision;
      if(this.noteRevision!==measurement.revision)this.roomNote='';
      this.doc?.getElementById('ai-measurement')?.setProperties({display:measurement.available?'flex':'none'});
      this.doc?.getElementById('ai-recall')?.setProperties({display:measurement.available>1||!measurement.active?'flex':'none'});
      this.doc?.getElementById('ai-adjust')?.setProperties({display:measurement.active?'flex':'none'});
      this.doc?.getElementById('ai-measure-hide')?.setProperties({display:measurement.active?'flex':'none'});
      this.doc?.getElementById('ai-measure-undo')?.setProperties({display:measurement.changed?'flex':'none'});
      const title=measurement.subject??(measurement.count+' span'+(measurement.count===1?'':'s'));
      this.setText('ai-measurement-label',measurement.active?title+(measurement.changed?' - adjusted':measurement.refined?' - refined':measurement.recognized?' - recognized':' - estimate'):'Recent measurements');
    }
    this.voice.paintMeter(this.doc);
    if (!show) return;
    if (camera) return;
    if(this.roomMode&&session.review.activeProposal)this.setRoomMode(false);
    if(this.roomMode)this.paintRoom();
    const reviewKey = session.review.activeProposal ? session.review.previewCompareMode : '';
    const move = singleFurnitureMove(session.review.selectedProposal);
    const reviewDisplay = reviewKey + (move ? ':move' : '');
    if (reviewDisplay !== this.reviewKey) {
      this.reviewKey = reviewDisplay;
      this.setText('ai-close-label', move ? 'Adjust in room' : reviewKey ? 'See it in the room' : 'Done');
      this.setText('ai-review-view', reviewKey === 'before' ? 'Original' : 'Proposed move');
      this.doc?.getElementById('ai-review-view')?.setProperties({display: move ? 'flex' : 'none'});
      this.doc?.getElementById('ai-review')?.setProperties({ display: reviewKey ? 'flex' : 'none' });
      this.setText('ai-proposal-compare-label', reviewKey === 'before' ? 'Show after' : 'Show before');
    }
    const count = session.review.changeCount,
      kept = session.review.keptCount;
    const countKey = count ? kept + ':' + count + (move ? ':move' : '') : '';
    if (countKey !== this.reviewCountKey) {
      this.reviewCountKey = countKey;
      this.setText('ai-proposal-apply-label', move ? 'Apply move' : applyLabel(kept, count));
      this.doc?.getElementById('ai-proposal-apply')?.setProperties({ disabled: !kept });
    }
    if (this.shownBrief !== current.designBrief) {
      this.shownBrief = current.designBrief;
      this.setText(
        'ai-brief-label',
        current.designBrief
          ? 'Edit design brief'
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
    if (undo !== this.undoAvailable || redo !== this.redoAvailable)
      for (const id of ['ai-proposal-undo', 'ai-proposal-redo'])
        this.doc?.getElementById(id)?.setProperties({ display: undo || redo ? 'flex' : 'none' });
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
    if (this.pendingAsk && !this.busy) {
      const request = this.pendingAsk;
      this.pendingAsk = '';
      void this.send(app, request);
    }
    if (
      this.starterPlan !== session.review.effectivePlan(current) ||
      id !== this.selectedId ||
      kind !== this.selectedKind ||
      this.paintedMarks !== this.markings.marks.length ||
      this.paintedPhotoCount !== this.attachments.photos.length ||
      this.paintedFileCount !== this.attachments.files.length
    ) {
      this.starterPlan = session.review.effectivePlan(current);
      this.selectedId = id;
      this.selectedKind = kind;
      this.paintedMarks = this.markings.marks.length;
      this.paintedPhotoCount = this.attachments.photos.length;
      this.paintedFileCount = this.attachments.files.length;
      this.starters = startersFor(this.starterPlan, kind, id, this.paintedPhotoCount, this.paintedFileCount, this.paintedMarks);
      this.setText('ai-empty-title', this.starters.title);
      for (let i=0; i<3; i++) this.setText('ai-starter-' + i, this.starters.actions[i]);
      const context: string[] = [];
      if (id && kind !== 'none')
        context.push(
          'Selected ' + (this.starterPlan.fixtures.find(f => f.id === id)?.label || this.starterPlan.fixtures.find(f => f.id === id)?.category || kind),
        );
      if (this.markings.marks.length)
        context.push(this.markings.marks.length + (this.markings.marks.length === 1 ? ' mark' : ' marks'));
      if (this.attachments.photos.length)
        context.push(this.attachments.photos.length + (this.attachments.photos.length === 1 ? ' photo' : ' photos'));
      if (this.attachments.files.length)
        context.push(this.attachments.files.length + (this.attachments.files.length === 1 ? ' file' : ' files'));
      this.setText('ai-context', context.join(' / ') || 'Current plan');
      this.doc?.getElementById('ai-clear')?.setProperties({ display: this.markings.marks.length ? 'flex' : 'none' });
    }
  }

  private updateCamera({ app,dimensionHud }: ToolContext): void {
    this.depthField.update(this.world.renderer,performance.now());
    this.cameraBounds.update(this.queries.meshes.entities,this.queries.planes.entities,this.player.head,dimensionHud,this.photoCamera.busy,this.depthField.points.visible);
    if(this.cameraBounds.root.visible&&surfaceProbe.hit&&roomState.ready)
      this.cameraHits.add(surfaceProbe.p,roomState.alignmentEpoch,performance.now());
    const session = this.world.renderer.xr.getSession();
    // Cancel may run in the same release frame as the camera tool. Never
    // interpret that release as a new shutter after the camera was closed.
    if (
      this.photoCamera.update(this.player.head, this.input.xr, session) &&
      app.getValue(AppState, 'workspaceCamera')
    )
      void this.capturePhoto(app);
  }

  /** Point and talk: the next press picks what you ask about, then it listens. */
  private pointing = false;
  private beginMark(app: Entity,adjust=false): void {
    if (this.request.busy || this.voice.busy || app.getValue(AppState, 'workspaceCamera')) return;
    this.keyboard?.blur();
    this.markings.clearTrace();
    this.markings.adjusting=adjust&&this.markings.preview.active;
    app.setValue(AppState, 'workspaceMarking', true);
    if(this.markings.adjusting)return say(app,'Drag a dot to a real surface. Green shows edits. Raise your wrist to finish.');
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
    this.setText('ai-follow-label', enabled ? 'Stay in view: on' : 'Stay in view: off');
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

  private readonly companion = new PanelCompanion();
  private onScreen = false;

  /**
   * The window is always where you are: each time it appears (opened, or back from marking or the camera)
   * and after you walk away from it. Within reach it stays where you put it.
   */
  private keepWithYou(onScreen: boolean, delta: number): void {
    const panel = this.panel?.object3D;
    const appeared = onScreen && !this.onScreen;
    this.onScreen = onScreen;
    if (!panel || !onScreen) return this.companion.reset();
    if (this.following || interaction.gripPanel === panel) return this.companion.reset();
    const left = this.companion.leftBehind(panel, this.player.head, delta);
    if (appeared ? this.placed && !isPanelOutOfRange(panel, this.player.head) : !left) return;
    this.placed = true;
    this.companion.reset();
    this.keyboard?.blur();
    this.place();
  }

  private place(): void {
    const object = this.panel?.object3D;
    if (!object) return;
    if (this.roomMode) this.placeRoom();
    else placePanelInFront(object, this.player.head, WORKSPACE_PLACEMENT);
  }

  /**
   * The panel's own status line, under the thread. An error shows in red,
   * buzzes and also reaches the wrist status, as say() does for tools.
   */
  private say(text: string, kind: 'info' | 'error' = 'info'): void {
    this.setText('ai-status', text);
    this.roomStatus=text;
    if (kind !== this.statusKind) {
      this.statusKind = kind;
      this.doc?.getElementById('ai-status')?.setProperties({ color: kind === 'error' ? PALETTE.danger : PALETTE.muted });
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
    const busy = this.request.busy;
    const recording = this.voice.busy;
    this.setText('ai-voice-label', this.voiceReplies ? 'Read aloud on' : 'Read aloud off');
    this.doc?.getElementById('ai-voice-mute')?.setProperties({ display: this.voiceReplies ? 'none' : 'flex' });
    this.doc?.getElementById('ai-voice-unmute')?.setProperties({ display: this.voiceReplies ? 'flex' : 'none' });
    const config = loadAIConfig();
        this.doc
      ?.getElementById('ai-speak')
      ?.setProperties({ display: live && canSpeak(config) && !recording && !busy ? 'flex' : 'none' });
    this.doc?.getElementById('ai-point')?.setProperties({ display: live && canSpeak(config) && !recording && !busy ? 'flex' : 'none' });
    this.doc
      ?.getElementById('ai-voice-send')
      ?.setProperties({ display: recording && !this.voice.transcribing ? 'flex' : 'none' });
    this.doc?.getElementById('ai-voice-cancel')?.setProperties({ display: recording ? 'flex' : 'none' });
    this.doc?.getElementById('ai-starters')?.setProperties({ display: live ? 'flex' : 'none' });
    this.setText('ai-empty-hint', live
      ? interaction.rightIsHand
        ? 'Describe any item and it gets built, like "a walnut bar with a brass rail". Or add a photo of one to copy.'
        : 'Describe any item and it gets built, like "a walnut bar with a brass rail". Or add a photo of one to copy. Shortcut: point at something, hold left Y and talk.'
      : 'Local demo. Choose Preview demo below, or connect a provider in AI Setup.');
    this.doc?.getElementById('ai-demo')?.setProperties({ display: live ? 'none' : 'flex' });
    this.doc?.getElementById('ai-new-chat')?.setProperties({ display: this.chat?.hasMessages ? 'flex' : 'none' });
    this.paintRetry(live);
    this.doc
      ?.getElementById('ai-stop')
      ?.setProperties({ display: busy || this.voice.playback.active ? 'flex' : 'none' });
    this.doc?.getElementById('ai-transcript')?.setProperties({ disabled: busy || recording });
    this.updateDraftClear();
    this.doc?.getElementById('ai-mark')?.setProperties({ disabled: busy || recording });
    this.keyboard?.setEnabled(!busy && !recording && !this.marking && !this.photoCamera.mode);
    this.paintPhotos();
    this.doc?.getElementById<UIKit.Text>('ai-transcript-label')?.setProperties({
      text: recording
        ? this.voice.transcribing
          ? 'Transcribing...'
          : 'Listening...'
        : busy
          ? 'Request sent'
          : headsetText(this.transcript) || 'Type or dictate a request',
      color: busy ? PALETTE.muted : PALETTE.ink,
    });
  }

  private setProgress(stage: AIProgress): void {
    this.request.setStage(stage);
    this.renderProgress();
  }

  private renderProgress(): void {
    const seconds = this.request.tick();
    if (seconds === null || !this.request.progress) return;
    const stage = PROGRESS[this.request.progress];
    this.chat?.updateThought(stage, seconds);

  }

  private cancelAIRequest(): void {
    this.voice.playback.stop();
    this.chat?.popPendingTurn(this.request.cancel());
    this.restorePendingDraft();
    this.refreshChatControls(isLiveAI(loadAIConfig()));
  }

  private restorePendingDraft(): void {
    const draft = this.pendingDraft;
    if (!draft) return;
    this.pendingDraft = null;
    this.attachments.restore();
    this.keyboard?.write(draft.text);
    this.updateTranscript(draft.text);
    saveWorkspacePreferences({ draft: draft.text });
    this.loadedDraft = draft.text;
    this.paintPhotos();
  }

  private takePendingDraft(text: string): { text: string } & AttachmentSet {
    const pending = { text, ...this.attachments.take() };
    this.pendingDraft = { text };
    this.paintPhotos();
    return pending;
  }

  private disposePendingDraft(): void {
    this.pendingDraft = null;
    this.attachments.disposeTaken();
  }

  private updateTranscript(value: string): void {
    if (this.transcript === value) return;
    if (this.retryDraft !== null && value !== this.retryDraft) {
      this.retryDraft = null;
      this.paintRetry(isLiveAI(loadAIConfig()));
    }
    if(!value)this.retakeHint='';
    this.transcript = value;
    this.paintQuickActions();
    this.keyboard?.write(value);
    this.updateDraftClear();
    // Keep the most recent text in view even for drafts longer than the composer.
    const characters = Array.from(value);
    const preview = characters.length > 340 ? '...' + characters.slice(-340).join('') : value;
    this.setText('ai-transcript-label', headsetText(preview) || 'Type or dictate a request');
  }

  private paintRetry(live: boolean): void {
    const available = !this.request.busy && !this.voice.busy && !this.voice.playback.active;
    const retry = available && live && this.retryDraft !== null;
    this.doc?.getElementById('ai-send')?.setProperties({ display: available && !retry ? 'flex' : 'none' });
    this.doc?.getElementById('ai-retry')?.setProperties({ display: retry ? 'flex' : 'none' });
  }

  private updateDraftClear(): void {
    this.doc
      ?.getElementById('ai-draft-clear')
      ?.setProperties({ display: this.transcript && !this.request.busy && !this.voice.busy ? 'flex' : 'none' });
  }

  private editMessage(text: string): void {
    if (!this.open || this.marking || this.request.busy || this.voice.busy) return;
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
    this.setOptions(false);
    this.presence.clearFocus();
    this.cancelAIRequest();
    this.cancelVoice();
    this.request.forget();
    clearDebugReply();
    newChat();
    this.conversation.reset();
    this.passiveSelection = null;
    this.lastSubject = null;
    this.markings.clear();
    this.markings.preview.reset();
    this.retakeHint='';
    this.retryDraft = null;
    this.cancelCamera();
    this.clearPhotos();
    this.clearTranscript();
    this.chat?.clear();
    this.refreshChatControls(isLiveAI(loadAIConfig()));
    this.say('');
  }

  private captureViewer(): AIViewer {
    const { session } = appContext();
    const visible = session.review.effectivePlan(session.store.plan);
    const head = this.player.head;
    const orientation = head.getWorldQuaternion(new Quaternion());
    const gaze = {
      origin: head.getWorldPosition(new Vector3()),
      dir: new Vector3(0, 0, -1).applyQuaternion(orientation),
    };
    const heading = new Euler().setFromQuaternion(orientation, 'YXZ').y;
    return buildViewerContext(visible, appContext().transform, gaze, {
      x: -Math.sin(heading),
      y: 0,
      z: -Math.cos(heading),
    });
  }

  private async send(app: Entity, starter?: string, here?: RoomQuestion): Promise<void> {
    if (this.attachments.loading) return this.say('Wait for attachments to finish loading.');
    if (this.request.busy || this.voice.busy || this.photoCamera.busy) return;
    this.voice.playback.stop();
    const config = loadAIConfig();
    const live = isLiveAI(config);
    this.refreshChatControls(live);

    const draft = starter ?? this.transcript;
    const prompt = redactAISecrets(draft.trim());
    if (!prompt) return this.say(live ? 'Enter a request first.' : 'Enter a request first, or try the demo.');
    this.keyboard?.blur();
    this.retryDraft = null;
    const userMessage = this.chat?.append('user', prompt, this.attachments.photos.length, this.attachments.files.length);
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
    const fromInspector = !!this.inspectorSelection;
    const kind = here ? here.selection?.kind : this.inspectorSelection?.kind ?? app.getValue(AppState, 'selectedKind');
    const id = here ? here.selection?.id : this.inspectorSelection?.id ?? app.getValue(AppState, 'selectedId');
    this.inspectorSelection = undefined;
    const marks = structuredClone(this.markings.marks);
    const visible = review.effectivePlan(base);
    const selection = kind && kind !== 'none' && kind !== 'floor' && id ? {kind,id} : null;
    const automatic = !!here?.pointId && marks.length===1 && marks[0].id===here.pointId;
    const passive = !here && !fromInspector && !!selection && selection.id===this.passiveSelection?.id &&
      selection.kind===this.passiveSelection.kind;
    const viewer = here?.viewer ?? this.captureViewer();
    this.presence.clearFocus();
    this.retakeHint='';
    const request = this.request.start(session, userMessage);
    const pending = this.takePendingDraft(draft);
    const measurements: string[] = [];
    const startedAt = performance.now();
    let logQuestion: ((outcome: { reply: string } | { error: string }) => Exchange) | undefined;
    let logged: Exchange | undefined;
    this.clearTranscript();
    this.refreshChatControls(true);
    this.say('');
    this.chat?.beginAssistantTurn();
    this.setProgress('prepare');
    const voiceMode = this.voiceReplies;
    let openCamera = false;
    let drafted = false;
    try {
      const detectedObjects=this.headSurfaces.detectedObjects(this.queries.meshes.entities,appContext().transform,this.queries.planes.entities,viewer?.position);
      const editor=editTarget();
      const side=review.previewCompareMode, fade=review.comparisonFade;
      const requestEpoch=roomState.alignmentEpoch;
      const tools=new PlannerTurn({plan:base,marks,viewer,detectedObjects,photos:pending.photos,epoch:roomState.alignmentEpoch},review,
        editor.recentPreviewEdits(),this.conversation.choices(session));
      tools.onDraft=(shape,frame)=>{
        if(!this.request.current(request)||!roomState.ready||requestEpoch!==roomState.alignmentEpoch)return;
        this.markings.preview.set(shape,frame,true);
        drafted=true;
      };
      const asked=pending.photos;
      if (asked.length) logQuestion = outcome => recordExchange({ at: new Date().toISOString(), model: config.model, setting: config.thinking ?? 'quick',
        question: prompt, seconds: Math.round((performance.now() - startedAt) / 100) / 10,
        answeredBy: tools.answeredBy, tools: tools.calls, thinking: tools.thinking, frames: asked.map(p => p.frame), ...outcome });
      const result=await aiService.ask({
        tools,
        visibleMeasurement: this.markings.preview.context(),
        lastSubject:validSubject(visible,this.lastSubject),
        passiveSelection:passive,
        askHere: !!here && (!marks.length || automatic),
        config,
        voiceMode,
        plan: base,
        marks,
        selection,
        prompt,
        viewer,
        hasCapture: !!captureService.current?.meta.hasSplat && !!captureService.current?.meta.pose && roomState.ready,
        detectedObjects,
        history: this.request.history,
        olderHistory: this.request.olderHistory,
        activeProposal: proposal,
        previousProposalOutcome: review.outcome,
        adjustedPreviewPlan,
        photos: pending.photos,
        files: pending.files,
        signal: request.signal,
        onThought: (full, preview) => {
          if (this.request.current(request))
            this.chat?.updateThought(PROGRESS[this.request.progress ?? 'waiting'], this.request.shown, full, preview);
        },
        onProgress: (stage) => {
          if (!this.request.current(request)) return;
          if (['probeSurface','measureLandmarks','runCode','inspectPhotoRegion','inspectObject','measurePhoto','measureBetween','measure'].includes(stage))
            measurements.push(stage);
          this.setProgress(stage);
        },
      });
      logged = logQuestion?.({ reply: result.reply });
      if (!this.request.current(request)) return;
      if(tools.used&&pending.photos.some(p=>!!p.frame||!!p.context?.pointerHit)&&(!roomState.ready||roomState.alignmentEpoch!==requestEpoch))
        throw Error('Room alignment changed. Retake the spatial photo.');
      const beforeReply = review.activeProposal;
      if (tools.used && (session.store.plan!==base || review.previewCompareMode!==side ||
          review.comparisonFade!==fade || !review.matchesRequest(base,requestState))) {
        throw Error('The plan or preview changed. Your edits were preserved.');
      }
      // A rejected shot must not replace the last valid outline or enter
      // model history as a completed measurement. Keep the question editable.
      if((result.retake||(result.action==='openCamera'&&pending.photos.length===1&&!pending.files.length&&
        !tools.preview&&!result.surface&&!result.proposal&&!tools.edited&&!proposal&&!result.issue))){
        this.chat?.finishAssistantTurn(result.reply,this.request.seconds);
        this.disposePendingDraft();
        this.updateTranscript(draft);
        saveWorkspacePreferences({draft});
        this.loadedDraft=draft;
        this.retakeHint=cardNote(result.reply,140)||'Leave room on all sides.';
        this.paintPhotos();
        this.say(result.reply);
        if(this.open)this.setRoomMode(true);
        else statusBus.confirm(result.reply,performance.now());
        if(voiceMode)void this.voice.playback.play(config,result.reply);
        return;
      }
      if (tools.pending) {
        const before = review.effectivePlan(base);
        if (!editor.publishPreview(tools.pending, requestState, fade))
          throw Error('The preview changed. Your edits were preserved.');
        const after = review.effectivePlan(base);
        syncFurnitureSelection(app, before, after);
        if (after.hiddenRegions.some(region => !before.hiddenRegions.some(previous => previous.id === region.id)))
          app.setValue(AppState, 'showHiddenRegions', true);
      }
      const response = this.finishAIReply(session, result, tools.pending ? review.requestState(base) : requestState,
        pending.photos.length, measurements.concat(tools.regionChecks), here);
      if (tools.edited && tools.swatches && review.isCurrent(base))
        this.conversation.remember(session,tools.swatches);
      this.passiveSelection = here || fromInspector ? null : selection;
      this.request.remember(prompt, response);
      const focus = result.focus;
      const current = review.effectivePlan(session.store.plan);
      this.lastSubject = null;
      if (!result.issue && !result.warnings?.length && (!result.proposal || review.activeProposal !== beforeReply && review.isCurrent(session.store.plan))) {
        if (focus?.length === 1) {
          const {kind,id} = focus[0];
          this.lastSubject = validSubject(current, {kind, id:review.resolveReference(kind,id)});
        } else if (!focus?.length) {
          this.lastSubject = result.proposal ? singlePreviewSubject(current,review) : validSubject(current,selection);
        }
      }
      if(!result.issue&&!result.warnings?.length&&roomState.ready&&requestEpoch===roomState.alignmentEpoch){
        if(tools.preview||pending.photos.length){this.markings.preview.set(tools.preview,tools.previewFrame);drafted=false;}
        if(tools.preview&&!result.proposal){
          this.noteRevision=this.markings.preview.revision;
          this.roomNote=result.measurementNote??'';
          this.say(this.roomNote||'Adjust a corner or save the measured lines.');
          if(this.roomMode)this.placeRoom();
          else if(result.measurementNote!==undefined&&this.open&&!here&&!review.activeProposal)this.setRoomMode(true);
        }else if(this.roomMode&&!here)this.setRoomMode(false);
      }
      this.disposePendingDraft();
      this.paintPhotos();
      openCamera = result.action === 'openCamera';
      if(openCamera&&!pending.photos.length&&!pending.files.length&&!result.proposal){
        this.updateTranscript(draft);
        saveWorkspacePreferences({draft});
        this.loadedDraft=draft;
      }
      if (voiceMode && this.voiceReplies) void this.voice.playback.play(config, response);
    } catch (error) {
      const failure = error instanceof Error ? error.message : 'Failed';
      if (logged) logged.error = failure;
      else logQuestion?.({ error: failure });
      if (this.request.current(request)) {
        this.chat?.popPendingTurn(this.request.message);
        this.restorePendingDraft();
        this.retryDraft = this.transcript;
        const reason =
          error instanceof Error ? redactAISecrets(error.message) : 'The AI request could not be completed.';
        this.say('Could not send: ' + reason + ' Retry or edit your message.', 'error');
      }
    } finally {
      // A draft that never became an answer does not stay in the room.
      if (drafted) this.markings.preview.set();
      if (this.request.end(request)) {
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
    photos = 0,
    measurements: readonly string[] = [],
    asked?: RoomQuestion,
  ): string {
    const { store, review } = session;
    let artifact = result.proposal;
    let warning = '';
    if ((result.proposal || result.surface) && !review.matchesRequest(store.plan, requestState)) {
      warning =
        'The preview changed while AI was thinking. Your edits are preserved; apply or discard the preview before trying the saved reply.';
    }
    if (result.proposal && !warning) {
      try {
        const before = review.effectivePlan(store.plan);
        review.propose(store.plan, result.proposal);
        artifact = review.activeProposal!;
        const app = this.queries?.app.entities.values().next().value;
        if (app) {
          syncFurnitureSelection(app, before, review.effectivePlan(store.plan));
          if (result.proposal.changes.some(change => change.kind === 'hideRealRegion' || change.kind === 'relocateFixture'))
            app.setValue(AppState, 'showHiddenRegions', true);
        }
      } catch {
        warning = 'The plan changed while AI was thinking; tap Preview in room or ask again.';
      }
    }
    // What the answer is about, and what the plan check flags, pointed out in the room.
    const flagged = (result.warningFixtures ?? []).map((id) => ({ kind: 'fixture' as const, id, label: 'Check' }));
    if (!warning && (result.proposal || (store.plan === requestState.base && review.matchesRequest(store.plan,requestState)))) {
      const shown = review.effectivePlan(store.plan);
      const focus = (result.focus ?? []).map(f => result.proposal
        ? {...f,id:review.resolveReference(f.kind,f.id)} : f);
      const targets = [...flagged,...focus.filter(f=>!flagged.some(x=>x.kind===f.kind && x.id===f.id))];
      if (!targets.length && result.proposal) {
        const subject = singlePreviewSubject(shown,review);
        if (subject?.kind==='fixture') targets.push({...subject,label:'Suggested placement'});
      }
      if (targets.length) this.presence.setFocus(targets,shown);
    }
    const check = result.warnings?.length ? `Check: ${result.warnings.join(' ')}` : '';
    const removal = result.proposal?.changes.some(c => c.kind === 'hideRealRegion' || c.kind === 'relocateFixture')
      ? 'Visual removal only. Physical objects remain in place.' : '';
    const reply = result.issue || [check, removal, result.reply].filter(Boolean).join('\n\n');
    this.chat?.finishAssistantTurn(
      reply,
      this.request.seconds,
      artifact,
      !warning && result.proposal ? review.previewPlan?.materials : store.plan.materials,
    );
    recordDebugReply(reply, photos, measurements);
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
          this.showSurface(snapshot, binding, asked ? cardNote(reply) : undefined);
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
    if (asked && warning) statusBus.error(warning, performance.now());
    if (asked && !warning) {
      // Problems lead, so they survive the card's length limit.
      const note = cardNote(reply);
      const binding = { owner: review.isCurrent(store.plan) ? review.activeProposal : null };
      if (!result.surface) {
        const focus = result.focus?.map((f) => ({ kind: f.kind, id: review.resolveReference(f.kind, f.id) }));
        this.showSurface(
          answerSurface(
            { proposal: result.proposal && binding.owner ? binding.owner : undefined, focus, camera: result.action === 'openCamera' },
            asked.pointed,
          ),
          binding,
          note,
        );
      }
    }
    this.say(
      warning ||
        (result.proposal?.changes.some((c) => c.kind === 'hideRealRegion' || c.kind === 'relocateFixture')
          ? !alignedCapture()
            ? NO_SCAN_HINT
            : 'Review visual removal. Physical objects remain.'
          : result.proposal
            ? 'Review the proposed changes below'
            : ''),
    );
    return warning || reply;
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
            const message = this.conversation.swatch(session, editTarget(), action);
            this.lastSubject = 'id' in action.target ? validSubject(review.previewPlan ?? store.plan,action.target) : null;
            this.passiveSelection = {kind:app.getValue(AppState,'selectedKind') ?? '',id:app.getValue(AppState,'selectedId') ?? ''};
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
            if (action.bind.kind==='fixture') {
              this.lastSubject = validSubject(review.previewPlan ?? store.plan,action.bind);
              this.passiveSelection = {kind:app.getValue(AppState,'selectedKind') ?? '',id:app.getValue(AppState,'selectedId') ?? ''};
            }
            binding.owner = review.activeProposal;
            if (action.bind.kind === 'hidden-region') app.setValue(AppState, 'showHiddenRegions', true);
            return message;
          }
          if (action.kind === 'toggleProposalChange') {
            if (!binding.owner || review.activeProposal !== binding.owner) return 'No matching active proposal.';
            const index = action.changeIndex;
            const before = review.keptCount;
            const previous = review.previewPlan;
            const target = review.changeTarget(index);
            editTarget().toggleChange(index, action.checked);
            const kept = review.includesChange(index);
            const resolved = target ?? review.changeTarget(index);
            if (previous && review.previewPlan && previous !== review.previewPlan && resolved)
              this.presence.showDecision(store.plan,previous,review.previewPlan,resolved,kept,performance.now());
            const extra = Math.abs(before - review.keptCount) - 1;
            const actionText = kept ? 'Kept' : 'Dropped';
            return actionText + ' change ' + (index+1) +
              (extra>0 ? ' and '+extra+' related '+(extra===1 ? 'change' : 'changes') : '') +
              '. ' + review.keptCount + ' of ' + review.changeCount + ' changes kept.';
          }
          if (action.kind === 'applyProposal' || action.kind === 'discardProposal') {
            if (!binding.owner || review.activeProposal !== binding.owner) return 'No matching active preview.';
            const message = runProposalAction(app, action.kind === 'applyProposal' ? 'apply' : 'discard');
            if (!review.activeProposal) binding.owner = null;
            return message ?? undefined;
          }
          if (action.kind === 'sendPrompt') {
            if (this.busy) return 'Finish the current request first.';
            if (resolved.anchor.kind === 'element')
              this.inspectorSelection = { kind: resolved.anchor.targetKind, id: resolved.anchor.id };
            void this.send(app, action.prompt);
            return 'Thinking...';
          }
          if (action.kind === 'openChat') {
            app.setValue(AppState, 'workspaceOpen', true);
            app.setValue(AppState, 'tool', Tool.Workspace);
            this.setRoomMode(false);
            system.dismiss();
            return;
          }
          if (action.kind === 'openCamera') {
            if (!workspacePreferences().camera) return 'Enable Camera in headset Settings first.';
            if (
              this.request.busy ||
              this.voice.busy ||
              this.photoCamera.busy ||
              app.getValue(AppState, 'workspaceMarking')
            )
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
    this.voice.cancel();
    this.inspectorSelection = undefined;
    this.refreshChatControls(isLiveAI(loadAIConfig()));
  }

  private async speak(_app: Entity): Promise<void> {
    if (this.busy) return;
    const config = loadAIConfig();
    if (!isLiveAI(config)) return this.say('Connect a live AI provider in AI Setup to dictate.');
    if (!canSpeak(config))
      return this.say('Set a transcription model in AI Setup to dictate.');
    this.keyboard?.blur();
    const listening = this.voice.listen(config, false, () => {
      this.refreshChatControls(true);
      this.say('Transcribing...');
    }, false, () => this.say('Listening another way. Please say that again.'));
    this.refreshChatControls(true);
    this.say('Listening. Pause when finished.');
    try {
      const text = await listening;
      if (text === null) return;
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
      this.say(
        error instanceof Error && error.name === 'NotAllowedError'
          ? 'Microphone permission denied. Enable it or type your request.'
          : 'Could not record or transcribe. Check microphone permission and the speech model in AI Setup.',
        'error',
      );
    } finally {
      if (!this.voice.busy) this.refreshChatControls(true);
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
    if (this.busy) return say(app, 'Finish the current request first.', 'error');
    const config = loadAIConfig();
    if (!isLiveAI(config)) return say(app, 'Connect a live AI provider in AI Setup to ask by voice.', 'error');
    if (typed === undefined && !canSpeak(config))
      return say(app, 'Set a transcription model in AI Setup to ask by voice.', 'error');
    this.voice.playback.unlock();
    // Ask here needs its focus marker and answer card back.
    if (app.getValue(AppState, 'tool') === Tool.Walkthrough) app.setValue(AppState, 'tool', Tool.Select);
    // What the right hand points at; with the hand on the wrist button, where you look.
    const aim = interaction.roomPointerActive ? interaction.ray : this.gazeRay();
    const { session } = appContext();
    const visible = session.review.effectivePlan(session.store.plan);
    const epoch = roomState.alignmentEpoch;
    const viewer = this.captureViewer();
    const target = this.markings.markAtRay(app, aim);
    const mark = target?.mark;
    const pointed = mark ? { x: mark.x, y: mark.y, z: mark.z } : null;

    this.askHeld = hold;
    // Typed text needs no recording; busy until it is sent.
    const listening =
      typed === undefined
        ? this.voice.listen(config, hold, () => say(app, 'Transcribing...'), true,
            () => say(app, 'Listening another way. Please say that again.'))
        : Promise.resolve(typed.trim());
    this.refreshChatControls(true);

    feedback.emit('tap', 'left');
    if (typed === undefined) say(app, hold ? 'Listening. Let go of Y to send.' : 'Listening. Pause when finished.');
    try {
      const text = await listening;
      if (text === null) return;

      if (!text) return say(app, "Didn't catch that. Try again.", 'error');
      say(app, `"${text}"`);
      if (!roomState.ready || epoch !== roomState.alignmentEpoch || session !== appContext().session ||
          visible !== session.review.effectivePlan(session.store.plan)) {
        return say(app, 'The room changed while listening. Point again and repeat your request.', 'error');
      }
      await this.send(app, text, { viewer, pointed, selection: target?.selection ?? null, pointId: mark?.id });
    } catch (error) {
      say(
        app,
        error instanceof Error && error.name === 'NotAllowedError'
          ? 'Microphone permission denied. Enable it in the browser to ask by voice.'
          : 'Could not record or transcribe. Check the microphone and the speech model in AI Setup.',
        'error',
      );
    } finally {

      this.askHeld = false;
      if (mark) this.markings.remove(mark.id);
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

  /** Ask AI on an item's panel. The selection stays, so the suggestions and the question are about it. */
  /** Asked from a button elsewhere: sent as soon as the panel is up. */
  private pendingAsk = '';
  /** Open Ask AI and send this at once, about what is selected. */
  askNow(app: Entity, request: string): void {
    if (this.busy) return say(app, 'Finish the current request first.');
    this.openFromInspector(app);
    this.pendingAsk = request;
  }
  openFromInspector(app: Entity, start = ''): void {
    if (this.busy) return say(app, 'Finish the current request first.');
    // The start of a sentence for you to finish, unless you were already writing one.
    if (start && !workspacePreferences().draft.trim()) saveWorkspacePreferences({ draft: start });
    app.setValue(AppState, 'workspaceOpen', true);
    app.setValue(AppState, 'tool', Tool.Workspace);
  }
  private closeWorkspace(app: Entity): void {
    app.setValue(AppState, 'workspaceOpen', false);
    app.setValue(AppState, 'workspaceMarking', false);
    app.setValue(AppState, 'workspaceCamera', false);
    this.inspectorSelection = undefined;
    const { review, store } = appContext().session;
    if (review.isCurrent(store.plan) && singleFurnitureMove(review.selectedProposal)) {
      if (review.previewCompareMode === 'before') runProposalAction(app, 'compare');
      app.setValue(AppState, 'tool', Tool.Select);
      say(app, 'Drag the proposed furniture to adjust it. Use your wrist to compare or apply.');
    } else if (review.isCurrent(store.plan)) viewProposalInRoom(app);
    else app.setValue(AppState, 'tool', Tool.Select);
  }
  private editBrief(): void {
    const anchor = this.panel?.object3D;
    if (!anchor || !this.keyboard || this.closeBrief || this.request.busy || this.voice.busy) return;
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

  private roomMode=false;
  private roomStatus='';
  private roomNote='';
  private noteRevision=-1;
  private retakeHint='';
  private replacing?:AttachmentSet['photos'][number];
  private roomKey='';
  private setRoomMode(enabled:boolean){
    if(enabled===this.roomMode)return;
    this.keyboard?.blur();
    this.setOptions(false);
    this.roomMode=enabled;
    this.doc?.getElementById('ai-body')?.setProperties({display:enabled?'none':'flex'});
    this.doc?.getElementById('ai-room-panel')?.setProperties({display:enabled?'flex':'none'});
    this.setCompact(this.compact);
    this.roomKey='';
    if(enabled){
      this.setFollowing(false);
      this.paintRoom();
      this.placeRoom();
    }else if(this.open)this.place();
  }

  private placeRoom(){
    const panel=this.panel?.object3D;
    if(!panel||interaction.gripPanel===panel)return;
    const reading=this.markings.preview.context();
    // Put controls on the emptier side of the view. Stay put during edits.
    let side=1;
    if(reading?.points.length){
      const {position,right}=this.captureViewer();
      const offset=reading.points.reduce((sum,p)=>sum+(p.x-position[0])*right[0]+(p.y-position[1])*right[1],0);
      if(offset>2*reading.points.length)side=-1;
    }
    placePanelInFront(panel,this.player.head,{distance:.88,elevation:-.16,lateral:side*.43});
  }

  private paintQuickActions(){
    const single=this.attachments.photos.length===1&&!this.attachments.files.length&&!this.busy;
    this.doc?.getElementById('ai-photo-measure')?.setProperties({display:single&&!this.transcript.trim()&&isLiveAI(loadAIConfig())?'flex':'none'});
    this.doc?.getElementById('ai-retake')?.setProperties({display:single&&workspacePreferences().camera?'flex':'none'});
  }

  private openRoomCamera(app:Entity){
    if(this.busy)return;
    this.look(app);
    if(app.getValue(AppState,'workspaceCamera'))
      this.replacing=this.attachments.photos.length===1?this.attachments.photos[0]:undefined;
  }

  private submitRoom(app:Entity){
    if(this.busy||this.retakeHint)return;
    const prompt=this.transcript.trim();
    if(!prompt&&this.attachments.photos.length!==1)return;
    this.voice.playback.unlock();
    if(!prompt)this.setRoomMode(true);
    void this.send(app,prompt||'Measure the main object I pointed at in this photo. Give its dimensions in inches.');
  }

  private paintRoom(){
    const preview=this.markings.preview;
    const count=this.attachments.photos.length;
    const busy=this.busy, speaking=this.voice.playback.active, stage=this.request.progress;
    // Update only on transitions, never rebuild the text or geometry per frame.
    const key=[preview.revision,count,this.attachments.files.length,this.transcript,busy,speaking,stage,
      this.voice.transcribing,this.roomNote,this.roomStatus,this.retakeHint,this.statusKind].join('|');
    if(key===this.roomKey)return;
    this.roomKey=key;
    const live=isLiveAI(loadAIConfig()), text=this.transcript.trim(), retry=!!this.retakeHint;
    const reading=preview.context();
    const adjust=!!reading&&!count&&!busy&&!retry&&!text;
    let title='Measure',main='Take a photo to measure',hint='Or open Ask AI to type or say what you need.';
    if(!live){main='Connect a provider';hint='Open AI Setup to use Ask AI.';}
    else if(this.voice.busy){main=this.voice.transcribing?'Transcribing...':'Listening...';hint=this.askHeld?'Release Y to send.':'Pause when you finish speaking.';}
    else if(this.request.busy){main=PROGRESS[stage??'waiting'];hint='You can keep looking around.';}
    else if(this.statusKind==='error'){main='Try again';hint=this.roomStatus;}
    else if(retry){main='Retake photo';hint=this.retakeHint;}
    else if(text||count){
      main=count?(count===1?'Photo ready':count+' photos ready'):'Ready to send';
      hint=text?headsetText(text).slice(0,115):count===1?'Measure this object or ask a question.':'Open Ask AI to review your photos.';
    }else if(reading){
      title=(reading.subject||'Measurement')+(preview.changed?' - Adjusted':' - Estimate');
      main=readingTitle(reading);
      hint=this.roomNote||'Adjust the outline or save the lines to your plan.';
    }else if(this.roomStatus)hint=this.roomStatus;
    this.setText('room-heading',title);
    this.setText('room-reading',main);
    this.setText('room-hint',cardNote(hint,145));
    this.setText('room-camera-label',retry||count===1?'Retake':'Camera');
    this.setText('room-submit',text?'Send':'Measure');
    const buttons:Record<string,boolean>={
      measure:live&&!busy&&!retry&&(!!text||count===1),
      camera:!busy&&count<=1,adjust,save:adjust,hide:adjust,finish:this.voice.busy&&!this.voice.transcribing,
      stop:busy||speaking
    };
    for(const [name,visible] of Object.entries(buttons))
      this.doc?.getElementById('room-'+name)?.setProperties({display:visible?'flex':'none'});
    const panel=this.panel?.object3D;
    if(panel&&interaction.gripPanel!==panel&&isPanelOutOfRange(panel,this.player.head,1.45,47))this.placeRoom();
  }

  private setOptions(open: boolean): void {
    if (this.optionsOpen === open) return;
    this.optionsOpen = open;
    if (!open && this.resetChatUntil) {
      this.resetNewChatButton();
      this.say('');
    }
    this.doc?.getElementById('ai-more')?.setProperties({ variant: open ? 'primary' : 'tertiary' });
    this.doc?.getElementById('ai-options')?.setProperties({ display: open ? 'flex' : 'none' });
    this.resizeThread();
  }

  private resizeThread(): void {
    // Options row plus the 8px body gap. The composer stays at the same height.
    const height = (this.compact ? 352 : 432) - (this.optionsOpen ? 48 : 0);
    this.doc?.getElementById('ai-thread')?.setProperties({ height });
  }

  private setCompact(compact: boolean): void {
    this.compact = compact;
    this.doc?.getElementById('workspace-root')?.setProperties({ width: this.roomMode ? 512 : compact ? 700 : 920 });
    this.resizeThread();
    this.setText('ai-size-label', compact ? 'Wide' : 'Compact');
    this.doc?.getElementById('ai-size-compact')?.setProperties({ display: compact ? 'none' : 'flex' });
    this.doc?.getElementById('ai-size-wide')?.setProperties({ display: compact ? 'flex' : 'none' });
  }

  private async attachFiles(selected: File[]): Promise<void> {
    if (!this.open || this.busy) return;
    const message = await this.attachments.attach(selected, () => this.paintPhotos());
    if (message) this.say(message);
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

  /** Busy with something that a new request, recording or attachment must wait for. */
  private get busy(): boolean {
    return this.request.busy || this.voice.busy || this.photoCamera.busy || this.attachments.loading;
  }

  private paintPhotos(): void {
    this.attachments.paint(this.doc, this.busy);
    this.paintQuickActions();
  }

  private clearPhotos(): void {
    this.pendingDraft = null;
    this.retakeHint='';
    this.attachments.clear();
    this.paintPhotos();
  }

  private cancelCamera(): void {
    this.cameraBounds.hide();
    this.depthField.hide();
    this.replacing=undefined;
    this.photoCamera.cancel();
    this.queries.app.entities.values().next().value?.setValue(AppState, 'workspaceCamera', false);
  }

  private look(app: Entity): void {
    if (!workspacePreferences().camera) {
      const message = 'Enable Camera in headset Settings first.';
      this.say(message);
      return;
    }
    if (this.attachments.photos.length >= MAX_PHOTOS) {
      const message = 'Four photos attached. Remove one or start a new chat before taking another.';
      this.say(message);
      return;
    }
    if (this.photoCamera.busy || this.request.busy || this.voice.busy || app.getValue(AppState, 'workspaceMarking'))
      return;
    this.keyboard?.blur();
    setPanelActive(this.panel, false);
    app.setValue(AppState, 'workspaceCamera', true);
    this.cameraHits.clear();
    this.cameraBounds.dotDraws=0;
    this.depthField.draws=0;
    this.photoCamera.open();
    say(app, "Center the subject and leave space around it. Press the trigger or pinch to capture.");
  }

  private photoContext(): AIPhotoContext | undefined {
    if (!roomState.ready) return;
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
    );
    const ctx=buildPhotoContext(session.review.effectivePlan(session.store.plan), transform, this.headGaze, this.headHeading, env);
    if(surfaceProbe.hit)ctx.pointerHit=this.headSurfaces.pointed(this.queries.planes.entities,this.queries.meshes.entities,
      this.headPosition,this.headDirection,surfaceProbe.p,transform,roomState.alignmentEpoch);
    debugLog.live.photoField=this.depthField.status;
    debugLog.live.photoFieldDraws=this.depthField.draws;
    debugLog.live.photoAimDotDraws=this.cameraBounds.dotDraws;
    debugLog.live.photoMeasuredDots=0;
    debugLog.live.photoPointerHeightIn=ctx.pointerHit?.point[2]??'none';
    debugLog.live.photoHeadSource=env?.semanticLabel??env?.source??'none';
    debugLog.live.photoHandSource=ctx.pointerHit?.scan?.semanticLabel??(ctx.pointerHit?'physical point':'none');
    return ctx;
  }

  private async capturePhoto(app: Entity): Promise<void> {
    const shot = await this.photoCamera.take(
      () => this.photoContext(),
      (ctx) =>
        // Read the head pose at the actual camera frame, not the hand ray.
        drawFrameMarks(
          ctx,
          this.world.renderer.xr.getCamera().cameras[0] ?? this.world.camera,
          appContext().transform,
          this.markings.marks,
        ),
      (ctx,signal,side,evidence)=>spatialFrame(this.world.renderer,appContext().transform,ctx,signal,!this.markings.marks.length,
        (frame,ref)=>shutterPlanes(this.queries.planes.entities,frame,ref),
        this.cameraHits.snapshot(appContext().transform,roomState.alignmentEpoch,performance.now()),side,evidence),
    );
    if (!shot.current) {
      if(shot.photo)disposeWorkspacePhoto(shot.photo);
      return;
    }
    if(shot.photo){
      const previous=this.replacing;
      if(previous&&this.attachments.photos[0]===previous){
        this.attachments.photos.shift();
        disposeWorkspacePhoto(previous);
      }
      this.attachments.photos.push(shot.photo);
      this.retakeHint='';
    }
    this.replacing=undefined;
    this.keyboard?.setEnabled(!this.request.busy && !this.voice.busy);
    app.setValue(AppState, 'workspaceCamera', false);
    this.paintPhotos();
    if (!this.open) return;
    setPanelActive(this.panel, true);
    if (shot.photo) {
      const depth=shot.photo.context?.depthView;
      if(shot.photo.frame&&depth)debugLog.live.photoMeasuredDots=this.markings.showCalibration(shot.photo.frame,depth.pointer??depth.target);
      const hand=shot.photo.context?.pointerHit;
      const head=shot.photo.context?.physicalHit;
      const hit=hand?.nearAim&&hand.scan&&!head?.objectSizeIn&&!head?.surfaceSizeIn&&head?.depthCheck!=='conflict'&&head?.depthCheck!=='mixed'?hand.scan:head;
      const size=hit?.objectSizeIn;
      debugLog.live.photoDimensions=size?'box':hit?.surfaceSizeIn?'top':'none';
      debugLog.live.photoDepthCheck=head?.depthCheck??'none';
      const hint=size ? 'Scan near aim (W × D × H) ≈ '+size.map(n=>Math.round(n)+'″').join(' × ') :
        hit?.surfaceSizeIn?'Tabletop ≈ '+hit.surfaceSizeIn.map(n=>Math.round(n)+'″').join(' × '):
        hit?.depthCheck==='conflict'||hit?.depthCheck==='mixed' ? 'Depth uncertain. Try another angle.' :
        shot.photo.frame?.registered?'Aligned depth captured.':
        shot.photo.context?.questPhotoPoints?'Depth captured. Ask about visible sizes.':
        shot.photo.frame&&debugLog.live.photoQuest==='hold still'?'Depth guide saved. Hold still for photo corners.':
        shot.photo.frame?'Depth captured at '+(shot.photo.context?.depthView?.source==='physical-pointer'?'your pointer.':'your gaze.'):
        String(debugLog.live.photoDepth).includes('(unverified)')?'Depth did not check out for this shot. Take it again.':
        String(debugLog.live.photoRowCheck).includes('looks upside down')?'Depth may be upside down. Export the capture ZIP.':
        hand?'Point ≈ '+Math.round(hand.point[2])+'″ above floor. Capture the opposite edge for a span.':
        'No scan size. Mark the edges or give a measurement.';
      this.say(shot.photo.context?.questPhotoPoints||shot.photo.frame?.registered
        ? 'Photo ready. Measure or ask a question.' : hint);
    }
    else this.say('The browser could not provide a camera frame. Check camera permission and try again.', 'error');
  }
}
