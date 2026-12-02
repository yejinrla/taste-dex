import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { dishes, dishForTitle } from './dishes.mjs';

export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, email TEXT UNIQUE, passwordHash TEXT, points INTEGER DEFAULT 0,
      capacity INTEGER DEFAULT 10
    );
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, account TEXT, expires INTEGER);
    CREATE TABLE IF NOT EXISTS recipes (
      id TEXT PRIMARY KEY, account TEXT, request TEXT, draft TEXT, cooked INTEGER DEFAULT 0,
      UNIQUE(account, request)
    );
    CREATE TABLE IF NOT EXISTS cook_logs (
      account TEXT NOT NULL, recipe TEXT NOT NULL, request TEXT NOT NULL, dish INTEGER,
      created TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(account, recipe, request)
    );
    CREATE INDEX IF NOT EXISTS cook_logs_account_dish ON cook_logs(account,dish);
    CREATE TABLE IF NOT EXISTS upgrades (account TEXT, request TEXT, PRIMARY KEY(account, request));
  `);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const decode = row => row && { id: row.id, ...JSON.parse(row.draft), cooked: Boolean(row.cooked) };
  const transaction = callback => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const getRecipe = (account, id) => decode(get('SELECT * FROM recipes WHERE account=? AND id=?', account, id));
  const logs = account => db.prepare('SELECT * FROM cook_logs WHERE account=? ORDER BY created DESC, rowid DESC').all(account);
  const record = (account, recipe, request, dish, note='') => {
    run('INSERT OR IGNORE INTO cook_logs VALUES(?,?,?,?,?,?)', account, recipe, request, dish ?? null, new Date().toISOString(), note);
  };
  const book = account => ({
    ...get('SELECT points, capacity FROM accounts WHERE id=?', account),
    guest: get('SELECT email FROM accounts WHERE id=?', account)?.email === null,
    recipes: db.prepare('SELECT * FROM recipes WHERE account=? ORDER BY rowid DESC').all(account).map(decode),
  });
  return {
    close: () => db.close(),
    createAccount(email, passwordHash) {
      const id = randomUUID();
      run('INSERT INTO accounts(id,email,passwordHash) VALUES(?,?,?)', id, email, passwordHash);
      return id;
    },
    findAccount: email => get('SELECT id,passwordHash FROM accounts WHERE email=?', email),
    isGuest: account => get('SELECT email FROM accounts WHERE id=?', account)?.email === null,
    claimGuest(account, email, passwordHash) {
      return Boolean(run('UPDATE accounts SET email=?,passwordHash=? WHERE id=? AND email IS NULL', email, passwordHash, account).changes);
    },
    addSession(token, account, expires) {
      run('DELETE FROM sessions WHERE expires<=?', Date.now());
      run('INSERT INTO sessions VALUES(?,?,?)', token, account, expires);
    },
    removeSession: token => run('DELETE FROM sessions WHERE token=?', token),
    sessionAccount: token => get('SELECT account FROM sessions WHERE token=? AND expires>?', token, Date.now())?.account,
    book,
    getRecipe,
    recipeLogs: (account, id) => db.prepare('SELECT dish,created,note FROM cook_logs WHERE account=? AND recipe=? ORDER BY created DESC, rowid DESC').all(account,id),
    collection(account) {
      const history = logs(account);
      const recipes = book(account).recipes;
      return dishes.map(({aliases, ...dish}) => {
        const entries = history.filter(entry => entry.dish === dish.id);
        const legacy = recipes.some(recipe => recipe.cooked && dishForTitle(recipe.title)?.id === dish.id &&
          !history.some(entry => entry.recipe === recipe.id));
        return {...dish, count:entries.length || Number(legacy), entries:entries.map(({recipe,created,note})=>({recipe,created,note})),
          recipes:recipes.filter(recipe => dishForTitle(recipe.title)?.id === dish.id ||
            entries.some(entry => entry.recipe === recipe.id)).map(({id,title})=>({id,title}))};
      });
    },
    recordCook(account, id, request, dish, note='') {
      return transaction(() => {
        const recipe = getRecipe(account,id);
        if (!recipe) throw Object.assign(new Error('레시피를 찾을 수 없어요.'),{status:404});
        const chosen = dish === undefined ? dishForTitle(recipe.title)?.id : dish;
        if (chosen != null && !dishes.some(item => item.id === chosen)) {
          throw Object.assign(new Error('도감 요리를 다시 선택해 주세요.'),{status:400});
        }
        record(account,id,request,chosen,note);
      });
    },
    saveRecipe(account, request, draft) {
      return transaction(() => {
        const prior = get('SELECT * FROM recipes WHERE account=? AND request=?', account, request);
        if (prior) return decode(prior);
        const { capacity } = get('SELECT capacity FROM accounts WHERE id=?', account);
        if (get('SELECT count(*) AS used FROM recipes WHERE account=?', account).used >= capacity) {
          throw Object.assign(new Error('저장 칸이 모두 찼어요.'), {status: 409});
        }
        const id = randomUUID();
        run('INSERT INTO recipes(id,account,request,draft) VALUES(?,?,?,?)', id, account, request, JSON.stringify(draft));
        return { id, ...draft, cooked: false };
      });
    },
    awardFirstCook(account, id) {
      return transaction(() => {
        const {changes} = run('UPDATE recipes SET cooked=1 WHERE account=? AND id=? AND cooked=0', account, id);
        if (!changes) return 0;
        run('UPDATE accounts SET points=points+10 WHERE id=?', account);
        if (!get('SELECT 1 FROM cook_logs WHERE account=? AND recipe=?',account,id)) {
          record(account,id,'!photo',dishForTitle(getRecipe(account,id).title)?.id);
        }
        return 10;
      });
    },
    upgradeBook(account, request) {
      return transaction(() => {
        if (!get('SELECT 1 FROM upgrades WHERE account=? AND request=?', account, request)) {
          const {changes} = run('UPDATE accounts SET points=points-30, capacity=capacity+5 WHERE id=? AND points>=30', account);
          if (!changes) throw Object.assign(new Error('포인트가 부족해요.'), {status: 409});
          run('INSERT INTO upgrades VALUES(?,?)', account, request);
        }
        return book(account);
      });
    },
  };
}
