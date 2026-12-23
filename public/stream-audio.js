/* Safari MSE audio can bypass MediaElementAudioSourceNode. Decode the audio
 * fragments separately and schedule PCM against the muted video's clock. */
(function(root){
  'use strict';
  const bytes=data=>data instanceof ArrayBuffer?new Uint8Array(data):new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
  const decodePacket=typeof module!=='undefined'?require('./audio-file.js').buildAudioFile:root.LiveAudioFile.buildAudioFile;
  class StreamAudio{
    constructor(video,onError=()=>{}){
      this.video=video;this.onError=onError;this.entries=[];this.sources=new Set();
      this.enabled=false;this.disposed=false;this.generation=0;this.failures=0;
      this.onReset=event=>{if(event.type==='waiting')this.waiting=true;this.stopSources();this.tick()};
      this.onTick=event=>{if(event.type==='playing')this.waiting=false;this.tick()};
      for(const event of ['pause','waiting','seeking','ratechange'])video.addEventListener(event,this.onReset);
      for(const event of ['playing','timeupdate','seeked'])video.addEventListener(event,this.onTick);
      this.timer=setInterval(()=>this.tick(),50);
    }
    static attach(engine,video,onError){
      // This adapter is pinned to the bundled mpegts.js 1.8.2 main-thread MSE
      // controller. Demuxing can still use a worker; no global prototype patch.
      const controller=engine._player_engine?._mse_controller;
      if(!controller?.appendInitSegment||!controller?.appendMediaSegment)throw Error('直播音频分片接口不可用');
      const audio=new StreamAudio(video,onError);
      audio.getMediaInfo=()=>engine.mediaInfo;
      const init=controller.appendInitSegment,media=controller.appendMediaSegment;
      const initHook=function(segment,...args){audio.captureInit(segment);return init.call(this,segment,...args)};
      const mediaHook=function(segment,...args){audio.captureMedia(segment);return media.call(this,segment,...args)};
      controller.appendInitSegment=initHook;controller.appendMediaSegment=mediaHook;
      audio.restore=()=>{
        if(controller.appendInitSegment===initHook)controller.appendInitSegment=init;
        if(controller.appendMediaSegment===mediaHook)controller.appendMediaSegment=media;
      };
      return audio;
    }
    captureInit(segment){
      if(this.disposed||segment.type!=='audio')return;
      const init=bytes(segment.data);
      if(this.init&&this.init.length===init.length&&this.init.every((n,i)=>n===init[i]))return;
      this.init=init.slice();this.codec=segment.codec||segment.container||'unknown';this.entries=[];this.generation++;this.stopSources();this.failures=0;
    }
    captureMedia(segment){
      if(this.disposed||segment.type!=='audio'||!segment.data?.byteLength)return;
      this.originalCodec=this.getMediaInfo?.()?.audioCodec||this.originalCodec;
      const start=segment.info?.beginDts/1000,end=segment.info?.endDts/1000;
      if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)return;
      const data=bytes(segment.data);
      if(data.length>8*1024*1024)return this.fail(Error('音频分片过大'));
      this.entries.push({start,end,data:data.slice(),buffer:null,scheduled:false});
      this.prune();this.tick();
    }
    activate(context,gain){
      if(this.disposed)return;
      this.context=context;this.gain=gain;this.tick();
    }
    setEnabled(enabled){
      if(this.enabled===enabled)return;
      this.enabled=enabled;
      if(!enabled)this.stopSources();
      this.tick();
    }
    prune(){
      const now=this.video.currentTime||0;
      this.entries=this.entries.filter(entry=>entry.end>now-.25);
      let size=this.entries.reduce((sum,entry)=>sum+(entry.data?.byteLength||0)+(entry.buffer?entry.buffer.length*entry.buffer.numberOfChannels*4:0),0);
      while(this.entries.length>160||size>24*1024*1024){
        const entry=this.entries.shift();
        size-=(entry.data?.byteLength||0)+(entry.buffer?entry.buffer.length*entry.buffer.numberOfChannels*4:0);
      }
    }
    async pump(){
      if(this.decoding||!this.enabled||!this.context||!this.init||this.disposed||this.failed)return;
      const now=this.video.currentTime||0;
      const entry=this.entries.find(item=>!item.buffer&&!item.failed&&item.end>now&&item.start<now+8);
      if(!entry)return;
      const generation=this.generation;this.decoding=true;
      try{
        const buffer=await this.context.decodeAudioData(decodePacket(this.init,entry.data,{codec:this.originalCodec}));
        if(this.disposed||generation!==this.generation)return;
        entry.buffer=buffer;entry.data=null;this.failures=0;
      }catch(error){
        if(this.disposed||generation!==this.generation)return;
        entry.failed=true;
        this.lastError={name:error?.name||'DecodeError',message:error?.message||String(error),codec:this.originalCodec||this.codec,containerCodec:this.codec,initBytes:this.init?.length,fragmentBytes:entry.data?.length};
        if(++this.failures>=3)this.fail(error);
      }finally{
        this.decoding=false;
        if(!this.disposed){this.schedule();this.pump()}
      }
    }
    stopSources(){
      for(const source of this.sources){source.onended=null;try{source.stop()}catch{}source.disconnect()}
      this.sources.clear();this.anchor=null;
      for(const entry of this.entries)entry.scheduled=false;
    }
    tick(){
      if(this.disposed)return;
      this.prune();
      if(!this.enabled||!this.context||this.waiting||this.video.paused||this.video.seeking||this.video.readyState<2||this.context.state!=='running'){
        if(this.sources.size)this.stopSources();
        return;
      }
      this.schedule();this.pump();
    }
    schedule(){
      if(this.disposed||this.failed||!this.enabled||!this.context||this.context.state!=='running'||this.waiting||this.video.paused||this.video.seeking||this.video.readyState<2)return;
      const videoTime=this.video.currentTime||0,clock=this.context.currentTime,rate=this.video.playbackRate||1;
      if(this.anchor&&Math.abs(this.anchor.video+(clock-this.anchor.clock)*this.anchor.rate-videoTime)>.12)this.stopSources();
      if(!this.anchor)this.anchor={video:videoTime,clock,rate};
      for(const entry of this.entries){
        if(!entry.buffer||entry.scheduled||entry.start>videoTime+1.5)continue;
        const when=clock+Math.max(.025,(entry.start-videoTime)/rate);
        const offset=Math.max(0,videoTime+(when-clock)*rate-entry.start);
        const duration=Math.min(entry.buffer.duration,entry.end-entry.start)-offset;
        entry.scheduled=true;
        if(duration<=.005)continue;
        const source=this.context.createBufferSource();source.buffer=entry.buffer;source.playbackRate.value=rate;
        source.connect(this.gain);this.sources.add(source);
        source.onended=()=>{this.sources.delete(source);source.disconnect()};
        source.start(when,offset,duration);
      }
    }
    fail(error){
      if(this.failed||this.disposed)return;
      this.failed=true;this.stopSources();this.onError(error);
    }
    destroy(){
      if(this.disposed)return;
      this.disposed=true;this.generation++;clearInterval(this.timer);this.stopSources();this.restore?.();
      for(const event of ['pause','waiting','seeking','ratechange'])this.video.removeEventListener(event,this.onReset);
      for(const event of ['playing','timeupdate','seeked'])this.video.removeEventListener(event,this.onTick);
      this.entries=[];this.init=null;this.context=null;this.gain=null;
    }
  }
  root.LiveStreamAudio=StreamAudio;
  if(typeof module!=='undefined')module.exports={StreamAudio,decodePacket};
})(typeof window!=='undefined'?window:globalThis);
