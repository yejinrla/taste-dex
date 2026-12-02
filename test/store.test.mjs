import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../lib/store.mjs';

test('account isolation, capacity, replay, rewards and upgrades', () => {
  const store = openStore(':memory:');
  const alice = store.createAccount('alice@example.com', 'hash');
  const bob = store.createAccount('bob@example.com', 'hash');
  const draft = { title: '달걀밥', ingredients: ['달걀'], steps: ['익힌다'] };
  const cards = Array.from({length: 10}, (_, index) => store.saveRecipe(alice, String(index), draft));
  assert.equal(store.getRecipe(bob, cards[0].id), undefined);
  assert.equal(store.saveRecipe(alice, '0', draft).id, cards[0].id);
  assert.throws(() => store.saveRecipe(alice, 'extra', draft), /저장 칸/);
  assert.throws(() => store.upgradeBook(alice, 'early'), /포인트/);
  assert.equal(store.awardFirstCook(alice, cards[0].id), 10);
  assert.equal(store.awardFirstCook(alice, cards[0].id), 0);
  for (const card of cards.slice(1, 3)) store.awardFirstCook(alice, card.id);
  assert.equal(store.book(alice).points, 30);
  store.upgradeBook(alice, 'upgrade');
  store.upgradeBook(alice, 'upgrade');
  assert.equal(store.book(alice).capacity, 15);
  assert.equal(store.book(alice).points, 0);
  assert.equal(store.book(bob).capacity, 10);
  assert.ok(store.saveRecipe(alice, 'extra', draft));
});

test('cooking records unlock a dish once and count repeat cooks separately from rewards', () => {
  const store = openStore(':memory:');
  const owner = store.createAccount('owner@example.com','hash');
  const other = store.createAccount('other@example.com','hash');
  const draft = {title:'계란말이',ingredients:[],steps:[]};
  const recipe = store.saveRecipe(owner,'recipe',draft);
  assert.equal(store.collection(owner).find(dish => dish.name === '계란말이').count,0);
  const dish = store.collection(owner).find(dish => dish.name === '계란말이');
  store.recordCook(owner,recipe.id,'one',dish.id);
  store.recordCook(owner,recipe.id,'one',dish.id);
  store.recordCook(owner,recipe.id,'two',dish.id);
  assert.equal(store.collection(owner).find(item => item.id === dish.id).count,2);
  assert.equal(store.collection(other).find(item => item.id === dish.id).count,0);
  assert.equal(store.book(owner).points,0);
  assert.equal(store.awardFirstCook(owner,recipe.id),10);
  assert.equal(store.awardFirstCook(owner,recipe.id),0);
});
