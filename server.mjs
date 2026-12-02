import { createServer } from 'node:http';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { openStore } from './lib/store.mjs';
import { extractRecipe } from './lib/recipe-extraction.mjs';

const derive = promisify(scrypt);
const sessionAge = 60 * 60 * 24 * 30;
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = (status, message) => { throw Object.assign(new Error(message), {status}); };
const assets = new Map([
  ['/',['index.html','text/html']],
  ['/app.js',['app.js','text/javascript']],
  ['/styles.css',['styles.css','text/css']],
  ['/fonts/PretendardVariable.woff2',['fonts/PretendardVariable.woff2','font/woff2']],
]);

async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, '요청 형식을 확인해 주세요.');
  if (req.body !== undefined) {
    let value = req.body;
    if (Buffer.isBuffer(value)) value = value.toString('utf8');
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch { fail(400,'입력 내용을 확인해 주세요.'); }
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400,'입력 내용을 확인해 주세요.');
    return value;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > 8_000_000) fail(413, '사진은 5MB 이하로 올려 주세요.');
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks)); } catch { fail(400, '입력 내용을 확인해 주세요.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, '입력 내용을 확인해 주세요.');
  return value;
}

function photo(value) {
  if (typeof value !== 'string' || value.length > 7_000_000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    fail(400, '5MB 이하의 JPG, PNG, WebP 사진을 선택해 주세요.');
  }
  const bytes = Buffer.from(value.slice(value.indexOf(',')+1), 'base64');
  const signatures = [
    value.startsWith('data:image/jpeg') && bytes.subarray(0,3).equals(Buffer.from([255,216,255])),
    value.startsWith('data:image/png') && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),
    value.startsWith('data:image/webp') && bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP',
  ];
  if (!signatures.some(Boolean) || bytes.length > 5 * 1024 * 1024) fail(400, '사진 파일을 확인해 주세요.');
  return value;
}

function requestId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) fail(400,'요청을 다시 시도해 주세요.');
  return value;
}

function recipeDraft(data) {
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  const validLines = lines => Array.isArray(lines) && lines.length <= 100 &&
    lines.every(line => typeof line === 'string' && line.trim() && line.length <= 2000);
  if (!title || title.length > 120 || !validLines(data.ingredients) || !validLines(data.steps)) {
    fail(400,'요리 이름과 재료, 조리 순서를 확인해 주세요.');
  }
  return {title, ingredients:data.ingredients.map(line => line.trim()), steps:data.steps.map(line => line.trim())};
}

export function createHandler(store) {
  const attempts = new Map();
  const limited = key => {
    const now = Date.now();
    const windowMs = 60_000;
    for (const [item, entry] of attempts) if (entry.until <= now) attempts.delete(item);
    const entry = attempts.get(key) || {count:0, until:now+windowMs};
    if (entry.count >= 12) fail(429, '잠시 후 다시 시도해 주세요.');
    entry.count++;
    attempts.set(key, entry);
  };
  async function analyze(callback) {
    try { return await callback(); } catch (error) {
      if ([429,503].includes(error.status)) throw error;
      fail(502, '사진이나 텍스트를 분석하지 못했어요. 다시 시도해 주세요.');
    }
  }
  return async (req, res) => {
    res.setHeader('x-content-type-options','nosniff');
    res.setHeader('cache-control','no-store');
    res.setHeader('content-security-policy',"default-src 'self'; img-src 'self' blob: data:; object-src 'none'; frame-ancestors 'self' https://chatgpt.com https://*.chatgpt.com https://*.preview.chatgpt.site");
    const send = (data, status=200) => {
      res.writeHead(status, {'content-type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(data));
    };
    try {
      const pathname = new URL(req.url,'http://localhost').pathname;
      if (req.method === 'GET' && assets.has(pathname)) {
        const [file, type] = assets.get(pathname);
        const data = await readFile(new URL('./public/'+file, import.meta.url));
        res.writeHead(200, {'content-type':type+'; charset=utf-8'});
        return res.end(data);
      }
      if (!pathname.startsWith('/api/')) return send({error:'페이지를 찾을 수 없어요.'},404);
      if (req.method === 'POST' && req.headers['sec-fetch-site'] === 'cross-site') fail(403,'접근이 제한됐어요.');
      const token = /(?:^|;\s*)recipe_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
      const account = token && await store.sessionAccount(hash(token));
      const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      const cookie = (value, age) => res.setHeader('set-cookie', 'recipe_session='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+age+secure);
      const startSession = async id => {
        if (token) await store.removeSession(hash(token));
        const next = randomBytes(32).toString('hex');
        await store.addSession(hash(next),id,Date.now()+1000*sessionAge);
        cookie(next,sessionAge);
        return send(await store.book(id));
      };
      if (req.method === 'POST' && pathname === '/api/guest') {
        await body(req);
        if (account) return send(await store.book(account));
        limited('guest:'+req.socket.remoteAddress);
        return await startSession(await store.createAccount(null,null));
      }
      if (req.method === 'POST' && ['/api/signup','/api/login'].includes(pathname)) {
        const {email, password} = await body(req);
        const address = typeof email === 'string' ? email.trim().toLowerCase() : '';
        if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || typeof password !== 'string' || password.length < 10 || password.length > 128) {
          fail(400,'이메일과 10자 이상의 비밀번호를 입력해 주세요.');
        }
        limited('auth:'+req.socket.remoteAddress+':'+address);
        const existing = await store.findAccount(address);
        let id;
        if (pathname === '/api/signup') {
          if (existing) fail(409,'이미 가입한 이메일이에요. 로그인해 주세요.');
          const guest = account && await store.isGuest(account);
          const salt = randomBytes(16).toString('hex');
          const digest = await derive(password,salt,64);
          const passwordHash = salt+':'+digest.toString('hex');
          try {
            if (guest) {
              if (!await store.claimGuest(account,address,passwordHash)) fail(409,'이미 계정에 연결된 레시피북이에요.');
              id = account;
            } else {
              id = await store.createAccount(address,passwordHash);
            }
          }
          catch (error) {
            if (await store.findAccount(address)) fail(409,'이미 가입한 이메일이에요. 로그인해 주세요.');
            throw error;
          }
        } else {
          const [salt,digest] = existing?.passwordHash.split(':') ?? ['missing', '0'.repeat(128)];
          const actual = await derive(password,salt,64);
          if (!timingSafeEqual(actual,Buffer.from(digest,'hex')) || !existing) fail(401,'이메일 또는 비밀번호를 확인해 주세요.');
          id = existing.id;
        }
        return await startSession(id);
      }
      if (!account) fail(401,'로그인해 주세요.');
      if (req.method === 'GET' && pathname === '/api/book') return send(await store.book(account));
      if (req.method === 'GET' && pathname === '/api/collection') return send(await store.collection(account));
      const match = /^\/api\/recipes\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(\/(?:verify|cook))?$/.exec(pathname);
      if (match) {
        const recipe = await store.getRecipe(account,match[1]);
        if (!recipe) fail(404,'레시피를 찾을 수 없어요.');
        if (req.method === 'GET' && !match[2]) return send({...recipe, history:await store.recipeLogs(account,recipe.id)});
        if (req.method === 'POST' && match[2] === '/cook') {
          const data = await body(req);
          if (data.note !== undefined && (typeof data.note !== 'string' || data.note.length > 500)) fail(400,'요리 메모는 500자 이하로 입력해 주세요.');
          await store.recordCook(account,recipe.id,requestId(data.requestId),data.dish,data.note?.trim());
          return send({history:await store.recipeLogs(account,recipe.id)});
        }
        if (req.method === 'POST' && match[2] === '/verify') {
          if (recipe.cooked) return send({awarded:0});
          const {image, confirmed} = await body(req);
          if (confirmed !== true) fail(400,'직접 만든 요리인지 확인해 주세요.');
          photo(image);
          return send({awarded:await store.awardFirstCook(account,recipe.id)});
        }
      }
      if (req.method === 'POST') {
        const data = await body(req);
        if (pathname === '/api/logout') {
          await store.removeSession(hash(token));
          cookie('',0);
          return send({});
        }
        if (pathname === '/api/recipes') return send(await store.saveRecipe(account,requestId(data.requestId),recipeDraft(data)));
        if (pathname === '/api/upgrade') return send(await store.upgradeBook(account,requestId(data.requestId)));
        if (pathname === '/api/extract') {
          const text = typeof data.text === 'string' ? data.text.trim() : '';
          const source = data.image ? {image:photo(data.image)} : {text};
          if (!source.image && (!text || text.length > 20000)) fail(400,'20,000자 이하의 레시피 텍스트를 입력해 주세요.');
          limited('extract:'+account);
          if (source.image) limited('capture:server');
          return send(await analyze(() => extractRecipe(source)));
        }
      }
      send({error:'페이지를 찾을 수 없어요.'},404);
    } catch (error) {
      if (!error.status) console.error('API error:', error.code || error.name);
      if (!res.headersSent) send({error:error.status ? error.message : '문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.'},error.status || 500);
    }
  };
}

export function createApp({database = process.env.RECIPE_DB || 'recipe-book.sqlite'} = {}) {
  const store = openStore(database);
  const server = createServer(createHandler(store));
  server.on('close', () => store.close());
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port,'0.0.0.0', () => console.log('Recipe book listening on port '+port));
}
