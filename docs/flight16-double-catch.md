# 16차 비행 이중 포획: 설계

2026년 12월 스타십 16차 비행에서는 같은 타워가 부스터를 잡고, 다음 날 우주선까지 잡았습니다.
40초짜리 우주선 포획 장면 앞에 부스터 포획 장면을 붙여 이 흐름을 재현합니다.

## 정한 것

- **장 두 개, 시간축도 두 개.** 1장(부스터, 30초)과 2장(우주선, 40초)은 각자 0초에서 시작합니다. 한 줄로 잇는 방법도 있었지만, 그러면
  `C.T`를 읽는 CFD 궤적(`cad/out/trajectory.json`)과 녹화 스크립트의 시각이 모두 밀립니다.
- **2장은 바꾸지 않습니다.** `src/05_choreo.js`와 `C.T`는 그대로이고, `tests/`가 궤적 파일과 일치하는지 확인합니다.
- **페이지를 열면 2장의 마지막 구도(원본 사진)**가 보이고, "처음부터 재생"은 1장부터 이어서 재생합니다.
- **장면 사이에는 "다음 날" 카드**가 나오고 빈 발사대로 넘어갑니다.

## 근거가 있는 값과 연출값

| 항목 | 구분 |
|---|---|
| 부스터와 우주선을 같은 타워가 하루 간격으로 포획 | 보도 |
| 부스터를 다음 날 아침 발사대에서 옮김 | 보도 한 곳 |
| 그리드 핀 3개, 일체형 핫스테이징 링 | 보도 |
| 길이 72.3 m, 지름 9 m, 엔진 33기 | 공개 제원 (따로 대조하지 않음) |
| 착륙 연소 13기 → 3기, 점화 고도와 시각, 접근 방향, 기울기 | **연출값** |
| 핀 배치: 좌, 우, 타워 반대쪽 (90/90/180°) | 보도 |
| 핀 크기 6.1 × 3.1 m | **추정.** 이전 세대 약 5 × 2.5 m, 새 핀은 "50% 더 크다"는 보도를 넓이로 해석. 길이로 해석하면 7.5 × 3.75 m |
| 핀의 높이, 포획 높이, 팔을 닫는 시각 | **연출값** |

## 코드

| 파일 | 역할 |
|---|---|
| `src/06_booster_choreo.js` | 1장의 궤적·자세·엔진·핀 (키프레임) |
| `src/45_booster.js` | 부스터 모델 |
| `src/82_booster_cameras.js` | 1장의 카메라와 컷 |
| `src/86_booster_panel.js` | 1장의 계기 패널 |
| `src/50_fx.js`, `70_audio.js`, `80_cameras.js` | 다른 시간축과 기체를 받을 수 있게 인자만 추가 |
| `src/90_main.js` | 장 전환 |

범위 밖: 부스터 CFD, mp4 재녹화.

## 참고한 보도

원문 접속이 막혀 검색 요약으로만 확인했습니다.

- 이중 포획: [The Next Web](https://thenextweb.com/news/starship-flight-16-booster-catch-ship-tuesday-operational), [Space.com](https://www.space.com/space-exploration/launches-spacecraft/spacex-starship-flight-16-ship-upper-stage-chopsticks-catch-starbase)
- 부스터 이동: [visit-starbase.com](https://visit-starbase.com/flights/16)
- 핀 크기: [Wccftech](https://wccftech.com/spacex-reveals-humongous-grid-fins-to-catch-worlds-largest-rocket-with-the-launch-tower/), [Digital Trends](https://www.digitaltrends.com/space/spacex-super-heavy-new-grid-fin/)
- 핀 배치와 높이: [SpaceX Super Heavy (Wikipedia)](https://en.wikipedia.org/wiki/SpaceX_Super_Heavy)
