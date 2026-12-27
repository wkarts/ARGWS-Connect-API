'use strict';
const { createSign } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const OPENAI = 'https://api.openai.com/v1/audio/transcriptions';
const GOOGLE = 'https://speech.googleapis.com/v1/speech:recognize';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
function error(message, code, retryable=false) { return Object.assign(new Error(message), {code,retryable}); }
function wav(samples, maximumSamples=30*16000) {
  if (!(samples instanceof Float32Array) || samples.length > maximumSamples) throw error('Janela de áudio inválida.', 'INVALID_AUDIO');
  const out=Buffer.alloc(44+samples.length*2);
  out.write('RIFF');out.writeUInt32LE(out.length-8,4);out.write('WAVEfmt ',8);out.writeUInt32LE(16,16);
  out.writeUInt16LE(1,20);out.writeUInt16LE(1,22);out.writeUInt32LE(16000,24);out.writeUInt32LE(32000,28);
  out.writeUInt16LE(2,32);out.writeUInt16LE(16,34);out.write('data',36);out.writeUInt32LE(samples.length*2,40);
  for(let i=0;i<samples.length;i++)out.writeInt16LE(Math.round(Math.max(-1,Math.min(1,samples[i]||0))*32767),44+i*2);
  return out;
}
async function safeJson(response) {
  if (!response.ok) throw error('Provedor cloud recusou a transcrição (HTTP '+response.status+').','CLOUD_HTTP_'+response.status,response.status===429||response.status>=500);
  if (!response.body) throw error('Resposta vazia do provedor cloud.','CLOUD_RESPONSE');
  const reader=response.body.getReader(), pieces=[];let total=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>2*1024*1024){await reader.cancel();throw error('Resposta cloud excedeu o limite.','CLOUD_RESPONSE');}pieces.push(value);}}
  finally{reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(pieces).toString('utf8'));}catch{throw error('Resposta cloud inválida.','CLOUD_RESPONSE');}
}
function createCloudPipeline(config, {fetchImpl=globalThis.fetch,env=process.env,readFileImpl=readFile,clock=Date.now}={}) {
  const provider=config.provider;
  let cachedToken;
  const openaiKey=()=>env.SPEECH_OPENAI_API_KEY || '';
  const googleCredentials=async()=>{
    if(env.SPEECH_GOOGLE_SERVICE_ACCOUNT_JSON) return JSON.parse(env.SPEECH_GOOGLE_SERVICE_ACCOUNT_JSON);
    if(env.SPEECH_GOOGLE_SERVICE_ACCOUNT_FILE) return JSON.parse(await readFileImpl(env.SPEECH_GOOGLE_SERVICE_ACCOUNT_FILE,'utf8'));
    throw error('Configure credenciais do Google Speech.','CLOUD_CREDENTIALS');
  };
  const request=async(url,options)=> {
    try{return await fetchImpl(url,{...options,redirect:'error',signal:AbortSignal.timeout(Math.min(120000,(config.chunkDeadlineSeconds||180)*1000)),cache:'no-store'});}
    catch { throw error('Falha de comunicação com provedor cloud.','CLOUD_NETWORK',true); }
  };
  const getGoogleToken=async()=>{
    if(cachedToken && cachedToken.expiry>clock()+60000) return cachedToken.value;
    let credentials;try{credentials=await googleCredentials();}catch{throw error('Credencial Google inválida ou indisponível.','CLOUD_CREDENTIALS');}
    if(credentials.type!=='service_account'||typeof credentials.client_email!=='string'||typeof credentials.private_key!=='string')
      throw error('Credencial Google precisa ser de service account.','CLOUD_CREDENTIALS');
    const now=Math.floor(clock()/1000);
    const encode=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned=encode({alg:'RS256',typ:'JWT'})+'.'+encode({iss:credentials.client_email,scope:'https://www.googleapis.com/auth/cloud-platform',aud:GOOGLE_TOKEN,iat:now,exp:now+3600});
    let jwt;try{jwt=unsigned+'.'+createSign('RSA-SHA256').update(unsigned).sign(credentials.private_key).toString('base64url');}
    catch{throw error('Chave Google inválida.','CLOUD_CREDENTIALS');}
    const token=await safeJson(await request(GOOGLE_TOKEN,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:jwt})}));
    if(typeof token.access_token!=='string'||!token.access_token)throw error('Token Google não confirmado.','CLOUD_CREDENTIALS');
    cachedToken={value:token.access_token,expiry:clock()+Math.min(3600,Number(token.expires_in)||300)*1000};
    return cachedToken.value;
  };
  const pipeline=async(samples,options={})=>{
    const bytes=wav(samples);const model=config.local.model;
    if(provider==='openai'){
      const key=openaiKey();if(!key)throw error('Configure SPEECH_OPENAI_API_KEY.','CLOUD_CREDENTIALS');
      const form=new FormData();form.append('file',new Blob([bytes],{type:'audio/wav'}),'audio.wav');form.append('model',model);
      if(options.language)form.append('language',options.language.split('-')[0]);
      if(model==='whisper-1'&&options.return_timestamps){form.append('response_format','verbose_json');form.append('timestamp_granularities[]','segment');}
      else form.append('response_format','json');
      const r=await safeJson(await request(OPENAI,{method:'POST',headers:{authorization:'Bearer '+key},body:form}));
      if(typeof r.text!=='string')throw error('Transcrição OpenAI inválida.','CLOUD_RESPONSE');
      return {text:r.text,chunks:Array.isArray(r.segments)?r.segments.filter(s=>Number.isFinite(s.start)&&Number.isFinite(s.end)).map(s=>({text:String(s.text||''),timestamp:[s.start,s.end]})):[]};
    }
    if(provider==='google'){
      const token=await getGoogleToken();let language=options.language||env.SPEECH_GOOGLE_LANGUAGE||'pt-BR';
      if(language==='pt')language='pt-BR';if(language==='en')language='en-US';
      const r=await safeJson(await request(GOOGLE,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({config:{encoding:'LINEAR16',sampleRateHertz:16000,languageCode:language,model,enableAutomaticPunctuation:true,enableWordTimeOffsets:Boolean(options.return_timestamps)},audio:{content:bytes.toString('base64')}})}));
      const entries=Array.isArray(r.results)?r.results.map(x=>x.alternatives?.[0]).filter(Boolean):[];
      const duration=x=>typeof x==='string'&&/^\d+(\.\d+)?s$/.test(x)?Number(x.slice(0,-1)):null;
      return {text:entries.map(x=>x.transcript||'').join(' ').trim(),chunks:entries.flatMap(x=>{const words=x.words||[];const start=duration(words[0]?.startTime),end=duration(words.at(-1)?.endTime);return start!==null&&end!==null?[{text:String(x.transcript||''),timestamp:[start,end]}]:[];})};
    }
    throw error('Provedor cloud não suportado.','CLOUD_PROVIDER');
  };
  pipeline.warmup=async()=>{
    // Configuration only: never bill a provider or send test audio on startup.
    if(provider==='openai'&&!openaiKey())throw error('Configure SPEECH_OPENAI_API_KEY.','CLOUD_CREDENTIALS');
    if(provider==='google'){let c;try{c=await googleCredentials();}catch{throw error('Credencial Google inválida.','CLOUD_CREDENTIALS');}if(c.type!=='service_account'||!c.client_email||!c.private_key)throw error('Credencial Google inválida.','CLOUD_CREDENTIALS');}
  };
  return pipeline;
}
module.exports={createCloudPipeline,wav};
