// Synthesised sounds, so there are no asset files.
export class Audio {
  start() {
    if (this.ctx) return this.ctx.resume();
    this.ctx = new AudioContext();
    this.master = this.ctx.createDynamicsCompressor();
    this.master.connect(this.ctx.destination);
    this.noise = this.ctx.createBuffer(1, this.ctx.sampleRate * 2, this.ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }

  burst(volume, duration, from, to) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const source = this.ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(from, t);
    filter.frequency.exponentialRampToValueAtTime(to, t + duration);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    source.connect(filter).connect(gain).connect(this.master);
    source.start(t, Math.random());
    source.stop(t + duration);
  }

  explosion(distance) { this.burst(Math.min(1, 8 / (distance + 4)), 1.4, 1200, 50); }
  shotgun() { this.burst(0.6, 0.3, 5000, 200); }
  launch() { this.burst(0.35, 0.5, 900, 3000); }
  throwCharge() { this.burst(0.12, 0.18, 600, 1500); }
  click() { this.burst(0.2, 0.04, 6000, 3000); }
}
