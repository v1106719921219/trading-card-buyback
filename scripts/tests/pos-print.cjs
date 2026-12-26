// 店舗 POS の受付票印刷（ePOS-Print XML の組み立て）。DB にも DOM にも依存しない純粋な組み立てだけをここで確かめる。
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict');
function load(file) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module: m, exports: m.exports, process: { env: {} }, require: k => k === '@/lib/tenant-slug' ? load('src/lib/tenant-slug.ts') : {} });
  return m.exports;
}
const p = load('src/lib/pos-print.ts');

// XML エスケープ
assert.equal(p.escapeXml('A&B<C>"D"'), 'A&amp;B&lt;C&gt;&quot;D&quot;');

// コマンド列 → ePOS-Print の XML 断片
assert.equal(p.commandsToEposBody([{ type: 'align', value: 'center' }]), '<text align="center"/>');
assert.equal(p.commandsToEposBody([{ type: 'size', width: 2, height: 2 }]), '<text width="2" height="2"/>');
assert.equal(p.commandsToEposBody([{ type: 'text', value: 'A&B\n' }]), '<text>A&amp;B\n</text>');
assert.equal(p.commandsToEposBody([{ type: 'feed' }]), '<feed/>');
assert.equal(p.commandsToEposBody([{ type: 'feed', lines: 3 }]), '<feed line="3"/>');
assert.equal(p.commandsToEposBody([{ type: 'cut' }]), '<cut type="feed"/>');

// SOAP 全体に包む
const xml = p.buildEposRequestXml([{ type: 'text', value: 'hi\n' }]);
assert.ok(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>'));
assert.ok(xml.includes('<s:Envelope'));
assert.ok(xml.includes('<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">'));
assert.ok(xml.includes('<text>hi\n</text>'));

// プリンタの接続先 → リクエスト URL（http(s) が付いていても外し、ポートは保つ）
assert.equal(p.eposRequestUrl('192.168.1.50'), 'https://192.168.1.50/cgi-bin/epos/service.cgi?devid=local_printer&timeout=10000');
assert.equal(p.eposRequestUrl('https://printer.local:8043/'), 'https://printer.local:8043/cgi-bin/epos/service.cgi?devid=local_printer&timeout=10000');

// 受付票の内容: 受付番号・客名・商品名が入り、商品が無ければ区切り線だけ省く
const commands = p.buildIntakeTicketCommands({
  storeName: '山口カードショップ',
  orderNumber: 'ST-20261203-001',
  intakeNumber: '001',
  customerName: '山本 拓也',
  itemNames: ['ピカチュウ SV4a 349'],
  createdAt: new Date(2026, 11, 3, 11, 28),
});
const body = p.commandsToEposBody(commands);
assert.ok(body.includes('山口カードショップ'));
assert.ok(body.includes('001'));
assert.ok(body.includes('ST-20261203-001'));
assert.ok(body.includes('山本 拓也 様'));
assert.ok(body.includes('ピカチュウ SV4a 349'));
assert.ok(body.includes('2026/12/03 11:28'));
assert.ok(body.endsWith('<cut type="feed"/>'));

const noItems = p.commandsToEposBody(p.buildIntakeTicketCommands({
  storeName: '山口カードショップ',
  orderNumber: 'ST-20261203-002',
  intakeNumber: '002',
  customerName: 'お客様',
  itemNames: [],
  createdAt: new Date(2026, 11, 3, 12, 0),
}));
assert.equal((noItems.match(/--------------------------------/g) || []).length, 1);

console.log('pos-print: ok');

const sample = {
  storeName: '山口 & トレカ',
  intakeNumber: '009',
  createdAt: '2026-12-23T15:09:00Z',
  customerName: '印字禁止',
  orderNumber: 'ST-20261224-009',
  itemNames: ['秘密の商品'],
  lineUserId: 'secret-id',
};
const waiting = p.buildEposRequestXml(p.buildWaitingTicketCommands(sample));
for (const part of ['山口 &amp; トレカ','買取お待ち番号','2026/12/24 00:09','<text width="4" height="4"/><text>009\n</text><text width="1" height="1"/>','買取カウンター']) {
  assert.ok(waiting.includes(part), part);
}
for (const part of ['印字禁止','ST-20261224','秘密の商品','secret-id','再発行']) assert.ok(!waiting.includes(part));
assert.equal(waiting.match(/<cut /g).length, 1);
const reprint = p.commandsToEposBody(p.buildWaitingTicketCommands({...sample, reprint:true}));
assert.ok(reprint.includes('再発行') && reprint.includes('009') && reprint.includes('00:09'));
console.log('waiting ticket: ok');

// 山口店の2枚組。1回のSOAP送信内にカットを2回入れ、氏名は店舗保管用だけに載せる。
const pair = { ...sample, customerName: '山口\n太郎 & <客>\x1b' };
const job = copies => p.commandsToEposBody(p.buildWaitingPrintJob(pair, copies));
const cut = '<cut type="feed"/>';
const [customer, store, trailing] = job('both').split(cut);
assert.equal(trailing, '');
assert.equal(job('both').split(cut).length, 3);
assert.equal(job('customer'), customer + cut);
assert.equal(job('store'), store + cut);
for (const copy of [customer,store]) {
  assert.ok(copy.includes('<text width="4" height="4"/><text>009\n</text>'));
  assert.ok(copy.includes('2026/12/24 00:09'));
  for (const value of ['ST-20261224','secret-id','秘密の商品','再発行']) assert.ok(!copy.includes(value));
}
assert.ok(customer.includes('【お客様用】'));
for (const value of ['山口 太郎','太郎','店舗保管用','商品点数','備考','氏名']) assert.ok(!customer.includes(value));
for (const value of ['【店舗保管用】','山口 太郎 &amp; &lt;客&gt; 様','qrcode_model_2']) assert.ok(store.includes(value),value);
for (const value of ['商品点数','備考','商品と一緒に保管','____','<barcode','スキャナー']) assert.ok(!store.includes(value),value);
assert.equal((store.match(/<feed/g) || []).length,2);
assert.ok(!p.commandsToEposBody(p.buildWaitingPrintJob({...pair,customerName:'  '}, 'store')).includes('様'));
assert.ok(!store.includes('カウンター') && !store.includes('\x1b'));
const again = p.commandsToEposBody(p.buildWaitingPrintJob({...pair, reprint:true}, 'both'));
assert.equal(again.match(/再発行/g).length,2);
assert.equal(again.match(/009/g).length,2);
console.log('waiting ticket pair and individual copies: ok');
