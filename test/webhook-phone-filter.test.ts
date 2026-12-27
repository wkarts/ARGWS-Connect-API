import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeWebhookNumbers,filterWebhookPayload} from '../src/api/integrations/event/webhook/webhook-phone-filter';
const a={key:{remoteJid:'5511999990000@s.whatsapp.net'},message:{conversation:'allowed'}};
const b={key:{remoteJid:'5511999991111@s.whatsapp.net'},message:{conversation:'denied'}};
const group={key:{remoteJid:'1234@g.us',participant:'5511999990000@s.whatsapp.net'}};
const lid={key:{remoteJid:'1234@lid',participant:'5511999990000@s.whatsapp.net'}};
test('strict international numbers and legacy empty filters',()=>{
 assert.deepEqual(normalizeWebhookNumbers(['+55 (11) 99999-0000','5511999990000@s.whatsapp.net']),['5511999990000']);
 assert.throws(()=>normalizeWebhookNumbers(['1234@g.us']));
 const payload={data:[a,b]};assert.equal(filterWebhookPayload(payload,'MESSAGES_UPSERT',[]),payload);
});
test('batch strips unrelated data and payload extras; groups/LIDs suppressed',()=>{
 const payload={data:[a,b,group,lid],extra:'secret'};
 const result=filterWebhookPayload(payload,'MESSAGES_UPSERT',['5511999990000']);
 assert.deepEqual(result.data,[a]);assert.ok(!('extra' in result));
 assert.equal(filterWebhookPayload({data:group},'MESSAGES_UPSERT',['5511999990000']),null);
 assert.equal(filterWebhookPayload({data:lid},'MESSAGES_UPSERT',['5511999990000']),null);
 assert.equal(filterWebhookPayload({data:a},'QRCODE_UPDATED',['5511999990000']),null);
 assert.deepEqual(filterWebhookPayload({data:{messages:[a,b],unrelated:'secret'}},'MESSAGES_UPSERT',['5511999990000']).data,{messages:[a]});
});
