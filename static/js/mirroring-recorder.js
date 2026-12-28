// AudioWorklet: hands the microphone's samples to js/mirroring.js, each block stamped with its
// position on the audio clock (the clock the clips are scheduled on), so a recording can be lined
// up with what was playing to the sample.
class MirrorRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(4096); this.n = 0; this.at = 0; this.on = true;
    this.port.onmessage = () => { this.flush(); this.on = false; this.port.postMessage({ end: true }); };
  }
  flush() {
    if (this.n) this.port.postMessage({ at: this.at, data: this.buf.slice(0, this.n) });
    this.n = 0;
  }
  process(inputs) {
    if (!this.on) return false;
    const ch = inputs[0][0];
    if (ch) {
      if (this.n && currentFrame !== this.at + this.n) this.flush();   // a gap in the input
      if (!this.n) this.at = currentFrame;
      this.buf.set(ch, this.n); this.n += ch.length;
      if (this.n + ch.length > this.buf.length) this.flush();
    }
    return true;
  }
}
registerProcessor("mirror-recorder", MirrorRecorder);
