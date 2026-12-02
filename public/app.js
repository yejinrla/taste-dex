const select = (selector, root = document) => root.querySelector(selector);
const main = select('#main');
const notice = select('#notice');
const logout = select('#logout');
const claim = select('#claim');
const navigation = select('.bottom-nav');
const navButtons = [...navigation.querySelectorAll('button')];
let viewVersion = 0;
let book;
let pending;
let source = {};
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
  const current = {book:'book',recipe:'book',add:'add',review:'add',collection:'collection',dish:'collection'}[name];
  navigation.hidden = !book || !current;
  document.body.classList.toggle('has-bottom-nav', !navigation.hidden);
  for (const button of navButtons) {
    if (button.dataset.nav === current) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
  window.scrollTo(0,0);
  main.replaceChildren(select('#'+name+'-template').content.cloneNode(true));
  main.removeAttribute('aria-busy');
  logout.hidden = !book || book.guest;
  claim.hidden = !book?.guest || name === 'auth';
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
    toggle.textContent = '레시피북으로 돌아가기';
    guest.hidden = true;
  }
  toggle.addEventListener('click', () => {
    if (claimGuest) return showBook();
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

function showBook() {
  if (!book) return showAuth();
  view('book');
  select('#book-summary').textContent = book.recipes.filter(recipe => recipe.cooked).length + '가지 요리를 해 먹었어요.';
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
    if (upgrade.isConnected) showBook();
    tell('저장 칸이 5개 늘어났어요.');
  }));
  const add = select('#new');
  add.textContent = pending ? '초안 이어서 작성' : '레시피 추가';
  add.addEventListener('click', () => pending ? showReview() : showAdd());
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
  const form = select('#source-form');
  const manual = select('#manual');
  const submit = select('[type=submit]',form);
  const readSource = async () => {
    const file = form.elements.image.files[0];
    const text = form.elements.text.value.trim();
    if (file && text) throw new Error('캡처 이미지와 텍스트 중 하나를 선택해 주세요.');
    return file ? {image:await readImage(file)} : {text};
  };
  const start = draft => {
    pending = {title:'',ingredients:[],steps:[],warnings:[],...draft,requestId:crypto.randomUUID()};
    showReview();
  };
  form.addEventListener('submit', event => {
    event.preventDefault();
    act(submit, async () => {
      manual.disabled = true;
      try {
        const input = await readSource();
        if (!input.image && !input.text) throw new Error('캡처를 올리거나 레시피 텍스트를 입력해 주세요.');
        const draft = await api('extract',input);
        if (!form.isConnected) return;
        source = input;
        start(draft);
      } finally { manual.disabled = false; }
    });
  });
  manual.addEventListener('click', () => act(manual, async () => {
    const input = await readSource();
    if (!form.isConnected) return;
    source = input;
    start({});
  }));
}

function list(target, values) {
  for (const value of values) {
    const item = document.createElement('li');
    item.textContent = value;
    target.append(item);
  }
}

function showReview() {
  view('review');
  const original = select('#source');
  if (source.image) {
    const image = document.createElement('img');
    image.alt = '업로드한 레시피 캡처';
    image.src = source.image;
    original.append(image);
  } else if (source.text) original.textContent = source.text;
  else select('#source-panel').hidden = true;
  const form = select('#review-form');
  const fields = form.elements;
  fields.title.value = pending.title;
  fields.ingredients.value = pending.ingredients.join('\n');
  fields.steps.value = pending.steps.join('\n');
  list(select('#warnings'),pending.warnings);
  const lines = value => value.split('\n').map(line => line.trim()).filter(Boolean);
  form.addEventListener('input', () => {
    pending = {...pending,title:fields.title.value,ingredients:lines(fields.ingredients.value),steps:lines(fields.steps.value)};
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    act(select('[type=submit]',form), async () => {
      const version = sessionVersion;
      const draft = pending;
      const recipe = await api('recipes',draft);
      if (version !== sessionVersion) return;
      if (pending?.requestId === draft.requestId) {
        pending = undefined;
        source = {};
      }
      book.recipes = [recipe,...book.recipes.filter(item => item.id !== recipe.id)];
      if (form.isConnected) showRecipe(recipe);
      else if (select('#cards')) showBook();
      tell('레시피를 저장했어요.');
    });
  });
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
      if (pending) showReview();
      else showAdd();
    }
    if (button.dataset.nav === 'collection') act(button, openCollection);
  });
}

select('#home').addEventListener('click', showBook);
claim.addEventListener('click', () => showAuth(true));
logout.addEventListener('click', () => act(logout, async () => {
  await api('logout',{});
  sessionVersion++;
  book = pending = upgradeId = undefined;
  source = {};
  showAuth();
}));

try {
  book = await api('book');
  showBook();
} catch (error) {
  showAuth();
  if (error.status !== 401) tell(error.message);
}
