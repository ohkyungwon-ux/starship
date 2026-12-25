# 스타십 16차 비행 연출과 궤적 준정상 CFD

스타십 16차 비행을 발사부터 두 번의 포획까지 three.js로 그린 연출 영상과, 두 번의 포획 궤적을 따라 수행한 준정상 CFD(OpenFOAM) 결과, 그리고 모든 장의 수치 데이터입니다.

| 장 | 길이 | 내용 | 비행 시각 |
|---|---|---|---|
| 1. 발사 | 36초 | 부스터와 우주선을 쌓은 124.4 m 통합 발사체가 1번 타워에서 이륙 | T−0:06 ~ T+0:30 |
| 2. 단 분리 | 32초 | 부스터 엔진 정지, 핫스테이징, 부스터 되돌아가기 연소 | T+2:12 ~ T+2:44 |
| 3. 1단 포획 | 37초 | 부스터가 착륙 연소 뒤 **2번 타워**에 걸림 | T+5:59 ~ T+6:36 |
| 4. 궤도·재진입 | 38초 | 궤도 진입 연소, 위성 24기 배치, 궤도 이탈 연소, 재진입 (빨리 감기) | T+25:55 ~ T+22:22 |
| 5. 2단 포획 | 40초 | 우주선이 벨리플롭, 플립을 거쳐 **1번 타워**에 걸림. | T+22:31 ~ T+22:32 |

> **연출값과 해석값의 구분**
> - 사건의 시각(T+)은 [SpaceX의 16차 비행 페이지](https://www.spacex.com/launches/starship-flight-16)에 있는 시각표를 따릅니다.
> - 1장의 속도와 고도는 [공개된 추력과 추진제량](https://www.spacex.com/vehicles/starship)으로 **계산**했습니다. 빈 무게, 비추력, 항력 계수는 가정값이고 기울이는 각도는 정해 둔 것입니다.
> - 2~5장의 궤적, 자세, 속도, 엔진 출력은 손으로 만든 **키프레임 애니메이션**입니다. 비행 동역학이나 유도·제어 계산 결과가 아닙니다.
> - **타워 두 곳은 연출입니다.** 실제 16차 비행은 2번 발사대에서 발사했고 부스터와 우주선을 모두 2번 타워가 잡았습니다. 여기서는 타워마다 한 단씩 잡습니다.
> - 부스터의 구간별 크기는 실물 사진을 재서 맞췄습니다. 방법과 오차는 [`docs/dimensions.md`](docs/dimensions.md), 장면 설계와 근거는 [`docs/flight16-double-catch.md`](docs/flight16-double-catch.md)에 있습니다.
> - 엔진이 켜지는 순서, 불꽃과 하늘의 색은 공개 영상을 판독해 맞췄습니다.
> - CFD는 3장과 5장 애니메이션의 몇몇 시점에서 자세와 속도를 그대로 받아 **정상 유동**을 푼 뒤 시간 보간한 것입니다. 계산된 힘은 궤적에 되먹임되지 않습니다.

## 구성

| 경로 | 내용 |
|---|---|
| `index.html` | 연출 영상 (브라우저에서 바로 열림, 사운드 포함) |
| `src/` | 연출 영상 소스 (`tools/build.js`로 `index.html`을 만듦) |
| `gas/` | 불꽃(오일러)과 연기(LBM) 풀이기와 실행 스크립트 |
| `cfd_viewer.html` | CFD 결과 3D 뷰어: 시간 재생, 단면 3개 이동, 속력·압력 표시 |
| `cad/` | 형상(FreeCAD), 메시(Gmsh), 해석 케이스(OpenFOAM), 렌더(ParaView) 스크립트 |
| `cad/out/` | 형상 파일, 궤적 데이터, 힘 계수 표 |
| `video/` | 영상 녹화 스크립트와 영상에 쓰인 자료 |
| `data/` | 다섯 장의 모든 값 (CSV와 JSON, `tools/simulate.js`로 만듦) |
| `tools/` | 로컬 서버, 빌드, 궤적 추출, 데이터 생성 |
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

## 데이터 만들기

```bash
node tools/simulate.js          # data/에 다섯 장의 모든 값을 1/30초 간격으로 저장
node tools/simulate.js out 60   # 폴더와 초당 횟수를 바꿀 때
```

| 파일 | 내용 |
|---|---|
| `data/<장>.csv` | 시각, 위치, 속도, 자세, 엔진별 출력, 핀·플랩, 팔, 공기 상태, 항력 |
| `data/columns.csv` | 열마다 단위와 구분: `scene` 연출값, `derived` 연출값에서 계산, `estimate` 가정이 든 추정, `cfd` 해석값 |
| `data/gas_jets.csv` | 오일러 해: 노즐에서의 거리별 중심 속도, 온도, 압력, 발열, 유량 |
| `data/gas_smoke_<장>.csv` | LBM: 0.25초마다 최고 속도와 온도, 연기의 높이, 퍼진 거리, 질량 |
| `data/summary.json`, `data/all.json` | 장별 요약, 전체 묶음 |

페이지의 정보 창(ⓘ)에서도 같은 파일을 받을 수 있습니다. 실제 비행 기록이 아닙니다.

## 영상 만들기

다섯 장 전체를 1920×1080, 30fps, 3분 24초(6,123프레임)로 녹화합니다. Node 22 이상, Chrome 또는 Edge, ffmpeg가 필요합니다.

```bash
SHOT_DIR=shots node tools/serve.js 5174     # 켜 둔 채로 다른 창에서 아래를 실행
node tools/record.js film                   # 그림: shots/f_00000.jpg ...
node tools/record.js sound                  # 소리: shots/film_audio.wav
ffmpeg -framerate 30 -i shots/f_%05d.jpg -i shots/film_audio.wav -c:v libx264 -crf 20 -preset slow -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart starship_flight16.mp4
```

순서와 장면 사이 자막은 `video/film.js`에 있습니다. GPU가 없으면 `ANGLE=swiftshader`로 그릴 수 있지만 몇 시간이 걸립니다. 브라우저 위치는 `CHROME`으로 지정합니다.

## 불꽃과 연기 계산

화면의 불꽃과 연기는 두 방정식을 이어서 푼 결과입니다. 정상 상태 CFD(아래)와는 별개의 계산입니다.

| 구간 | 방정식 | 코드 |
|---|---|---|
| 노즐 뒤 50~120 m의 초음속 연소가스 | 압축성 오일러 방정식(축대칭). 배기와 공기의 섞임, 남은 연료가 공기와 타는 후연소 포함 | `gas/euler_jet.c` |
| 느린 연기, 수증기, 먼지 | 격자 볼츠만법(D3Q19, 스마고린스키 난류 모델), 열과 부력, 지면 충돌 포함 | `gas/lbm_smoke.c` |

둘은 한 방향으로 이어집니다. 오일러 유동장의 가운데 구간에서 잰 추력, 배기량, 열, 분사 폭을 매 순간의 엔진 상태에 맞춰 LBM에 넣습니다. LBM에서 오일러 쪽으로 되돌아가는 영향은 없습니다. LBM은 초음속을 다룰 수 없어서, 같은 운동량을 훨씬 넓고 느린 기둥으로 나눠 넣습니다. 그래서 연기 속 최고 속도는 실제보다 낮습니다.

```bash
python3 gas/run.py work euler    # 엔진 1기(세 출력), 13기, 33기, 우주 공간 2가지
python3 gas/run.py work smoke    # 발사, 1단 포획, 2단 포획
python3 gas/run.py work pack     # src/11_gas_data.js 와 data/gas_*.csv
```

검증으로는 충격파 간격을 고전 공식(Prandtl–Pack)과 견주었습니다. 엔진 1기 출력 42%에서 3.9 m(공식 3.99 m), 90%에서 약 6.1 m(공식 6.03 m)입니다.

gcc, Node, numpy, Pillow가 필요하고 4코어에서 모두 20분쯤 걸립니다. 한계는 이렇습니다.

- 엔진 내부 조건(연소실 350기압, 3,600 K, 팽창비 34, 남은 연료 13%)은 가정값입니다. 이 값으로 계산한 추력은 공개된 값과 1~2% 차이입니다
- 축대칭이라 여러 엔진은 같은 넓이의 고리로 바꿔 풀었습니다. 점성과 난류 모델이 없어 섞임이 실제보다 적고, 불꽃이 길게 나오는 편입니다
- 화면에는 시간 평균을 쓰고 일렁임은 노이즈로 더합니다. 평균에 남은 바깥쪽 소용돌이는 흐름 방향으로 고르게 했고, 표(`data/gas_jets.csv`)에는 고르기 전 값을 담았습니다. 우주 공간의 분사는 타지 않으므로 가스 밀도로 그립니다. 불꽃의 색은 영상에 맞춘 것입니다
- LBM 격자는 4 m입니다. 타워와 기체는 넣지 않았고, 발사대가 뿜는 물안개의 양(초당 7톤)과 먼지의 양은 가정값입니다
- 점화 순간의 화염과 포획 뒤 새어 나오는 증기는 계산이 아니라 연출입니다

## CFD 작업 순서

필요한 도구: FreeCAD 1.1(Python 포함), Gmsh, OpenFOAM 12(blueCFD-Core), ParaView 5.11, ffmpeg.

1. 궤적 추출: `node tools/dump_trajectory.js cad/out/trajectory.json`
2. 메시: `python cad/trajectory_mesh.py` (엔진 분사 포함은 `jet` 추가)
3. 케이스: `python cad/trajectory_case.py prepare [jet]` → `1_mesh.bat` → `patches` → `2_solve.bat` → `collect`
4. 프레임 렌더: `pvpython --force-offscreen-rendering cad/trajectory_movie.py <results> cad/out/trajectory.json <출력 폴더> mode=...`
   (`stream`, `speed`, `pfield`, `pressure`, `temp`, `vortex`), 입체 단면은 `cad/trajectory_cut3d.py`
5. 자막·인코딩: `cad/trajectory_overlay.py`(개별), `cad/trajectory_grid.py`(5종 통합, `cine=`로 연출 영상 포함)
6. 3D 뷰어: `pvpython cad/cfd_viewer_export.py ...` → `python cad/cfd_viewer_build.py ...`

연출 영상에 쓰는 두 기체의 흐름은 Linux용 스크립트로 풀었습니다. 여러 시점을 한 케이스에서 이어 풉니다. 필요한 도구는 Gmsh와 OpenFOAM 2412입니다(명령은 `cad/linux/case.py` 첫머리).

1. `node tools/dump_trajectory.js` 로 두 궤적 추출
2. `python3 cad/linux/booster_mesh.py` (부스터 메시)
3. `python3 cad/linux/case.py booster|ship prepare <작업 폴더>` → 실행 → `collect`
4. `python3 cad/linux/film_data.py <부스터 폴더> <우주선 폴더>` → `src/09_cfd_data.js`

앞 단계의 해석 케이스와 결과는 `~/CfdOF/starship_trajectory[_jet]`에 만들어집니다.

## 해석 조건과 한계

- 비압축성 정상 RANS(k-ω SST), 사면체 메시 약 55만 셀(분사 포함 약 67만 셀)
- 해석 시점 사이는 선형 보간. 연출 영상에 쓰는 것은 우주선 13개, 부스터 13개 시점(새로 계산, 우주선은 점화 직전 10.1초에 꺼진 상태를 한 번 더 씀). 예전 렌더와 `cfd_viewer.html`은 그 전에 푼 13~21개 시점
- 우주선을 새로 푼 값의 확인: 엔진이 꺼진 첫 시점의 항력 계수 1.00은 예전 해석(1.00)과 같고, 13~18초 다섯 시점은 예전 분사 포함 해석과 0.02~0.08 차이입니다
- 우주선의 힘이 0에 가까운 20초와 25.2초는 마지막 80회 반복에서도 값이 흔들려(100% 이상) 크기를 믿을 수 없습니다. 22초는 약 24%, 18초는 약 12% 흔들립니다
- 압축성이 없어 빠른 구간은 부정확합니다. 부스터는 처음에 마하 0.7 정도라 항력이 실제보다 작게 나옵니다
- 엔진 분사는 추력이 같은 상온 공기 제트로 대체: 운동량은 반영되지만 고온·초음속·밀도 차이는 없음
- 온도는 에너지 방정식을 푼 값이 아니라 속도장에서 환산한 값(전엔탈피 보존, 단열 벽, 프란틀 수 1 가정)
- 엔진이 켜지면 분사가 꼬리 쪽 공기를 끌어내 흐름 방향의 힘이 음수(흡입)로 나오기도 합니다. 부스터는 추력의 약 9%로 계산됐는데, 상온 공기 제트로 바꾼 가정에 크게 기대는 값이라 실제 크기로 보면 안 됩니다
- 타워, 회전 속도 효과, 플랩 접힘, 바깥쪽 엔진 3기는 포함하지 않음
- 착지 직전 저속 구간(약 6 m/s 이하)은 해석 영역 경계의 영향을 받음
