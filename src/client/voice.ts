/**
 * Keshat 1v1 voice — WebRTC audio, peer to peer.
 *
 * Signaling rides the table WebSocket as `voice_signal` messages
 * ({kind: 'offer'|'answer'|'ice'|'bye'|'mute', payload}); the audio
 * itself flows directly between the two players' devices and never
 * touches our server. Free public STUN only — no TURN, no LiveKit yet.
 *
 * Honest limits: STUN-only P2P works on most home/mobile networks, but
 * some strict NATs / carrier networks block direct paths. When ICE
 * fails we say so plainly (Arabic UI: network blocks direct voice, chat
 * still works) instead of spinning forever. TURN/LiveKit is the later
 * fix if real players hit this.
 *
 * Roles are deterministic to avoid glare: White is always the
 * initiator (sends the offer), Black always answers. If an offer
 * arrives before the player has joined voice, the caller buffers it
 * and hands it to start() — so joining second still connects.
 * Spectators never get voice (enforced in the UI; they have no seat).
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
  sendSignal: (signal: VoiceSignal) => void;
  onState: (state: VoiceState, failure: VoiceFailure) => void;
  /** Speaking levels for the ring on the player rows. */
  onSpeaking: (self: boolean, remote: boolean) => void;
  onRemoteMuted: (muted: boolean) => void;
}

const STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

const SPEAKING_THRESHOLD = 0.018;

export class VoiceCall {
  state: VoiceState = 'idle';
  failure: VoiceFailure = null;
  muted = false;
  remoteMuted = false;

  private readonly opts: VoiceCallOptions;
  private pc: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private remoteAudio: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private selfAnalyser: AnalyserNode | null = null;
  private remoteAnalyser: AnalyserNode | null = null;
  private levelTimer: number | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private makingOffer = false;
  private stopped = false;
  private speakingSelf = false;
  private speakingRemote = false;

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

    const pc = new RTCPeerConnection({ iceServers: STUN_SERVERS });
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
        this.setState('connected');
      } else if (s === 'checking') {
        if (this.state !== 'connected') this.setState('connecting');
      } else if (s === 'disconnected') {
        // Often transient (network switch) — show connecting, ICE may heal.
        this.setState('connecting');
      } else if (s === 'failed') {
        // No direct path (strict NAT, no TURN yet). Honest failure:
        // the UI tells the player chat still works.
        this.setState('failed', 'ice-failed');
        this.teardownPeer();
      }
    });
    pc.addEventListener('connectionstatechange', () => {
      if (this.pc !== pc || this.stopped) return;
      if (pc.connectionState === 'connected') this.setState('connected');
      else if (pc.connectionState === 'failed' && this.state !== 'failed') {
        this.setState('failed', 'ice-failed');
        this.teardownPeer();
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

  private async makeOffer(): Promise<void> {
    const pc = this.pc;
    if (!pc || this.makingOffer) return;
    this.makingOffer = true;
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.opts.sendSignal({ kind: 'offer', payload: pc.localDescription?.toJSON() ?? offer });
    } catch {
      /* negotiation errors surface via ICE/connection state */
    } finally {
      this.makingOffer = false;
    }
  }

  /**
   * Re-send our outstanding offer. Needed when the offer was relayed
   * before the opponent was connected (server drops it then) and they
   * have since arrived — otherwise both sides wait forever.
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
        // Glare guard: the initiator (White) never accepts an offer
        // while its own is outstanding; the answerer always can.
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
        const candidate = signal.payload as RTCIceCandidateInit;
        if (pc.remoteDescription) {
          await pc.addIceCandidate(candidate).catch(() => { /* stale candidate */ });
        } else {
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
    void this.remoteAudio.play().catch(() => { /* user gesture already happened on join */ });
    if (this.audioCtx) {
      try {
        const source = this.audioCtx.createMediaStreamSource(stream);
        this.remoteAnalyser = this.audioCtx.createAnalyser();
        this.remoteAnalyser.fftSize = 512;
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
        source.connect(this.selfAnalyser);
      }
    } catch {
      this.audioCtx = null; // no speaking ring, call still works
    }
    if (this.levelTimer) window.clearInterval(this.levelTimer);
    this.levelTimer = window.setInterval(() => this.sampleLevels(), 120);
  }

  private level(analyser: AnalyserNode | null): number {
    if (!analyser) return 0;
    const data = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const v of data) {
      const x = (v - 128) / 128;
      sum += x * x;
    }
    return Math.sqrt(sum / data.length);
  }

  private sampleLevels(): void {
    const self = !this.muted && this.level(this.selfAnalyser) > SPEAKING_THRESHOLD;
    const remote = !this.remoteMuted && this.level(this.remoteAnalyser) > SPEAKING_THRESHOLD;
    if (self !== this.speakingSelf || remote !== this.speakingRemote) {
      this.speakingSelf = self;
      this.speakingRemote = remote;
      this.opts.onSpeaking(self, remote);
    }
  }

  /** Mute/unmute the microphone; the peer is told via a mute signal. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    this.localStream?.getAudioTracks().forEach((tr) => { tr.enabled = !muted; });
    if (this.active) this.opts.sendSignal({ kind: 'mute', payload: { muted } });
    if (muted && this.speakingSelf) {
      this.speakingSelf = false;
      this.opts.onSpeaking(false, this.speakingRemote);
    }
  }

  toggleMuted(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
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
    this.speakingSelf = false;
    this.speakingRemote = false;
    this.opts.onSpeaking(false, false);
  }
}
