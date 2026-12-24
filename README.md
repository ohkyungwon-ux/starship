# 스타십 이중 포획 연출과 궤적 준정상 CFD

한 타워가 부스터와 우주선을 하루 간격으로 잡은 스타십 16차 비행을 three.js로 그린 연출 영상과, 우주선 궤적을 따라 수행한 준정상 CFD(OpenFOAM) 결과입니다.

- **1장, 부스터 포획 (30초):** 착륙 연소로 속도를 줄이고 타워로 옮겨 가 두 팔에 걸립니다.
- **2장, 우주선 포획 (40초):** 벨리플롭으로 하강하다가 플립해 같은 타워에 걸립니다. CFD는 이 장의 궤적만 다룹니다.

> **연출값과 해석값의 구분**
> - 기체의 궤적·자세·속도·엔진 출력은 손으로 만든 **키프레임 애니메이션**입니다. 비행 동역학이나 유도·제어 계산 결과가 아닙니다.
> - 1장의 점화 시각, 엔진 수(13기 → 3기), 접근 경로, 기울기, 포획 높이는 16차 비행의 값을 확인하지 못해 정한 **연출값**입니다. 그리드 핀 크기(6.1 × 3.1 m)는 보도를 바탕으로 한 **추정값**입니다. 근거는 [`docs/flight16-double-catch.md`](docs/flight16-double-catch.md)에 있습니다.
> - CFD는 2장 애니메이션의 몇몇 시점에서 자세와 속도를 그대로 받아 **정상 유동**을 푼 뒤 시간 보간한 것입니다. 계산된 힘은 궤적에 되먹임되지 않습니다.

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
| `tests/` | 두 장의 궤적 검사 (2장이 CFD에 쓴 궤적과 같은지 포함) |
| `docs/` | 이중 포획 연출의 설계와 근거 |

영상 파일(`.mp4`)은 용량 때문에 저장소에 넣지 않고 **Releases**에 첨부했습니다.

## 실행

```bash
node tools/serve.js 5174        # http://localhost:5174/ 연출 영상, /cfd_viewer.html CFD 뷰어
node tools/build.js             # src/를 고친 뒤 index.html 다시 만들기
node --test tests/*.test.js     # 궤적 검사
```

화면 아래의 장 버튼이나 `[`, `]` 키로 두 장을 오갑니다. "처음부터 재생"은 1장에서 2장으로 이어집니다.

`cfd_viewer.html`은 three.js를 CDN에서 불러오므로 인터넷 연결이 필요합니다.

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
