/* Soundboard clips: upload, authenticated audio preview, edit and delete.
   Clips live on the ordinary member API (/api/v1/soundboard) and MANAGE_SERVER
   is enforced by the route itself; the panel's session token authenticates
   there unchanged. */

const SOUNDBOARD_MAX_DURATION_SEC=15;
const SOUNDBOARD_MIN_VOLUME=10;
const SOUNDBOARD_MAX_VOLUME=100;
const SOUNDBOARD_DURATION_TIMEOUT_MS=400;
const SOUNDBOARD_NAME_RE=/^[\p{L}\p{N} _-]{2,32}$/u;
const SOUNDBOARD_TYPES=[
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/webm',
  'video/webm',
];
const SOUNDBOARD_EXT_RE=/\.(mp3|ogg|wav|webm)$/i;

/* Validation helpers return '' when valid or the first error message. */
function soundboardNameProblem(name){
  return SOUNDBOARD_NAME_RE.test(name)?'':'Name must be 2-32 characters of letters, digits, space, underscore or hyphen';
}
function soundboardEmojiProblem(emoji){
  return emoji.length>64?'Related emoji is too long':'';
}
function parseSoundboardVolume(v){
  if(typeof v==='string'){
    const s=v.trim();
    if(!/^-?\d+$/.test(s))return NaN;
    return Number(s);
  }
  return typeof v==='number'&&Number.isInteger(v)?v:NaN;
}
function soundboardVolumeProblem(v){
  const n=parseSoundboardVolume(v);
  if(!Number.isInteger(n)||n<SOUNDBOARD_MIN_VOLUME||n>SOUNDBOARD_MAX_VOLUME){
    return'Volume must be an integer between 10 and 100';
  }
  return'';
}
function soundboardFileProblem(file){
  if(!file)return'Choose an audio file first';
  const mime=String(file.type||'').split(';')[0].trim().toLowerCase();
  if(mime){
    if(SOUNDBOARD_TYPES.indexOf(mime)<0)return'Soundboard clip must be an MP3, OGG, WAV or WebM audio file';
  }else if(!SOUNDBOARD_EXT_RE.test(String(file.name||''))){
    return'Soundboard clip must be an MP3, OGG, WAV or WebM audio file';
  }
  return'';
}

/* Measure duration before uploading using an Audio element. Resolves 0 if the
   runtime lacks codecs or metadata times out so uploads are never blocked. */
function measureAudioDuration(file){
  return new Promise(resolve=>{
    if(typeof Audio!=='function'||typeof URL==='undefined'||typeof URL.createObjectURL!=='function'){
      resolve(0);
      return;
    }
    let url='';
    let audio=null;
    let done=false;
    let timer=0;
    const finish=sec=>{
      if(done)return;
      done=true;
      if(timer)clearTimeout(timer);
      if(audio){
        audio.onloadedmetadata=null;
        audio.onerror=null;
        try{audio.src=''}catch(e){}
      }
      if(url&&typeof URL.revokeObjectURL==='function'){
        try{URL.revokeObjectURL(url)}catch(e){}
      }
      resolve(typeof sec==='number'&&Number.isFinite(sec)&&sec>0?sec:0);
    };
    try{
      url=URL.createObjectURL(file);
      audio=new Audio();
      audio.preload='metadata';
      const onMeta=()=>finish(audio?audio.duration:0);
      const onErr=()=>finish(0);
      if(typeof audio.addEventListener==='function'){
        audio.addEventListener('loadedmetadata',onMeta,{once:true});
        audio.addEventListener('error',onErr,{once:true});
      }
      audio.onloadedmetadata=onMeta;
      audio.onerror=onErr;
      timer=setTimeout(()=>finish(0),SOUNDBOARD_DURATION_TIMEOUT_MS);
      audio.src=url;
    }catch(e){
      finish(0);
    }
  });
}

async function soundboardApi(method,path,opts){
  const init={method,headers:{'Authorization':'Bearer '+state.token}};
  if(opts&&opts.json!==undefined){init.body=JSON.stringify(opts.json);init.headers['Content-Type']='application/json'}
  if(opts&&opts.body!==undefined)init.body=opts.body;
  const res=await fetch('/api/v1/soundboard'+path,init);
  if(res.status===401){handleSessionExpired();throw new Error('Your session expired — sign in again.')}
  if(res.status===204)return null;
  const text=await res.text();
  let data=null;
  if(text){try{data=JSON.parse(text)}catch(e){data=null}}
  if(!res.ok){
    const fallback=res.status===413?'Audio file is too large':res.statusText;
    throw new Error((data&&(data.message||data.error))||text.trim()||fallback);
  }
  return data;
}

let activeSoundPreview=null;
let soundPreviewSeq=0;

function findSoundboardPreviewBtn(id){
  const btns=document.querySelectorAll('[data-soundboard-preview]');
  for(const btn of btns){
    if(btn.getAttribute('data-soundboard-preview')===String(id))return btn;
  }
  return null;
}

function setSoundboardPreviewBtn(id,playing){
  const btn=findSoundboardPreviewBtn(id);
  if(!(btn instanceof HTMLElement))return;
  btn.textContent=playing?'■':'▶';
  const label=playing?'Stop preview':'Play preview';
  btn.title=label;
  btn.setAttribute('aria-label',label);
  btn.setAttribute('aria-pressed',playing?'true':'false');
}

function stopSoundboardPreview(){
  soundPreviewSeq++;
  if(!activeSoundPreview)return;
  const prev=activeSoundPreview;
  activeSoundPreview=null;
  setSoundboardPreviewBtn(prev.id,false);
  if(prev.audio){
    prev.audio.onended=null;
    prev.audio.onerror=null;
    try{prev.audio.pause()}catch(e){}
    try{prev.audio.src=''}catch(e){}
  }
  if(prev.url&&typeof URL!=='undefined'&&typeof URL.revokeObjectURL==='function'){
    try{URL.revokeObjectURL(prev.url)}catch(e){}
  }
}

/* The audio route requires Authorization, so preview fetches as a blob: URL. */
async function previewSoundboard(id,url,volume){
  const wasSame=!!(activeSoundPreview&&activeSoundPreview.id===id);
  stopSoundboardPreview();
  if(wasSame)return;

  const seq=++soundPreviewSeq;
  activeSoundPreview={id,audio:null,url:'',seq};
  setSoundboardPreviewBtn(id,true);

  try{
    const res=await fetch(url,{headers:{'Authorization':'Bearer '+state.token}});
    if(seq!==soundPreviewSeq)return;
    if(res.status===401){
      stopSoundboardPreview();
      handleSessionExpired();
      showToast('Your session expired — sign in again.','error');
      return;
    }
    if(!res.ok){
      stopSoundboardPreview();
      showToast('Could not load audio preview','error');
      return;
    }
    const blob=await res.blob();
    if(seq!==soundPreviewSeq)return;
    if(typeof Audio!=='function'||typeof URL==='undefined'||typeof URL.createObjectURL!=='function'){
      stopSoundboardPreview();
      showToast('Audio preview is not supported in this browser','error');
      return;
    }
    const blobUrl=URL.createObjectURL(blob);
    if(seq!==soundPreviewSeq){
      if(typeof URL.revokeObjectURL==='function'){
        try{URL.revokeObjectURL(blobUrl)}catch(e){}
      }
      return;
    }
    const audio=new Audio(blobUrl);
    if(!audio.src)audio.src=blobUrl;
    const volNum=Number(volume);
    audio.volume=Number.isFinite(volNum)?Math.max(0,Math.min(1,volNum/100)):1;
    activeSoundPreview={id,audio,url:blobUrl,seq};
    const cleanup=()=>{
      if(activeSoundPreview&&activeSoundPreview.seq===seq)stopSoundboardPreview();
    };
    audio.onended=cleanup;
    audio.onerror=cleanup;
    await Promise.resolve(audio.play());
  }catch(e){
    if(seq===soundPreviewSeq)stopSoundboardPreview();
  }
}

function formatSoundboardDuration(ms){
  return typeof ms==='number'&&ms>0?(ms/1000).toFixed(1)+'s':'—';
}

async function renderSoundboard(){
  stopSoundboardPreview();
  let list;
  try{list=await soundboardApi('GET','/')}catch(e){return'<div class="page-title">Soundboard</div><p style="color:var(--text-danger)">'+esc(e.message)+'</p>'}
  if(!Array.isArray(list))list=[];

  let html='<div class="page-title">Soundboard</div><div class="page-desc">Server-wide soundboard clips that members play in voice channels</div>';
  html+='<div class="section-card"><div class="section-card-header"><h3>Upload</h3></div><div class="section-card-body">';
  html+='<div style="color:var(--text-muted);font-size:13px;margin-bottom:10px">MP3, OGG, WAV or WebM audio, up to 15 seconds. Names are 2-32 characters. Default playback volume is 10-100%. The related emoji is optional.</div>';
  html+='<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">';
  html+='<input type="text" id="soundboardName" aria-label="Clip name" class="form-input" style="max-width:200px" placeholder="name" maxlength="32">';
  html+='<input type="text" id="soundboardEmoji" aria-label="Related emoji (optional)" class="form-input" style="max-width:140px" placeholder="related emoji" maxlength="64">';
  html+='<input type="number" id="soundboardVolume" aria-label="Default volume (%)" class="form-input" style="max-width:96px" min="10" max="100" step="1" value="100" title="Default volume (10-100%)">';
  html+=pickFile('soundboardFile','.mp3,.ogg,.wav,.webm,audio/mpeg,audio/ogg,audio/wav,audio/x-wav,audio/wave,audio/webm,video/webm','Soundboard audio file');
  html+='<button class="btn btn-accent" data-action="uploadSoundboard">'+I.upload+' Upload</button>';
  html+='</div></div></div>';

  if(!list.length)return html+'<section class="section-card" aria-labelledby="soundboard-installed-h"><div class="section-card-header"><h3 id="soundboard-installed-h">Installed</h3></div><div class="empty-line">'+I.voice+'<span>No soundboard clips yet. Upload one above.</span></div></section>';
  html+='<div class="section-card"><div class="section-card-header"><h3>Installed ('+list.length+')</h3><button class="btn btn-ghost" data-action="renderContent">'+I.refresh+' Refresh</button></div><div class="section-card-body no-pad">';
  html+='<table class="tbl"><thead><tr><th style="width:60px">Preview</th><th style="width:70px">Emoji</th><th>Name</th><th style="width:90px">Duration</th><th style="width:90px">Volume</th><th style="text-align:right">Actions</th></tr></thead><tbody>';
  list.forEach(function(s){
    const vol=(s.volume!==undefined&&s.volume!==null)?s.volume:100;
    html+='<tr>';
    html+='<td><button type="button" class="act-btn" title="Play preview" aria-label="Play preview" aria-pressed="false" data-soundboard-preview="'+esc(String(s.id))+'" data-action="previewSoundboard" data-args="'+actArgs(s.id,s.url,vol)+'">▶</button></td>';
    html+='<td>'+esc(s.emoji||'')+'</td>';
    html+='<td>'+esc(s.name)+'</td>';
    html+='<td>'+esc(formatSoundboardDuration(s.duration_ms))+'</td>';
    html+='<td>'+esc(String(vol)+'%')+'</td>';
    html+='<td><div class="act-group" style="justify-content:flex-end">';
    html+='<button class="act-btn" title="Edit" aria-label="Edit" data-action="openEditSoundboard" data-args="'+actArgs(s.id,s.name,s.emoji||'',vol)+'">'+I.edit+'</button>';
    html+='<button class="act-btn danger" title="Delete" aria-label="Delete" data-action="confirmDeleteSoundboard" data-args="'+actArgs(s.id,s.name)+'">'+I.trash+'</button>';
    html+='</div></td></tr>';
  });
  html+='</tbody></table></div></div>';
  return html;
}

async function uploadSoundboard(){return once('uploadSoundboard',runUploadSoundboard)}
async function runUploadSoundboard(){
  const nameInput=document.getElementById('soundboardName');
  const emojiInput=document.getElementById('soundboardEmoji');
  const volumeInput=document.getElementById('soundboardVolume');
  const fileInput=document.getElementById('soundboardFile');
  const name=(nameInput instanceof HTMLInputElement?nameInput.value:'').trim();
  const emoji=(emojiInput instanceof HTMLInputElement?emojiInput.value:'').trim();
  const rawVol=volumeInput instanceof HTMLInputElement?volumeInput.value.trim():'100';
  const file=fileInput instanceof HTMLInputElement&&fileInput.files?fileInput.files[0]:null;
  const problem=soundboardNameProblem(name)||soundboardEmojiProblem(emoji)||soundboardVolumeProblem(rawVol)||soundboardFileProblem(file);
  if(problem){showToast(problem,'error');return}
  const duration=await measureAudioDuration(file);
  if(duration>SOUNDBOARD_MAX_DURATION_SEC){showToast('Clip must be at most 15 seconds','error');return}
  const volume=parseSoundboardVolume(rawVol);
  const fd=new FormData();
  fd.append('name',name);
  if(emoji)fd.append('emoji',emoji);
  fd.append('volume',String(volume));
  fd.append('duration_ms',String(Math.round(duration*1000)));
  fd.append('file',file);
  try{
    /* No explicit Content-Type: the browser must set the multipart boundary. */
    await soundboardApi('POST','/',{body:fd});
    showToast('Added soundboard clip '+name);
    renderContent();
  }catch(e){showToast(e.message,'error')}
}

function openEditSoundboard(id,name,emoji,volume){
  const vol=(volume!==undefined&&volume!==null)?String(volume):'100';
  openModal('<div class="modal-header"><h3>Edit Soundboard Clip</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body">'
    +'<label class="form-label" for="soundboardEditName">Name</label><input type="text" id="soundboardEditName" class="form-input" maxlength="32" value="'+esc(name)+'">'
    +'<label class="form-label" for="soundboardEditEmoji" style="margin-top:12px">Related emoji (optional)</label><input type="text" id="soundboardEditEmoji" class="form-input" maxlength="64" value="'+esc(emoji)+'">'
    +'<label class="form-label" for="soundboardEditVolume" style="margin-top:12px">Default volume (%)</label><input type="number" id="soundboardEditVolume" class="form-input" min="10" max="100" step="1" value="'+esc(vol)+'">'
    +'</div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-accent" data-action="saveSoundboard" data-args="'+actArgs(id)+'">Save</button></div>');
}

async function saveSoundboard(id){
  const nameInput=document.getElementById('soundboardEditName');
  const emojiInput=document.getElementById('soundboardEditEmoji');
  const volumeInput=document.getElementById('soundboardEditVolume');
  const name=(nameInput instanceof HTMLInputElement?nameInput.value:'').trim();
  const emoji=(emojiInput instanceof HTMLInputElement?emojiInput.value:'').trim();
  const rawVol=volumeInput instanceof HTMLInputElement?volumeInput.value.trim():'100';
  const problem=soundboardNameProblem(name)||soundboardEmojiProblem(emoji)||soundboardVolumeProblem(rawVol);
  if(problem){showToast(problem,'error');return}
  const volume=parseSoundboardVolume(rawVol);
  try{
    await soundboardApi('PATCH','/'+id,{json:{name,emoji,volume}});
    closeModal();
    showToast('Soundboard clip updated');
    renderContent();
  }catch(e){showToast(e.message,'error')}
}

function confirmDeleteSoundboard(id,name){
  openModal('<div class="modal-header"><h3>Delete Soundboard Clip</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body"><p style="color:var(--text-muted)">Delete <strong style="color:var(--text-normal)">'+esc(name)+'</strong>? Members will no longer be able to play it in voice channels. This cannot be undone.</p></div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-danger" data-action="deleteSoundboard" data-args="'+actArgs(id)+'">Delete</button></div>');
}

async function deleteSoundboard(id){
  try{
    await soundboardApi('DELETE','/'+id);
    closeModal();
    showToast('Soundboard clip deleted');
    renderContent();
  }catch(e){showToast(e.message,'error')}
}

Object.assign(ACTIONS,{
  confirmDeleteSoundboard,
  deleteSoundboard,
  openEditSoundboard,
  previewSoundboard,
  saveSoundboard,
  uploadSoundboard,
});
