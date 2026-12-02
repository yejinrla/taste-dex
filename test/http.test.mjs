import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';

test('review, save, sign in again, verify and upgrade', async t => {
  const server = createApp({database:':memory:'});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  let cookie = '';
  async function call(path, body) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: body ? 'POST':'GET', headers:{cookie, 'content-type':'application/json'},
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return {status:response.status, data:await response.json()};
  }
  const account = {email:'cook@example.com', password:'a long password'};
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal((await call('book')).status, 401);
  assert.equal((await call('signup', account)).status, 200);
  const extraction = await call('extract', {text:'달걀밥\n재료: 간장, 달걀 1개\n조리 순서\n1. 비빈다'});
  assert.equal(extraction.status, 200);
  assert.equal(extraction.data.title, '달걀밥');
  assert.deepEqual(extraction.data.ingredients, ['간장', '달걀 1개']);
  assert.deepEqual(extraction.data.steps, ['비빈다']);
  assert.ok(extraction.data.warnings.some(message => message.includes('간장')));
  assert.deepEqual((await call('book')).data.recipes, []);
  const ids = [];
  for (let index = 0; index < 3; index++) {
    const result = await call('recipes', {requestId:'r'+index, title:'수정한 달걀밥', ingredients:['간장 1작은술'], steps:['비빈다']});
    assert.equal(result.status, 200);
    ids.push(result.data.id);
  }
  cookie = '';
  assert.equal((await call('login', account)).status, 200);
  assert.equal((await call('recipes/'+ids[0])).data.title, '수정한 달걀밥');
  const verify = id => call('recipes/'+id+'/verify', {image, confirmed:true});
  assert.equal((await call('recipes/'+ids[0]+'/verify', {image})).status, 400);
  assert.equal((await call('recipes/'+ids[0]+'/verify', {confirmed:true})).status, 400);
  assert.equal((await call('book')).data.points, 0);
  for (const id of ids) assert.equal((await verify(id)).data.awarded, 10);
  assert.equal((await verify(ids[0])).data.awarded, 0);
  assert.equal((await call('upgrade', {requestId:'u1'})).data.capacity, 15);
  assert.equal((await call('upgrade', {requestId:'u1'})).data.points, 0);
  await call('logout', {});
  await call('signup', {...account, email:'other@example.com'});
  assert.equal((await call('recipes/'+ids[0])).status, 404);
  assert.equal((await verify(ids[0])).status, 404);
});

test('guest can save and keep the book when signing up', async t => {
  const server = createApp({database:':memory:'});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const post = (path, data, cookie) => fetch(base+path, {method:'POST', headers:{
    'content-type':'application/json', ...(cookie && {cookie}),
  }, body:JSON.stringify(data)});
  const guest = await post('guest',{});
  assert.equal(guest.status,200);
  const cookie = guest.headers.get('set-cookie').split(';')[0];
  assert.equal((await guest.json()).guest,true);
  const saved = await post('recipes',{requestId:'guest-card',title:'김밥',ingredients:[],steps:[]},cookie);
  assert.equal(saved.status,200);
  const account = await post('signup',{email:'guest@example.com',password:'guest password 123'},cookie);
  const book = await account.json();
  assert.equal(book.guest,false);
  assert.equal(book.recipes[0].title,'김밥');
  assert.equal((await fetch(base+'book',{headers:{cookie}})).status,401);
});
