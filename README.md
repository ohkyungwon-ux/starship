# 스타십 16차 비행 연출과 궤적 준정상 CFD

스타십 16차 비행을 발사부터 두 번의 포획까지 three.js로 그린 연출 영상과, 우주선 포획 궤적을 따라 수행한 준정상 CFD(OpenFOAM) 결과입니다.

| 장 | 길이 | 내용 | 비행 시각 |
|---|---|---|---|
| 1. 발사 | 36초 | 부스터와 우주선을 쌓은 124.4 m 통합 발사체가 1번 타워에서 이륙 | T−0:06 ~ T+0:30 |
| 2. 단 분리 | 32초 | 부스터 엔진 정지, 핫스테이징, 부스터 되돌아가기 연소 | T+2:12 ~ T+2:44 |
| 3. 1단 포획 | 37초 | 부스터가 착륙 연소 뒤 **2번 타워**에 걸림 | T+5:59 ~ T+6:36 |
| 4. 궤도·재진입 | 38초 | 궤도 진입 연소, 위성 24기 배치, 궤도 이탈 연소, 재진입 (빨리 감기) | T+25:55 ~ T+22:22 |
| 5. 2단 포획 | 40초 | 우주선이 벨리플롭, 플립을 거쳐 **1번 타워**에 걸림. CFD는 이 장만 다룸 | T+22:31 ~ T+22:32 |

> **연출값과 해석값의 구분**
> - 사건의 시각(T+)은 [SpaceX의 16차 비행 페이지](https://www.spacex.com/launches/starship-flight-16)에 있는 시각표를 따릅니다.
> - 1장의 속도와 고도는 [공개된 추력과 추진제량](https://www.spacex.com/vehicles/starship)으로 **계산**했습니다. 빈 무게, 비추력, 항력 계수는 가정값이고 기울이는 각도는 정해 둔 것입니다.
> - 2~5장의 궤적, 자세, 속도, 엔진 출력은 손으로 만든 **키프레임 애니메이션**입니다. 비행 동역학이나 유도·제어 계산 결과가 아닙니다.
> - **타워 두 곳은 연출입니다.** 실제 16차 비행은 2번 발사대에서 발사했고 부스터와 우주선을 모두 2번 타워가 잡았습니다. 여기서는 타워마다 한 단씩 잡습니다.
> - 부스터의 구간별 크기는 실물 사진을 재서 맞췄습니다. 방법과 오차는 [`docs/dimensions.md`](docs/dimensions.md), 장면 설계와 근거는 [`docs/flight16-double-catch.md`](docs/flight16-double-catch.md)에 있습니다.
> - CFD는 5장 애니메이션의 몇몇 시점에서 자세와 속도를 그대로 받아 **정상 유동**을 푼 뒤 시간 보간한 것입니다. 계산된 힘은 궤적에 되먹임되지 않습니다.

## 구성

| 경로 | 내용 |
|---|---|
| `index.html` | 연출 영상 (브라우저에서 바로 열림, 사운드 포함) |
| `src/` | 연출 영상 소스 (`tools/build.js`로 `index.html`을 만듦) |
| `cfd_viewer.html` | CFD 결과 3D 뷰어: 시간 재생, 단면 3개 이동, 속력·압력 표시 |
| `cad/` | 형상(FreeCAD), 메시(Gmsh), 해석 케이스(OpenFOAM), 렌더(ParaView) 스크립트 |
| `cad/out/` | 형상 파일, 궤적 데이터, 힘 계수 표 |
| `video/` | 영상 녹화 스크립트와 영상에 쓰인 자료 |
| `tools/` | 로컬 서버, 빌드, 궤적 추출 |
| `tests/` | 다섯 장의 궤적과 시각 검사 (5장이 CFD에 쓴 궤적과 같은지 포함) |
| `docs/` | 장면 설계, 근거, 부스터 크기 분석 |

영상 파일(`.mp4`)은 용량 때문에 저장소에 넣지 않습니다. 아래 "영상 만들기"로 다시 만들 수 있습니다.

## 실행

```bash
node tools/serve.js 5174        # http://localhost:5174/ 연출 영상, /cfd_viewer.html CFD 뷰어
node tools/build.js             # src/를 고친 뒤 index.html 다시 만들기
node --test tests/*.test.js     # 궤적 검사
```

화면 아래의 장 버튼이나 `[`, `]` 키로 장을 오갑니다. "처음부터 재생"은 발사부터 다섯 장을 이어서 재생합니다(장면 사이 자막 포함 약 3분 15초).

`cfd_viewer.html`은 three.js를 CDN에서 불러오므로 인터넷 연결이 필요합니다.

## 영상 만들기

다섯 장 전체를 1920×1080, 30fps, 3분 24초(6,123프레임)로 녹화합니다. Node 22 이상, Chrome 또는 Edge, ffmpeg가 필요합니다.

```bash
SHOT_DIR=shots node tools/serve.js 5174     # 켜 둔 채로 다른 창에서 아래를 실행
node tools/record.js film                   # 그림: shots/f_00000.jpg ...
node tools/record.js sound                  # 소리: shots/film_audio.wav
ffmpeg -framerate 30 -i shots/f_%05d.jpg -i shots/film_audio.wav -c:v libx264 -crf 20 -preset slow -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart starship_flight16.mp4
```

순서와 장면 사이 자막은 `video/film.js`에 있습니다. GPU가 없으면 `ANGLE=swiftshader`로 그릴 수 있지만 몇 시간이 걸립니다. 브라우저 위치는 `CHROME`으로 지정합니다.

## CFD 작업 순서

필요한 도구: FreeCAD 1.1(Python 포함), Gmsh, OpenFOAM 12(blueCFD-Core), ParaView 5.11, ffmpeg.

1. 궤적 추출: `node tools/dump_trajectory.js cad/out/trajectory.json`
2. 메시: `python cad/trajectory_mesh.py` (엔진 분사 포함은 `jet` 추가)
3. 케이스: `python cad/trajectory_case.py prepare [jet]` → `1_mesh.bat` → `patches` → `2_solve.bat` → `collect`
4. 프레임 렌더: `pvpython --force-offscreen-rendering cad/trajectory_movie.py <results> cad/out/trajectory.json <출력 폴더> mode=...`
   (`stream`, `speed`, `pfield`, `pressure`, `temp`, `vortex`), 입체 단면은 `cad/trajectory_cut3d.py`
5. 자막·인코딩: `cad/trajectory_overlay.py`(개별), `cad/trajectory_grid.py`(5종 통합, `cine=`로 연출 영상 포함)
6. 3D 뷰어: `pvpython cad/cfd_viewer_export.py ...` → `python cad/cfd_viewer_build.py ...`

해석 케이스와 결과는 `~/CfdOF/starship_trajectory[_jet]`에 만들어집니다.

## 해석 조건과 한계

- 비압축성 정상 RANS(k-ω SST), 사면체 메시 약 55만 셀(분사 포함 약 67만 셀)
- 해석 시점 13개(분사 포함 21개) 사이는 선형 보간
- 엔진 분사는 추력이 같은 상온 공기 제트로 대체: 운동량은 반영되지만 고온·초음속·밀도 차이는 없음
- 온도는 에너지 방정식을 푼 값이 아니라 속도장에서 환산한 값(전엔탈피 보존, 단열 벽, 프란틀 수 1 가정)
- 타워, 회전 속도 효과, 플랩 접힘, 바깥쪽 엔진 3기는 포함하지 않음
- 착지 직전 저속 구간(약 6 m/s 이하)은 해석 영역 경계의 영향을 받음
