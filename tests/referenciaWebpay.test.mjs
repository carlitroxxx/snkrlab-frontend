import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recuperarReferencia, mensajePago } from '../src/features/carrito/webpay.js';
const actual={checkoutId:'12345678-1234-1234-1234-123456789012',modalidad:'WEBPAY'};
function storage(){let value=JSON.stringify(actual);return {getItem:()=>value,setItem:(_,v)=>{value=v;},removeItem:()=>{value=null;}};}
const ausente=async()=>{throw Object.assign(new Error('Ausente'),{status:404});};
test('404 solo limpia despues de verificar que no hay pendientes',async()=>{
 const s=storage();await recuperarReferencia(actual,ausente,async()=>[],s,'k');assert.equal(s.getItem(),null);
});
test('errores de comunicacion y respuestas ambiguas conservan referencia',async()=>{
 for(const consulta of [async()=>{throw new Error('red');},async()=>null,async()=>[{},{}]]){
  const s=storage();await assert.rejects(recuperarReferencia(actual,ausente,consulta,s,'k'));assert.ok(s.getItem());
 }
});
test('adopta otra compra pendiente sin iniciar pagos',async()=>{
 const s=storage();const otra={checkoutId:'22345678-1234-1234-1234-123456789012',estado:'PAGO_INCIERTO',referenciaPago:'WEBPAY',intentoId:'existente'};
 assert.deepEqual(await recuperarReferencia(actual,ausente,async()=>[otra],s,'k'),otra);
 assert.equal(JSON.parse(s.getItem()).checkoutId,otra.checkoutId);
 assert.equal(JSON.parse(s.getItem()).enviadoWebpay,true);
});
test('fallo de consulta distinto de 404 no limpia ni consulta pendientes',async()=>{
 const s=storage();await assert.rejects(recuperarReferencia(actual,async()=>{throw Object.assign(new Error('red'),{status:503});},async()=>{assert.fail();},s,'k'));assert.ok(s.getItem());
});
test('incertidumbre se comunica sin afirmar anulacion ni ausencia de cobro',()=>{
 assert.match(mensajePago({estado:'PAGO_INCIERTO',resultadoPago:'INCIERTO'}),/no está confirmado/);
});
