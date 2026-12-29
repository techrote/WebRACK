import {RackDSP} from './core.js';

class WebRackProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions || {};
    this.dsp = new RackDSP(o.project, sampleRate, {origin: o.origin ?? currentFrame, frame: currentFrame, transport: o.transport, externalInputs: o.externalInputs, externalEventIds:o.externalEventIds, compensation: o.compensation, taps:o.taps});
    this.externalNotice={type:'external-events',count:0,events:this.dsp.externalEvents.events};
    this.closed = false;
    this.notice = {type: 'meter', step: -1, peak: 0, rms: 0, frame: 0, frames: 0, blocks: 0, quantum: 0, oversizedBlocks: 0, clipped: 0, voices: 0, nonFinite: 0, eventDrops: 0, nodes: this.dsp.nodes.map(n => ({id: n.id, peak: 0}))};
    this.port.onmessage = ({data}) => {
      if (!data || typeof data !== 'object') return;
      if (data.type === 'param') this.dsp.setParameter(data.id, data.key, data.value);
      else if (data.type === 'sequence') this.dsp.updateSequence(data.project);
      else if (data.type === 'transport') this.dsp.setTransport(data.playing, data.frame ?? currentFrame);
      else if (data.type === 'note') this.dsp.enqueue(data.action, data.id, data.note, data.velocity, data.frame ?? currentFrame);
      else if (data.type === 'panic') this.dsp.allNotesOff();
      else if (data.type === 'close') { this.closed = true; this.port.close(); }
    };
    this.port.postMessage({type: 'ready', sampleRate, frame: currentFrame});
  }
  process(inputs, outputs) {
    if (this.closed) return false;
    const out = outputs[0]; if (!out || out.length < 2) return true;
    this.dsp.render(out[0], out[1], out[0].length, currentFrame, inputs, outputs[1]);
    if(this.dsp.externalEvents.count){this.externalNotice.count=this.dsp.externalEvents.count;this.port.postMessage(this.externalNotice);}
    if ((this.dsp.stats.blocks & 15) === 0) {
      const m = this.notice, s = this.dsp.stats;
      m.step = this.dsp.step; m.peak = s.peak; m.rms = s.rms; m.frame = currentFrame; m.frames = s.frames;
      m.voices = s.voices; m.nonFinite = s.nonFinite; m.eventDrops = s.eventDrops;
      m.quantum = out[0].length; m.blocks = s.blocks; m.oversizedBlocks = s.oversizedBlocks; m.clipped = s.clipped;
      for (let i = 0; i < m.nodes.length; i++) m.nodes[i].peak = this.dsp.nodes[i].peak;
      this.port.postMessage(m);
    }
    return true;
  }
}
registerProcessor('webrack-dsp', WebRackProcessor);
