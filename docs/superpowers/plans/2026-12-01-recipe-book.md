# 레시피북 구현 계획

> **For agentic workers:** Use superpowers:executing-plans or superpowers:subagent-driven-development. Track the steps with the checkboxes.

**목표** 이미지나 텍스트에서 레시피를 추출해 수정·저장하고, 요리 인증 포인트로 저장 칸을 확장하는 개인 레시피북을 만든다.

**구조** Node.js 서버가 로그인 세션과 SQLite 저장소를 관리하고, 이미지·텍스트 추출과 요리 인증을 비전 모델에 요청한다. 브라우저의 반응형 화면은 같은 서버의 API를 사용한다.

**기술** Node.js 24, `node:sqlite`, HTML·CSS·JavaScript, OpenAI Responses API. 실제 모델 호출에는 서버 환경변수 `OPENAI_API_KEY`가 필요하다.

**설계** [2026-12-01-recipe-book-design.md](../specs/2026-12-01-recipe-book-design.md)

## 공통 조건

- 이메일과 비밀번호로 로그인하는 한국어 모바일 웹을 우선하며 데스크톱도 지원한다.
- 원본과 인증 사진은 처리와 검토에 사용하고, 계정에는 확정한 레시피와 인증 상태를 저장한다.
- 계정별 기본 10칸, 레시피별 첫 인증 10포인트, 30포인트로 5칸 확장한다.
- 모델 결과는 자료로 다루고 서버가 소유권, 포인트, 한도, 입력 크기를 검증한다.

## 검토할 실패 사례

- 다른 계정의 레시피 ID를 제출하면 조회와 인증 모두 거부된다.
- 10번째 저장과 동시에 새 요청이 와도 한도를 넘지 않는다.
- 저장 또는 업그레이드 응답이 끊겨도 동일 요청 키로 재시도하면 한 번만 적용된다.
- 원본에 없는 분량과 읽기 어려운 글자는 검토 표시를 남긴다.
- 인증 불가 사진 및 공급자 오류는 포인트를 지급하지 않고 재시도를 허용한다.

## 1. 계정과 레시피 저장

파일은 `server.mjs`, `lib/store.mjs`, `test/store.test.mjs`를 사용한다.

- [ ] 테스트 `accountIsolation`, `capacityAndReplay`를 추가한다. 다른 계정에서는 상세를 열 수 없고, 최초 10개 등록 후 다음 등록이 거부되며, 같은 요청 키를 재사용하면 최초 카드가 반환되는지 확인한다.
- [ ] `node --test test/store.test.mjs`에서 구현 전 실패를 확인한다.
- [ ] `openStore(path)`에서 `createAccount(email, passwordHash)`, `sessionAccount(tokenHash)`, `book(accountId)`, `getRecipe(accountId, recipeId)`, `saveRecipe(accountId, requestId, draft)`를 제공한다. `draft`는 `{title, ingredients, steps}`이며 재료와 조리 순서는 문자열 배열이다. 저장 검증과 삽입은 트랜잭션으로 처리한다. 서버에서 이메일 가입·로그인·로그아웃과 세션 쿠키를 제공한다.
- [ ] `node --test test/store.test.mjs`에서 통과를 확인한다.

## 2. 레시피 추출과 수정

파일은 `lib/vision.mjs`, `public/index.html`, `public/app.js`, `public/styles.css`, `test/http.test.mjs`를 사용한다.

- [ ] 테스트 `extractDoesNotSave`와 `extractReportsMissingAmount`를 추가한다. 모델 응답을 주입해 이미지 및 텍스트 요청으로 초안이 나오고, 누락 메시지가 전달되며, 저장 전에는 목록이 비어 있는지 확인한다.
- [ ] `node --test test/http.test.mjs`에서 해당 테스트의 구현 전 실패를 확인한다.
- [ ] `extractRecipe(source)`가 `{title, ingredients, steps, warnings}`를 반환하도록 구현한다. 입력은 텍스트 또는 JPEG·PNG·WebP 이미지 한 장이다. 로그인한 사용자를 위한 추출 API와 원본 대조·초안 수정 화면을 연결한다. 실패 시 원본을 유지하고 다시 추출하거나 직접 입력할 수 있게 하며, 저장 요청은 재시도에 같은 요청 키를 사용한다.
- [ ] `node --test test/http.test.mjs`에서 통과를 확인한다.

## 3. 사진 인증과 저장 칸 확장

저장소, 모델, HTTP 테스트와 브라우저 화면을 확장한다.

- [ ] 테스트 `awardOnce`, `rejectMismatchedPhoto`, `upgradeReplay`를 추가한다. 같은 레시피를 두 번 인증해도 10포인트만 받고, 사진 불일치나 공급자 오류 시 지급이 없으며, 30포인트 차감 후 15칸이 되고 동일 요청 키로 재시도해도 그 결과가 유지되는지 확인한다.
- [ ] `node --test`에서 새 테스트의 구현 전 실패를 확인한다.
- [ ] `checkMeal(recipe, image)`이 `{accepted, reason}`을 반환하도록 구현한다. 소유권 확인 후 앱이 사진을 검사한다. `awardFirstCook(accountId, recipeId)`에서 상태 변경과 보상을 함께 적용한다. `upgradeBook(accountId, requestId)`에서 요청 키를 기록하고 차감과 확장을 같은 트랜잭션으로 적용한다. 상세 화면에 사진 선택, 레시피북에 잔액·저장 칸·업그레이드 버튼을 연결한다.
- [ ] `node --test` 통과 후 브라우저 두 세션에서 가입, 저장, 접근 분리, 인증 3회, 확장을 확인한다. 모델 키가 준비되면 실제 이미지·텍스트 추출과 일치·불일치 인증도 확인한다.
