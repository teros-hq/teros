/**
 * PCM Audio Worklet Processor
 *
 * Runs in a dedicated AudioWorkletGlobalScope (off the main thread).
 * Captures 16-bit 16kHz mono PCM audio and sends it to the main thread
 * so it can be transmitted over WebSocket to the voice engine.
 *
 * Output format: Int16Array in little-endian.
 *
 * ── RMS mic gate (F5f) ──────────────────────────────────────────────────────
 * The gate below belongs to the LEGACY engine (ElevenLabs ConvAI): while the agent
 * is speaking, it drops chunks with RMS < THRESHOLD as client-side barge-in
 * protection against echo. In the NATIVE engine that pre-filter DAMAGES the experience: with every
 * tts_chunk the context sets agentSpeaking=true, so the user's mic
 * is gated the WHOLE time the agent speaks — and the sentence ONSETS
 * (first syllables, soft onset, further attenuated by AEC/NS/AGC from
 * getUserMedia) fall below the threshold and are lost entirely (a 4096-sample chunk
 * = 256ms with silence+onset mixed averages below 0.02) → STT loses the
 * start of the word → "se me corta el micrófono".
 *
 * The native engine already decides barge-in on the SERVER (Deepgram VAD:
 * onSpeechStart → handleBargeIn, authoritative). That is why the context sends
 * {type:'micGate', value:false} when voice.engine='native' and the user's PCM
 * flows ALWAYS — onsets intact, the server decides.
 *
 * Default: gate ACTIVE. If the micGate message never arrives (compatibility with
 * the legacy path and with any client that does not send it), the worklet
 * behaves EXACTLY as before — legacy (prod fallback) never
 * breaks.
 *
 * ⚠️ ECHO TRADE-OFF (documented, conscious decision): without a client-side gate,
 * with SPEAKERS (not headphones) the agent's TTS can leak into the mic and
 * trigger false barge-ins server-side. Existing mitigation: browser
 * AEC + Deepgram VAD. If false barge-ins appear in testing, the
 * SERVER SIDE will be tuned (VAD confidence / energy ramp) — this client-side gate
 * will NEVER be re-added: it eats sentence onsets and that bug is
 * worse than an occasional false barge-in.
 */

const BUFFER_SIZE = 4096; // samples per chunk (~256ms at 16kHz)
const INTERRUPTION_RMS_THRESHOLD = 0.02;

class PcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    this._buffer = new Float32Array(BUFFER_SIZE);
    this._bufferIndex = 0;
    this._isMuted = false;
    this._agentSpeaking = false;
    // F5f: gate ACTIVE by default — the legacy path (and any client that
    // does not send micGate) keeps the byte-identical behavior.
    this._micGateEnabled = true;

    // Receive commands from the main thread
    this.port.onmessage = (event) => {
      const { type, value } = event.data;
      if (type === 'mute') this._isMuted = value;
      if (type === 'agentSpeaking') this._agentSpeaking = value;
      // F5f: the context disables the gate with the native engine (the server-side
      // VAD owns barge-in). value=false → PCM always flows.
      if (type === 'micGate') this._micGateEnabled = value;
    };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;

    const samples = input[0]; // Float32Array, mono

    for (let i = 0; i < samples.length; i++) {
      this._buffer[this._bufferIndex++] = samples[i];

      if (this._bufferIndex >= BUFFER_SIZE) {
        this._flush();
        this._bufferIndex = 0;
      }
    }

    return true; // keep processor alive
  }

  _flush() {
    if (this._isMuted) return;

    const chunk = this._buffer.slice(0, this._bufferIndex || BUFFER_SIZE);

    // If the agent is speaking, only send if the user tries to interrupt.
    // F5f: only with the gate ACTIVE (legacy engine). With the native engine
    // (micGate=false) this block does not apply — PCM always flows and
    // barge-in is decided by the server-side VAD.
    if (this._agentSpeaking && this._micGateEnabled) {
      let sum = 0;
      for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
      const rms = Math.sqrt(sum / chunk.length);
      if (rms < INTERRUPTION_RMS_THRESHOLD) return;
    }

    // Convertir Float32 [-1, 1] → Int16 PCM
    const int16 = new Int16Array(chunk.length);
    for (let i = 0; i < chunk.length; i++) {
      const s = Math.max(-1, Math.min(1, chunk[i]));
      int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }

    // Transfer the buffer to the main thread (zero-copy with Transferable)
    this.port.postMessage({ type: 'pcm', buffer: int16.buffer }, [int16.buffer]);
  }
}

registerProcessor('pcm-processor', PcmProcessor);
