/* Convert the bundled mpegts audio fragments into complete, non-fragmented
 * audio MP4 files. decodeAudioData is a file decoder, not a streaming decoder. */
(function(root){
  'use strict';
  const bytes=data=>data instanceof ArrayBuffer?new Uint8Array(data):new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
  const view=data=>new DataView(data.buffer,data.byteOffset,data.byteLength);
  const typeAt=(data,at)=>String.fromCharCode(...data.subarray(at,at+4));
  function readBoxes(data,start=0,end=data.length){
    const result=[],v=view(data);
    for(let at=start;at<end;){
      if(at+8>end)throw Error('MP4 box header truncated');
      let size=v.getUint32(at),header=8;
      if(size===1){if(at+16>end)throw Error('MP4 large box truncated');size=Number(v.getBigUint64(at+8));header=16}
      if(size===0)size=end-at;
      if(!Number.isSafeInteger(size)||size<header||at+size>end)throw Error('MP4 box size invalid');
      result.push({type:typeAt(data,at+4),start:at,body:at+header,end:at+size});at+=size;
    }
    return result;
  }
  const need=(boxes,type)=>{const box=boxes.find(item=>item.type===type);if(!box)throw Error('MP4 missing '+type);return box};
  const children=(data,box)=>readBoxes(data,box.body,box.end);
  const join=parts=>{const result=new Uint8Array(parts.reduce((sum,part)=>sum+part.length,0));let at=0;for(const part of parts){result.set(part,at);at+=part.length}return result};
  function box(type,...parts){const data=new Uint8Array(8+parts.reduce((sum,part)=>sum+part.length,0));view(data).setUint32(0,data.length);for(let i=0;i<4;i++)data[4+i]=type.charCodeAt(i);let at=8;for(const part of parts){data.set(part,at);at+=part.length}return data}
  function words(...values){const data=new Uint8Array(values.length*4),v=view(data);values.forEach((n,i)=>v.setUint32(i*4,n));return data}
  function timescale(data,box){const at=box.body+(data[box.body]===1?20:12);if(at+4>box.end)throw Error('MP4 timescale truncated');const n=view(data).getUint32(at);if(!n)throw Error('MP4 timescale is zero');return n}
  function durationBox(data,box,duration){
    const result=data.slice(box.start,box.end),v=view(result),version=data[box.body];
    const at=box.body-box.start+(box.type==='tkhd'?(version===1?28:20):(version===1?24:16));
    if(at+(version===1?8:4)>result.length||!Number.isSafeInteger(duration)||duration<0||duration>0xffffffff)throw Error('MP4 duration invalid');
    if(version===1){v.setUint32(at,0);v.setUint32(at+4,duration)}else v.setUint32(at,duration);
    return result;
  }
  function descriptor(data,at,end){
    const start=at,tag=data[at++];let size=0,done=false;
    for(let i=0;i<4;i++){if(at>=end)throw Error('AAC descriptor truncated');const n=data[at++];size=size*128+(n&127);if(!(n&128)){done=true;break}}
    if(!done||at+size>end)throw Error('AAC descriptor size invalid');
    return {tag,start,body:at,end:at+size};
  }
  function packDescriptor(tag,body){
    let n=body.length;const length=[n&127];while((n=Math.floor(n/128))>0)length.unshift((n&127)|128);
    return join([new Uint8Array([tag,...length]),body]);
  }
  function audioDescription(data,stsd,codec){
    if(codec!=='mp4a.40.2')return data.slice(stsd.start,stsd.end);
    const entry=need(readBoxes(data,stsd.body+8,stsd.end),'mp4a');
    const entries=readBoxes(data,entry.body+28,entry.end),esds=need(entries,'esds');
    const es=descriptor(data,esds.body+4,esds.end);
    if(es.tag!==3||data[es.body+2]!==0)throw Error('AAC ES descriptor unsupported');
    const decoder=descriptor(data,es.body+3,es.end);
    if(decoder.tag!==4||decoder.body+13>decoder.end)throw Error('AAC decoder descriptor invalid');
    const config=descriptor(data,decoder.body+13,decoder.end);
    if(config.tag!==5||config.end-config.body<2)throw Error('AAC configuration missing');
    // mpegts.js advertises stereo AAC-LC as HE-AAC for browser switching.
    // A standalone file must describe the source codec, as reported by its
    // public MediaInfo, rather than that MSE compatibility configuration.
    if(data[config.body]>>>3!==5)return data.slice(stsd.start,stsd.end);
    const asc=new Uint8Array([(2<<3)|(data[config.body]&7),data[config.body+1]&248]);
    const newDecoder=packDescriptor(4,join([data.slice(decoder.body,config.start),packDescriptor(5,asc),data.slice(config.end,decoder.end)]));
    const newEs=packDescriptor(3,join([data.slice(es.body,decoder.start),newDecoder,data.slice(decoder.end,es.end)]));
    const newEsds=box('esds',data.slice(esds.body,esds.body+4),newEs);
    const newEntry=box('mp4a',data.slice(entry.body,entry.body+28),...entries.map(child=>child===esds?newEsds:data.slice(child.start,child.end)));
    return box('stsd',data.slice(stsd.body,stsd.body+8),newEntry);
  }
  function buildAudioFile(init,segment,{codec}={}){
    const header=bytes(init),media=bytes(segment);
    // The MPEG audio path has no MP4 initialization segment.
    if(!header.length)return media.slice().buffer;
    const top=readBoxes(header),moov=need(top,'moov'),movie=children(header,moov),mvhd=need(movie,'mvhd');
    const trak=need(movie,'trak'),track=children(header,trak),mdia=need(track,'mdia'),mdiaBoxes=children(header,mdia);
    const mdhd=need(mdiaBoxes,'mdhd'),handler=need(mdiaBoxes,'hdlr');
    if(typeAt(header,handler.body+8)!=='soun')throw Error('MP4 track is not audio');
    const mediaScale=timescale(header,mdhd),movieScale=timescale(header,mvhd);
    const sizes=[],durations=[],payload=[];
    const fragmentBoxes=readBoxes(media),v=view(media);
    for(const moof of fragmentBoxes.filter(item=>item.type==='moof')){
      const mdat=fragmentBoxes.find(item=>item.type==='mdat'&&item.start>=moof.end);
      if(!mdat)throw Error('MP4 missing audio payload');
      const traf=need(children(media,moof),'traf'),trafBoxes=children(media,traf),tfhd=need(trafBoxes,'tfhd');
      const flags=v.getUint32(tfhd.body)&0xffffff;let cursor=tfhd.body+8,defaultDuration=0,defaultSize=0;
      if(flags&1)throw Error('MP4 absolute fragment offsets unsupported');
      if(flags&2)cursor+=4;
      if(flags&8){if(cursor+4>tfhd.end)throw Error('MP4 tfhd truncated');defaultDuration=v.getUint32(cursor);cursor+=4}
      if(flags&16){if(cursor+4>tfhd.end)throw Error('MP4 tfhd truncated');defaultSize=v.getUint32(cursor);cursor+=4}
      let nextData=mdat.body;
      for(const trun of trafBoxes.filter(item=>item.type==='trun')){
        if(trun.body+8>trun.end)throw Error('MP4 trun truncated');
        const runFlags=v.getUint32(trun.body)&0xffffff,count=v.getUint32(trun.body+4);cursor=trun.body+8;
        if(!count||count>65536)throw Error('MP4 sample count invalid');
        if(runFlags&1){if(cursor+4>trun.end)throw Error('MP4 data offset truncated');nextData=moof.start+v.getInt32(cursor);cursor+=4}
        if(runFlags&4)cursor+=4;
        const sampleStart=nextData;
        for(let i=0;i<count;i++){
          let duration=defaultDuration,size=defaultSize;
          if(runFlags&256){if(cursor+4>trun.end)throw Error('MP4 sample duration truncated');duration=v.getUint32(cursor);cursor+=4}
          if(runFlags&512){if(cursor+4>trun.end)throw Error('MP4 sample size truncated');size=v.getUint32(cursor);cursor+=4}
          if(runFlags&1024)cursor+=4;
          if(runFlags&2048)cursor+=4;
          if(cursor>trun.end||!duration||!size||nextData<mdat.body||nextData+size>mdat.end)throw Error('MP4 sample range invalid');
          sizes.push(size);durations.push(duration);nextData+=size;
        }
        payload.push(media.subarray(sampleStart,nextData));
      }
    }
    if(!sizes.length)throw Error('MP4 has no complete audio samples');
    const trackDuration=durations.reduce((sum,n)=>sum+n,0),movieDuration=Math.round(trackDuration*movieScale/mediaScale);
    const runs=[];for(const n of durations){const last=runs[runs.length-1];if(last&&last[1]===n)last[0]++;else runs.push([1,n])}
    const stts=box('stts',words(0,runs.length,...runs.flat()));
    const stsc=box('stsc',words(0,1,1,sizes.length,1));
    const stsz=box('stsz',words(0,0,sizes.length,...sizes));
    function rewrite(parent,offset){
      const result=[];
      for(const item of children(header,parent)){
        if(item.type==='mvex'||item.type==='edts')continue;
        if(item.type==='mvhd'||item.type==='tkhd')result.push(durationBox(header,item,movieDuration));
        else if(item.type==='mdhd')result.push(durationBox(header,item,trackDuration));
        else if(item.type==='stbl'){
          const stsd=need(children(header,item),'stsd');
          result.push(box('stbl',audioDescription(header,stsd,codec),stts,stsc,stsz,box('stco',words(0,1,offset))));
        }else if(['trak','mdia','minf'].includes(item.type))result.push(rewrite(item,offset));
        else result.push(header.slice(item.start,item.end));
      }
      return box(parent.type,...result);
    }
    const ftyp=need(top,'ftyp'),fileType=header.slice(ftyp.start,ftyp.end),placeholder=rewrite(moov,0);
    const index=rewrite(moov,fileType.length+placeholder.length+8);
    return join([fileType,index,box('mdat',...payload)]).buffer;
  }
  root.LiveAudioFile={buildAudioFile,readBoxes};
  if(typeof module!=='undefined')module.exports={buildAudioFile,readBoxes};
})(typeof window!=='undefined'?window:globalThis);
