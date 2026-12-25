'use strict';
const state={titlesHidden:false,columns:loadColumns(),activePanel:null,pageFullscreen:null,tiles:[],history:loadHistory(),presets:[],presetsCollapsed:loadPresetCollapsed(),presetStatus:null,presetPolling:false,presetCheckedAt:0,presetPollTimer:null,sizes:loadSizes(),audio:loadAudio(),masterVolume:1,masterMuted:true,toastTimer:null,refreshingAll:false};
if(Number.isFinite(Number(state.audio.masterVolume)))state.masterVolume=Math.max(0,Math.min(1,Number(state.audio.masterVolume)));
if(typeof state.audio.masterMuted==='boolean')state.masterMuted=state.audio.masterMuted;
const $=s=>document.querySelector(s);
// 画面最小宽度：常规画面 220px，竖屏画面（视频宽高比<1）可再缩到 160px；
// 自动分栏仍按 300px 的舒适宽度计算列数，避免默认布局突然变密。
const MIN_TILE_WIDTH=220,MIN_PORTRAIT_WIDTH=160,AUTO_COLUMN_MIN=300;
const minWidthFor=s=>s?.pictureRatio<1?MIN_PORTRAIT_WIDTH:MIN_TILE_WIDTH;
function loadHistory(){
  try{
    const saved=localStorage.getItem('pel-watch-history-v2');
    const entries=JSON.parse(saved??localStorage.getItem('pel-watch-history-v1')??'[]');
    if(!Array.isArray(entries))return [];
    const rooms=new Map();
    for(const item of entries){
      if(!item||typeof item!=='object')continue;
      const ids=saved===null?(Array.isArray(item.ids)?item.ids:[]):[item.key];
      for(const id of ids){const key=roomRef(id);if(key&&!rooms.has(key))rooms.set(key,{key,name:typeof item.name==='string'?item.name:'',at:item.at||''})}
    }
    return [...rooms.values()].slice(0,30);
  }catch{return []}
}
function loadSizes(){try{const value=JSON.parse(localStorage.getItem('pel-watch-sizes-v1')||'{}');return Object.fromEntries(Object.entries(value||{}).filter(([,width])=>Number.isFinite(width)&&width>=MIN_PORTRAIT_WIDTH&&width<=1200))}catch{return{}}}
function loadColumns(){try{const value=Number(localStorage.getItem('pel-watch-columns-v1'));return Number.isInteger(value)&&value>=1&&value<=4?value:0}catch{return 0}}
function loadPresetCollapsed(){try{return localStorage.getItem('pel-preset-collapsed-v1')==='1'}catch{return false}}
function storeLocal(key,value){try{localStorage.setItem(key,JSON.stringify(value))}catch{toast('本机记录未能保存，当前页面仍可使用')}}
function loadAudio(){try{const value=JSON.parse(localStorage.getItem('pel-watch-audio-v1')||'{}');return value&&typeof value==='object'?value:{}}catch{return{}}}
function saveHistory(){state.history=state.history.slice(0,30);storeLocal('pel-watch-history-v2',state.history);renderHistory()}
function saveSizes(){storeLocal('pel-watch-sizes-v1',state.sizes);syncLayoutControls()}
function saveAudio(){const rooms={};state.tiles.forEach(s=>{rooms[s.key]={volume:s.volume,muted:s.muted}});state.audio.rooms={...state.audio.rooms,...rooms};state.audio.masterVolume=state.masterVolume;state.audio.masterMuted=state.masterMuted;storeLocal('pel-watch-audio-v1',state.audio)}
function toast(message){const el=$('#toast');el.textContent=message;el.classList.add('show');clearTimeout(state.toastTimer);state.toastTimer=setTimeout(()=>el.classList.remove('show'),2200)}
const PLATFORM_LABELS={douyin:'抖音',douyu:'斗鱼',huya:'虎牙',kuaishou:'快手'};
function roomRef(value,sessions){
  const text=String(value||'').trim();
  let m=text.match(/^(douyin|douyu|huya|kuaishou)[:：]([A-Za-z0-9_-]{1,80})$/i);
  if(m){const platform=m[1].toLowerCase();return `${platform}:${m[2]}`}
  if(/^\d{4,20}$/.test(text))return `douyin:${text}`;
  let url;try{url=new URL(text.startsWith('//')?`https:${text}`:/^https?:\/\//i.test(text)?text:`https://${text}`)}catch{return ''}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port)return '';
  const hosts={'live.douyin.com':'douyin','douyin.com':'douyin','www.douyin.com':'douyin','www.douyu.com':'douyu','douyu.com':'douyu','www.huya.com':'huya','huya.com':'huya','m.huya.com':'huya','live.kuaishou.com':'kuaishou','live.kuaishou.cn':'kuaishou','www.kuaishou.com':'kuaishou','kuaishou.com':'kuaishou'};
  if(!Object.prototype.hasOwnProperty.call(hosts,url.hostname))return '';
  const platform=hosts[url.hostname];
  const pattern=platform==='douyin'?/^\/(?:follow\/live\/)?([A-Za-z0-9_-]{1,80})\/?$/:platform==='kuaishou'?/^\/(?:u|profile)\/([A-Za-z0-9_-]{1,80})\/?$/:/^\/([A-Za-z0-9_-]{1,80})\/?$/;
  const match=url.pathname.match(pattern);
  if(!match)return '';
  const key=`${platform}:${match[1]}`;
  const session=url.searchParams.get('room_id');
  if(platform==='douyin'&&sessions&&/^\d{10,20}$/.test(session))sessions.set(key,session);
  return key;
}
function refParts(value){const text=String(value||'');const m=text.match(/^(douyu|douyin|huya|kuaishou):(.*)$/i);return m?{platform:m[1].toLowerCase(),room:m[2],key:`${m[1].toLowerCase()}:${m[2]}`}:{platform:'douyin',room:text,key:`douyin:${text}`}}
function pastedRoomRef(value,sessions){
  const direct=roomRef(value,sessions);
  if(direct)return direct;
  let url;try{url=new URL(value.startsWith('//')?`https:${value}`:/^https?:\/\//i.test(value)?value:`https://${value}`)}catch{return ''}
  if(!['v.douyin.com','v.kuaishou.com'].includes(url.hostname)||url.username||url.password||url.port)return '';
  const match=url.pathname.match(/^\/([A-Za-z0-9_-]{1,80})\/?$/);
  return match?(url.hostname==='v.douyin.com'?`https://v.douyin.com/${match[1]}/`:`https://v.kuaishou.com/${match[1]}/`):'';
}
function roomRefsFromText(value,sessions){
  // When a chat application copies a Markdown link, use its destination.
  const text=String(value||'').replace(/\\(?=[:/&?=])/g,'').replace(/\[[^\]\r\n]*\]\(([^)\r\n]*)\)/g,' $1 ');
  const tokens=text.split(/[\s,，;；、()[\]<>（）【】《》「」『』"'“”‘’。！？\u200b]+/);
  const refs=tokens.map(token=>{
    const clean=token.replace(/[.!?]+$/,'');
    const direct=pastedRoomRef(clean,sessions);
    if(direct)return direct;
    // Share captions may be attached directly to the URL.
    const caption=clean.match(/^(?!https?[:：])[^./:?&#=]+[：:](.+)$/i)||clean.match(/^[\u3400-\u9fff]+((?:https?:)?\/\/.+)$/i);
    return caption?pastedRoomRef(caption[1],sessions):'';
  });
  return [...new Set(refs.filter(Boolean))];
}
function idsFromInput(sessions){return roomRefsFromText($('#roomInput').value,sessions)}
async function expandRoomRefs(refs){
  const ids=[],errors=[];
  for(const ref of refs){
    if(!ref.startsWith('https://v.douyin.com/')&&!ref.startsWith('https://v.kuaishou.com/')){ids.push(ref);continue}
    const platform=ref.startsWith('https://v.kuaishou.com/')?'kuaishou':'douyin';
    try{
      const code=new URL(ref).pathname.split('/')[1];
      const response=await fetch(`/api/expand-${platform}?code=${encodeURIComponent(code)}`);
      const value=await response.json();
      if(!response.ok)throw Error(value.error||`${platform==='douyin'?'抖音':'快手'}短链接暂时无法解析`);
      const validRoom=platform==='douyin'?/^\d{4,20}$/:/^[A-Za-z0-9_-]{1,80}$/;
      if(!validRoom.test(value.room))throw Error(`${platform==='douyin'?'抖音':'快手'}短链接未返回有效房间号`);
      ids.push(`${platform}:${value.room}`);
    }catch(error){reportClientFault('link_expand_failed',{platform,detail:error.message||'短链接暂时无法解析'});errors.push(error.message||`${ref.startsWith('https://v.douyin.com/')?'抖音':'快手'}短链接暂时无法解析`)}
  }
  return {ids:[...new Set(ids)],errors};
}
function preservePastedLines(event){
  const text=event.clipboardData?.getData('text/plain');
  if(!text||!/[\r\n]/.test(text))return;
  const input=event.currentTarget;
  event.preventDefault();
  input.setRangeText(text.replace(/[\r\n]+/g,' '),input.selectionStart,input.selectionEnd,'end');
}
function refLabel(key){const ref=refParts(key);return `${PLATFORM_LABELS[ref.platform]} ${ref.room}`}
function remember(ids){
  if(!ids.length)return;
  const at=new Date().toISOString();
  state.history=[...ids.map(key=>({...state.history.find(item=>item.key===key),key,at})),...state.history.filter(item=>!ids.includes(item.key))];saveHistory();
}
function rememberAnchor(s,name){
  const item=state.history.find(item=>item.key===s.key);
  if(item&&name&&item.name!==name){item.name=name;saveHistory()}
}
function layoutMetrics(){
  const available=$('#grid').clientWidth||300;
  const gap=parseFloat(getComputedStyle($('#grid')).columnGap)||0;
  const maxColumns=Math.max(1,Math.min(4,Math.floor((available+gap)/(AUTO_COLUMN_MIN+gap))));
  return {available,gap,maxColumns};
}
function widthFor(s){
  if(s.customWidth)return s.width;
  const {available,gap,maxColumns}=layoutMetrics();
  const columns=state.columns?Math.min(state.columns,maxColumns):maxColumns;
  const cards=visualTiles(),portraits=cards.filter(card=>card.pictureRatio<1).length;
  if(!state.columns&&maxColumns>1&&portraits>0&&portraits<cards.length){
    // Reserve room beside tall pictures for a second row of wide pictures.
    const slots=Math.min(cards.length,Math.max(2,maxColumns-1));
    const tallSlots=Math.min(portraits,Math.max(1,slots-Math.min(cards.length-portraits,slots-1)));
    const wideSlots=slots-tallSlots;
    const usable=available-(slots-1)*gap;
    const tallWidth=Math.max(MIN_PORTRAIT_WIDTH,Math.floor(usable*.6/(wideSlots+tallSlots*.6)));
    const wideWidth=Math.floor((usable-tallSlots*tallWidth)/wideSlots);
    if(wideWidth>=MIN_TILE_WIDTH)return s.pictureRatio<1?tallWidth:wideWidth;
  }
  return Math.max(minWidthFor(s),Math.floor((available-(columns-1)*gap)/columns));
}
function applyWidth(s,showLabel=false,available=Infinity){
  s.width=Math.max(minWidthFor(s),Math.min(1200,Math.round(s.width)));
  const width=`${s.width}px`;
  if(s.tile.style.width!==width)s.tile.style.setProperty('width',width,'important');
  if(showLabel){s.sizeLabel.textContent=`${Math.min(s.width,available)}px`;s.sizeLabel.hidden=false}
}
function visualTiles(){return state.tiles.flatMap(s=>s.cameraView?[s,s.cameraView]:[s]).sort((a,b)=>(a.order??0)-(b.order??0))}
function setVisualOrder(cards){cards.forEach((card,index)=>{card.order=index;card.tile.style.order=String(index)})}
let layoutPinOrder=0;
function fitsBetween(rect,placed,gap){
  return placed.every(other=>rect.x+rect.width+gap<=other.x||other.x+other.width+gap<=rect.x||rect.y+rect.height+gap<=other.y||other.y+other.height+gap<=rect.y);
}
function snappedTilePosition(size,x,y,peers,available,gap,snap=true){
  const {width,height}=size;
  x=Math.max(0,Math.min(available-width,Math.round(x)));
  y=Math.max(0,Math.round(y));
  const desired={x,y,width,height};
  if(!snap)return desired;

  const distance=36;
  const xs=[{edge:0},{edge:available-width}],ys=[{edge:0}];
  for(const peer of peers){
    const right=peer.x+peer.width,bottom=peer.y+peer.height;
    xs.push(...[peer.x,right+gap,peer.x-width-gap,right-width].map(edge=>({edge,peer})));
    ys.push(...[peer.y,bottom+gap,peer.y-height-gap,bottom-height].map(edge=>({edge,peer})));
  }
  // Only use edges of nearby cards, and only when the resulting rectangle fits.
  const candidates=(value,edges,max=Infinity)=>[
    ...edges.filter(({edge})=>edge>=0&&edge<=max&&Math.abs(edge-value)<=distance)
      .map(({edge,peer})=>({value:edge,peer,score:Math.abs(edge-value)-distance})),
    {value,score:0}
  ];
  const closeOnAxis=(start,length,peerStart,peerLength)=>
    start<=peerStart+peerLength+gap+distance&&peerStart<=start+length+gap+distance;
  let best=null,bestScore=Infinity;
  for(const horizontal of candidates(x,xs,available-width)){
    for(const vertical of candidates(y,ys)){
      const position={...desired,x:horizontal.value,y:vertical.value};
      if(horizontal.peer&&!closeOnAxis(position.y,height,horizontal.peer.y,horizontal.peer.height))continue;
      if(vertical.peer&&!closeOnAxis(position.x,width,vertical.peer.x,vertical.peer.width))continue;
      const score=horizontal.score+vertical.score;
      if(score<bestScore&&fitsBetween(position,peers,gap)){
        best=position;bestScore=score;
      }
    }
  }
  // Dropping well inside an occupied window is still allowed to reorder it.
  return best||desired;
}
function preserveTilePositions(){
  const {available,maxColumns}=layoutMetrics();
  if(maxColumns===1||visualTiles().length<2)return;
  for(const card of visualTiles()){
    if(card.bounds&&!card.pin)card.pin={x:card.bounds.x/available,y:card.bounds.y/available,rank:0};
  }
}
function arrangeTiles(){
  const grid=$('#grid'),{available,gap,maxColumns}=layoutMetrics();
  const cards=visualTiles();
  const sizes=cards.map(card=>({card,width:Math.ceil(card.tile.offsetWidth),height:Math.ceil(card.tile.offsetHeight)}));
  const placed=[];
  if(maxColumns>1){
    // Keep the canvas anchored at the top-left. When every card has a saved
    // free position and the corner is empty, release the oldest pin so the
    // normal flow can fill that opening.
    const pinned=sizes.filter(({card})=>card.pin);
    const releasable=pinned.filter(({card})=>!card.pin.keepAtPosition);
    if(releasable.length&&!pinned.some(({card})=>card.pin.x<=0.001&&card.pin.y<=0.001)){
      releasable.sort((a,b)=>(a.card.pin.rank??0)-(b.card.pin.rank??0))[0].card.pin=null;
    }
    // Most recently moved cards take priority when two saved positions collide.
    for(const size of sizes.filter(({card})=>card.pin).sort((a,b)=>b.card.pin.rank-a.card.pin.rank)){
      const {card,width}=size;
      const rect={...size,x:Math.max(0,Math.min(available-width,Math.round(card.pin.x*available))),y:Math.max(0,Math.round(card.pin.y*available))};
      if(fitsBetween(rect,placed,gap))placed.push(rect);
      else card.pin=null;
    }
  }
  // Fill the first open space top-to-bottom. Wide pictures go first in the
  // automatic mixed layout so narrow columns remain available for tall ones.
  const remaining=sizes.filter(size=>!placed.some(rect=>rect.card===size.card));
  if(!state.columns&&maxColumns>1)remaining.sort((a,b)=>Number(a.card.pictureRatio<1)-Number(b.card.pictureRatio<1));
  for(const size of remaining){
    const xs=[...new Set([0,...placed.map(rect=>rect.x+rect.width+gap)])].sort((a,b)=>a-b);
    const ys=[...new Set([0,...placed.map(rect=>rect.y+rect.height+gap)])].sort((a,b)=>a-b);
    let position;
    for(const y of ys){
      const x=xs.find(x=>x+size.width<=available&&fitsBetween({...size,x,y},placed,gap));
      if(x!==undefined){position={...size,x,y};break}
    }
    if(position)placed.push(position);
  }
  for(const {card,x,y,width,height} of placed){
    card.bounds={x,y,width,height};
    card.tile.style.setProperty('--tile-x',`${x}px`);
    card.tile.style.setProperty('--tile-y',`${y}px`);
  }
  grid.style.height=`${Math.max(0,...placed.map(rect=>rect.y+rect.height))}px`;
}
function fitTiles(){
  if(activeReorder||visualTiles().some(card=>currentFullscreen()===card.tile))return;
  visualTiles().forEach(s=>{if(s.tile.classList.contains('resizing'))return;if(!s.customWidth)s.width=widthFor(s);applyWidth(s)});
  arrangeTiles();syncLayoutControls();
}
function setPictureRatio(card,ratio){
  if(!Number.isFinite(ratio)||ratio<=0||card.pictureRatio===ratio)return false;
  card.pictureRatio=ratio;
  card.tile.style.setProperty('--picture-ratio',String(ratio));
  return true;
}
function updatePictureRatios(s){
  const {videoWidth,videoHeight}=s.video;
  if(!videoWidth||!videoHeight)return;
  const ratio=videoWidth/videoHeight;
  const regionRatio=region=>region?ratio*region.w/region.h:ratio;
  const regions=s.viewMode!=='full'?s.split?.regions:null;
  let changed=setPictureRatio(s,regionRatio(regions?.[s.viewMode==='camera'?'camera':'game']));
  if(s.cameraView)changed=setPictureRatio(s.cameraView,regionRatio(regions?.camera))||changed;
  if(changed)fitTiles();
}
function syncLayoutControls(){
  const custom=visualTiles().some(s=>s.customWidth||s.pin);
  const {maxColumns}=layoutMetrics();
  const columns=state.columns?Math.min(state.columns,maxColumns):0;
  const menu=$('#layoutMenu');
  menu.querySelectorAll('[data-columns]').forEach(option=>{
    const count=Number(option.dataset.columns);
    option.disabled=count>maxColumns;
    option.setAttribute('aria-pressed',String(!custom&&count===columns));
  });
  $('#layoutMenuLabel').textContent=maxColumns<4?`每行显示（当前最多 ${maxColumns} 格）`:'每行显示';
  $('#layoutCustomStatus').hidden=!custom;
  $('#layoutToggle').setAttribute('aria-label',custom?'画面调整，当前为手动布局':columns?`画面调整，当前每行${columns}格`:'画面调整，当前为自动排列');
}
function selectLayout(columns){
  if(!Number.isInteger(columns)||columns<0||columns>layoutMetrics().maxColumns||activeResize||activeReorder)return;
  state.columns=columns;
  storeLocal('pel-watch-columns-v1',columns);
  // Selecting a preset explicitly replaces manual sizes of current windows.
  // Ordinary viewport changes and opening panels still preserve manual sizes.
  visualTiles().forEach(s=>{s.customWidth=false;s.pin=null;delete state.sizes[s.key];s.sizeLabel.hidden=true});
  fitTiles();saveSizes();
}
function compactLayout(){
  if(activeResize||activeReorder)return;
  visualTiles().forEach(card=>{card.pin=null});
  fitTiles();toast('已恢复左上自动排列');
}
function updateDesk(){const count=state.tiles.length;$('#roomCount').textContent=`${count} 路`;$('#emptyState').hidden=count>0;fitTiles();renderHistory();renderMixer();syncLayoutControls();syncRefreshAll()}
function safeTitle(value){return String(value||'公开直播间').replace(/[<>]/g,'')}
function renderAnchor(s,value){
  const anchor=value.anchor||{},name=String(anchor.name||'').trim();
  rememberAnchor(s,name);
  s.anchorName.textContent=name||'主播信息暂不可用';s.anchorName.title=name||`房间 ${s.room}`;
  const title=safeTitle(value.title);s.name.textContent=title===name?`${PLATFORM_LABELS[s.platform]} · 房间 ${s.room}`:title;s.name.title=s.name.textContent;
  s.avatarFallback.textContent=name?[...name][0]:'播';
  s.avatar.hidden=true;s.avatar.removeAttribute('src');
  let avatar;try{avatar=new URL(anchor.avatar)}catch{return}
  if(avatar.protocol!=='https:')return;
  s.avatar.onload=()=>{s.avatar.hidden=false};s.avatar.onerror=()=>{s.avatar.hidden=true};s.avatar.src=avatar.href;
}
function setStatus(s,label,kind=''){s.status.textContent=label;s.status.className='status '+kind;s.loader.hidden=!(label==='连接中'||label==='解析中');if(state.activePanel==='mixer')syncMixer()}
// iOS can echo an assigned volume without changing the audible output.
// Desktop-mode iPads identify as Macs, so include the touch-capable Mac case.
const appleMobileAudio=/iPad|iPhone|iPod/.test(navigator.userAgent||'')||
  ((navigator.platform==='MacIntel'||/Macintosh/.test(navigator.userAgent||''))&&navigator.maxTouchPoints>1);
const needsAudioGain=appleMobileAudio||(()=>{const video=document.createElement('video');video.volume=.5;return video.volume!==.5})();
let mixerAudioContext=null;
function resumeMixerAudio(){
  if(mixerAudioContext&&mixerAudioContext.state!=='running'&&mixerAudioContext.state!=='closed')mixerAudioContext.resume().catch(()=>{});
}
function ensureAudioGain(s){
  if(!needsAudioGain||s.audioGain||s.audioGainFailed||s.disposed)return;
  const AudioContext=window.AudioContext||window.webkitAudioContext;
  if(!AudioContext)return;
  try{
    mixerAudioContext=mixerAudioContext||new AudioContext();
    const gain=mixerAudioContext.createGain();
    gain.gain.value=0;
    const source=appleMobileAudio?null:mixerAudioContext.createMediaElementSource(s.video);
    source?.connect(gain);gain.connect(mixerAudioContext.destination);
    s.audioSource=source;s.audioGain=gain;
  }catch{
    s.audioGainFailed=true;
    toast('当前浏览器未能启用音量调节，请刷新页面重试');
  }
}
function releaseAudioGain(s){
  s.audioSource?.disconnect();s.audioGain?.disconnect();
  s.audioSource=null;s.audioGain=null;
}
// Safari may suspend Web Audio after returning from the background.
for(const event of ['pointerdown','touchend','keydown'])document.addEventListener(event,resumeMixerAudio,{capture:true,passive:true});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)resumeMixerAudio()});
function effectiveVolume(s){return Math.max(0,Math.min(1,s.volume*state.masterVolume))}
function applyAudio(s){
  if(!s?.video||s.disposed)return;
  const volume=effectiveVolume(s),muted=Boolean(state.masterMuted||s.muted);
  if(!muted&&volume>0&&!s.nativeAudioFallback)ensureAudioGain(s);
  if(s.audioGain){
    // Apply the combined gain once; the media element must stay at unity.
    s.video.volume=1;
    s.audioGain.gain.value=muted||s.nativeAudioFallback?0:volume;
    if(appleMobileAudio){s.streamAudio?.activate(mixerAudioContext,s.audioGain);s.streamAudio?.setEnabled(!muted&&volume>0&&!s.nativeAudioFallback)}
    if(!muted&&volume>0)resumeMixerAudio();
  }else s.video.volume=volume;
  // Zero must also silence browsers that ignore media volume setters.
  // Safari's native MSE output must remain muted; only decoded PCM may sound.
  s.video.muted=(appleMobileAudio&&!s.nativeAudioFallback)||muted||volume===0;
  s.muteButton.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m11 5-5 4H3v6h3l5 4Z"/>'+(muted?'<path d="m3 3 18 18"/>':'<path d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>')+'</svg>';s.muteButton.setAttribute('aria-pressed',String(muted));s.muteButton.title=state.masterMuted?'开启声音（同时解除总静音）':s.muted?'开启这路声音':'静音这路';s.muteButton.setAttribute('aria-label',s.muteButton.title);s.tile.classList.toggle('audio-muted',muted);
}
function syncMixer(){const panel=$('#mixerList');if(!panel)return;state.tiles.forEach(s=>{const row=panel.querySelector(`[data-room-key="${CSS.escape(s.key)}"]`);if(!row)return;const muted=state.masterMuted||s.muted;const displayedVolume=muted?0:Math.round(s.volume*100);row.querySelector('.mixer-range').value=String(displayedVolume);row.querySelector('.mixer-number').value=String(displayedVolume);row.querySelector('.mixer-range').disabled=Boolean(s.nativeAudioFallback);row.querySelector('.mixer-number').disabled=Boolean(s.nativeAudioFallback);row.querySelector('.mixer-mute').textContent=muted?'开声':'静音';row.querySelector('.mixer-identity strong').textContent=s.anchorName.textContent==='正在获取主播…'?`${PLATFORM_LABELS[s.platform]} · 房间 ${s.room}`:s.anchorName.textContent;row.querySelector('.mixer-status').textContent=s.audioError||s.status.textContent;});const displayedMasterVolume=state.masterMuted?0:Math.round(state.masterVolume*100);const master=$('#master-range');if(master)master.value=String(displayedMasterVolume);const masterNumber=$('#master-number');if(masterNumber)masterNumber.value=String(displayedMasterVolume);const masterMute=$('#master-mute');if(masterMute)masterMute.textContent=state.masterMuted?'全部开声':'总静音';}
function toggleRoomMute(s){s.muted=!(state.masterMuted||s.muted);if(!s.muted)state.masterMuted=false;state.tiles.forEach(applyAudio);saveAudio();syncMixer()}
function setRoomVolume(s,value){s.volume=Math.max(0,Math.min(1,(Number(value)||0)/100));if(s.volume>0){s.muted=false;state.masterMuted=false}state.tiles.forEach(applyAudio);saveAudio();syncMixer()}
function syncTitles(){document.body.classList.toggle('titles-hidden',state.titlesHidden);const checkbox=$('#titlesToggle');checkbox.checked=!state.titlesHidden;fitTiles()}
function toggleTitles(){state.titlesHidden=!state.titlesHidden;syncTitles()}
const TOOL_PANELS={add:{trigger:'#addToggle',content:'#historyPanel',title:'添加直播'},mixer:{trigger:'#mixerToggle',content:'#mixerPanel',title:'调音'},layout:{trigger:'#layoutToggle',content:'#layoutMenu',title:'画面调整'}};
function setToolPanel(name,{restoreFocus=false,focusPanel=false}={}){
  if(name!==null&&!Object.hasOwn(TOOL_PANELS,name))return;
  const previous=state.activePanel;
  state.activePanel=name;
  for(const [key,config] of Object.entries(TOOL_PANELS)){
    const active=key===name;
    $(config.trigger).setAttribute('aria-expanded',String(active));
    $(config.content).hidden=!active;
  }
  $('#toolPanel').hidden=name===null;
  $('#panelBackdrop').hidden=name===null;
  if(name){
    $('#panelTitle').textContent=TOOL_PANELS[name].title;
    if(name==='mixer')syncMixer();
    if(name==='layout')syncLayoutControls();
    if(focusPanel)$('#panelClose').focus({preventScroll:true});
  }else if(restoreFocus&&previous){
    $(TOOL_PANELS[previous].trigger).focus({preventScroll:true});
  }
}
function toggleToolPanel(name){setToolPanel(state.activePanel===name?null:name,{restoreFocus:true,focusPanel:true})}
function handleToolKeydown(event){
  if(event.key!=='Escape')return;
  if(!state.activePanel){if(state.pageFullscreen){event.preventDefault();setPageFullscreen(null)}return}
  event.preventDefault();event.stopPropagation();setToolPanel(null,{restoreFocus:true});
}
function handleToolOutsideClick(event){
  if(!state.activePanel)return;
  const path=event.composedPath();
  if(path.includes($('#toolPanel'))||path.includes($('#refreshAll'))||Object.values(TOOL_PANELS).some(config=>path.includes($(config.trigger))))return;
  setToolPanel(null);
}
function setMasterVolume(value){state.masterVolume=Math.max(0,Math.min(1,(Number(value)||0)/100));if(state.masterVolume>0)state.masterMuted=false;state.tiles.forEach(applyAudio);saveAudio();syncMixer()}
function toggleMasterMute(){state.masterMuted=!state.masterMuted;state.tiles.forEach(applyAudio);saveAudio();syncMixer()}
function renderMixer(){const list=$('#mixerList');if(!list)return;list.replaceChildren();state.tiles.forEach(s=>{const row=document.createElement('div');row.className='mixer-row';row.dataset.roomKey=s.key;const head=document.createElement('div');head.className='mixer-row-head';const identity=document.createElement('div');identity.className='mixer-identity';const index=document.createElement('span');index.className='mixer-index';index.textContent=String(s.index+1).padStart(2,'0');const title=document.createElement('strong');title.textContent=s.anchorName.textContent==='正在获取主播…'?`${PLATFORM_LABELS[s.platform]} · 房间 ${s.room}`:s.anchorName.textContent;title.title=title.textContent;const status=document.createElement('span');status.className='mixer-status';status.textContent=s.status.textContent;identity.append(index,title,status);const mute=document.createElement('button');mute.type='button';mute.className='mixer-mute';mute.textContent=s.muted?'开声':'静音';mute.onclick=()=>toggleRoomMute(s);head.append(identity,mute);const controls=document.createElement('div');controls.className='mixer-row-controls';const range=document.createElement('input');range.className='mixer-range';range.type='range';range.min='0';range.max='100';range.step='1';range.value=String(Math.round(s.volume*100));range.setAttribute('aria-label',`音量 ${title.textContent}`);const number=document.createElement('input');number.className='mixer-number';number.type='number';number.min='0';number.max='100';number.step='1';number.value=String(Math.round(s.volume*100));number.setAttribute('aria-label',`音量百分比 ${title.textContent}`);const applyValue=value=>setRoomVolume(s,value);range.oninput=e=>applyValue(e.target.value);number.onchange=e=>applyValue(e.target.value);number.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();number.blur()}};controls.append(range,number);row.append(head,controls);list.append(row)});syncMixer()}
function cancelResolve(s){s.request?.abort();s.request=null}
function disposeTile(s){if(state.pageFullscreen===s.tile)setPageFullscreen(null);s.disposed=true;s.replaySeq=(s.replaySeq||0)+1;s.replayPlaySeq=(s.replayPlaySeq||0)+1;stopSplitDrawing(s);removeCameraView(s);s.disposeReorder?.();s.disposeGestures?.();cancelResolve(s);stopTile(s);releaseAudioGain(s)}
function stopTile(s){
  invalidatePlay(s);s.playbackError=false;clearTimeout(s.controlsTimer);clearTimeout(s.reconnectTimer);s.reconnectTimer=null;clearTimeout(s.tokenTimer);s.tokenTimer=null;s.stalledFor=0;
  s.clearSplitPictures?.();
  const engine=s.engine;s.engine=null;
  s.streamAudio?.destroy();s.streamAudio=null;
  try{engine?.destroy()}catch{}
  s.video.pause();s.video.removeAttribute('src');s.video.load();s.lastTime=0;s.frames=0;s.consecutive=0;
}
// Only one live resize at a time. Geometry is read at the start, then coalesced
// into one DOM write per animation frame rather than measuring after every move.
let activeResize=null,activeReorder=null;
const directPointer=event=>event.pointerType==='touch'||event.pointerType==='pen';
function currentFullscreen(){return state.pageFullscreen||document.fullscreenElement}
function setupResize(s){
  const handle=s.resizeHandle;
  let session=null,drag=null,frame=0,labelTimer=0;
  const begin=()=>{
    if(activeResize||activeReorder||currentFullscreen()===s.tile||s.disposed)return null;
    clearTimeout(labelTimer);s.sizeLabel.hidden=true;
    const available=$('#grid').clientWidth||300;
    const width=s.tile.getBoundingClientRect().width;
    session={available,width,pending:width,changed:false};activeResize=s;
    s.tile.classList.add('resizing');document.documentElement.classList.add('resizing-layout');
    return width;
  };
  const flush=()=>{
    frame=0;if(!session)return;
    const min=Math.min(minWidthFor(s),session.available);const next=Math.min(session.available,1200,Math.max(min,Math.round(session.pending)));
    if(!session.changed&&Math.abs(next-session.width)<1)return;
    if(!session.changed){
      // A resize changes the available space for every following card. Keep
      // the current visual order and each card's size, but let the layout
      // repack from the top-left so neighboring cards follow the new edge
      // instead of leaving the old position behind as a hole.
      visualTiles().forEach(card=>{card.pin=null});
    }
    session.changed=true;s.customWidth=true;s.width=next;applyWidth(s,true,session.available);arrangeTiles();
  };
  const update=width=>{if(!session)return;session.pending=width;if(!frame)frame=requestAnimationFrame(flush)};
  const finish=({persist=true}={})=>{
    if(!session)return;
    if(frame){cancelAnimationFrame(frame);if(persist)flush();else frame=0}
    const changed=session.changed;session=null;activeResize=null;
    s.tile.classList.remove('resizing');document.documentElement.classList.remove('resizing-layout');
    if(changed&&persist&&!s.disposed){preserveTilePositions();state.sizes[s.key]=s.width;saveSizes();labelTimer=setTimeout(()=>{s.sizeLabel.hidden=true},700)}
    else s.sizeLabel.hidden=true;
  };
  const dragWidth=event=>{
    const dx=event.clientX-drag.x,dy=event.clientY-drag.y;
    const slope=1/(s.pictureRatio||16/9);
    const delta=drag.direct?(dx+dy*slope)/(1+slope**2):dx;
    return drag.width+delta;
  };
  handle.addEventListener('pointerdown',event=>{
    if(drag||event.button!==0||!event.isPrimary)return;
    const width=begin();if(width===null)return;
    event.preventDefault();drag={id:event.pointerId,x:event.clientX,y:event.clientY,width,direct:directPointer(event)};
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove',event=>{if(drag?.id===event.pointerId)update(dragWidth(event))});
  const endDrag=event=>{
    if(drag?.id!==event.pointerId)return;
    if(event.type==='pointerup')update(dragWidth(event));
    drag=null;finish();
    if(handle.hasPointerCapture(event.pointerId))handle.releasePointerCapture(event.pointerId);
  };
  for(const name of ['pointerup','pointercancel','lostpointercapture'])handle.addEventListener(name,endDrag);
  handle.addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','Enter',' '].includes(event.key))return;
    if(activeResize||activeReorder||currentFullscreen()===s.tile)return;
    event.preventDefault();
    if(event.key==='Enter'||event.key===' '){s.customWidth=false;delete state.sizes[s.key];fitTiles();saveSizes();s.sizeLabel.hidden=true;return}
    const width=begin();if(width===null)return;
    const step=event.shiftKey?64:24;
    const min=Math.min(minWidthFor(s),layoutMetrics().available);const next=event.key==='Home'?min:event.key==='End'?1200:width+(['ArrowRight','ArrowDown'].includes(event.key)?step:-step);
    update(next);finish();
  });
  s.resize={begin,update,finish};
  s.disposeResize=()=>{const id=drag?.id;drag=null;finish({persist:false});clearTimeout(labelTimer);if(id!==undefined&&handle.hasPointerCapture(id))handle.releasePointerCapture(id)};
}
function insertVisualTile(source,target,after){
  const cards=visualTiles(),from=cards.indexOf(source);
  if(from<0||source===target||!cards.includes(target))return;
  cards.splice(from,1);cards.splice(cards.indexOf(target)+(after?1:0),0,source);
  cards.forEach(card=>{card.pin=null});setVisualOrder(cards);fitTiles();
}
function pinTileAt(card,x,y){
  const {available}=layoutMetrics();
  preserveTilePositions();
  card.pin={x:x/available,y:y/available,rank:++layoutPinOrder,keepAtPosition:true};
  fitTiles();
  preserveTilePositions();
  setVisualOrder(visualTiles().sort((a,b)=>a.bounds.y-b.bounds.y||a.bounds.x-b.bounds.x));
}
function setupTileReorder(s){
  const tile=s.tile,bar=tile.querySelector('.tilebar'),wrap=tile.querySelector('.video-wrap'),grid=$('#grid');
  const createHandle=className=>{
    const handle=document.createElement('button');handle.type='button';handle.className=`reorder-handle ${className}`;
    handle.title='拖动这个手柄调整窗口位置，按住 Shift 暂停吸附';handle.setAttribute('aria-label','拖动手柄调整窗口位置，方向键移动');
    return handle;
  };
  const handle=createHandle('title-reorder'),floating=createHandle('floating-reorder');
  bar.prepend(handle);wrap.append(floating);
  const eligible=()=>!s.disposed&&!activeResize&&!activeReorder&&currentFullscreen()!==tile&&visualTiles().length>1;
  const showDrop=drop=>{
    const drag=activeReorder;if(!drag||drag.source!==s)return;
    drag.drop=drop;
    const marker=drag.marker;if(!marker)return;
    marker.hidden=!drop;if(!drop)return;
    marker.setAttribute('data-label',drop.markerLabel||'放置到这里');
    marker.classList.toggle('reorder-line-marker',drop.height<=4);
    const rect=grid.getBoundingClientRect();
    Object.assign(marker.style,{left:`${rect.left+drop.x}px`,top:`${rect.top+drop.y}px`,width:`${drop.width}px`,height:`${drop.height}px`});
  };
  const findDrop=event=>{
    const x=event.clientX,y=event.clientY,bounds=grid.parentElement.getBoundingClientRect();
    if(x<bounds.left||x>bounds.right||y<bounds.top||y>bounds.bottom)return null;
    const {available,gap,maxColumns}=layoutMetrics(),gridRect=grid.getBoundingClientRect();
    const {width,height}=s.bounds;
    const peers=visualTiles().filter(card=>card!==s);
    if(maxColumns===1){
      const pointerY=y-gridRect.top;
      const target=peers.find(card=>pointerY<card.bounds.y+card.bounds.height/2)||peers.at(-1);
      const rect=target.bounds,after=pointerY>=rect.y+rect.height/2;
      return {target,after,x:rect.x,y:after?rect.y+rect.height+gap/2:Math.max(0,rect.y-gap/2),width:rect.width,height:4,markerLabel:after?'插入到窗口后面':'插入到窗口前面'};
    }
    const nearTarget=peers.map(card=>{
      const rect=card.bounds;
      const left=gridRect.left+rect.x,right=left+rect.width,top=gridRect.top+rect.y,bottom=top+rect.height;
      const dx=x<left?left-x:x>right?x-right:0,dy=y<top?top-y:y>bottom?y-bottom:0;
      return {card,distance:Math.hypot(dx,dy),centerX:left+rect.width/2,centerY:top+rect.height/2};
    }).filter(item=>item.distance<=42).sort((a,b)=>a.distance-b.distance)[0];
    if(nearTarget){
      const rect=nearTarget.card.bounds;
      const horizontalDistance=Math.abs(x-nearTarget.centerX),verticalDistance=Math.abs(y-nearTarget.centerY);
      const after=horizontalDistance>verticalDistance?x>nearTarget.centerX:y>nearTarget.centerY;
      return {target:nearTarget.card,after,x:rect.x,y:rect.y,width:rect.width,height:rect.height,markerLabel:after?'插入到窗口后面':'插入到窗口前面'};
    }
    const {offsetX,offsetY}=activeReorder;
    return {...snappedTilePosition({width,height},x-gridRect.left-offsetX,y-gridRect.top-offsetY,
      peers.map(card=>card.bounds).filter(Boolean),available,gap,!event.shiftKey),markerLabel:'放置到这里'};
  };
  const begin=event=>{
    if(event.button!==0||!event.isPrimary||!eligible())return;
    if(event.target.closest('button,select,a,input')&&!event.target.closest('.reorder-handle'))return;
    event.preventDefault();const capture=event.currentTarget,sourceRect=tile.getBoundingClientRect();
    activeReorder={source:s,pointerId:event.pointerId,capture,x:event.clientX,y:event.clientY,offsetX:event.clientX-sourceRect.left,offsetY:event.clientY-sourceRect.top,moving:false,drop:null,marker:null};
    capture.setPointerCapture(event.pointerId);
  };
  const move=event=>{
    const drag=activeReorder;if(drag?.source!==s||drag.pointerId!==event.pointerId)return;
    if(!drag.moving){
      if(Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<6)return;
      drag.moving=true;tile.classList.add('reorder-source');grid.classList.add('reordering-grid');
      drag.marker=document.createElement('div');drag.marker.className='reorder-insertion-marker';drag.marker.hidden=true;
      drag.marker.setAttribute('data-label','放置到这里');
      drag.marker.setAttribute('aria-hidden','true');document.body.append(drag.marker);
    }
    const drop=findDrop(event);
    const freeDrop=drop&&!drop.target;
    tile.style.setProperty('--reorder-x',`${freeDrop?drop.x-s.bounds.x:event.clientX-drag.x}px`);
    tile.style.setProperty('--reorder-y',`${freeDrop?drop.y-s.bounds.y:event.clientY-drag.y}px`);
    showDrop(drop);
  };
  const finish=event=>{
    const drag=activeReorder;if(drag?.source!==s||(event&&drag.pointerId!==event.pointerId))return;
    if(event?.type==='pointerup'&&drag.moving)showDrop(findDrop(event));
    const drop=drag.drop;drag.marker?.remove();activeReorder=null;
    tile.classList.remove('reorder-source');grid.classList.remove('reordering-grid');
    tile.style.removeProperty('--reorder-x');tile.style.removeProperty('--reorder-y');
    if(drag.capture.hasPointerCapture(drag.pointerId))drag.capture.releasePointerCapture(drag.pointerId);
    if(event?.type==='pointerup'&&drag.moving&&drop){
      if(drop.target)insertVisualTile(s,drop.target,drop.after);
      else pinTileAt(s,drop.x,drop.y);
    }else if(drag.moving)fitTiles();
  };
  // Only the visible reorder handle starts a drag. Keeping the rest of the
  // title bar free lets the streamer identity behave like a normal link.
  for(const grip of [handle,floating]){
    grip.addEventListener('pointerdown',begin);grip.addEventListener('pointermove',move);
    for(const event of ['pointerup','pointercancel','lostpointercapture'])grip.addEventListener(event,finish);
  }
  for(const grip of [handle,floating])grip.addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)||!eligible())return;
    event.preventDefault();const cards=visualTiles(),index=cards.indexOf(s);
    const target=event.key==='Home'?0:event.key==='End'?cards.length-1:index+(['ArrowLeft','ArrowUp'].includes(event.key)?-1:1);
    if(cards[target]&&cards[target]!==s){
      if(layoutMetrics().maxColumns===1)insertVisualTile(s,cards[target],target>index);
      else pinTileAt(s,cards[target].bounds.x,cards[target].bounds.y);
    }
  });
  s.disposeReorder=()=>{
    if(activeReorder?.source===s)finish();
    else if(activeReorder?.insertion?.target===s){activeReorder.insertion=null;activeReorder.marker.hidden=true}
  };
}
function syncPlaybackButton(s){
  const paused=s.video.paused;
  // Do not replace the icon while a finger may be pressing it. Only update
  // on an actual playback state change, not on every health sample.
  if(s.renderedPaused===paused)return;
  s.renderedPaused=paused;
  const label=paused?'播放':'暂停';
  s.pauseButton.innerHTML=paused?'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5 11 7-11 7Z" fill="currentColor" stroke="none"/></svg>':'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14" stroke="currentColor" stroke-width="3"/></svg>';
  s.pauseButton.title=label;s.pauseButton.setAttribute('aria-label',label);
  s.tile.classList.toggle('is-paused',paused);
}
function invalidatePlay(s){s.playVersion=(s.playVersion||0)+1;s.playPending=false}
function pausedLabel(s){return s.wantsPlayback===false?'已暂停':'点击恢复'}
function playTile(s,{initial=false,user=false,recovery=false}={}){
  if(s.disposed)return Promise.resolve(false);
  invalidatePlay(s);s.playPending=true;s.wantsPlayback=true;
  const version=s.playVersion,engine=s.engine;
  const current=()=>!s.disposed&&s.engine===engine&&s.playVersion===version&&s.wantsPlayback;
  if(user){
    // Safari needs the actual sound preference applied within the trusted tap,
    // rather than after the asynchronous play promise resolves.
    if(engine)applyAudio(s);
  }
  if(!initial)setStatus(s,recovery?'恢复中':'等待画面');
  let playing;
  try{playing=initial?engine.play():s.video.play()}catch(error){playing=Promise.reject(error)}
  syncPlaybackButton(s);
  return Promise.resolve(playing).then(()=>{
    if(!current())return false;
    s.playPending=false;
    if(initial)applyAudio(s);
    if(!s.playbackError)setStatus(s,s.video.paused?pausedLabel(s):'等待画面');
    syncPlaybackButton(s);return !s.video.paused;
  },()=>{
    if(!current())return false;
    s.playPending=false;
    if(initial)applyAudio(s);
    if(!s.playbackError)setStatus(s,pausedLabel(s));
    syncPlaybackButton(s);
    if(user)toast('暂时无法播放，请尝试重连');
    return false;
  });
}
// Some media engines (notably iPad Safari) can pause another media session
// when a video begins playing. Snapshot only peers that were already playing
// before the user's action, and give each at most one recovery attempt. Never
// revive a manually paused, replaced, removed, ended or hidden player.
let playbackGuard=null;
function guardOtherPlayers(target){
  const peers=new Map();
  for(const peer of state.tiles){
    if(peer!==target&&peer.engine&&!peer.disposed&&!peer.request&&!peer.playbackError&&peer.wantsPlayback!==false&&!peer.video.paused&&!peer.video.ended)peers.set(peer,peer.engine);
  }
  return playbackGuard={peers,until:performance.now()+2500};
}
function pictureVisible(s){
  if(document.hidden)return false;
  const pictures=[s.video,s.cameraView?.surface].filter(Boolean);
  return pictures.some(picture=>{const rect=picture.getBoundingClientRect();return rect.width>0&&rect.height>0&&rect.bottom>0&&rect.right>0&&rect.top<window.innerHeight&&rect.left<window.innerWidth});
}
function recoverInterruptedPeer(s,guard=playbackGuard){
  if(!guard||guard!==playbackGuard||performance.now()>guard.until||!guard.peers.has(s)||!s.video.paused)return false;
  // Consume the permission before play(), which may itself trigger pause
  // events on other streams. Do not create a new guard for recovery calls.
  const engine=guard.peers.get(s);guard.peers.delete(s);
  if(s.disposed||s.request||s.playbackError||s.engine!==engine||s.video.ended||s.wantsPlayback===false||!pictureVisible(s))return false;
  playTile(s,{recovery:true});return true;
}
function checkGuard(guard=playbackGuard){
  if(!guard||guard!==playbackGuard)return;
  if(performance.now()>guard.until){playbackGuard=null;return}
  for(const peer of guard.peers.keys())recoverInterruptedPeer(peer,guard);
}
function onTilePause(s){
  if(s.disposed||!s.video.paused||!s.engine||s.request||s.playbackError||s.video.ended)return;
  if(recoverInterruptedPeer(s))return;
  if(!s.playPending)setStatus(s,pausedLabel(s));
}
function togglePlayback(s){
  if(s.disposed)return;
  resumeMixerAudio();
  const guard=guardOtherPlayers(s);
  if(s.video.paused){
    playTile(s,{user:true}).then(()=>checkGuard(guard));
  }else{
    s.wantsPlayback=false;invalidatePlay(s);s.video.pause();setStatus(s,'已暂停');syncPlaybackButton(s);
  }
  // Check synchronously in the same user gesture for browsers that apply the
  // peer pause immediately; asynchronous pause events and sampling cover later.
  checkGuard(guard);
}
function setupFloatingControls(s,playbackOwner=s){
  const wrap=s.tile.querySelector('.video-wrap'),controls=s.tile.querySelector('.controls'),video=s.video,surface=s.surface||video;
  const touches=new Map(),controlPointers=new Set();
  let tap=null,pinch=null,multiTouch=false,lastDirect=0,touchMode=false,videoClickPending=false;
  const recentVideoTouch=()=>videoClickPending&&Date.now()-lastDirect<800;
  const pinned=()=>video.paused||wrap.matches(':focus-visible')||controls.querySelector(':focus-visible,select:focus')||controlPointers.size>0||(!touchMode&&matchMedia('(any-hover:hover)').matches&&controls.matches(':hover'));
  const hide=()=>{clearTimeout(s.controlsTimer);if(!s.disposed&&!pinned())s.tile.classList.remove('controls-visible')};
  const show=()=>{if(s.disposed)return;clearTimeout(s.controlsTimer);s.tile.classList.add('controls-visible');s.controlsTimer=setTimeout(hide,touchMode?4000:2200)};
  const hover=event=>{if(event.pointerType==='mouse'&&!recentVideoTouch()){touchMode=false;show()}};
  wrap.addEventListener('pointermove',hover);wrap.addEventListener('pointerenter',hover);
  wrap.addEventListener('pointerleave',event=>{if(event.pointerType==='mouse')hide()});
  wrap.addEventListener('focusin',event=>{if(!recentVideoTouch()||event.target.matches(':focus-visible')||controls.contains(event.target))show()});wrap.addEventListener('focusout',show);
  controls.addEventListener('pointerdown',event=>{
    videoClickPending=false;
    if(directPointer(event)){touchMode=true;controlPointers.add(event.pointerId)}
    show();clearTimeout(s.controlsTimer);
  });
  for(const name of ['pointerup','pointercancel','lostpointercapture'])controls.addEventListener(name,event=>{controlPointers.delete(event.pointerId);show()});
  controls.addEventListener('pointerenter',event=>{if(event.pointerType==='mouse')clearTimeout(s.controlsTimer)});
  controls.addEventListener('pointerleave',event=>{if(event.pointerType==='mouse')show()});
  controls.addEventListener('click',show);controls.addEventListener('change',show);
  const onPlay=()=>{syncPlaybackButton(s);show()};
  const onPause=()=>{if(s===playbackOwner)onTilePause(s);syncPlaybackButton(s);show()};
  video.addEventListener('play',onPlay);
  video.addEventListener('pause',onPause);
  const distance=()=>{const [a,b]=touches.values();return a&&b?Math.hypot(a.x-b.x,a.y-b.y):0};
  const point=event=>({x:event.clientX,y:event.clientY,type:event.pointerType});
  const stopPinch=()=>{if(pinch&&pinch.width!==null)s.resize.finish();pinch=null};
  surface.addEventListener('pointerdown',event=>{
    if(!directPointer(event)){videoClickPending=false;return}
    touchMode=true;lastDirect=Date.now();videoClickPending=true;event.preventDefault();
    surface.setPointerCapture(event.pointerId);touches.set(event.pointerId,point(event));
    if(touches.size===1){multiTouch=false;tap={id:event.pointerId,...point(event),visible:s.tile.classList.contains('controls-visible'),at:performance.now(),moved:false};return}
    multiTouch=true;tap=null;
    if(touches.size===2&&[...touches.values()].every(p=>p.type==='touch')&&currentFullscreen()!==s.tile){
      pinch={distance:distance(),width:null};
    }else stopPinch();
  });
  surface.addEventListener('pointermove',event=>{
    if(!touches.has(event.pointerId))return;
    touches.set(event.pointerId,point(event));
    if(tap&&Math.hypot(event.clientX-tap.x,event.clientY-tap.y)>10)tap.moved=true;
    if(!pinch||touches.size!==2)return;
    const current=distance();
    if(pinch.distance<24){if(current>=24)pinch.distance=current;return}
    if(pinch.width===null){if(Math.abs(current-pinch.distance)<8)return;pinch.width=s.resize.begin();if(pinch.width===null){pinch=null;return}}
    s.resize.update(pinch.width*current/pinch.distance);
  });
  const endTouch=event=>{
    if(!touches.has(event.pointerId))return;
    lastDirect=Date.now();
    const isTap=event.type==='pointerup'&&!multiTouch&&tap?.id===event.pointerId&&!tap.moved&&performance.now()-tap.at<500&&Math.hypot(event.clientX-tap.x,event.clientY-tap.y)<=10;
    if(pinch&&event.type==='pointerup'&&pinch.width!==null){touches.set(event.pointerId,point(event));s.resize.update(pinch.width*distance()/pinch.distance)}
    touches.delete(event.pointerId);stopPinch();
    if(isTap){if(controls.contains(document.activeElement))document.activeElement.blur();if(tap.visible)hide();else show()}
    tap=null;
    if(!touches.size)multiTouch=false;
    if(surface.hasPointerCapture(event.pointerId))surface.releasePointerCapture(event.pointerId);
  };
  for(const name of ['pointerup','pointercancel','lostpointercapture'])surface.addEventListener(name,endTouch);
  // Allow the normal compositor scroll path for a single finger. Only attach
  // a non-passive move listener while two fingers are on this picture.
  const cancelMultiTouch=event=>{if(event.targetTouches.length>=2&&event.cancelable)event.preventDefault()};
  const endMultiTouch=event=>{if(event.targetTouches.length<2)surface.removeEventListener('touchmove',cancelMultiTouch)};
  surface.addEventListener('touchstart',event=>{if(event.targetTouches.length>=2){cancelMultiTouch(event);surface.addEventListener('touchmove',cancelMultiTouch,{passive:false})}},{passive:false});
  surface.addEventListener('touchend',endMultiTouch,{passive:true});surface.addEventListener('touchcancel',endMultiTouch,{passive:true});
  // WebKit can report the click after a touch as pointerType "mouse". A real
  // mouse press on the video clears the pending touch before its click.
  const touchClick=event=>directPointer(event)||event.sourceCapabilities?.firesTouchEvents||recentVideoTouch();
  controls.addEventListener('click',event=>{
    // A newly revealed control may be under the finger that just tapped the
    // video. Require a new pointerdown on a control before accepting its click.
    if(recentVideoTouch()&&touchClick(event)&&event.detail!==0){event.preventDefault();event.stopImmediatePropagation()}
  },true);
  surface.addEventListener('click',event=>{
    if(touchClick(event))return;
    touchMode=false;togglePlayback(playbackOwner);show();
  });
  wrap.addEventListener('keydown',event=>{
    if(event.target!==wrap&&event.target!==surface)return;
    if(event.code==='Space'){event.preventDefault();touchMode=false;togglePlayback(playbackOwner);show()}
  });
  s.disposeGestures=()=>{s.disposeResize();touches.clear();pinch=null;tap=null;controlPointers.clear();surface.removeEventListener('touchmove',cancelMultiTouch);video.removeEventListener('play',onPlay);video.removeEventListener('pause',onPause);clearTimeout(s.controlsTimer)};
  s.showControls=show;syncPlaybackButton(s);show();
}
const VIEW_MODES={full:'完整画面',game:'游戏画面',camera:'摄像头',both:'拆分显示'};
function createViewSelect(s,className){
  const select=document.createElement('select');select.className=`view-select ${className}`;
  select.setAttribute('aria-label','画面模式');select.hidden=true;
  for(const [mode,label] of Object.entries(VIEW_MODES)){
    const option=document.createElement('option');option.value=mode;option.textContent=label;select.append(option);
  }
  select.onchange=()=>changeViewMode(s,select.value);
  return select;
}
function createCameraView(s){
  const key=`${s.key}:camera`,tile=document.createElement('article');
  tile.className='tile split-camera-tile';
  tile.innerHTML=`<div class="tilebar"><span class="platform">摄像头</span><div class="room-identity"><span class="anchor-name camera-anchor"></span><span class="room-name">独立画面</span></div><button class="close" type="button" title="收起摄像头" aria-label="收起摄像头">×</button></div><div class="video-wrap" tabindex="0" aria-label="摄像头画面，空格播放或暂停"><canvas class="split-picture" aria-label="摄像头画面"></canvas><div class="controls" role="group" aria-label="摄像头画面操作"><button class="primary-control pause icon-control" type="button" aria-label="播放"></button><span class="control-spacer"></span><button class="camera-close" type="button">收起摄像头</button><button class="fullscreen icon-control" type="button" title="全屏" aria-label="全屏"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/></svg></button></div></div><span class="size-label" hidden></span><span class="resize-handle" role="button" tabindex="0" aria-label="调整摄像头窗口大小" title="拖动调整大小"></span>`;
  s.tile.insertAdjacentElement('afterend',tile);
  const camera={key,tile,video:s.video,surface:tile.querySelector('canvas'),pauseButton:tile.querySelector('.pause'),resizeHandle:tile.querySelector('.resize-handle'),sizeLabel:tile.querySelector('.size-label'),width:state.sizes[key]||widthFor({customWidth:false}),customWidth:Boolean(state.sizes[key])};
  const ordered=visualTiles();ordered.splice(ordered.indexOf(s)+1,0,camera);
  s.cameraView=camera;setVisualOrder(ordered);
  tile.querySelector('.camera-anchor').textContent=s.anchorName.textContent;
  applyWidth(camera);setupResize(camera);setupTileReorder(camera);setupFloatingControls(camera,s);
  tile.querySelector('.close').onclick=()=>changeViewMode(s,'game');
  tile.querySelector('.camera-close').onclick=()=>changeViewMode(s,'game');
  camera.pauseButton.onclick=()=>{togglePlayback(s);camera.showControls()};
  tile.querySelector('.fullscreen').onclick=()=>toggleFullscreen(tile);
  fitTiles();
}
function removeCameraView(s){
  const camera=s.cameraView;if(!camera)return;
  s.cameraView=null;
  if(state.pageFullscreen===camera.tile)setPageFullscreen(null);
  camera.disposed=true;camera.disposeReorder();camera.disposeGestures();camera.tile.remove();fitTiles();
}
function drawCrop(video,canvas,rect){
  if(!rect||!video.videoWidth||!video.videoHeight)return;
  const x=Math.round(rect.x*video.videoWidth),y=Math.round(rect.y*video.videoHeight);
  const width=Math.min(video.videoWidth-x,Math.round(rect.w*video.videoWidth));
  const height=Math.min(video.videoHeight-y,Math.round(rect.h*video.videoHeight));
  if(width<1||height<1)return;
  if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height}
  canvas.getContext('2d')?.drawImage(video,x,y,width,height,0,0,width,height);
}
function drawSplitPictures(s){
  if(!s.split||s.viewMode==='full'||s.video.readyState<2)return;
  drawCrop(s.video,s.splitPicture,s.split.regions[s.viewMode==='camera'?'camera':'game']);
  if(s.cameraView)drawCrop(s.video,s.cameraView.surface,s.split.regions.camera);
}
function startSplitDrawing(s){
  if(s.splitDrawing)return;
  const video=s.video,drawing={};s.splitDrawing=drawing;
  const animate=()=>{
    if(s.disposed||s.splitDrawing!==drawing)return;
    drawSplitPictures(s);
    if(typeof video.requestVideoFrameCallback==='function')drawing.videoFrame=video.requestVideoFrameCallback(animate);
    else drawing.frame=requestAnimationFrame(animate);
  };
  animate();
}
function stopSplitDrawing(s){
  const drawing=s.splitDrawing;if(!drawing)return;
  s.splitDrawing=null;
  if(drawing.videoFrame!==undefined)s.video.cancelVideoFrameCallback?.(drawing.videoFrame);
  if(drawing.frame!==undefined)cancelAnimationFrame(drawing.frame);
}
function applyViewMode(s,mode){
  s.viewMode=Object.hasOwn(VIEW_MODES,mode)&&s.split?mode:'full';
  const splitActive=s.viewMode!=='full';
  for(const select of s.viewSelects||[]){select.hidden=!s.split;select.value=s.viewMode}
  if(s.viewMode==='both'){
    if(!s.cameraView)createCameraView(s);
    s.cameraView.tile.querySelector('.camera-anchor').textContent=s.anchorName.textContent;
  }else removeCameraView(s);
  if(s.splitPicture){
    s.splitPicture.hidden=!splitActive;
    s.splitPicture.setAttribute('aria-label',s.viewMode==='camera'?'摄像头画面':'游戏画面');
  }
  s.tile.classList.toggle('split-active',splitActive);
  s.streams=splitActive?s.split.streams:s.mainStreams;
  if(splitActive){startSplitDrawing(s);drawSplitPictures(s)}else stopSplitDrawing(s);
  updatePictureRatios(s);
}
function changeViewMode(s,mode){
  if(s.disposed||!s.split||!Object.hasOwn(VIEW_MODES,mode)||mode===s.viewMode)return;
  const wasSplit=s.viewMode!=='full';
  applyViewMode(s,mode);s.showControls?.();
  if(wasSplit===(s.viewMode!=='full'))return;
  populateQuality(s);
  const chosen=s.viewMode==='full'?chooseStream(s.streams,s.mainQuality):chooseSplitStream(s.streams,s.splitQuality);
  if(chosen)loadStreamBest(s,chosen);
}
function createTile(key,index,roomSession){const ref=refParts(key);
  const tile=document.createElement('article');tile.className='tile';tile.innerHTML=`<div class="tilebar"><span class="tile-index">0${index+1}</span><span class="platform">${PLATFORM_LABELS[ref.platform]}</span><button class="mode-badge" type="button" hidden title="直播状态"></button><a class="anchor-profile" target="_blank" rel="noopener" aria-label="打开主播原直播间"><span class="avatar-fallback" aria-hidden="true">播</span><img class="anchor-avatar" alt="" referrerpolicy="no-referrer" hidden></a><div class="room-identity"><a class="anchor-name" target="_blank" rel="noopener">正在获取主播…</a><span class="room-name">公开直播间</span></div><span class="status">解析中</span><button class="refresh icon-control" type="button" title="重新连接" aria-label="重新连接"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5"/></svg></button><button class="close" title="移除这个窗口" aria-label="移除这个窗口">×</button></div><div class="video-wrap" tabindex="0" aria-label="直播画面，空格播放或暂停"><video playsinline webkit-playsinline muted></video><div class="video-overlay"><span class="loader"></span><span class="tile-error" hidden></span></div><div class="controls" role="group" aria-label="播放器操作"><button class="primary-control pause icon-control" type="button" aria-label="播放"></button><button class="mute icon-control" type="button" aria-label="开启声音"></button><span class="control-spacer"></span><select class="replay-select" aria-label="回放场次" hidden></select><select class="quality-select" aria-label="清晰度"><option>等待解析</option></select><button class="refresh-float" type="button">重连</button><button class="remove-float" type="button">移除</button><a class="interaction-link" target="_blank" rel="noopener" title="在新标签页打开原直播间" aria-label="原站互动"><span class="interaction-label">原站互动</span> <span class="interaction-arrow" aria-hidden="true">↗</span></a><button class="fullscreen icon-control" type="button" title="全屏" aria-label="全屏"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/></svg></button></div></div><span class="size-label" hidden></span><span class="resize-handle" role="button" tabindex="0" aria-label="调整窗口大小，方向键调整，回车恢复自动尺寸" title="拖动调整大小"></span>`;
  $('#grid').append(tile);
  const profile=tile.querySelector('.anchor-profile'),identity=tile.querySelector('.room-identity'),name=tile.querySelector('.anchor-name');
  const anchorLink=document.createElement('a');anchorLink.className='anchor-link';anchorLink.target='_blank';anchorLink.rel='noopener';anchorLink.setAttribute('aria-label','打开主播原直播间');anchorLink.title='打开主播原直播间';
  const profileBox=document.createElement('span');profileBox.className='anchor-profile';while(profile.firstChild)profileBox.append(profile.firstChild);
  const nameLabel=document.createElement('span');nameLabel.className='anchor-name';nameLabel.textContent=name.textContent;nameLabel.title=name.title;name.replaceWith(nameLabel);
  profile.replaceWith(profileBox);anchorLink.append(profileBox,identity);tile.querySelector('.status').before(anchorLink);
  const remembered=state.audio.rooms?.[key]||{};
  const s={key,room:ref.room,platform:ref.platform,index,tile,video:tile.querySelector('video'),name:tile.querySelector('.room-name'),anchorName:tile.querySelector('.anchor-name'),avatar:tile.querySelector('.anchor-avatar'),avatarFallback:tile.querySelector('.avatar-fallback'),status:tile.querySelector('.status'),loader:tile.querySelector('.loader'),errorEl:tile.querySelector('.tile-error'),quality:tile.querySelector('.quality-select'),replaySelect:tile.querySelector('.replay-select'),modeBadge:tile.querySelector('.mode-badge'),mode:'',replayCurrent:'',replays:[],replaysState:'idle',activeReplay:null,pendingReplayId:null,roomName:'',roomNameTitle:'',replaySeq:0,replayPlaySeq:0,replayRetries:0,pauseButton:tile.querySelector('.pause'),muteButton:tile.querySelector('.mute'),resizeHandle:tile.querySelector('.resize-handle'),sizeLabel:tile.querySelector('.size-label'),width:state.sizes[key]||widthFor({customWidth:false}),customWidth:Boolean(state.sizes[key]),volume:Number.isFinite(remembered.volume)?Math.max(0,Math.min(1,remembered.volume)):.65,muted:remembered.muted!==false,streams:[],selected:null,engine:null,wantsPlayback:true,playPending:false,playVersion:0,lastTime:0,frames:0,consecutive:0,reconnectAttempts:0,reconnectTimer:null,tokenTimer:null,stalledFor:0,lastFaultSignature:'',lastFaultAt:0};
  s.roomSession=roomSession;s.viewMode='full';s.mainStreams=[];
  s.video.addEventListener('loadedmetadata',()=>updatePictureRatios(s));
  s.video.addEventListener('resize',()=>updatePictureRatios(s));
  s.order=(visualTiles().at(-1)?.order??-1)+1;tile.style.order=String(s.order);
  if(ref.platform==='douyin'){
    s.splitPicture=document.createElement('canvas');s.splitPicture.className='split-picture';s.splitPicture.hidden=true;
    s.video.insertAdjacentElement('beforebegin',s.splitPicture);
    const titleSelect=createViewSelect(s,'tile-view-select'),floatingSelect=createViewSelect(s,'floating-view-select');
    tile.querySelector('.refresh').insertAdjacentElement('beforebegin',titleSelect);
    s.quality.insertAdjacentElement('beforebegin',floatingSelect);
    s.viewSelects=[titleSelect,floatingSelect];
    s.clearSplitPictures=()=>{for(const canvas of [s.splitPicture,s.cameraView?.surface]){if(canvas)canvas.width=canvas.width}};
  }
  applyWidth(s);setupResize(s);setupTileReorder(s);applyAudio(s);setupFloatingControls(s);
  const original={douyu:`https://www.douyu.com/${ref.room}`,douyin:`https://live.douyin.com/${ref.room}`,huya:`https://www.huya.com/${ref.room}`,kuaishou:`https://live.kuaishou.com/u/${ref.room}`}[ref.platform];tile.querySelector('.interaction-link').href=original;tile.querySelector('.anchor-link').href=original;tile.querySelector('.platform').title=`${PLATFORM_LABELS[ref.platform]} · 房间 ${ref.room}`;s.name.textContent=`房间 ${ref.room}`;
  tile.querySelector('.close').onclick=()=>removeTile(s);tile.querySelector('.remove-float').onclick=()=>removeTile(s);
  tile.querySelector('.pause').onclick=()=>{togglePlayback(s);s.showControls()};
  tile.querySelector('.mute').onclick=()=>toggleRoomMute(s);
  s.quality.onchange=()=>{const next=s.streams.find(x=>x.id===s.quality.value);if(next)loadStreamBest(s,next)};
  s.replaySelect.onchange=()=>selectReplayTile(s,s.replaySelect.value);
  s.modeBadge.onclick=()=>{s.showControls?.();if(s.mode==='live'){toast('当前为直播中');return}if(s.replaySelect.hidden){toast(s.mode==='offline'?'当前没有可选的回放场次':'回放场次读取中，请稍候');return}try{s.replaySelect.focus({preventScroll:true});s.replaySelect.showPicker?.()}catch{s.replaySelect.focus({preventScroll:true})}};
  tile.querySelector('.refresh').onclick=()=>resolveTile(s,true);tile.querySelector('.refresh-float').onclick=()=>resolveTile(s,true);
  tile.querySelector('.fullscreen').onclick=()=>toggleFullscreen(tile);
  return s;
}
function removeTile(s){disposeTile(s);state.tiles=state.tiles.filter(x=>x!==s);s.tile.remove();state.tiles.forEach((x,i)=>{x.index=i;x.tile.querySelector('.tile-index').textContent=`0${i+1}`});saveAudio();updateDesk();toast('已移除')}
function populateQuality(s){s.quality.replaceChildren(...s.streams.map(x=>{const o=document.createElement('option');o.value=x.id;o.textContent=labelQuality(x.quality);return o;}))}
function labelQuality(q){return ({SD1:'标清',HD1:'高清',FULL_HD1:'超清',ORIGIN:'原画',sd:'标清',hd:'高清',ld:'流畅',md:'最低',uhd:'超清',origin:'原画'})[q]||q}
function canPlayFlv(){return Boolean(window.mpegts?.getFeatureList?.().mseLivePlayback)}
function canPlayNativeHls(video){return Boolean(video.canPlayType?.('application/vnd.apple.mpegurl')||video.canPlayType?.('application/x-mpegURL'))}
function canPlayHls(video){return canPlayNativeHls(video)||Boolean(window.Hls&&typeof window.Hls.isSupported==='function'&&window.Hls.isSupported())}
function reportClientFault(category,{tile=null,platform='',room='',detail='',viewMode=''}={}){
  if(typeof fetch!=='function')return;
  const now=Date.now(),signature=`${category}|${platform}|${room}|${detail}`;
  if(tile&&tile.lastFaultSignature===signature&&now-tile.lastFaultAt<30000)return;
  if(tile){tile.lastFaultSignature=signature;tile.lastFaultAt=now}
  fetch('/api/client-error',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({category,platform,room,detail:String(detail).slice(0,240),flv:canPlayFlv(),hls:tile?canPlayNativeHls(tile.video):false,viewMode:viewMode||tile?.viewMode||''}),keepalive:true}).catch(()=>{});
}
function reportFault(category,s,detail=''){reportClientFault(category,{tile:s,platform:s?.platform||'',room:s?.room||'',detail})}
function friendlyError(error){
  const raw=String(error?.message||error||'').trim();
  if(/未开播/.test(raw))return {status:'未开播',message:'该直播间当前未开播，暂时没有画面。'};
  if(/请输入|无效的|未识别/.test(raw))return {status:'链接无效',message:'直播链接或房间号无效，请检查后重新添加。'};
  if(/短链接/.test(raw)){
    if(/跳转到了不支持|未能定位/.test(raw))return {status:'短链失败',message:'短链接无法定位直播间，请粘贴直播间主页链接。'};
    return {status:'短链失败',message:'短链接暂时无法打开，请稍后重试或粘贴直播间主页链接。'};
  }
  if(/不支持 FLV|原生 HLS|播放格式/.test(raw))return {status:'浏览器不支持',message:'当前浏览器无法播放这路直播，请换用 Chrome 或 Safari。'};
  if(/解析服务暂时不可用|请求失败（curl\s+(?:6|7|28|52|56)）|接口暂不可用|公开页面暂不可读取|请求超时/.test(raw)){
    return {status:'服务拥挤',message:'服务当前有点拥挤或响应较慢，直播间本身可能仍在播；请稍后点击“重连”。'};
  }
  if(/没有可用播放源|未返回播放地址|公开页面.*播放源|公开页面未提供|公开接口|解析服务|curl|返回格式|暂时不可访问/.test(raw)){
    return {status:'获取失败',message:'直播间已识别，但暂时拿不到播放源，请稍后点击“重连”。'};
  }
  if(/播放中断|UnrecoverableEarlyEof|NetworkError|MediaError|DecodeError/.test(raw)){
    return {status:'连接中断',message:'播放连接中断，暂时没有画面；请点击“重连”再试。'};
  }
  return {status:'加载失败',message:'直播暂时无法加载，请稍后重试或点击“重连”。'};
}
function chooseStream(streams,preferred){return streams.find(x=>x.quality===preferred)||streams.find(x=>['SD1','标清','高清','流畅','sd','ld'].includes(String(x.quality)))||streams.find(x=>x.quality==='HD1')||streams[0]}
function chooseSplitStream(streams,preferred){return [preferred,'uhd','origin','hd','sd','ld'].map(q=>streams.find(x=>x.quality===q)).find(Boolean)||streams[0]}
const REPLAY_PLATFORMS=new Set(['huya','douyu']);
function modeOf(value){return value==='replay'||value==='offline'?value:'live'}
function formatDuration(seconds){
  const total=Math.max(0,Math.round(Number(seconds)||0));
  const h=Math.floor(total/3600),m=Math.floor((total%3600)/60),s=total%60;
  return h?`${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`:`${m}:${String(s).padStart(2,'0')}`;
}
function replayOptionLabel(item,current){
  const text=[item.time,item.title].filter(Boolean).join(' ')||'直播回放';
  const short=text.length>46?`${text.slice(0,45)}…`:text;
  return `${current?'▶ ':''}${short}${current?'（轮播中）':''}`;
}
function updateModeBadge(s){
  const badge=s.modeBadge;if(!badge)return;
  const mode=s.disposed||!s.mode?'':(s.activeReplay||s.mode==='replay')?'replay':s.mode==='live'?'live':'';
  const label=mode==='replay'?'回放中':mode==='live'?'直播中':'';
  badge.hidden=!label;
  s.tile.dataset.mode=mode;
  if(!label)return;
  badge.textContent=label;badge.dataset.mode=mode;
  badge.title=mode==='replay'?(s.replaySelect&&!s.replaySelect.hidden?'点击选择回放场次':'回放中'):'直播中';
}
function renderReplaySelect(s){
  const select=s.replaySelect;if(!select||s.disposed)return;
  const items=s.replays||[];
  const show=REPLAY_PLATFORMS.has(s.platform)&&(s.mode==='replay'||s.mode==='offline')&&(items.length>0||s.replaysState==='loading'||Boolean(s.activeReplay));
  select.hidden=!show;
  if(!show){select.replaceChildren();updateModeBadge(s);return}
  const pending=s.pendingReplayId??(s.activeReplay?String(s.activeReplay.id):'');
  const make=(value,text,disabled=false)=>{const option=document.createElement('option');option.value=value;option.textContent=text;if(disabled)option.disabled=true;return option};
  if(!items.length){
    select.replaceChildren(make('',s.replaysState==='loading'?'读取回放场次…':s.replaysState==='error'?'场次读取失败':'暂无回放场次'));
    select.disabled=true;select.title=select.options[0].textContent;updateModeBadge(s);return;
  }
  select.disabled=Boolean(s.pendingReplayId);
  const options=[];
  if(!pending){
    if(s.mode==='replay')options.push(make('','当前回放'));
    else options.push(make('',s.replaysState==='loading'?'读取回放场次…':'选择回放场次…',true));
  }
  for(const item of items)options.push(make(String(item.id),replayOptionLabel(item,String(item.id)===String(s.replayCurrent))));
  select.replaceChildren(...options);
  const wanted=pending&&[...select.options].some(option=>option.value===pending)?pending:'';
  select.value=wanted;
  const active=items.find(item=>String(item.id)===wanted);
  select.title=active?`回放场次：${[active.time,active.title].filter(Boolean).join(' ')}${active.duration?' · '+formatDuration(active.duration):''}`:(s.mode==='offline'?'选择回放场次':'当前回放');
  updateModeBadge(s);
}
async function loadReplayList(s,{refresh=false}={}){
  if(!REPLAY_PLATFORMS.has(s.platform)||s.disposed)return s.replays;
  const seq=(s.replaySeq=(s.replaySeq||0)+1);
  if(s.replaysState!=='ready')s.replaysState='loading';
  renderReplaySelect(s);
  try{
    const res=await fetch(`/api/replays?platform=${encodeURIComponent(s.platform)}&room=${encodeURIComponent(s.room)}${refresh?'&refresh=1':''}`);
    const data=await res.json();
    if(s.disposed||seq!==s.replaySeq)return s.replays;
    if(!res.ok)throw Error(data.error||'回放场次读取失败');
    s.replays=Array.isArray(data.replays)?data.replays:[];
    s.replaysState='ready';
    if(data.current&&!s.replayCurrent)s.replayCurrent=String(data.current);
    if((s.anchorName.textContent==='正在获取主播…'||!s.anchorName.textContent)&&data.anchor?.name){renderAnchor(s,data);s.roomName=s.name.textContent;s.roomNameTitle=s.name.title}
  }catch(error){
    if(s.disposed||seq!==s.replaySeq)return s.replays;
    s.replaysState='error';reportFault('replays_failed',s,error.message);
  }
  renderReplaySelect(s);
  return s.replays;
}
async function selectReplayTile(s,id,{auto=false}={}){
  if(s.disposed||!REPLAY_PLATFORMS.has(s.platform))return false;
  const value=String(id||'');
  if(!value){
    if(s.mode!=='replay'||!s.mainStreams.length)return false;
    s.replayPlaySeq=(s.replayPlaySeq||0)+1;s.pendingReplayId=null;s.activeReplay=null;s.replayRetries=0;
    renderReplaySelect(s);
    s.name.textContent=s.roomName||s.name.textContent;s.name.title=s.roomNameTitle||s.name.title;
    populateQuality(s);
    const chosen=chooseStream(s.streams,s.mainQuality);if(chosen)loadStreamBest(s,chosen);
    return true;
  }
  const item=(s.replays||[]).find(entry=>String(entry.id)===value);
  if(!item)return false;
  if(!s.activeReplay||String(s.activeReplay.id)!==value)s.replayRetries=0;
  const seq=(s.replayPlaySeq=(s.replayPlaySeq||0)+1);
  s.pendingReplayId=value;renderReplaySelect(s);
  setStatus(s,'读取回放');s.errorEl.hidden=true;
  try{
    const res=await fetch(`/api/replay?platform=${encodeURIComponent(s.platform)}&id=${encodeURIComponent(value)}`);
    const data=await res.json();
    if(s.disposed||seq!==s.replayPlaySeq)return false;
    if(!res.ok)throw Error(data.error||'回放读取失败');
    const streams=(data.streams||[]).filter(x=>x.type==='hls'&&canPlayHls(s.video)).map((x,i)=>({...x,id:`${s.platform}-replay-${i}`,replay:true}));
    if(!streams.length)throw Error('该回放暂无可用播放源');
    s.activeReplay={id:value,title:String(item.title||data.title||'直播回放'),time:item.time||'',duration:Number(data.duration||item.duration)||0};
    s.pendingReplayId=null;s.split=null;s.mainStreams=streams;s.mainQuality='';
    applyViewMode(s,'full');
    populateQuality(s);
    s.name.textContent=`回放 · ${s.activeReplay.title}`;
    s.name.title=`${s.activeReplay.title}${s.activeReplay.time?' · '+s.activeReplay.time:''}${s.activeReplay.duration?' · '+formatDuration(s.activeReplay.duration):''}`;
    renderReplaySelect(s);
    loadStream(s,chooseStream(streams,'高清'));
    return true;
  }catch(error){
    if(s.disposed||seq!==s.replayPlaySeq)return false;
    const raw=String(error?.message||'');
    reportFault('replay_failed',s,raw);
    s.pendingReplayId=null;
    const copy=friendlyError(error);
    const message=/Failed to fetch|NetworkError|Load failed|fetch/i.test(raw)?copy.message:(raw.length>0&&raw.length<=48?raw:copy.message);
    s.errorEl.textContent=`回放加载失败：${message}`;s.errorEl.hidden=false;s.quality.title='回放失败';setStatus(s,'回放失败');
    renderReplaySelect(s);
    return false;
  }
}
function replayPlaylistUrl(s,stream){return `/proxy/hls?url=${encodeURIComponent(stream.url)}&platform=${encodeURIComponent(s.platform)}`}
function mountReplayHls(s,stream,{play=true}={}){
  const v=s.video,source=replayPlaylistUrl(s,stream),Hls=window.Hls;
  const idle=()=>{s.wantsPlayback=false;applyAudio(s);setStatus(s,'已暂停');syncPlaybackButton(s)};
  setStatus(s,'加载回放');
  if(Hls&&typeof Hls.isSupported==='function'&&Hls.isSupported()){
    const hls=new Hls({enableWorker:true,lowLatencyMode:false,backBufferLength:60,maxBufferLength:40,maxMaxBufferLength:120});
    let started=false;
    const engine={play:()=>v.play(),destroy:()=>{try{hls.destroy()}catch{}}};
    s.engine=engine;s.nativeAudioFallback=false;
    const begin=()=>{if(s.engine!==engine||s.disposed||started)return;started=true;if(play&&!s.playbackError&&s.wantsPlayback!==false)playTile(s,{initial:true});else idle()};
    hls.on(Hls.Events.MANIFEST_PARSED,begin);
    hls.on(Hls.Events.ERROR,(_event,data)=>{
      if(s.engine!==engine||s.disposed||!data?.fatal||s.playbackError)return;
      reportFault('replay_playback_failed',s,`${data.type||''}/${data.details||''}`);
      if((s.replayRetries||0)<2){
        s.replayRetries=(s.replayRetries||0)+1;
        setStatus(s,'重试回放');
        setTimeout(()=>{if(!s.disposed&&s.engine===engine&&s.selected===stream)loadStream(s,stream,{play:s.wantsPlayback!==false})},1400);
        return;
      }
      s.playbackError=true;s.errorEl.textContent='回放加载失败，请切换其他场次或稍后重试。';s.errorEl.hidden=false;s.quality.title='回放失败';setStatus(s,'回放失败');
    });
    hls.attachMedia(v);hls.loadSource(source);
    if(!play)idle();
    return;
  }
  if(canPlayNativeHls(v)){
    const engine={play:()=>v.play(),destroy:()=>{}};
    s.engine=engine;s.nativeAudioFallback=appleMobileAudio;v.src=source;v.load();
    if(play)playTile(s,{initial:true});else idle();
    return;
  }
  throw Error('当前浏览器不支持原生 HLS 播放');
}
async function resolveTile(s,refresh=false,{preservePlayback=false}={}){
  cancelResolve(s);
  if(!preservePlayback){s.activeReplay=null;s.pendingReplayId=null}
  const previousEngine=s.engine;
  const request=new AbortController();s.request=request;
  setStatus(s,'解析中');s.errorEl.hidden=true;s.quality.title='读取公开页…';
  try{
    const session=s.roomSession?`&session=${encodeURIComponent(s.roomSession)}`:'';
    const response=await fetch(`/api/resolve?platform=${encodeURIComponent(s.platform)}&room=${encodeURIComponent(s.room)}${session}${refresh?'&refresh=1':''}`,{signal:request.signal});
    const value=await response.json();
    if(request.signal.aborted||s.disposed||s.request!==request)return false;
    if(!response.ok)throw Error(value.error||'公开页面暂时不可访问');
    const mode=modeOf(value.mode);
    s.mode=mode;s.replayCurrent=String(value.replayCurrent||'');
    if(mode!=='replay'){s.replays=[];s.replaysState='idle'}
    renderAnchor(s,value);s.roomName=s.name.textContent;s.roomNameTitle=s.name.title;
    const mainStreams=(value.streams||[]).filter(x=>x.type==='flv'||x.type==='hls').filter(x=>x.type==='flv'||canPlayNativeHls(s.video)).map((x,i)=>({...x,id:`${s.platform}-${i}`}));
    if(mode==='offline')throw Error('该公开直播间当前未开播');
    if(mode==='live'&&!mainStreams.length)throw Error('没有可用播放源');
    s.mainStreams=mainStreams;
    const splitStreams=(canPlayFlv()?(value.split?.streams||[]).filter(x=>x.type==='flv'):[]).map((x,i)=>({...x,id:`${s.platform}-split-${i}`}));
    s.split=(mode!=='replay'&&splitStreams.length&&value.split?.regions?.game&&value.split?.regions?.camera)?{regions:value.split.regions,streams:splitStreams}:null;
    if(!s.split&&s.viewMode!=='full'&&mode!=='replay'){reportFault('split_missing',s,'resolver_response_without_split');toast('当前直播不支持拆分，已恢复完整画面')}
    applyViewMode(s,s.viewMode);renderReplaySelect(s);
    if(mainStreams.length){
      populateQuality(s);const chosen=s.viewMode==='full'?chooseStream(s.streams,s.mainQuality):chooseSplitStream(s.streams,s.splitQuality);
      loadStreamBest(s,chosen,{play:!preservePlayback||s.wantsPlayback!==false});s.quality.title=`${s.streams.length} 档 · ${chosen.host||'CDN'}`;
      if(mode==='replay')loadReplayList(s);
      return true;
    }
    if(mode==='replay'&&REPLAY_PLATFORMS.has(s.platform)){
      // 回放中但直播页未直接给出可播流（如斗鱼轮播）：用回放场次接口自动播放当前场次
      const list=await loadReplayList(s);
      if(request.signal.aborted||s.disposed||s.request!==request)return false;
      const currentId=s.replayCurrent||list.find(item=>String(item.id)===s.replayCurrent)?.id||list[0]?.id||'';
      if(currentId&&await selectReplayTile(s,String(currentId),{auto:true}))return true;
      if(request.signal.aborted||s.disposed||s.request!==request)return false;
      stopTile(s);s.errorEl.textContent='当前处于回放状态，但暂时取不到可播放的录像，请点击“重连”再试。';s.errorEl.hidden=false;s.quality.title='回放失败';setStatus(s,'回放失败');return false;
    }
    throw Error('没有可用播放源');
  }catch(error){
    if(request.signal.aborted||s.disposed||s.request!==request)return false;
    reportFault('resolve_failed',s,error.message);
    const copy=friendlyError(error);
    if(preservePlayback&&previousEngine&&s.engine===previousEngine){
      // A failed data refresh should not remove a still-connected player.
      s.quality.title=`${copy.status}，保留当前播放源`;
      setStatus(s,copy.status==='服务拥挤'?'服务拥挤':'刷新失败');
      return false;
    }
    stopTile(s);
    if(copy.status==='未开播'&&REPLAY_PLATFORMS.has(s.platform)){
      // 未开播的虎牙/斗鱼直播间依然可能有历史回放可以看
      s.mode='offline';s.replayCurrent='';s.mainStreams=[];s.streams=[];s.split=null;s.activeReplay=null;s.pendingReplayId=null;
      setStatus(s,'未开播');renderReplaySelect(s);
      s.errorEl.textContent='该直播间当前未开播，可在控制条选择历史回放。';s.errorEl.hidden=false;s.quality.title='未开播';
      const list=await loadReplayList(s);
      if(request.signal.aborted||s.disposed||s.request!==request)return false;
      if(s.replays.length)s.errorEl.textContent=`该直播间当前未开播，可选择 ${s.replays.length} 场历史回放。`;
      else if(s.replaysState==='ready')s.errorEl.textContent='该直播间当前未开播，暂时没有可看的回放。';
      renderReplaySelect(s);return false;
    }
    if(s.anchorName.textContent==='正在获取主播…')s.anchorName.textContent='直播信息加载失败';
    s.mode='';s.activeReplay=null;
    updateModeBadge(s);renderReplaySelect(s);
    s.errorEl.textContent=copy.message;s.errorEl.hidden=false;s.quality.title=copy.status;setStatus(s,copy.status);return false;
  }finally{if(s.request===request)s.request=null}
}
// ---- 斗鱼多线路择优 ----
// 斗鱼会按访问 IP 下发不同 CDN 线路，不同线路的到达节奏差别很大（有的均匀，有的突发）。
// 浏览器侧对候选线路做一次短时探测：同时读取 1.4 秒，比较首包耗时与数据块到达间隔，
// 选最平滑的一条播放；探测结果按 URL 缓存 5 分钟，避免重连时反复探测。
const lineProbeCache=new Map();
const LINE_PROBE_MS=1400,LINE_CACHE_MS=5*60*1000;
async function probeLine(url){
  const cached=lineProbeCache.get(url);
  if(cached&&performance.now()-cached.at<LINE_CACHE_MS)return cached.result;
  const ctrl=new AbortController();
  const timer=setTimeout(()=>ctrl.abort(),LINE_PROBE_MS+1200);
  const started=performance.now();
  let ttf=0,bytes=0,gaps=0,maxGap=0,last=0;
  try{
    const res=await fetch(url,{signal:ctrl.signal,mode:'cors',cache:'no-store'});
    if(!res.ok||!res.body)throw Error('bad response');
    const reader=res.body.getReader();
    const deadline=started+LINE_PROBE_MS;
    while(performance.now()<deadline){
      const {done,value}=await reader.read();
      if(done)break;
      const now=performance.now();
      if(!ttf)ttf=now-started;
      const size=value?.length||0;
      if(bytes>0){const gap=now-last;if(gap>maxGap)maxGap=gap;if(gap>120)gaps++}
      bytes+=size;last=now;
    }
    try{await reader.cancel()}catch{}
  }catch{}
  finally{clearTimeout(timer);try{ctrl.abort()}catch{}}
  const result=bytes>=4000?{ok:true,ttf,bytes,gaps,maxGap,score:maxGap+gaps*220+ttf*0.35}:{ok:false};
  lineProbeCache.set(url,{at:performance.now(),result});
  return result;
}
async function pickBestLine(urls){
  if(urls.length<2||typeof fetch!=='function')return '';
  const results=await Promise.all(urls.map(url=>probeLine(url).catch(()=>({ok:false}))));
  let best='',bestScore=Infinity;
  results.forEach((r,i)=>{if(r.ok&&r.score<bestScore){best=urls[i];bestScore=r.score}});
  return best;
}
async function loadStreamBest(s,stream,{play=true}={}){
  if(stream.type!=='flv'||stream.proxied)return loadStream(s,stream,{play});
  const urls=(Array.isArray(stream.urls)?stream.urls:[]).filter(u=>typeof u==='string'&&/^(https?:\/\/|\/proxy\/)/i.test(u));
  if(urls.length<2)return loadStream(s,stream,{play});
  const seq=(s.lineSeq=(s.lineSeq||0)+1);
  setStatus(s,'选择线路');
  const picked=await pickBestLine(urls);
  if(s.disposed||s.lineSeq!==seq)return;
  const url=picked||urls[0];
  return loadStream(s,{...stream,url,lineUrls:urls,lineIndex:Math.max(0,urls.indexOf(url))},{play});
}
function autoReconnect(s,reason){
  if(s.disposed||s.request||s.reconnectTimer||s.activeReplay)return false;
  const limit=s.platform==='huya'?3:s.platform==='douyu'?2:0;
  if(!limit||(s.reconnectAttempts||0)>=limit)return false;
  s.reconnectAttempts=(s.reconnectAttempts||0)+1;
  reportFault(reason,s,'auto reconnect '+s.reconnectAttempts+'/'+limit);
  s.reconnectTimer=setTimeout(()=>{s.reconnectTimer=null;if(!s.disposed)resolveTile(s,true)},1200);
  return true;
}
// 虎牙播放 token（wsTime）约 5 分钟过期，到期前 45 秒主动刷新解析，避免看一会儿就断流。
function scheduleTokenRefresh(s,stream){
  clearTimeout(s.tokenTimer);s.tokenTimer=null;
  const expiresAt=Number(stream?.expiresAt)||0;
  if(s.platform!=='huya'||!expiresAt||s.activeReplay||stream?.replay)return;
  const delay=Math.min(10*60*1000,Math.max(15000,expiresAt-Date.now()-45000));
  s.tokenTimer=setTimeout(()=>{
    s.tokenTimer=null;
    if(s.disposed||s.selected!==stream||s.request||!s.engine||s.wantsPlayback===false)return;
    resolveTile(s,true,{preservePlayback:true});
  },delay);
}
function loadStream(s,stream,{play=true}={}){
  if(stream.type==='flv'&&!canPlayFlv()){
    const fallback=s.streams.find(candidate=>candidate.type==='hls'&&canPlayNativeHls(s.video));
    if(fallback)stream=fallback;
    else {reportFault('flv_unsupported',s,'no_native_hls_fallback');throw Error('当前浏览器不支持 FLV，该直播没有可用的原生 HLS 播放源')}
  }
  if(stream.type==='hls'&&!canPlayHls(s.video)){reportFault('hls_unsupported',s,'hls_unavailable');throw Error('当前浏览器不支持原生 HLS 播放')}
  stopTile(s);s.audioError='';s.nativeAudioFallback=false;s.selected=stream;s.quality.value=stream.id;s.errorEl.hidden=true;setStatus(s,'连接中');scheduleTokenRefresh(s,stream);
  if(s.viewMode==='full')s.mainQuality=stream.quality;else s.splitQuality=stream.quality;
  const v=s.video;v.muted=true;
  if(stream.type==='hls'&&stream.replay){mountReplayHls(s,stream,{play});return}
  if(stream.type==='hls'){
    const engine={play:()=>v.play(),destroy:()=>{}};
    s.engine=engine;s.nativeAudioFallback=appleMobileAudio;v.src=stream.url;v.load();
    if(play)playTile(s,{initial:true});
    else{s.wantsPlayback=false;applyAudio(s);setStatus(s,'已暂停');syncPlaybackButton(s)}
    return;
  }
  // mpegts.js fetches inside a Web Worker where relative URLs cannot be resolved.
  const flvUrl=/^(https?:)?\/\//i.test(stream.url||'')?stream.url:new URL(stream.url,location.href).href;
  const engine=mpegts.createPlayer({type:'flv',isLive:true,url:flvUrl,cors:true},{enableWorker:true,enableWorkerForMSE:false,enableStashBuffer:s.platform==='douyu'||s.platform==='huya',stashInitialSize:s.platform==='douyu'||s.platform==='huya'?768*1024:undefined,lazyLoad:false,liveBufferLatencyChasing:false});
  s.engine=engine;
  engine.on(mpegts.Events.ERROR,(_type,detail)=>{
    if(s.engine!==engine||s.disposed)return;
    const lineUrls=stream.lineUrls||[];
    const nextLine=(stream.lineIndex??-1)+1;
    if(!stream.proxied&&nextLine>0&&nextLine<lineUrls.length){
      // 当前线路失败，换下一条候选线路再试。
      reportFault('playback_line_fallback',s,`line ${nextLine}/${lineUrls.length} ${detail}`);
      const next={...stream,url:lineUrls[nextLine],lineIndex:nextLine};
      setTimeout(()=>{if(!s.disposed&&s.engine===engine&&s.selected===stream)loadStream(s,next,{play:s.wantsPlayback!==false})},0);
      return;
    }
    if(!stream.proxied&&/^https?:\/\//i.test(stream.url||'')){
      // Direct CDN may block cross-origin requests; fall back to the same-origin stream proxy once.
      const proxyUrl=new URL(`/proxy/stream?url=${encodeURIComponent(stream.url)}&platform=${encodeURIComponent(s.platform)}`,location.href).href;
      const proxy={...stream,url:proxyUrl,proxied:true};
      reportFault('playback_proxy_fallback',s,String(detail));
      setTimeout(()=>{if(!s.disposed&&s.engine===engine&&s.selected===stream)loadStream(s,proxy,{play:s.wantsPlayback!==false})},0);
      return;
    }
    s.playbackError=true;const copy=friendlyError(detail);s.errorEl.textContent=copy.message;s.errorEl.hidden=false;setStatus(s,copy.status);
    reportFault('playback_failed',s,detail);
    autoReconnect(s,'playback_reconnect');
  });
  engine.attachMediaElement(v);
  if(appleMobileAudio){
    s.streamAudio=LiveStreamAudio.attach(engine,v,error=>{s.nativeAudioFallback=true;s.audioError='兼容调音失败，已切回原声（'+(s.streamAudio?.lastError?.name||error?.name||'DecodeError')+' / '+(s.streamAudio?.lastError?.codec||s.streamAudio?.codec||'未知编码')+'）';applyAudio(s);s.showControls?.();toast('此直播暂用原声，请点播放；音量使用 iPad 音量键调整');syncMixer()});
    applyAudio(s);
  }
  engine.load();
  if(play)playTile(s,{initial:true});
  else{s.wantsPlayback=false;applyAudio(s);setStatus(s,'已暂停');syncPlaybackButton(s)}
}
function syncRefreshAll(){
  const button=$('#refreshAll');
  button.disabled=state.refreshingAll||!state.tiles.length;
  button.textContent=state.refreshingAll?'刷新中…':'全部刷新';
  button.setAttribute('aria-busy',String(state.refreshingAll));
}
async function refreshAll(){
  if(state.refreshingAll||!state.tiles.length)return;
  const rooms=[...state.tiles];state.refreshingAll=true;syncRefreshAll();
  try{
    // Resolve one room at a time to avoid overwhelming the upstream live-page service.
    const results=[];
    for(const room of rooms){
      if(!room.disposed)results.push({room,ok:await resolveTile(room,true,{preservePlayback:!room.activeReplay})});
    }
    const active=results.filter(result=>!result.room.disposed),success=active.filter(result=>result.ok).length;
    if(active.length)toast(success===active.length?`已刷新 ${success} 路`:`已刷新 ${success} 路，${active.length-success} 路刷新失败`);
  }finally{state.refreshingAll=false;syncRefreshAll()}
}
function sample(){
  checkGuard();
  for(const s of state.tiles){
    if(!s.engine||s.request)continue;
    const v=s.video,quality=v.getVideoPlaybackQuality?.();
    const time=v.currentTime||0,frames=quality?.totalVideoFrames||v.webkitDecodedFrameCount||0;
    v.dataset.decodedFrames=String(frames);
    const advancing=!v.paused&&v.readyState>=2&&time>s.lastTime&&frames>s.frames;
    s.consecutive=advancing?s.consecutive+1:0;s.lastTime=time;s.frames=frames;
    if(advancing){s.playbackError=false;if(s.consecutive>=3)s.reconnectAttempts=0;s.stalledFor=0;s.errorEl.hidden=true;setStatus(s,'播放中','playing')}
    else if(v.ended){if(s.activeReplay){s.errorEl.textContent='本场回放已播放完毕，可在控制条选择其他场次，或点击播放键重看。';s.errorEl.hidden=false;s.quality.title='回放已结束';setStatus(s,'回放结束');syncPlaybackButton(s);continue}s.errorEl.textContent='播放连接已结束，暂时没有画面；请点击“重连”再试。';s.errorEl.hidden=false;setStatus(s,'连接中断');s.quality.title='播放源已结束，请重连';autoReconnect(s,'playback_ended');continue}
    else{
      if(!s.playbackError&&!s.playPending)setStatus(s,v.paused?pausedLabel(s):'正在缓冲');
      if(!v.paused&&s.wantsPlayback!==false&&!s.playbackError&&!s.reconnectTimer&&!s.activeReplay){
        s.stalledFor=(s.stalledFor||0)+1;
        if(s.stalledFor>=15){s.stalledFor=0;autoReconnect(s,'playback_stalled')}
      }else s.stalledFor=0;
    }
    syncPlaybackButton(s);
    s.quality.title=`${v.videoWidth||'—'}×${v.videoHeight||'—'} · ${time.toFixed(1)}s · ${s.consecutive>2?'稳定':'缓冲'}`;
  }
}
function start(ids,sessions=new Map()){const unique=[...new Set(ids)];if(!unique.length){toast('请输入有效房间号');return}state.tiles.forEach(disposeTile);state.tiles=[];$('#grid').replaceChildren();unique.forEach((key,index)=>state.tiles.push(createTile(key,index,sessions.get(key))));updateDesk();remember(unique);unique.forEach(key=>resolveTile(state.tiles.find(s=>s.key===key)));toast(`已添加 ${unique.length} 路`)}
function addRooms(ids,sessions=new Map()){
  const added=[...new Set(ids)].filter(key=>!state.tiles.some(s=>s.key===key));
  for(const tile of state.tiles){if(sessions.has(tile.key))tile.roomSession=sessions.get(tile.key)}
  if(!added.length){toast('直播间已在当前画面中');return false}
  added.forEach(key=>state.tiles.push(createTile(key,state.tiles.length,sessions.get(key))));
  remember(added);updateDesk();
  added.forEach(key=>resolveTile(state.tiles.find(s=>s.key===key)));toast(`已添加 ${added.length} 路`);return true;
}
function clearRoomInput(){$('#roomInput').value='';toast('已清空输入框');$('#roomInput').focus()}
async function addRoom(){
  const input=$('#roomInput'),button=$('#addRoom'),original=input.value;
  if(button.disabled)return;
  const sessions=new Map();
  let ids=idsFromInput(sessions),errors=[];
  if(!ids.length){toast('未识别直播间，请粘贴直播链接、分享文案或房间号');return}
  if(ids.some(ref=>ref.startsWith('https://v.douyin.com/')||ref.startsWith('https://v.kuaishou.com/'))){
    button.disabled=true;button.textContent='解析中…';
    try{({ids,errors}=await expandRoomRefs(ids))}
    finally{button.disabled=false;button.textContent='添加'}
    if(input.value!==original)return;
  }
  if(ids.length&&addRooms(ids,sessions)&&!errors.length){
    input.value='';
    input.focus({preventScroll:true});
  }
  if(errors.length)toast(errors.length===1?errors[0]:`${errors.length} 条抖音短链接解析失败，请重试`);
}
function removeHistory(key){state.history=state.history.filter(item=>item.key!==key);saveHistory();toast('已删除这条观看历史')}
function renderHistory(){
  const list=$('#historyList');list.replaceChildren();
  for(const item of state.history){
    const ref=refParts(item.key),active=state.tiles.some(s=>s.key===item.key);
    const row=document.createElement('div');row.className='history-item';
    const platform=document.createElement('span');platform.className='history-platform';platform.textContent=PLATFORM_LABELS[ref.platform];
    const identity=document.createElement('div');identity.className='history-identity';
    const name=document.createElement('strong');name.className='history-name';name.textContent=item.name||'主播名暂不可用';name.title=name.textContent;
    const room=document.createElement('small');room.textContent=`房间 ${ref.room}`;room.title=room.textContent;
    identity.append(name,room);
    const button=document.createElement('button');button.type='button';button.textContent=active?'已添加':'+ 添加';button.disabled=active;
    button.setAttribute('aria-label',`${active?'已添加':'添加'}${PLATFORM_LABELS[ref.platform]}直播间：${item.name||ref.room}`);
    button.onclick=()=>{if(addRooms([item.key]))$('#roomInput').focus({preventScroll:true})};
    const remove=document.createElement('button');remove.type='button';remove.className='history-remove';remove.textContent='×';remove.title='删除这条观看历史';remove.setAttribute('aria-label',`删除${PLATFORM_LABELS[ref.platform]}观看历史：${item.name||ref.room}`);remove.onclick=()=>removeHistory(item.key);
    row.append(platform,identity,button,remove);list.append(row);
  }
  renderPresets();
}
function presetState(key){
  const status=state.presetStatus?.[key];
  if(!status)return {state:state.presetStatus?'unknown':'checking',label:state.presetStatus?'未知':'检测中',detail:''};
  if(status.live===true)return {state:'live',label:'直播中',detail:status.title||''};
  if(status.replay===true)return {state:'replay',label:'回放中',detail:status.title||''};
  if(status.live===false)return {state:'offline',label:'未开播',detail:''};
  return {state:'unknown',label:'状态未知',detail:status.error||''};
}
function renderPresets(){
  const section=$('#presetSection'),list=$('#presetList');
  if(!section||!list)return;
  if(!state.presets.length){section.hidden=true;return}
  section.hidden=false;
  section.dataset.collapsed=String(state.presetsCollapsed);
  const toggle=$('#presetToggle');
  if(toggle)toggle.setAttribute('aria-expanded',String(!state.presetsCollapsed));
  list.hidden=state.presetsCollapsed;
  const summary=$('#presetSummary');
  if(summary){
    if(!state.presetStatus&&state.presetPolling){summary.hidden=false;summary.textContent='检测中…';summary.dataset.tone='muted'}
    else if(state.presetStatus){
      const liveCount=state.presets.filter(item=>state.presetStatus[item.key]?.live===true).length;
      const replayCount=state.presets.filter(item=>state.presetStatus[item.key]?.replay===true).length;
      summary.hidden=false;
      const parts=[];
      if(liveCount)parts.push(`${liveCount} 路直播中`);
      if(replayCount)parts.push(`${replayCount} 路回放中`);
      summary.textContent=parts.length?parts.join(' · '):'均未开播';
      summary.dataset.tone=liveCount?'live':replayCount?'replay':'muted';
    }else{summary.hidden=true;summary.textContent=''}
  }
  const openAll=$('#openAllPresets');
  if(openAll)openAll.disabled=state.presets.every(item=>state.tiles.some(s=>s.key===item.key));
  if(state.presetsCollapsed){list.replaceChildren();return}
  list.replaceChildren();
  for(const item of state.presets){
    const ref=refParts(item.key),active=state.tiles.some(s=>s.key===item.key),st=presetState(item.key);
    const row=document.createElement('div');row.className='history-item preset-item';row.dataset.live=String(st.state==='live');row.dataset.replay=String(st.state==='replay');
    const platform=document.createElement('span');platform.className='history-platform';platform.textContent=PLATFORM_LABELS[ref.platform];
    const identity=document.createElement('div');identity.className='history-identity';
    const nameRow=document.createElement('div');nameRow.className='preset-name-row';
    const name=document.createElement('strong');name.className='history-name';name.textContent=item.name;name.title=item.name;
    const stateEl=document.createElement('span');stateEl.className='preset-state';stateEl.dataset.state=st.state;stateEl.textContent=st.label;
    if(st.detail)stateEl.title=st.detail;
    nameRow.append(name,stateEl);
    const room=document.createElement('small');room.textContent=`房间 ${ref.room}`;room.title=room.textContent;
    identity.append(nameRow,room);
    const button=document.createElement('button');button.type='button';button.textContent=active?'已添加':'+ 添加';button.disabled=active;
    button.setAttribute('aria-label',`${active?'已添加':'添加'}${PLATFORM_LABELS[ref.platform]}直播间：${item.name}`);
    button.onclick=()=>{if(addRooms([item.key]))$('#roomInput').focus({preventScroll:true})};
    row.append(platform,identity,button);list.append(row);
  }
}
// 18:00–24:00 每 10 分钟轮询一次；00:00–18:00 每小时一次，并在 18:00 整点切入高频。
function presetPollDelay(){
  const now=new Date();
  if(now.getHours()>=18)return 10*60*1000;
  const next=new Date(now);next.setHours(18,0,0,0);
  return Math.max(60*1000,Math.min(60*60*1000,next-now));
}
function schedulePresetPoll(){
  clearTimeout(state.presetPollTimer);
  state.presetPollTimer=setTimeout(()=>{
    if(document.hidden){schedulePresetPoll();return}
    refreshPresetStatuses();
  },presetPollDelay());
}
async function refreshPresetStatuses(){
  if(state.presetPolling||!state.presets.length)return;
  state.presetPolling=true;renderPresets();
  try{
    const keys=state.presets.map(item=>item.key).join(',');
    const response=await fetch(`/api/live-status?rooms=${encodeURIComponent(keys)}`,{cache:'no-store'});
    if(response.ok){
      const data=await response.json();
      if(data&&data.rooms&&typeof data.rooms==='object')state.presetStatus=data.rooms;
      state.presetCheckedAt=Date.now();
    }
  }catch{}
  finally{state.presetPolling=false;renderPresets();schedulePresetPoll()}
}
function togglePresetCollapsed(){
  state.presetsCollapsed=!state.presetsCollapsed;
  try{localStorage.setItem('pel-preset-collapsed-v1',state.presetsCollapsed?'1':'0')}catch{}
  renderPresets();
}
async function loadPresets(){
  try{
    const response=await fetch('/presets.json',{cache:'no-cache'});
    if(!response.ok)return;
    const data=await response.json();
    const rooms=Array.isArray(data?.rooms)?data.rooms:[];
    const seen=new Set();
    state.presets=[];
    for(const item of rooms){
      if(!item||typeof item!=='object')continue;
      const key=roomRef(item.url||`${item.platform}:${item.room}`);
      if(!key||seen.has(key))continue;
      seen.add(key);
      state.presets.push({key,name:String(item.name||refParts(key).room)});
    }
    renderPresets();
    if(state.presets.length)refreshPresetStatuses();
  }catch{}
}
function setPageFullscreen(target){
  state.pageFullscreen?.classList.remove('page-fullscreen');
  state.pageFullscreen=target;
  document.body.classList.toggle('wall-page-fullscreen',target===document.documentElement);
  if(target&&target!==document.documentElement)target.classList.add('page-fullscreen');
  syncFullscreenButton();fitTiles();
}
function toggleFullscreen(target){
  if(currentFullscreen()===target){
    if(state.pageFullscreen)setPageFullscreen(null);
    else document.exitFullscreen?.();
    return;
  }
  if(state.pageFullscreen)setPageFullscreen(null);
  if(typeof target.requestFullscreen==='function'&&document.fullscreenEnabled!==false){
    try{Promise.resolve(target.requestFullscreen()).catch(()=>{if(target.isConnected)setPageFullscreen(target)});return}catch{}
  }
  setPageFullscreen(target);
}
function syncFullscreenButton(){const fullscreen=currentFullscreen();visualTiles().forEach(s=>{const button=s.tile.querySelector('.fullscreen'),active=fullscreen===s.tile;button.title=active?'退出全屏':'全屏';button.setAttribute('aria-label',button.title);button.classList.toggle('is-fullscreen',active);s.showControls?.()});const button=$('#fullscreenAll');if(!button)return;const active=Boolean(fullscreen);button.textContent=active?'退出全屏':'全屏';button.setAttribute('aria-label',active?'退出全屏':'进入全屏')}
function setupMasterMuteButton(){
  const button=$('#master-mute');
  let pending=null,handledAt=0;
  button.addEventListener('pointerdown',event=>{
    handledAt=0;
    const input=document.activeElement;
    if(!directPointer(event)||!input?.matches('#master-number, .mixer-number'))return;
    // iOS sometimes consumes the click that dismisses a numeric input.
    pending={id:event.pointerId,x:event.clientX,y:event.clientY,input};
    event.preventDefault();button.setPointerCapture?.(event.pointerId);
  });
  button.addEventListener('pointerup',event=>{
    if(pending?.id!==event.pointerId)return;
    const tap=pending;pending=null;
    if(Math.hypot(event.clientX-tap.x,event.clientY-tap.y)>10)return;
    event.preventDefault();tap.input.blur();handledAt=Date.now();toggleMasterMute();
  });
  for(const type of ['pointercancel','lostpointercapture'])button.addEventListener(type,event=>{if(pending?.id===event.pointerId)pending=null});
  button.onclick=event=>{if(event?.detail!==0&&Date.now()-handledAt<800)return;toggleMasterMute()};
}
$('#titlesToggle').onchange=()=>{state.titlesHidden=!$('#titlesToggle').checked;syncTitles()};syncTitles();
syncLayoutControls();
for(const [name,config] of Object.entries(TOOL_PANELS))$(config.trigger).onclick=()=>toggleToolPanel(name);
$('#refreshAll').onclick=refreshAll;syncRefreshAll();
$('#panelClose').onclick=()=>setToolPanel(null,{restoreFocus:true});
$('#panelBackdrop').onclick=()=>setToolPanel(null,{restoreFocus:true});
$('#layoutMenu').querySelectorAll('[data-columns]').forEach(button=>button.onclick=()=>selectLayout(Number(button.dataset.columns)));
$('#compactLayout').onclick=compactLayout;
$('#add-form').onsubmit=e=>{e.preventDefault();addRoom()};$('#clearInput').onclick=clearRoomInput;$('#master-range').oninput=e=>setMasterVolume(e.target.value);$('#master-number').onchange=e=>setMasterVolume(e.target.value);setupMasterMuteButton();$('#fullscreenAll').onclick=()=>{setToolPanel(null);toggleFullscreen(document.documentElement)};document.addEventListener('fullscreenchange',()=>{syncFullscreenButton();fitTiles()});syncFullscreenButton();$('#clearHistory').onclick=()=>{state.history=[];saveHistory();toast('已清除全部观看历史')};
$('#presetToggle').onclick=togglePresetCollapsed;
$('#openAllPresets').onclick=()=>{const keys=state.presets.map(item=>item.key);if(!keys.length)return;addRooms(keys)};
$('#roomInput').addEventListener('paste',preservePastedLines);
$('#master-number').addEventListener('input',e=>setMasterVolume(e.target.value));$('#mixerList').addEventListener('input',e=>{if(!e.target.classList.contains('mixer-number'))return;const row=e.target.closest('.mixer-row'),room=state.tiles.find(s=>s.key===row?.dataset.roomKey);if(room)setRoomVolume(room,e.target.value)});
// iOS usually leaves the layout viewport intact when its keyboard appears.
// Use the visual viewport only while editing, and leave normal pinch zoom alone.
function keyboardViewport(layoutHeight,viewport,editing){
  if(!editing||!viewport||Math.abs(viewport.scale-1)>.02||layoutHeight-viewport.height<80)return null;
  const top=Math.max(0,Math.round(viewport.offsetTop||0));
  return {height:layoutHeight,top,bottom:Math.max(0,Math.round(layoutHeight-viewport.height-top))};
}
function syncPanelViewport(){
  const root=document.documentElement,active=document.activeElement;
  const editing=Boolean(active?.matches('#roomInput, #master-number, .mixer-number')&&$('#toolPanel').contains(active)&&!$('#toolPanel').hidden);
  const metrics=keyboardViewport(root.clientHeight,window.visualViewport,editing);
  root.classList.toggle('keyboard-open',Boolean(metrics));
  for(const [key,value] of Object.entries({'--panel-viewport-height':metrics?.height,'--panel-viewport-top':metrics?.top,'--panel-viewport-bottom':metrics?.bottom})){
    if(value===undefined)root.style.removeProperty(key);else root.style.setProperty(key,`${value}px`);
  }
}
window.visualViewport?.addEventListener('resize',syncPanelViewport);
window.visualViewport?.addEventListener('scroll',syncPanelViewport);
window.addEventListener('resize',syncPanelViewport);
document.addEventListener('focusin',syncPanelViewport);
document.addEventListener('focusout',()=>requestAnimationFrame(syncPanelViewport));
new ResizeObserver(()=>document.documentElement.style.setProperty('--header-height',`${Math.ceil($('header').getBoundingClientRect().height)}px`)).observe($('header'));new ResizeObserver(()=>document.documentElement.style.setProperty('--footer-height',`${Math.ceil($('footer').getBoundingClientRect().height)}px`)).observe($('footer'));
// Browser page zoom changes the CSS viewport width. Ignore that resize so the
// current card positions stay intact; real window resizing keeps reflowing.
let layoutViewportScale={dpr:window.devicePixelRatio||1,outerInnerRatio:window.outerWidth/(window.innerWidth||1)};
function browserZoomChanged(){
  const next={dpr:window.devicePixelRatio||1,outerInnerRatio:window.outerWidth/(window.innerWidth||1)};
  const changed=Math.abs(next.dpr-layoutViewportScale.dpr)>.01||Math.abs(next.outerInnerRatio-layoutViewportScale.outerInnerRatio)>.01;
  layoutViewportScale=next;
  return changed;
}
new ResizeObserver(()=>{if(!browserZoomChanged())fitTiles()}).observe($('#grid'));setInterval(sample,1000);renderHistory();renderMixer();loadPresets();
const querySessions=new Map(),queryText=new URLSearchParams(location.search).get('rooms');
const queryRooms=roomRefsFromText(queryText,querySessions);
if(queryRooms.length){
  $('#roomInput').value=queryText;
  if(queryRooms.some(ref=>ref.startsWith('https://v.douyin.com/')||ref.startsWith('https://v.kuaishou.com/'))){setToolPanel('add');addRoom()}
  else start(queryRooms,querySessions);
}
else setToolPanel('add');
document.addEventListener('visibilitychange',()=>{if(document.hidden){playbackGuard=null;return}if(state.presets.length&&Date.now()-state.presetCheckedAt>=presetPollDelay())refreshPresetStatuses()});
document.addEventListener('keydown',handleToolKeydown);
document.addEventListener('click',handleToolOutsideClick);
