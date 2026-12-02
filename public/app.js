const select = (selector, root = document) => root.querySelector(selector);
const main = select('#main');
const notice = select('#notice');
const navigation = select('.bottom-nav');
const navButtons = [...navigation.querySelectorAll('button')];
let viewVersion = 0;
let book;
let pending;
let upgradeId;
let noticeTimer;
let sessionVersion = 0;

function tell(message) {
  notice.textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.textContent = ''; }, 7000);
}

async function api(path, body) {
  const response = await fetch('/api/' + path, body === undefined ? {} : {
    method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body),
  });
  const data = await response.json().catch(() => {
    throw Object.assign(new Error('서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.'), {status:response.status});
  });
  if (!response.ok) throw Object.assign(new Error(data.error), {status:response.status});
  return data;
}

async function act(button, work) {
  if (button.disabled) return;
  button.disabled = true;
  button.setAttribute('aria-busy','true');
  try { await work(); }
  catch (error) { tell(error.message || '잠시 후 다시 시도해 주세요.'); }
  finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

function view(name) {
  viewVersion++;
  const current = {book:'book',recipe:'book',add:'add',collection:'collection',dish:'collection',points:'points',settings:'settings'}[name];
  navigation.hidden = !book || !current;
  document.body.classList.toggle('has-bottom-nav', !navigation.hidden);
  for (const button of navButtons) {
    if (button.dataset.nav === current) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
  window.scrollTo(0,0);
  main.replaceChildren(select('#'+name+'-template').content.cloneNode(true));
  main.removeAttribute('aria-busy');
  select('[data-home]',main)?.addEventListener('click', showBook);
}

function showAuth(claimGuest = false) {
  let signup = claimGuest;
  view('auth');
  const form = select('#auth-form');
  const submit = select('[type=submit]',form);
  const toggle = select('#toggle-auth');
  const guest = select('#guest');
  function update() {
    select('h2',form).textContent = submit.textContent = signup ? '회원가입' : '로그인';
    toggle.textContent = signup ? '로그인으로 돌아가기' : '이메일로 가입하기';
    form.elements.password.autocomplete = signup ? 'new-password' : 'current-password';
  }
  update();
  if (claimGuest) {
    toggle.textContent = '설정으로 돌아가기';
    guest.hidden = true;
  }
  toggle.addEventListener('click', () => {
    if (claimGuest) return showSettings();
    signup = !signup;
    update();
  });
  guest.addEventListener('click', () => act(guest, async () => {
    book = await api('guest', {});
    showBook();
    tell('게스트 레시피북은 이 브라우저에서 열 수 있어요.');
  }));
  form.addEventListener('submit', event => {
    event.preventDefault();
    act(submit, async () => {
      book = await api(signup ? 'signup' : 'login', Object.fromEntries(new FormData(form)));
      showBook();
    });
  });
}

function renderBookStats() {
  select('[data-book-stats]').replaceChildren(select('#stats-template').content.cloneNode(true));
  select('#slots').textContent = book.recipes.length + ' / ' + book.capacity + '칸';
  select('#points').textContent = book.points + 'P';
  select('#upgrade-hint').textContent = book.points < 30 ? '5칸 확장까지 ' + (30-book.points) + 'P' : '30P로 저장 칸 5개 열기';
  const upgrade = select('#upgrade');
  upgrade.disabled = book.points < 30;
  upgrade.addEventListener('click', () => act(upgrade, async () => {
    const version = sessionVersion;
    upgradeId ||= crypto.randomUUID();
    const updated = await api('upgrade', {requestId:upgradeId});
    if (version !== sessionVersion) return;
    book = updated;
    upgradeId = undefined;
    if (select('[data-book-stats]')) renderBookStats();
    tell('저장 칸이 5개 늘어났어요.');
  }));
}

function showPoints() {
  view('points');
  renderBookStats();
}

function showSettings() {
  view('settings');
  const claim = select('#claim');
  const logout = select('#logout');
  select('#account-status').textContent = book.guest
    ? '게스트로 사용 중이에요. 계정을 만들면 다른 기기에서도 레시피북을 열 수 있어요.'
    : '로그인한 계정에 레시피북을 저장하고 있어요.';
  claim.hidden = !book.guest;
  logout.hidden = book.guest;
  claim.addEventListener('click', () => showAuth(true));
  logout.addEventListener('click', () => act(logout, async () => {
    await api('logout',{});
    sessionVersion++;
    book = pending = upgradeId = undefined;
    showAuth();
  }));
}

function showBook() {
  if (!book) return showAuth();
  view('book');
  select('#book-summary').textContent = book.recipes.filter(recipe => recipe.cooked).length + '가지 요리를 해 먹었어요.';
  renderBookStats();
  const add = select('#new');
  add.textContent = pending ? '초안 이어서 작성' : '레시피 추가';
  add.addEventListener('click', showAdd);
  const grid = select('#cards');
  if (!book.recipes.length) {
    const empty = document.createElement('p');
    empty.textContent = '저장한 레시피가 없어요. 첫 레시피를 추가해 보세요.';
    grid.append(empty);
  }
  for (const recipe of book.recipes) {
    const card = document.createElement('button');
    const title = document.createElement('strong');
    const badge = document.createElement('span');
    card.type = 'button';
    card.className = 'card';
    badge.className = 'badge';
    title.textContent = recipe.title;
    badge.textContent = recipe.cooked ? '요리 완료' : '아직 안 해본 요리';
    card.append(title,badge);
    card.addEventListener('click', () => showRecipe(recipe));
    grid.append(card);
  }
}

function readImage(file) {
  if (!file || !['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 5*1024*1024) {
    throw new Error('5MB 이하의 JPG, PNG, WebP 사진을 선택해 주세요.');
  }
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('사진을 열지 못했어요.'));
    reader.readAsDataURL(file);
  });
}

function showAdd() {
  view('add');
  const form = select('#recipe-form');
  const fields = form.elements;
  const container = select('#step-fields');
  const addStep = select('#add-step');
  const submit = select('[type=submit]',form);
  fields.title.value = pending?.title ?? '';
  fields.ingredients.value = pending?.ingredients ?? '';

  function remember() {
    pending = {
      requestId:pending?.requestId ?? crypto.randomUUID(),
      title:fields.title.value,
      ingredients:fields.ingredients.value,
      steps:[...container.querySelectorAll('textarea')].map(field => field.value),
    };
  }

  function numberSteps() {
    const rows = [...container.children];
    rows.forEach((row,index) => {
      const number = index+1;
      select('label span',row).textContent = number+'단계';
      const remove = select('button',row);
      remove.setAttribute('aria-label',number+'단계 삭제');
      remove.hidden = rows.length === 1;
    });
    addStep.disabled = rows.length >= 100;
  }

  function appendStep(value = '') {
    const row = document.createElement('div');
    const label = document.createElement('label');
    const number = document.createElement('span');
    const input = document.createElement('textarea');
    const remove = document.createElement('button');
    row.className = 'step-field';
    input.rows = 2;
    input.maxLength = 2000;
    input.required = true;
    input.value = value;
    label.append(number,input);
    remove.type = 'button';
    remove.className = 'plain';
    remove.textContent = '삭제';
    remove.addEventListener('click', () => {
      const next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      numberSteps();
      remember();
      next?.querySelector('textarea').focus();
    });
    row.append(label,remove);
    container.append(row);
    return input;
  }

  for (const step of pending?.steps ?? ['']) appendStep(step);
  numberSteps();
  addStep.addEventListener('click', () => {
    const field = appendStep();
    numberSteps();
    remember();
    field.focus();
  });
  form.addEventListener('input', remember);
  form.addEventListener('submit', event => {
    event.preventDefault();
    remember();
    if (!pending.title.trim() || pending.steps.some(step => !step.trim())) {
      tell('요리 이름과 모든 조리 단계에 내용을 입력해 주세요.');
      return;
    }
    act(submit, async () => {
      const version = sessionVersion;
      const draft = pending;
      const ingredients = draft.ingredients.split('\n').map(line => line.trim()).filter(Boolean);
      const recipe = await api('recipes',{...draft,ingredients});
      if (version !== sessionVersion) return;
      if (pending?.requestId === draft.requestId) pending = undefined;
      book.recipes = [recipe,...book.recipes.filter(item => item.id !== recipe.id)];
      if (form.isConnected) showRecipe(recipe);
      else if (select('#cards')) showBook();
      tell('레시피를 저장했어요.');
    });
  });
}

function list(target, values) {
  for (const value of values) {
    const item = document.createElement('li');
    item.textContent = value;
    target.append(item);
  }
}

const dateFormat = new Intl.DateTimeFormat('ko-KR',{dateStyle:'medium'});
const historyLine = entry => dateFormat.format(new Date(entry.created)) + (entry.note ? ' · '+entry.note : '');
function mastery(count) {
  if (count >= 10) return '★★★★ 요리 마스터';
  if (count >= 5) return '★★★☆ 나의 시그니처';
  if (count >= 3) return '★★☆☆ 익숙한 요리';
  return '★☆☆☆ 첫 발견';
}

async function openCollection() {
  const version = sessionVersion;
  const screen = viewVersion;
  const dishes = await api('collection');
  if (version === sessionVersion && screen === viewVersion) showCollection(dishes);
}

function showCollection(dishes) {
  view('collection');
  const found = dishes.filter(dish => dish.count > 0);
  select('#collection-progress').textContent = found.length+' / '+dishes.length+'종 발견 · '+Math.round(found.length/dishes.length*100)+'%';
  const progress = select('#discovery-progress');
  progress.max = dishes.length;
  progress.value = found.length;
  for (const [goal,title] of [[1,'첫 번째 식탁'],[10,'냉장고 탐험가']]) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = title + ' · ' + (found.length >= goal ? '달성' : found.length+' / '+goal);
    select('#milestones').append(badge);
  }
  const search = select('#dish-search');
  const theme = select('#dish-theme');
  const filter = select('#dish-filter');
  for (const category of new Set(dishes.map(dish => dish.category))) {
    const members = dishes.filter(dish => dish.category === category);
    theme.add(new Option(category+' · '+members.filter(dish=>dish.count).length+'/'+members.length, category));
  }
  const paint = () => {
    const grid = select('#dish-cards');
    grid.replaceChildren();
    for (const dish of dishes) {
      if (!dish.name.includes(search.value.trim()) || (theme.value && theme.value !== dish.category) ||
          (filter.value && (filter.value === 'found') !== Boolean(dish.count))) continue;
      const card = document.createElement('button');
      const icon = document.createElement('span');
      const title = document.createElement('strong');
      const state = document.createElement('span');
      card.type = 'button';
      card.className = 'card dish-card';
      icon.className = 'dish-icon'+(dish.count ? '' : ' locked');
      icon.textContent = dish.icon;
      icon.setAttribute('aria-hidden','true');
      title.textContent = '#'+dish.id+' '+dish.name;
      state.className = 'badge';
      state.textContent = dish.count ? mastery(dish.count) : '미발견';
      card.append(icon,title,state);
      card.addEventListener('click',()=>showDish(dish,dishes));
      grid.append(card);
    }
    if (!grid.childElementCount) grid.textContent = '조건에 맞는 요리가 없어요.';
  };
  search.addEventListener('input',paint);
  theme.addEventListener('change',paint);
  filter.addEventListener('change',paint);
  paint();
}

function showDish(dish,dishes) {
  view('dish');
  select('#return-collection').addEventListener('click',()=>showCollection(dishes));
  select('#dish-icon').textContent = dish.icon;
  select('#dish-icon').classList.toggle('locked',!dish.count);
  select('#dish-title').textContent = dish.name;
  select('#dish-description').textContent = '#'+dish.id+' · '+dish.category+' · '+(dish.count ? dish.count+'회 · '+mastery(dish.count) : '미발견');
  const related = select('#dish-recipes');
  if (!dish.recipes.length) related.textContent = '연결된 레시피가 없어요.';
  for (const recipe of dish.recipes) {
    const button = document.createElement('button');
    button.textContent = recipe.title;
    button.addEventListener('click',()=>showRecipe(book.recipes.find(item=>item.id===recipe.id)));
    related.append(button);
  }
  list(select('#dish-history'),dish.entries.length ? dish.entries.map(historyLine) : [dish.count ? '이전 인증 · 날짜 정보 없음' : '아직 요리 기록이 없어요.']);
}

function connectCookingLog(recipe) {
  const form = select('#cook-log');
  const submit = select('[type=submit]',form);
  const version = sessionVersion;
  const key = crypto.randomUUID();
  async function load() {
    const [detail,dishes] = await Promise.all([api('recipes/'+recipe.id),api('collection')]);
    if (!form.isConnected || version !== sessionVersion) return;
    const choice = form.elements.dish;
    for (const dish of dishes) choice.add(new Option(dish.name,String(dish.id)));
    const linked = detail.history[0]?.dish ?? dishes.find(dish => dish.recipes.some(item=>item.id===recipe.id))?.id;
    choice.value = linked == null ? '' : String(linked);
    const history = select('#cook-history',form);
    history.hidden = !detail.history.length;
    list(history,detail.history.map(historyLine));
    submit.disabled = false;
  }
  load().catch(error=>{if (form.isConnected) tell(error.message);});
  form.addEventListener('submit',event=>{
    event.preventDefault();
    act(submit, async ()=>{
      const dish = form.elements.dish.value;
      await api('recipes/'+recipe.id+'/cook',{requestId:key,dish:dish ? Number(dish) : null,note:form.elements.note.value});
      if (!form.isConnected || version !== sessionVersion) return;
      showRecipe(recipe);
      tell(dish ? '요리 기록을 도감에 추가했어요.' : '요리 기록을 추가했어요.');
    });
  });
}

function showRecipe(recipe) {
  view('recipe');
  select('#recipe-title').textContent = recipe.title;
  select('#recipe-state').textContent = recipe.cooked ? '요리 완료' : '아직 안 해본 요리';
  list(select('#ingredients'),recipe.ingredients.length ? recipe.ingredients : ['등록된 재료가 없어요.']);
  list(select('#steps'),recipe.steps.length ? recipe.steps : ['등록된 단계가 없어요.']);
  connectCookingLog(recipe);
  const form = select('#verify');
  form.hidden = recipe.cooked;
  form.addEventListener('submit', event => {
    event.preventDefault();
    act(select('[type=submit]',form), async () => {
      const version = sessionVersion;
      const image = await readImage(form.elements.image.files[0]);
      if (version !== sessionVersion) return;
      const {awarded} = await api('recipes/'+recipe.id+'/verify',{image,confirmed:form.elements.confirmed.checked});
      if (version !== sessionVersion) return;
      const updated = await api('book');
      if (version !== sessionVersion) return;
      book = updated;
      if (form.isConnected) showRecipe(book.recipes.find(item => item.id === recipe.id));
      else if (select('#cards')) showBook();
      tell(awarded ? '요리 인증 완료 · +'+awarded+'P' : '이미 인증한 요리예요.');
    });
  });
}

for (const button of navButtons) {
  button.addEventListener('click', () => {
    if (button.dataset.nav === 'book') showBook();
    if (button.dataset.nav === 'add' && !button.hasAttribute('aria-current')) {
      showAdd();
    }
    if (button.dataset.nav === 'collection') act(button, openCollection);
    if (button.dataset.nav === 'points') showPoints();
    if (button.dataset.nav === 'settings') showSettings();
  });
}

select('#home').addEventListener('click', showBook);
try {
  book = await api('book');
  showBook();
} catch (error) {
  showAuth();
  if (error.status !== 401) tell(error.message);
}
