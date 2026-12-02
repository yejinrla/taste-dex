import pg from 'pg';
import { rootCertificates } from 'node:tls';
import { supabaseCA } from './supabase-ca.mjs';
import { randomUUID } from 'node:crypto';
import { dishes, dishForTitle } from './dishes.mjs';

export function openPostgres(connectionString) {
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const url = new URL(connectionString);
  for (const option of ['sslmode','sslcert','sslkey','sslrootcert','ssl']) url.searchParams.delete(option);
  const supabaseHost = url.hostname.endsWith('.supabase.co') || url.hostname.endsWith('.pooler.supabase.com');
  const ssl = supabaseHost ? {rejectUnauthorized:true,ca:[...rootCertificates,supabaseCA]} : {rejectUnauthorized:true};
  const pool = new pg.Pool({connectionString:url.href,ssl,max:3,connectionTimeoutMillis:8000});
  pool.on('error', () => console.error('An idle PostgreSQL connection closed unexpectedly'));
  const fail = (status,message) => { throw Object.assign(new Error(message),{status}); };
  const first = async (db,sql,args) => (await db.query(sql,args)).rows[0];
  const decode = row => row && {id:row.id,...row.draft,cooked:row.cooked};
  async function transaction(work) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  const lock = (db,account) => first(db,'SELECT points,capacity FROM taste_dex.accounts WHERE id=$1 FOR UPDATE',[account]);
  async function book(account,db=pool) {
    const state = await first(db,'SELECT points,capacity,email IS NULL AS guest FROM taste_dex.accounts WHERE id=$1',[account]);
    const recipes = await db.query('SELECT * FROM taste_dex.recipes WHERE account=$1 ORDER BY position DESC',[account]);
    return {...state,recipes:recipes.rows.map(decode)};
  }
  const getRecipe = async (account,id,db=pool) => decode(await first(db,'SELECT * FROM taste_dex.recipes WHERE account=$1 AND id=$2',[account,id]));
  async function record(db,account,id,request,dish,note='') {
    await db.query('INSERT INTO taste_dex.cook_logs(account,recipe,request,dish,created,note) VALUES($1,$2,$3,$4,now(),$5) ON CONFLICT DO NOTHING',[account,id,request,dish??null,note]);
  }
  return {
    close: () => pool.end(),
    async createAccount(email,passwordHash) {
      const id = randomUUID();
      await pool.query('INSERT INTO taste_dex.accounts(id,email,password_hash) VALUES($1,$2,$3)',[id,email,passwordHash]);
      return id;
    },
    findAccount: email => first(pool,'SELECT id,password_hash AS "passwordHash" FROM taste_dex.accounts WHERE email=$1',[email]),
    isGuest: async id => (await first(pool,'SELECT email IS NULL AS guest FROM taste_dex.accounts WHERE id=$1',[id]))?.guest,
    claimGuest: async (id,email,passwordHash) => Boolean((await pool.query('UPDATE taste_dex.accounts SET email=$2,password_hash=$3 WHERE id=$1 AND email IS NULL',[id,email,passwordHash])).rowCount),
    async addSession(token,account,expires) {
      await pool.query('DELETE FROM taste_dex.sessions WHERE expires<=$1',[Date.now()]);
      await pool.query('INSERT INTO taste_dex.sessions VALUES($1,$2,$3)',[token,account,expires]);
    },
    removeSession: token => pool.query('DELETE FROM taste_dex.sessions WHERE token=$1',[token]),
    sessionAccount: async token => (await first(pool,'SELECT account FROM taste_dex.sessions WHERE token=$1 AND expires>$2',[token,Date.now()]))?.account,
    book,
    getRecipe,
    recipeLogs: async (account,id) => (await pool.query('SELECT dish,created,note FROM taste_dex.cook_logs WHERE account=$1 AND recipe=$2 ORDER BY created DESC,position DESC',[account,id])).rows,
    async collection(account) {
      const [{recipes},history] = await Promise.all([book(account),pool.query('SELECT * FROM taste_dex.cook_logs WHERE account=$1 ORDER BY created DESC,position DESC',[account])]);
      return dishes.map(({aliases,...dish}) => {
        const entries = history.rows.filter(entry=>entry.dish===dish.id);
        const legacy = recipes.some(recipe=>recipe.cooked && dishForTitle(recipe.title)?.id===dish.id &&
          !history.rows.some(entry=>entry.recipe===recipe.id));
        return {...dish,count:entries.length||Number(legacy),entries:entries.map(({recipe,created,note})=>({recipe,created,note})),
          recipes:recipes.filter(recipe=>dishForTitle(recipe.title)?.id===dish.id || entries.some(entry=>entry.recipe===recipe.id)).map(({id,title})=>({id,title}))};
      });
    },
    recordCook(account,id,request,dish,note='') {
      return transaction(async db=>{
        await lock(db,account);
        const recipe = await getRecipe(account,id,db);
        if (!recipe) fail(404,'레시피를 찾을 수 없어요.');
        const chosen = dish===undefined ? dishForTitle(recipe.title)?.id : dish;
        if (chosen!=null && !dishes.some(item=>item.id===chosen)) fail(400,'도감 요리를 다시 선택해 주세요.');
        await record(db,account,id,request,chosen,note);
      });
    },
    saveRecipe(account,request,draft) {
      return transaction(async db=>{
        const {capacity} = await lock(db,account);
        const prior = await first(db,'SELECT * FROM taste_dex.recipes WHERE account=$1 AND request=$2',[account,request]);
        if (prior) return decode(prior);
        const {used} = await first(db,'SELECT count(*) AS used FROM taste_dex.recipes WHERE account=$1',[account]);
        if (Number(used)>=capacity) fail(409,'저장 칸이 모두 찼어요.');
        const id = randomUUID();
        await db.query('INSERT INTO taste_dex.recipes(id,account,request,draft) VALUES($1,$2,$3,$4)',[id,account,request,draft]);
        return {id,...draft,cooked:false};
      });
    },
    awardFirstCook(account,id) {
      return transaction(async db=>{
        await lock(db,account);
        const updated = await first(db,'UPDATE taste_dex.recipes SET cooked=true WHERE account=$1 AND id=$2 AND NOT cooked RETURNING draft',[account,id]);
        if (!updated) return 0;
        await db.query('UPDATE taste_dex.accounts SET points=points+10 WHERE id=$1',[account]);
        if (!(await first(db,'SELECT 1 FROM taste_dex.cook_logs WHERE account=$1 AND recipe=$2',[account,id]))) {
          await record(db,account,id,'!photo',dishForTitle(updated.draft.title)?.id);
        }
        return 10;
      });
    },
    upgradeBook(account,request) {
      return transaction(async db=>{
        const {points} = await lock(db,account);
        if (!(await first(db,'SELECT 1 FROM taste_dex.upgrades WHERE account=$1 AND request=$2',[account,request]))) {
          if (points<30) fail(409,'포인트가 부족해요.');
          await db.query('UPDATE taste_dex.accounts SET points=points-30,capacity=capacity+5 WHERE id=$1',[account]);
          await db.query('INSERT INTO taste_dex.upgrades VALUES($1,$2)',[account,request]);
        }
        return book(account,db);
      });
    },
  };
}
