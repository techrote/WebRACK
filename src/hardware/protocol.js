export const MAX_FRAME_BYTES = 16384;
const encoder = new TextEncoder();

/** Bounded byte parser: overflow discards the whole line, never its suffix. */
export class BoundedLineDecoder {
  constructor({maxBytes=MAX_FRAME_BYTES, onLine=()=>{}, onError=()=>{}}={}) {
    if (!Number.isInteger(maxBytes) || maxBytes < 32 || maxBytes > 65536) throw Error("Invalid framing capacity");
    this.bytes = new Uint8Array(maxBytes); this.length=0; this.discarding=false;
    this.onLine=onLine; this.onError=onError; this.decoder=new TextDecoder("utf-8", {fatal:true});
    this.stats={lines:0,oversized:0,invalidUtf8:0,discardedBytes:0};
  }
  feed(chunk) {
    if (!(chunk instanceof Uint8Array)) throw Error("Serial data must be bytes");
    for (let i=0; i<chunk.length; i++) {
      const byte=chunk[i];
      if (byte===10) {
        if (!this.discarding && this.length) {
          try { const line=this.decoder.decode(this.bytes.subarray(0,this.length)); this.stats.lines++; this.onLine(line.endsWith("\r") ? line.slice(0,-1) : line); }
          catch (error) { this.stats.invalidUtf8++; this.onError(error); }
        }
        this.length=0; this.discarding=false;
      } else if (this.discarding) this.stats.discardedBytes++;
      else if (this.length===this.bytes.length) {
        this.stats.oversized++; this.stats.discardedBytes+=this.length+1; this.length=0; this.discarding=true; this.onError(Error("Serial frame exceeds limit"));
      } else this.bytes[this.length++]=byte;
    }
  }
  reset() { this.length=0; this.discarding=false; }
}

/** Control-thread RPC only. Its bounded promises never enter an AudioWorklet. */
export class ControlSession {
  constructor(transport,{timeoutMs=2000,maxPending=16,onTelemetry=()=>{},onFault=()=>{}}={}) {
    this.transport=transport; this.timeoutMs=timeoutMs; this.maxPending=maxPending; this.onTelemetry=onTelemetry; this.onFault=onFault;
    this.nextId=1; this.pending=new Map(); this.closed=false; this.writeTail=Promise.resolve(); this.generation=1;
    this.stats={sent:0,replies:0,stale:0,malformed:0,timeouts:0,queueRefused:0};
    this.decoder=new BoundedLineDecoder({onLine:line=>this.receive(line),onError:()=>this.stats.malformed++});
    transport.onData=bytes=>this.decoder.feed(bytes);
    transport.onClose=error=>this.fail(error || Error("Control transport disconnected"));
  }
  request(type,payload={}) {
    if (this.closed) return Promise.reject(Error("Control session disconnected"));
    if (this.pending.size>=this.maxPending) {this.stats.queueRefused++; return Promise.reject(Error("Control queue is full"));}
    if (!/^[a-z][a-z/-]{0,40}$/.test(type)) return Promise.reject(Error("Invalid request type"));
    const id=this.nextId++, frame=encoder.encode(JSON.stringify({version:1,id,type,payload})+"\n");
    if (frame.byteLength>MAX_FRAME_BYTES) return Promise.reject(Error("Control request too large"));
    const generation=this.generation;
    const promise=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        if(this.pending.delete(id)){
          this.stats.timeouts++;const error=Error("Device request timed out: "+type);reject(error);
          // A stalled write must not accumulate unbounded chained promises after timeouts.
          this.fail(error);void Promise.resolve(this.transport.close()).catch(()=>{});
        }
      },this.timeoutMs);
      this.pending.set(id,{resolve,reject,timer});
    });
    // A timed-out queued write is skipped. A stale connection can never write into a replacement.
    this.writeTail=this.writeTail.then(async()=>{
      if (this.closed || generation!==this.generation || !this.pending.has(id)) return;
      await this.transport.write(frame); this.stats.sent++;
    }).catch(error=>this.fail(error));
    return promise;
  }
  receive(line) {
    if(this.closed)return;
    let frame;
    try {frame=JSON.parse(line);} catch {this.stats.malformed++;return;}
    if (!frame || frame.version!==1 || !Number.isSafeInteger(frame.id) || frame.id<0 || typeof frame.ok!=="boolean") {this.stats.malformed++;return;}
    if (frame.id===0) { if(frame.type==="telemetry" && frame.ok && frame.payload && typeof frame.payload==="object")this.onTelemetry(frame.payload); else this.stats.malformed++;return; }
    const pending=this.pending.get(frame.id);
    if (!pending) {this.stats.stale++;return;}
    this.pending.delete(frame.id); clearTimeout(pending.timer); this.stats.replies++;
    if(frame.ok)pending.resolve(frame.payload); else pending.reject(Error(typeof frame.error==="string" ? frame.error.slice(0,160) : "Device refused request"));
  }
  fail(error=Error("Control session closed")) {
    if(this.closed)return;
    this.closed=true; this.generation++;
    for(const entry of this.pending.values()){clearTimeout(entry.timer);entry.reject(error);}
    this.pending.clear(); this.decoder.reset(); this.onFault(error);
  }
  async close() {this.fail(Error("Control session closed")); await this.transport.close();}
}
