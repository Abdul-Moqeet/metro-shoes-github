const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const source = fs.readFileSync(__dirname + '/app.js', 'utf8');
const store = new Map();
const alerts = [];
function element(id='') {
  return {id, value:'', innerHTML:'', textContent:'', dataset:{view:id}, classList:{add(){},remove(){}}, addEventListener(){}, showModal(){}, close(){}, onclick:null};
}
const nodes = new Map();
const navs=['shop','cart','orders','staff'].map(v=>{const n=element(v);n.dataset.view=v;return n});
const views=['shop-view','cart-view','orders-view','staff-view'].map(element);
const context={
  console, Date, Math, JSON, alert:m=>alerts.push(String(m)),
  localStorage:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v))},
  document:{querySelectorAll:s=>s==='.nav'?navs:views,querySelector:s=>{if(!nodes.has(s))nodes.set(s,element(s));return nodes.get(s)}},
  window:{}
};
for(const [id,value] of Object.entries({'#search':'','#category':'all','#colour':'all','#stock-only':false,'#region':'PK','#promo':'METRO10','#payment':'Card (sandbox)','#customer-name':'Test Customer','#customer-email':'test@example.com','#customer-mobile':'+923001234567'})) nodes.set(id,Object.assign(element(id),{value}));
vm.createContext(context); vm.runInContext(source,context);
const checks=[];
const read=name=>vm.runInContext(name,context);
const set=(name,value)=>vm.runInContext(name+' = '+JSON.stringify(value),context);
function test(name,fn){fn();checks.push(name)}
test('catalogue renders sample products',()=>assert(nodes.get('#catalogue').innerHTML.includes('Mila Block Heel')));
test('product can be added and quantity updated',()=>{nodes.set('#size-SH101',Object.assign(element('#size-SH101'),{value:'UK 5'}));context.window.add('SH101');context.window.changeQty('SH101','UK 5',1);assert.equal(read("cart")[0].qty,2)});
test('PKR price and promo total calculate',()=>{const t=context.cartTotals('METRO10');assert.equal(t.goods,15300);assert.equal(t.discount,1700);assert.equal(t.delivery,0);assert.equal(t.total,15300)});
test('unknown promo is not applied',()=>assert.equal(context.cartTotals('BADCODE').promo,0));
test('invalid mobile blocks order creation',()=>{nodes.get('#customer-mobile').value='bad';const n=read("orders").length;context.place();assert.equal(read("orders").length,n);assert(alerts.at(-1).includes('valid mobile'))});
test('placing order reserves available stock and makes staff queue item',()=>{nodes.get('#customer-mobile').value='+923001234567';context.place();assert.equal(read("orders")[0].status,'Awaiting confirmation');assert.equal(read('products').find(p=>p.id==='SH101').stock,6);assert(nodes.get('#staff-orders').innerHTML.includes('Awaiting confirmation'))});
test('pending cancellation releases stock',()=>{context.window.moveOrder(read("orders")[0].id,'Cancelled');assert.equal(read('products').find(p=>p.id==='SH101').stock,8)});
test('confirmed order advances through delivery and return, restoring stock',()=>{vm.runInContext("cart.push({id:'SH101',size:'UK 5',qty:1})",context);context.place();const o=read("orders")[0];context.window.moveOrder(o.id,'Confirmed');context.window.moveOrder(o.id,'Picking / packing');context.window.moveOrder(o.id,'Dispatched');context.window.moveOrder(o.id,'Out for delivery');context.window.moveOrder(o.id,'Delivered');context.window.moveOrder(o.id,'Return requested');context.window.moveOrder(o.id,'Return received');assert.equal(o.status,'Return received');assert.equal(read('products').find(p=>p.id==='SH101').stock,8)});
test('UK price uses conversion margin and two decimals',()=>{set('region','UK');assert.equal(context.price(read('products').find(p=>p.id==='SH101')) ,23.12)});
test('brief PKR worked example matches bundle, loyalty and included tax',()=>{set('region','PK');vm.runInContext("orders.push({status:'Delivered',returned:false,region:'PK',totalPKR:50000}); cart=[{id:'SH101',size:'UK 5',qty:1},{id:'BG201',size:'One size',qty:1},{id:'AC301',size:'One size',qty:1}]",context);const t=context.cartTotals('');assert.equal(t.bundle,1200);assert.equal(t.loyal,965);assert.equal(t.goods,19535);assert.equal(t.tax,2979.92)});
test('brief UK worked example matches converted prices, bundle, delivery and VAT',()=>{set('region','UK');vm.runInContext("orders=[]; products.find(p=>p.id==='SH101').price=15000; products.find(p=>p.id==='BG201').price=9000; cart=[{id:'SH101',size:'UK 5',qty:1},{id:'BG201',size:'One size',qty:1}]",context);const t=context.cartTotals('');assert.equal(t.lines[0].base,40.8);assert.equal(t.lines[1].base,24.48);assert.equal(t.bundle,2.45);assert.equal(t.goods,62.83);assert.equal(t.delivery,2.99);assert.equal(t.total,65.82);assert.equal(t.tax,10.97)});
test('confirmed cancellation restores stock after deduction',()=>{set('region','PK');vm.runInContext("orders=[]; cart=[{id:'SH101',size:'UK 5',qty:1}]",context);context.place();const o=read('orders')[0];assert.equal(read('products').find(p=>p.id==='SH101').stock,7);context.window.moveOrder(o.id,'Confirmed');context.window.moveOrder(o.id,'Cancelled');assert.equal(read('products').find(p=>p.id==='SH101').stock,8)});

test('bundle discounts one cheapest handbag unit and variant quantity stops at five',()=>{set('region','PK');vm.runInContext("orders=[]; products.find(p=>p.id==='BG201').price=12000; cart=[{id:'SH101',size:'UK 5',qty:1},{id:'BG201',size:'One size',qty:2}]",context);const t=context.cartTotals('');assert.equal(t.bundle,1200);vm.runInContext("cart=[{id:'SH101',size:'UK 5',qty:5}]",context);context.window.changeQty('SH101','UK 5',1);assert.equal(read('cart')[0].qty,5)});
console.log(JSON.stringify({result:'PASS',checks:checks.length,check_names:checks},null,2));
