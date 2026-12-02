import test from 'node:test';
import assert from 'node:assert/strict';
import { extractRecipe } from '../lib/recipe-extraction.mjs';

test('capture uses Gemini structured output and keeps missing information visible', async () => {
  const draft = await extractRecipe({ image:'data:image/png;base64,AAAA' }, {
    key:'test-key',
    request: async (url, options) => {
      assert.match(url,/generativelanguage\.googleapis\.com/);
      assert.equal(options.headers['x-goog-api-key'],'test-key');
      assert.equal(JSON.parse(options.body).contents[0].parts[1].inlineData.data,'AAAA');
      return new Response(JSON.stringify({candidates:[{content:{parts:[{text:JSON.stringify({
        title:'달걀밥', ingredients:['간장'], steps:['비빈다'], warnings:['간장 분량 확인 필요'],
      })}]}}]}));
    },
  });
  assert.equal(draft.title,'달걀밥');
  assert.deepEqual(draft.warnings,['간장 분량 확인 필요']);
});

test('capture without a key reports setup, and plain text still works', async () => {
  await assert.rejects(extractRecipe({image:'data:image/png;base64,AAAA'},{key:''}), {status:503});
  const draft = await extractRecipe({text:'달걀밥\n재료: 간장\n조리 순서: 비빈다'}, {key:''});
  assert.equal(draft.title,'달걀밥');
});
