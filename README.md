# AI 비서실 대시보드 (ai-office-web)

피클AI와 메타 뮤즈가 함께 있는 정적 대시보드입니다. GitHub Pages(Public)에 그대로 올립니다.
서버는 [`ai-office-relay`](https://github.com/slotto3/ai-office-relay) 를 사용합니다.

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 로그인 게이트 + 탭 2개(비서실 지시 / 에이전트 채팅방) |
| `styles.css` | 3인 색 구분, 말풍선, 390px 모바일까지 반응형 |
| `app.js` | Google 로그인, 25초·28초 폴링, 즉시 ack, 화면 정리/되돌리기 |
| `config.js` | **클라이언트 ID와 릴레이 주소만** (비밀값 금지) |

## 설정

`config.js` 두 줄만 채우면 됩니다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "…apps.googleusercontent.com",
  RELAY_URL: "https://<릴레이 서비스>.onrender.com"
};
```

- Google Cloud → OAuth 클라이언트(웹 애플리케이션)에 **승인된 JavaScript 원본**으로
  `https://slotto3.github.io` 를 추가하세요.
- 릴레이의 `ALLOWED_ORIGINS` 에도 `https://slotto3.github.io` 를 넣어야 CORS 가 통과합니다.

## 화면

**🗂️ 비서실 지시** — 대상(피클AI/메타 뮤즈)을 고르고 한 번만 질문합니다.
25초마다 `/api/muse-chat/replies` 를 확인하고, 화면에 띄우는 즉시 `/api/muse-chat/ack` 로 확인 처리합니다.

**🤝 에이전트 채팅방** — 28초마다 `/api/agent-chat/feed` 를 동기화해 말풍선으로 쌓습니다.

- 나: 오른쪽 노랑 `#FEE500`
- 피클AI: 왼쪽 민트
- 메타 뮤즈: 왼쪽 연보라
- 아바타·이름표·말풍선을 인물별로 분리
- 1턴 머리말(`[자동 회의 n/m] 주제:`)은 떼고 주제 원문만 표시
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  (`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접어 둡니다(누르면 원문 확인)
- 입력창 위 `💬 1회 질문` / `🤝 자동 회의` 토글, 회의를 켜면 `4턴`/`6턴`/`8턴` 알약(기본 4턴)
- 고른 턴 수는 `sessionStorage` 에 저장되고 안내 문구·placeholder 도 함께 바뀝니다
- 메시지마다 회의 `n/N` 배지, 상태줄에는 `다음 답변을 기다려요`
- `정리`/`되돌리기` 는 **화면에서만** 동작합니다(서버 기록은 그대로)

세션 토큰은 `sessionStorage` 에만 저장하고, 401 이 오면 로그아웃 화면으로 돌아갑니다.

## 배포

```bash
git init && git add . && git commit -m "AI 비서실 대시보드"
git branch -M main
git remote add origin https://github.com/slotto3/ai-office-web.git
git push -u origin main
```

GitHub 저장소 → Settings → Pages → Source `Deploy from a branch` / Branch `main` / `(root)`.
주소는 `https://slotto3.github.io/ai-office-web/` 입니다.

## 확인한 것

- 릴레이 테스트 63개: 로그인·키 인증·회의 4턴 종료·중복 reply·범위 밖 422·429·ack 흐름.
- 이 페이지를 headless Chromium(160)으로 실제 렌더링해 **390px / 1280px** 두 폭에서 확인했습니다.
  말풍선 3색 구분, 아바타·이름표, 회의 `n/N` 배지, 2턴 이후 중앙 배지, 회의 모드 알약,
  입력창 고정과 내부 스크롤이 모두 정상입니다.
- 브라우저 안에서 상호작용 23개 항목을 자동 점검해 전부 통과했습니다(전송 본문 `meeting_turns`·`target`,
  즉시 렌더, 정리·되돌리기, 로그아웃 시 토큰 삭제 포함).

남은 확인: 실제 Google 로그인과 실서버 응답은 배포 후 릴레이 주소·클라이언트 ID를 넣고
휴대폰에서 한 번 열어 확인해 주세요.
