// Original dependency-free output monitor. Always observes the actual analyser;
// an unavailable audio engine produces a flat display, never a mock waveform.
export class OutputMonitor {
  constructor(canvas, {getAnalyser, onMeter = () => {}, label = null, mode = 'waveform'} = {}) {
    this.canvas = canvas; this.context = canvas.getContext('2d'); this.getAnalyser = getAnalyser;
    this.onMeter = onMeter; this.label = label; this.mode = mode; this.lastDraw = 0; this.disposed = false;
    this.time = new Float32Array(2048); this.frequency = new Float32Array(1024);
    this.snapshot = {peak: 0, rms: 0, db: -Infinity, sampleRate: null, mode};
    this.button = document.createElement('button'); this.button.className = 'scope-mode'; this.button.type = 'button';
    this.button.onclick = () => { this.mode = this.mode === 'waveform' ? 'spectrum' : 'waveform'; this.setLabels(); this.lastDraw = 0; };
    canvas.parentElement.append(this.button); this.setLabels();
    this.frame = time => { if (this.disposed) return; this.request = requestAnimationFrame(this.frame); if (document.hidden || time - this.lastDraw < 40) return; this.lastDraw = time; this.draw(); };
    this.request = requestAnimationFrame(this.frame);
  }
  setLabels() {
    const spectrum = this.mode === 'spectrum'; this.button.textContent = spectrum ? 'SPECTRUM' : 'WAVEFORM';
    this.button.setAttribute('aria-pressed', String(spectrum));
    this.button.setAttribute('aria-label', spectrum ? 'Show output waveform' : 'Show output frequency spectrum');
    this.button.title = spectrum ? 'Switch to waveform (vertical auto scale)' : 'Switch to spectrum (20 Hz–20 kHz, −90 to 0 dB)';
    this.canvas.setAttribute('aria-label', spectrum ? 'Actual output frequency spectrum, logarithmic 20 Hz to 20 kHz' : 'Actual output oscilloscope, vertical auto scale');
    if (this.label) this.label.textContent = spectrum ? 'OUTPUT SPECTRUM' : 'OUTPUT SCOPE · AUTO';
    this.snapshot.mode = this.mode;
  }
  draw() {
    const analyser = this.getAnalyser?.(), canvas = this.canvas, context = this.context; if (!context) return;
    if (analyser && analyser.fftSize !== this.time.length) { this.time = new Float32Array(analyser.fftSize); this.frequency = new Float32Array(analyser.frequencyBinCount); }
    if (analyser) analyser.getFloatTimeDomainData(this.time); else this.time.fill(0);
    let peak = 0, squares = 0;
    for (let i = 0; i < this.time.length; i++) { const v = this.time[i]; peak = Math.max(peak, Math.abs(v)); squares += v * v; }
    const snapshot = this.snapshot; snapshot.peak = peak; snapshot.rms = Math.sqrt(squares / this.time.length); snapshot.db = peak > 1e-6 ? 20 * Math.log10(peak) : -Infinity;
    snapshot.sampleRate = analyser?.context?.sampleRate || null;
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (this.mode === 'spectrum') this.spectrum(analyser); else this.waveform(!!analyser);
    this.onMeter(snapshot);
  }
  waveform(active) {
    const context = this.context, width = this.canvas.width, height = this.canvas.height;
    context.strokeStyle = '#35554855'; context.lineWidth = 1; context.beginPath();
    for (let x = 0; x < width; x += 25) { context.moveTo(x, 0); context.lineTo(x, height); }
    for (let y = 9; y < height; y += 18) { context.moveTo(0, y); context.lineTo(width, y); }
    context.stroke();
    const gain = this.snapshot.peak > 0.00001 ? Math.min(10, 0.7 / this.snapshot.peak) : 1;
    context.strokeStyle = active ? '#91bfa0' : '#4f7765'; context.lineWidth = 1.2; context.beginPath();
    for (let x = 0; x < width; x++) { const i = Math.floor(x / width * this.time.length), y = height * 0.42 - this.time[i] * height * 0.36 * gain; if (x) context.lineTo(x, y); else context.moveTo(x, y); }
    context.stroke();
  }
  spectrum(analyser) {
    const context = this.context, width = this.canvas.width, height = this.canvas.height;
    const sampleRate = analyser?.context?.sampleRate || 48000, highest = Math.min(20000, sampleRate * 0.5), scale = Math.log(highest / 20);
    const xFor = frequency => Math.log(frequency / 20) / scale * width;
    const top = 6, bottom = height - 18, chartHeight = bottom - top;
    context.strokeStyle = '#35554866'; context.lineWidth = 1; context.beginPath();
    for (const f of [100, 1000, 10000]) { const x = xFor(f); context.moveTo(x, top); context.lineTo(x, bottom); }
    for (const db of [-18, -36, -54, -72]) { const y = top + -db / 90 * chartHeight; context.moveTo(0, y); context.lineTo(width, y); }
    context.stroke(); context.fillStyle = '#668d7d'; context.font = '7px monospace';
    for (const [f, label] of [[100, '100'], [1000, '1k'], [10000, '10k']]) context.fillText(label, xFor(f) + 3, bottom - 2);
    if (!analyser) return;
    analyser.getFloatFrequencyData(this.frequency);
    const bins = Math.min(analyser.frequencyBinCount, this.frequency.length), resolution = sampleRate / (bins * 2);
    context.strokeStyle = '#b9c593'; context.lineWidth = 1.5; context.beginPath();
    for (let x = 0; x < width; x++) {
      const lowHz = 20 * Math.exp(x / width * scale), highHz = 20 * Math.exp((x + 1) / width * scale);
      const first = Math.min(bins - 1, Math.floor(lowHz / resolution)), last = Math.min(bins - 1, Math.ceil(highHz / resolution)); let db = -90;
      for (let bin = first; bin <= last; bin++) if (Number.isFinite(this.frequency[bin])) db = Math.max(db, this.frequency[bin]);
      const y = top + (1 - (Math.max(-90, Math.min(0, db)) + 90) / 90) * chartHeight;
      if (x) context.lineTo(x, y); else context.moveTo(x, y);
    }
    context.stroke();
  }
  dispose() { this.disposed = true; cancelAnimationFrame(this.request); this.button.remove(); this.button.onclick = null; }
}
