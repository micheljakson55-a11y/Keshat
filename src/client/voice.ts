/**
 * Keshat 1v1 voice — WebRTC audio, peer to peer.
 *
 * Signaling rides the table WebSocket as `voice_signal` messages
 * ({kind: 'offer'|'answer'|'ice'|'bye'|'mute', payload}); the audio
 * itself flows directly between the two players' devices and never
 * touches our server. Free public STUN only by default — optional
 * `iceServers` can be injected for future TURN configuration without
 * hardcoding any secrets in client code.
 *
 * Honest limits: STUN-only P2P works on most home/mobile networks, but
 * some strict NATs / carrier networks block direct paths. When ICE
 * fails after a transient restart attempt we report it plainly (chat
 * still works).
 *
 * Audio-level & mute design:
 * - `muted` = OUR microphone muted (tells peer via `mute` signal).
 * - `remoteMuted` = OPPONENT muted their microphone (received via `mute`).
 * - `opponentAudioMuted` = LOCAL playback mute of opponent's `<audio>`
 *   element only. Does NOT disconnect WebRTC, does NOT mute opponent's
 *   mic, does NOT alter `remoteMuted`, and keeps the remote AnalyserNode
 *   active so the opponent's speaking indicator continues working.
 */

export type VoiceSignalKind = 'offer' | 'answer' | 'ice' | 'bye' | 'mute';

export interface VoiceSignal {
  kind: VoiceSignalKind;
  payload?: unknown;
}

export type VoiceState =
  | 'idle'        // not joined
  | 'requesting'  // asking for the microphone
  | 'connecting'  // mic on, negotiating / waiting for the peer
  | 'connected'   // audio flowing (mute is separate)
  | 'failed'      // mic denied or ICE failed — see failureReason
  | 'ended';      // peer left / we hung up

export type VoiceFailure = 'mic-denied' | 'ice-failed' | 'unsupported' | null;

export interface VoiceCallOptions {
  /** White offers, Black answers — deterministic, no glare in practice. */
  isInitiator: boolean;
  /** Optional ICE server override (e.g. configured TURN relay). */
  iceServers?: RTCIceServer[];
  sendSignal: (signal: VoiceSignal) => void;
  onState: (state: VoiceState, failure: VoiceFailure) => void;
  /** Speaking state + smoothed RMS audio levels (0..1) for player avatars. */
  onSpeaking: (self: boolean, remote: boolean, selfLevel: number, remoteLevel: number) => void;
  onRemoteMuted: (muted: boolean) => void;
}

const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

// Hysteresis + noise gate to prevent flickering speaking rings.
const SPEAK_ON_THRESHOLD = 0.032;
const SPEAK_OFF_THRESHOLD = 0.016;
const LEVEL_SMOOTHING_ATTACK = 0.55;
const LEVEL_SMOOTHING_RELEASE = 0.22;
const MAX_PENDING_ICE = 64;

function normalizeRms(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0.008) return 0;
  // Map typical speech RMS (0.01–0.22) cleanly into 0..1.
  return Math.min(1, Math.max(0, (raw - 0.008) / 0.18));
}

function candidateKey(c: RTCIceCandidateInit): string {
  return `${c.sdpMid ?? ''}|${c.sdpMLineIndex ?? ''}|${c.candidate ?? ''}`;
}

export class VoiceCall {
  state: VoiceState = 'idle';
  failure: VoiceFailure = null;
  /** Our microphone muted (signaled to peer). */
  muted = false;
  /** Opponent's microphone muted (reported by peer). */
  remoteMuted = false;
  /** Local-only playback silence of opponent's audio output. */
  opponentAudioMuted = false;

  private readonly opts: VoiceCallOptions;
  private pc: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private remoteAudio: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private selfAnalyser: AnalyserNode | null = null;
  private remoteAnalyser: AnalyserNode | null = null;
  private levelTimer: number | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private seenIceKeys = new Set<string>();
  private makingOffer = false;
  private iceRestartAttempted = false;
  private stopped = false;
  private speakingSelf = false;
  private speakingRemote = false;
  private smoothSelf = 0;
  private smoothRemote = 0;
  private lastEmitSelf = 0;
  private lastEmitRemote = 0;

  constructor(opts: VoiceCallOptions) {
    this.opts = opts;
  }

  private setState(state: VoiceState, failure: VoiceFailure = null): void {
    this.state = state;
    this.failure = failure;
    this.opts.onState(state, failure);
  }

  get active(): boolean {
    return this.state === 'requesting' || this.state === 'connecting' || this.state === 'connected';
  }

  /**
   * Join voice. `buffered` carries signals that arrived before we
   * joined (typically the initiator's offer + ICE) so joining second
   * connects immediately.
   */
  async start(buffered: VoiceSignal[] = []): Promise<void> {
    if (this.active) return;
    this.stopped = false;
    this.iceRestartAttempted = false;
    if (typeof RTCPeerConnection === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.setState('failed', 'unsupported');
      return;
    }
    this.setState('requesting');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      this.setState('failed', 'mic-denied');
      return;
    }
    if (this.stopped) {
      stream.getTracks().forEach((tr) => tr.stop());
      return;
    }
    this.localStream = stream;
    this.muted = false;

    const iceServers = this.opts.iceServers?.length ? this.opts.iceServers : DEFAULT_STUN_SERVERS;
    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;
    for (const track of stream.getTracks()) pc.addTrack(track, stream);

    pc.addEventListener('icecandidate', (ev) => {
      if (ev.candidate) {
        this.opts.sendSignal({ kind: 'ice', payload: ev.candidate.toJSON() });
      }
    });
    pc.addEventListener('track', (ev) => {
      const [remote] = ev.streams;
      if (remote) this.attachRemote(remote);
    });
    pc.addEventListener('iceconnectionstatechange', () => {
      if (this.pc !== pc || this.stopped) return;
      const s = pc.iceConnectionState;
      if (s === 'connected' || s === 'completed') {
        this.iceRestartAttempted = false;
        this.setState('connected');
      } else if (s === 'checking') {
        if (this.state !== 'connected') this.setState('connecting');
      } else if (s === 'disconnected') {
        this.setState('connecting');
        this.tryIceRestart();
      } else if (s === 'failed') {
        if (!this.tryIceRestart()) {
          this.setState('failed', 'ice-failed');
          this.teardownPeer();
        }
      }
    });
    pc.addEventListener('connectionstatechange', () => {
      if (this.pc !== pc || this.stopped) return;
      if (pc.connectionState === 'connected') {
        this.iceRestartAttempted = false;
        this.setState('connected');
      } else if (pc.connectionState === 'failed' && this.state !== 'failed') {
        if (!this.tryIceRestart()) {
          this.setState('failed', 'ice-failed');
          this.teardownPeer();
        }
      }
    });

    this.setupAnalysers();
    this.setState('connecting');

    // Replay anything that arrived before we joined (offer first).
    const offers = buffered.filter((s) => s.kind === 'offer');
    const rest = buffered.filter((s) => s.kind !== 'offer');
    for (const sig of [...offers, ...rest]) {
      await this.handleSignal(sig);
      if (this.stopped || this.state === 'failed') return;
    }

    if (this.opts.isInitiator && pc.signalingState === 'stable' && !pc.remoteDescription) {
      await this.makeOffer();
    }
  }

  private tryIceRestart(): boolean {
    const pc = this.pc;
    if (!pc || this.iceRestartAttempted || !this.opts.isInitiator || !this.active) return false;
    if (typeof pc.restartIce !== 'function') return false;
    this.iceRestartAttempted = true;
    try {
      pc.restartIce();
      void this.makeOffer(true);
      return true;
    } catch {
      return false;
    }
  }

  private async makeOffer(iceRestart = false): Promise<void> {
    const pc = this.pc;
    if (!pc || this.makingOffer) return;
    this.makingOffer = true;
    try {
      const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      await pc.setLocalDescription(offer);
      this.opts.sendSignal({ kind: 'offer', payload: pc.localDescription?.toJSON() ?? offer });
    } catch {
      /* negotiation errors surface via ICE/connection state */
    } finally {
      this.makingOffer = false;
    }
  }

  /**
   * Re-send our outstanding offer when the opponent arrives later.
   */
  resendOffer(): void {
    const pc = this.pc;
    if (!this.opts.isInitiator || !pc || this.state === 'connected') return;
    if (pc.signalingState === 'have-local-offer' && pc.localDescription) {
      this.opts.sendSignal({ kind: 'offer', payload: pc.localDescription.toJSON() });
    } else if (pc.signalingState === 'stable' && !pc.remoteDescription && this.active) {
      void this.makeOffer();
    }
  }

  /** Feed an incoming voice_signal from the table socket. */
  async handleSignal(signal: VoiceSignal): Promise<void> {
    if (signal.kind === 'mute') {
      const payload = signal.payload as { muted?: boolean } | undefined;
      this.remoteMuted = payload?.muted === true;
      this.opts.onRemoteMuted(this.remoteMuted);
      if (this.remoteMuted && this.speakingRemote) {
        this.speakingRemote = false;
        this.smoothRemote = 0;
        this.lastEmitRemote = 0;
        this.opts.onSpeaking(this.speakingSelf, false, this.smoothSelf, 0);
      }
      return;
    }
    if (signal.kind === 'bye') {
      if (this.active) {
        this.teardownPeer();
        this.setState('ended');
      }
      return;
    }
    const pc = this.pc;
    if (!pc) return;
    try {
      if (signal.kind === 'offer') {
        const offerCollision = this.makingOffer || pc.signalingState !== 'stable';
        if (this.opts.isInitiator && offerCollision) return;
        await pc.setRemoteDescription(signal.payload as RTCSessionDescriptionInit);
        await this.flushPendingIce();
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.opts.sendSignal({ kind: 'answer', payload: pc.localDescription?.toJSON() ?? answer });
        if (this.state !== 'connected') this.setState('connecting');
      } else if (signal.kind === 'answer') {
        if (pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(signal.payload as RTCSessionDescriptionInit);
          await this.flushPendingIce();
        }
      } else if (signal.kind === 'ice') {
        const candidate = signal.payload as RTCIceCandidateInit | null;
        if (!candidate || typeof candidate.candidate !== 'string') return;
        const key = candidateKey(candidate);
        if (this.seenIceKeys.has(key)) return;
        this.seenIceKeys.add(key);
        if (pc.remoteDescription) {
          await pc.addIceCandidate(candidate).catch(() => { /* stale candidate */ });
        } else if (this.pendingIce.length < MAX_PENDING_ICE) {
          this.pendingIce.push(candidate);
        }
      }
    } catch {
      /* a malformed/stale signal must not kill the call or the game */
    }
  }

  private async flushPendingIce(): Promise<void> {
    const pc = this.pc;
    if (!pc) return;
    const pending = this.pendingIce;
    this.pendingIce = [];
    for (const candidate of pending) {
      await pc.addIceCandidate(candidate).catch(() => { /* stale candidate */ });
    }
  }

  private attachRemote(stream: MediaStream): void {
    if (!this.remoteAudio) {
      const audio = document.createElement('audio');
      audio.autoplay = true;
      audio.setAttribute('playsinline', '');
      audio.style.display = 'none';
      document.body.appendChild(audio);
      this.remoteAudio = audio;
    }
    this.remoteAudio.srcObject = stream;
    this.remoteAudio.volume = this.opponentAudioMuted ? 0 : 1;
    this.remoteAudio.muted = this.opponentAudioMuted;
    void this.remoteAudio.play().catch(() => { /* user gesture already happened on join */ });
    if (this.audioCtx) {
      try {
        // Analyser reads from the MediaStream directly, so speaking ring
        // keeps working even when opponentAudioMuted silences local playback.
        const source = this.audioCtx.createMediaStreamSource(stream);
        this.remoteAnalyser = this.audioCtx.createAnalyser();
        this.remoteAnalyser.fftSize = 512;
        this.remoteAnalyser.smoothingTimeConstant = 0.65;
        source.connect(this.remoteAnalyser);
      } catch { /* speaking ring is decorative */ }
    }
  }

  private setupAnalysers(): void {
    try {
      this.audioCtx = new AudioContext();
      void this.audioCtx.resume().catch(() => { /* resumed on gesture */ });
      if (this.localStream) {
        const source = this.audioCtx.createMediaStreamSource(this.localStream);
        this.selfAnalyser = this.audioCtx.createAnalyser();
        this.selfAnalyser.fftSize = 512;
        this.selfAnalyser.smoothingTimeConstant = 0.65;
        source.connect(this.selfAnalyser);
      }
    } catch {
      this.audioCtx = null; // no speaking ring, call still works
    }
    if (this.levelTimer) window.clearInterval(this.levelTimer);
    this.levelTimer = window.setInterval(() => this.sampleLevels(), 90);
  }

  private rawRms(analyser: AnalyserNode | null): number {
    if (!analyser) return 0;
    const data = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) {
      const x = (data[i]! - 128) / 128;
      sum += x * x;
    }
    return Math.sqrt(sum / data.length);
  }

  private sampleLevels(): void {
    const targetSelf = this.muted ? 0 : normalizeRms(this.rawRms(this.selfAnalyser));
    const targetRemote = this.remoteMuted ? 0 : normalizeRms(this.rawRms(this.remoteAnalyser));

    const kSelf = targetSelf > this.smoothSelf ? LEVEL_SMOOTHING_ATTACK : LEVEL_SMOOTHING_RELEASE;
    const kRem = targetRemote > this.smoothRemote ? LEVEL_SMOOTHING_ATTACK : LEVEL_SMOOTHING_RELEASE;
    this.smoothSelf += (targetSelf - this.smoothSelf) * kSelf;
    this.smoothRemote += (targetRemote - this.smoothRemote) * kRem;
    if (this.smoothSelf < 0.004) this.smoothSelf = 0;
    if (this.smoothRemote < 0.004) this.smoothRemote = 0;

    // Hysteresis prevents flicker around threshold.
    const nextSelf = this.muted
      ? false
      : this.speakingSelf
        ? this.smoothSelf >= SPEAK_OFF_THRESHOLD
        : this.smoothSelf >= SPEAK_ON_THRESHOLD;
    const nextRemote = this.remoteMuted
      ? false
      : this.speakingRemote
        ? this.smoothRemote >= SPEAK_OFF_THRESHOLD
        : this.smoothRemote >= SPEAK_ON_THRESHOLD;

    const changed = nextSelf !== this.speakingSelf
      || nextRemote !== this.speakingRemote
      || Math.abs(this.smoothSelf - this.lastEmitSelf) >= 0.06
      || Math.abs(this.smoothRemote - this.lastEmitRemote) >= 0.06;

    if (changed) {
      this.speakingSelf = nextSelf;
      this.speakingRemote = nextRemote;
      this.lastEmitSelf = this.smoothSelf;
      this.lastEmitRemote = this.smoothRemote;
      this.opts.onSpeaking(nextSelf, nextRemote, this.smoothSelf, this.smoothRemote);
    }
  }

  /** Mute/unmute OUR microphone; the peer is told via a mute signal. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    this.localStream?.getAudioTracks().forEach((tr) => { tr.enabled = !muted; });
    if (this.active) this.opts.sendSignal({ kind: 'mute', payload: { muted } });
    if (muted && (this.speakingSelf || this.smoothSelf > 0)) {
      this.speakingSelf = false;
      this.smoothSelf = 0;
      this.lastEmitSelf = 0;
      this.opts.onSpeaking(false, this.speakingRemote, 0, this.smoothRemote);
    }
  }

  toggleMuted(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /**
   * Mute/unmute OPPONENT's incoming audio locally ONLY.
   * Keeps WebRTC open, leaves opponent's mic untouched, keeps remoteMuted
   * independent, and preserves remoteAnalyser speaking detection.
   */
  setOpponentAudioMuted(muted: boolean): void {
    this.opponentAudioMuted = muted;
    if (this.remoteAudio) {
      this.remoteAudio.muted = muted;
      this.remoteAudio.volume = muted ? 0 : 1;
    }
  }

  toggleOpponentAudioMuted(): boolean {
    this.setOpponentAudioMuted(!this.opponentAudioMuted);
    return this.opponentAudioMuted;
  }

  /** Hang up: tell the peer, release mic + peer connection. */
  stop(sendBye = true): void {
    const wasActive = this.active;
    this.stopped = true;
    if (sendBye && wasActive) this.opts.sendSignal({ kind: 'bye' });
    this.teardownPeer();
    if (this.state !== 'idle') this.setState('idle');
  }

  private teardownPeer(): void {
    if (this.levelTimer) {
      window.clearInterval(this.levelTimer);
      this.levelTimer = null;
    }
    this.localStream?.getTracks().forEach((tr) => tr.stop());
    this.localStream = null;
    try { this.pc?.close(); } catch { /* already closed */ }
    this.pc = null;
    if (this.remoteAudio) {
      this.remoteAudio.srcObject = null;
      this.remoteAudio.remove();
      this.remoteAudio = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => { /* ignore */ });
      this.audioCtx = null;
    }
    this.selfAnalyser = null;
    this.remoteAnalyser = null;
    this.pendingIce = [];
    this.seenIceKeys.clear();
    this.speakingSelf = false;
    this.speakingRemote = false;
    this.smoothSelf = 0;
    this.smoothRemote = 0;
    this.lastEmitSelf = 0;
    this.lastEmitRemote = 0;
    this.opts.onSpeaking(false, false, 0, 0);
  }
}
