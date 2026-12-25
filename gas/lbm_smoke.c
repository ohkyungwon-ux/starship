// Lattice Boltzmann flow of the slow, low-Mach part of an exhaust: the plume below the flame, the ground it strikes, the cloud
// that rolls away and rises. D3Q19, regularised collision, Smagorinsky eddy viscosity, Guo forcing. Heat is carried as a second
// field by finite volumes on the same grid and drives buoyancy. Smoke, steam and dust ride as tracers.
//
// What it takes from the Euler solution of the jets (euler_jet.c, through run.py): momentum, heat and gas released per second along the
// exhaust. The lattice cannot carry a supersonic stream, so the same momentum enters as a body force over a wider column, just wide
// enough that the speed it gives stays under uCap; nothing of the thrust is lost.
//
//   gcc -O3 -march=native -ffast-math -fopenmp lbm_smoke.c -o lbm_smoke -lm ;  ./lbm_smoke <case.txt> <out.bin> [wide]
//
// case.txt: nx ny nz dx  x0 z0 (corner, m)  uCap  windX windZ  tEnd  sampleEvery(s)  nTracers seed  mistRate(kg/s) mistX mistY mistZ mistR
//           nSources, then a line per time: t  ex ey ez  dx dy dz  thrust(N) heat(W) gas(kg/s) jetRadius(m) start(0..1, engines lighting)
// out.bin:  int nTracers nSamples; float per tracer: birth, kind (0 mist, 1 dust, 2 exhaust, 3 lighting up), mass kg;
//           then per sample, per tracer: x y z size mass (float). A line of totals per sample goes to stdout.
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define Q 19
static const int cx[Q] = {0,1,-1,0,0,0,0,1,-1,1,-1,1,-1,1,-1,0,0,0,0}, cy[Q] = {0,0,0,1,-1,0,0,1,-1,-1,1,0,0,0,0,1,-1,1,-1},
                 cz[Q] = {0,0,0,0,0,1,-1,0,0,0,0,1,-1,-1,1,1,-1,-1,1}, op[Q] = {0,2,1,4,3,6,5,8,7,10,9,12,11,14,13,16,15,18,17};
static const float wt[Q] = {1/3.f,1/18.f,1/18.f,1/18.f,1/18.f,1/18.f,1/18.f,1/36.f,1/36.f,1/36.f,1/36.f,1/36.f,1/36.f,1/36.f,1/36.f,1/36.f,1/36.f,1/36.f,1/36.f};
static const float RHO = 1.2f, CP = 1005.f, T0 = 293.f, GR = 9.81f, CS = 0.14f, SC = 0.7f;
static int nx, ny, nz, X, Y; static size_t SZ;
#define I(x, y, z) ((size_t)(x) + (size_t)X * ((y) + (size_t)Y * (z)))
static unsigned long long rs = 88172645463325252ull;
static double rnd(void) { rs ^= rs << 13; rs ^= rs >> 7; rs ^= rs << 17; return (rs >> 11) * (1.0 / 9007199254740992.0); }
static double gauss(void) { return sqrt(-2 * log(rnd() + 1e-12)) * cos(6.283185307 * rnd()); }
static inline float feq(int q, float r, float u, float v, float w) { float cu = 3 * (cx[q] * u + cy[q] * v + cz[q] * w); return wt[q] * r * (1 + cu + 0.5f * cu * cu - 1.5f * (u * u + v * v + w * w)); }
static float *al(size_t n) { float *p = aligned_alloc(64, (n * 4 + 63) / 64 * 64); memset(p, 0, n * 4); return p; }
static float *Ux, *Uy, *Uz, *Nt, *Th, *Tn, *Fx, *Fy, *Fz, *Heat;
static inline float tri(const float *a, float x, float y, float z) {                    // x y z in cells, cell centres at whole numbers
  int i = x, j = y, k = z; float fx = x - i, fy = y - j, fz = z - k, s = 0;
  for (int c = 0; c < 8; c++) s += a[I(i + (c & 1), j + (c >> 1 & 1), k + (c >> 2))] * ((c & 1) ? fx : 1 - fx) * ((c >> 1 & 1) ? fy : 1 - fy) * ((c >> 2) ? fz : 1 - fz);
  return s;
}
static inline float vl(float a, float b) { float ab = a * b; return ab > 0 ? 2 * ab / (a + b) : 0; }
int main(int argc, char **argv) {
  FILE *f = fopen(argv[1], "r"); double dx, x0, z0, cap, wx, wz, tEnd, every, mist, mx, my, mz, mr; int nT, seed, nS;
  const double wide = argc > 3 ? atof(argv[3]) : 1;                                       // how much wider than that the column is made
  if (!f || fscanf(f, "%d %d %d %lf %lf %lf %lf %lf %lf %lf %lf %d %d %lf %lf %lf %lf %lf %d", &nx, &ny, &nz, &dx, &x0, &z0, &cap, &wx, &wz, &tEnd, &every, &nT, &seed, &mist, &mx, &my, &mz, &mr, &nS) != 19) return 1;
  double (*S)[12] = malloc(sizeof(double) * 12 * nS); for (int i = 0; i < nS; i++) for (int k = 0; k < 12; k++) if (fscanf(f, "%lf", &S[i][k]) != 1) return 1;
  fclose(f); rs += 7919ull * seed; for (int i = 0; i < 20; i++) rnd();
  X = nx + 2; Y = ny + 2; SZ = (size_t)X * Y * (nz + 2);
  const float ul = 0.2f, dt = ul * dx / cap, V = dx / dt; const float tau0 = 0.5f + 3 * 2e-4f;
  float *A[Q], *B[Q]; for (int q = 0; q < Q; q++) { A[q] = al(SZ); B[q] = al(SZ); }
  Ux = al(SZ); Uy = al(SZ); Uz = al(SZ); Nt = al(SZ); Th = al(SZ); Tn = al(SZ); Fx = al(SZ); Fy = al(SZ); Fz = al(SZ); Heat = al(SZ);
  #pragma omp parallel for
  for (int z = 0; z < nz + 2; z++) for (int y = 0; y < Y; y++) for (int x = 0; x < X; x++) {
    float g = fminf(1, 0.45f + 0.13f * logf(1 + y)), u = wx / V * g, w = wz / V * g; size_t n = I(x, y, z); Ux[n] = u; Uz[n] = w;
    for (int q = 0; q < Q; q++) A[q][n] = feq(q, 1, u, 0, w);
  }
  // tracers: when each is born, and as what
  float *birth = malloc(4 * nT), *P = calloc(nT * 5, 4), *m0 = calloc(nT, 4); int *kind = calloc(nT, sizeof(int)); char *on = calloc(nT, 1);
  double *cum = calloc(nS + 1, 8), *cumG = calloc(nS + 1, 8), *cumL = calloc(nS + 1, 8), ds = nS > 1 ? S[1][0] - S[0][0] : 1;
  double top = ny * dx, mistKg = 0;
  for (int i = 0; i < nS; i++) {
    double *s = S[i], in = s[2] < top * 0.93 ? 1 : 0, near = fmax(0, 1 - fmax(0, s[2] - 30) / 90);
    double a = s[7] > 0 ? mist * near * fmin(1, s[7] / 2e7) : 0, e = s[9] * in, l = s[11] > 0 && s[11] < 1 ? 1 : 0;
    cum[i + 1] = cum[i] + a * ds; cumG[i + 1] = cumG[i] + e * ds; cumL[i + 1] = cumL[i] + l * ds; mistKg = cum[i + 1];
  }
  int nMist = mist > 0 ? (int)(0.72 * nT) : 0, nLit = cumL[nS] > 0 ? (int)(0.06 * nT) : 0, nGas = (nT - nMist - nLit) / 2, nDust = nT - nMist - nLit - nGas;
  for (int i = 0; i < nT; i++) {
    int k = i < nMist ? 0 : i < nMist + nDust ? 1 : i < nMist + nDust + nGas ? 2 : 3, b = k == 0 ? 0 : k == 1 ? nMist : k == 2 ? nMist + nDust : nMist + nDust + nGas, n = k == 0 ? nMist : k == 1 ? nDust : k == 2 ? nGas : nLit;
    double *c = k == 0 ? cum : k == 3 ? cumL : cumG, want = c[nS] * (i - b + rnd()) / n; int j = 0; while (j < nS - 1 && c[j + 1] < want) j++;
    kind[i] = k; birth[i] = S[j][0] + ds * (c[j + 1] > c[j] ? (want - c[j]) / (c[j + 1] - c[j]) : 0); if (c[nS] <= 0) birth[i] = 1e9;
    m0[i] = k == 0 ? mistKg / nMist : k == 2 ? 0.002 * cumG[nS] / nGas : k == 3 ? 3 : 0;
  }
  FILE *o = fopen(argv[2], "wb"); int nOut = (int)(tEnd / every + 0.5) + 1; fwrite(&nT, 4, 1, o); fwrite(&nOut, 4, 1, o);
  float *rec = calloc((size_t)nOut * nT * 5, 4); int done = 0, steps = (int)ceil(tEnd / dt) + 1;
  printf("t,fastest_mps,warmest_K,cloud_top_m,cloud_radius_m,airborne_kg,momentum_in_N,heat_in_W\n");
  double M = 0, H = 0; float *ground = calloc((size_t)nx * nz, 4);
  for (int it = 0; it <= steps; it++) {
    double t = it * dt;
    // ── what the engines give off now
    if (it % 4 == 0) {
      double fi = fmin(fmax((t - S[0][0]) / ds, 0), nS - 1.001); int i = fi; double k = fi - i, s[12]; for (int q = 0; q < 12; q++) s[q] = S[i][q] + (S[i + 1 < nS ? i + 1 : i][q] - S[i][q]) * k;
      M = s[7]; H = s[8];
      memset(Fx, 0, SZ * 4); memset(Fy, 0, SZ * 4); memset(Fz, 0, SZ * 4); memset(Heat, 0, SZ * 4);
      if (M > 0 && s[2] < top * 1.1) {
        double R = fmax(fmax(s[10], wide * sqrt(M / (RHO * 3.14159 * cap * cap))), 1.3 * dx), L = 3.2 * R, sum = 0;
        double ex = (s[1] - x0) / dx + .5, ey = s[2] / dx + .5, ez = (s[3] - z0) / dx + .5, b = R / dx, l = L / dx, box = l + 2.2 * b;
        int lo[3] = {fmax(1, ex - box), fmax(1, ey - box), fmax(1, ez - box)}, hi[3] = {fmin(nx, ex + box), fmin(ny, ey + 2.2 * b), fmin(nz, ez + box)};
        double full = 0;
        #pragma omp parallel for reduction(+:sum)
        for (int z = lo[2]; z <= hi[2]; z++) for (int y = lo[1]; y <= hi[1]; y++) for (int x = lo[0]; x <= hi[0]; x++) {
          double a = x - ex, c = y - ey, d = z - ez, h = a * s[4] + c * s[5] + d * s[6], r2 = a * a + c * c + d * d - h * h;
          if (h < 0 || h > l || r2 > 4 * b * b) continue;
          double w = exp(-1.4 * r2 / (b * b)) * fmin(1, h / b + 0.15) * fmin(1, (l - h) / b); Heat[I(x, y, z)] = w; sum += w;
        }
        for (double h = 0; h < l; h += 0.25) full += fmin(1, h / b + 0.15) * fmin(1, (l - h) / b) * 0.25 * 3.14159 * b * b / 1.4 * (1 - exp(-5.6));
        // close to the ground the whole of it goes into the cells there are; at the top of the box only the share that lies inside
        double g = s[2] < L ? 1 : fmin(1, sum / full), fN = M * g / (RHO * dx * dx * dx) * dt * dt / dx, hN = H * g / (RHO * CP * dx * dx * dx) * dt;
        if (sum > 0)
        #pragma omp parallel for
        for (int z = lo[2]; z <= hi[2]; z++) for (int y = lo[1]; y <= hi[1]; y++) for (int x = lo[0]; x <= hi[0]; x++) {
          size_t n = I(x, y, z); float w = Heat[n] / sum; Fx[n] = w * fN * s[4]; Fy[n] = w * fN * s[5]; Fz[n] = w * fN * s[6]; Heat[n] = w * hN;
        }
      }
    }
    // ── stream and collide
    const float gl = GR * dt * dt / dx;
    #pragma omp parallel for schedule(static)
    for (int z = 1; z <= nz; z++) for (int y = 1; y <= ny; y++) {
      size_t b = I(0, y, z); float g[Q][X] __attribute__((aligned(64)));
      for (int q = 0; q < Q; q++) {
        if (y == 1 && cy[q] == 1) memcpy(g[q], A[op[q]] + b, X * 4);                    // the ground sends it back
        else { const float *s = A[q] + b - cx[q] - (long)X * (cy[q] + (long)Y * cz[q]); for (int x = 1; x <= nx; x++) g[q][x] = s[x]; }
      }
      #pragma omp simd
      for (int x = 1; x <= nx; x++) {
        size_t n = b + x; float r = 0, u = 0, v = 0, w = 0;
        for (int q = 0; q < Q; q++) { float h = g[q][x]; r += h; u += cx[q] * h; v += cy[q] * h; w += cz[q] * h; }
        float fx = Fx[n], fy = Fy[n] + gl * Th[n] / (T0 + Th[n]), fz = Fz[n], ir = 1 / r;
        u = (u + .5f * r * fx) * ir; v = (v + .5f * r * fy) * ir; w = (w + .5f * r * fz) * ir;
        float sp = u * u + v * v + w * w, k = sp > 0.1225f ? 0.35f / sqrtf(sp) : 1; u *= k; v *= k; w *= k; sp *= k * k;
        float pxx = 0, pyy = 0, pzz = 0, pxy = 0, pxz = 0, pyz = 0, e[Q];
        for (int q = 0; q < Q; q++) {
          float cu = 3 * (cx[q] * u + cy[q] * v + cz[q] * w); e[q] = wt[q] * r * (1 + cu + .5f * cu * cu - 1.5f * sp); float d = g[q][x] - e[q];
          pxx += cx[q] * cx[q] * d; pyy += cy[q] * cy[q] * d; pzz += cz[q] * cz[q] * d; pxy += cx[q] * cy[q] * d; pxz += cx[q] * cz[q] * d; pyz += cy[q] * cz[q] * d;
        }
        pxx += r * u * fx; pyy += r * v * fy; pzz += r * w * fz; pxy += .5f * r * (u * fy + v * fx); pxz += .5f * r * (u * fz + w * fx); pyz += .5f * r * (v * fz + w * fy);
        float P2 = sqrtf(pxx * pxx + pyy * pyy + pzz * pzz + 2 * (pxy * pxy + pxz * pxz + pyz * pyz)) * ir;
        float tau = .5f * (tau0 + sqrtf(tau0 * tau0 + 25.456f * CS * CS * P2)), om = 1 - 1 / tau, hf = 1 - .5f / tau, tr = (pxx + pyy + pzz) / 3;
        for (int q = 0; q < Q; q++) {
          float reg = 4.5f * wt[q] * (cx[q] * cx[q] * pxx + cy[q] * cy[q] * pyy + cz[q] * cz[q] * pzz - tr + 2 * (cx[q] * cy[q] * pxy + cx[q] * cz[q] * pxz + cy[q] * cz[q] * pyz));
          float cu = cx[q] * u + cy[q] * v + cz[q] * w, cf = cx[q] * fx + cy[q] * fy + cz[q] * fz, uf = u * fx + v * fy + w * fz;
          g[q][x] = e[q] + om * reg + hf * wt[q] * r * (3 * (cf - uf) + 9 * cu * cf);
        }
        Ux[n] = u; Uy[n] = v; Uz[n] = w; Nt[n] = (tau - tau0) / 3;
      }
      for (int q = 0; q < Q; q++) memcpy(B[q] + b + 1, g[q] + 1, nx * 4);
    }
    // ── open sides and top: still air pressure, the flow of the cell inside, drawn gently back to the wind
    #define OPEN(xx, yy, zz, xi, yi, zi) { size_t to = I(xx, yy, zz), n = I(xi, yi, zi); float g = fminf(1, 0.45f + 0.13f * logf(1 + yy)), u = .92f * Ux[n] + .08f * g * (float)(wx / V), v = .92f * Uy[n], w = .92f * Uz[n] + .08f * g * (float)(wz / V); \
      Ux[to] = u; Uy[to] = v; Uz[to] = w; Th[to] = Th[n] * .9f; for (int q = 0; q < Q; q++) B[q][to] = feq(q, 1, u, v, w); }
    #pragma omp parallel for
    for (int z = 1; z <= nz; z++) { for (int y = 1; y <= ny; y++) { OPEN(0, y, z, 1, y, z); OPEN(nx + 1, y, z, nx, y, z); } for (int x = 0; x < X; x++) OPEN(x, ny + 1, z, x < 1 ? 1 : x > nx ? nx : x, ny, z); }
    #pragma omp parallel for
    for (int y = 1; y < Y; y++) for (int x = 0; x < X; x++) { int a = x < 1 ? 1 : x > nx ? nx : x, c = y > ny ? ny : y; OPEN(x, y, 0, a, c, 1); OPEN(x, y, nz + 1, a, c, nz); }
    for (int q = 0; q < Q; q++) { float *s = A[q]; A[q] = B[q]; B[q] = s; }
    // ── heat, every second step
    if (it % 2 == 0) {
      const long d[3] = {1, X, (long)X * Y}; float *U[3] = {Ux, Uy, Uz};
      #pragma omp parallel for schedule(static)
      for (int z = 1; z <= nz; z++) for (int y = 1; y <= ny; y++) for (int x = 1; x <= nx; x++) {
        size_t n = I(x, y, z); float s = 0;
        for (int a = 0; a < 3; a++) for (int e = 0; e < 2; e++) {                       // the two faces across each axis
          size_t l = e ? n : n - d[a], r = l + d[a]; if (a == 1 && !e && y == 1) continue;
          float c = (U[a][l] + U[a][r]), fl; int p = a == 0 ? x : a == 1 ? y : z, P1 = a == 0 ? nx : a == 1 ? ny : nz, q = e ? p : p - 1;      // c: twice the speed, for two steps
          if (c > 0) fl = Th[l] + (q > 1 ? .5f * (1 - c) * vl(Th[l] - Th[l - d[a]], Th[r] - Th[l]) : 0); else fl = Th[r] - (q < P1 - 1 ? .5f * (1 + c) * vl(Th[r + d[a]] - Th[r], Th[r] - Th[l]) : 0);
          fl = fl * c - (Nt[l] + Nt[r]) / SC * (Th[r] - Th[l]) - Th[n] * c; s += e ? fl : -fl;    // advective form: a lattice flow is not exactly free of divergence
        }
        Tn[n] = fmaxf(0, Th[n] - s + 2 * Heat[n]);
      }
      float *s = Th; Th = Tn; Tn = s;
    }
    // ── tracers
    if (it % 40 == 0) {                                                                 // where the wall jet lifts dust
      float c = 0; for (int z = 1; z <= nz; z++) for (int x = 1; x <= nx; x++) { size_t n = I(x, 1, z); float s = V * sqrtf(Ux[n] * Ux[n] + Uz[n] * Uz[n]) - 14; ground[(z - 1) * nx + x - 1] = c += s > 0 ? s * s * s : 0; }
    }
    double fi = fmin(fmax((t - S[0][0]) / ds, 0), nS - 1); double *s = S[(int)fi]; float all = ground[(size_t)nx * nz - 1];
    #pragma omp parallel for schedule(static) if (0)
    for (int i = 0; i < nT; i++) {
      float *p = P + 5 * i;
      if (!on[i]) {
        if (t < birth[i]) continue;
        on[i] = 1; double a = 6.2831853 * rnd(), r = sqrt(rnd());
        if (kind[i] == 0) { p[0] = mx + mr * r * cos(a); p[1] = my * rnd() + 1; p[2] = mz + mr * r * sin(a); p[3] = 9 + 6 * rnd(); p[4] = m0[i]; }
        else if (kind[i] == 1) {
          if (all <= 0) { p[4] = 0; m0[i] = 0; p[1] = 1; continue; }
          float want = all * rnd(); size_t lo = 0, hi = (size_t)nx * nz - 1; while (lo < hi) { size_t m = (lo + hi) / 2; if (ground[m] < want) lo = m + 1; else hi = m; }
          p[0] = x0 + (lo % nx + rnd()) * dx; p[2] = z0 + (lo / nx + rnd()) * dx; p[1] = 1 + 3 * rnd(); p[3] = 6 + 5 * rnd();
          p[4] = m0[i] = fmin(9, 2.0e-6 * all * dx * dx * ds * nS / nDust);              // kg: grows with the cube of the wind over the ground
        } else { double h = kind[i] == 2 ? s[10] * (8 + 30 * rnd()) : 2 + 9 * rnd(), w = kind[i] == 2 ? 1.2 * s[10] + 0.06 * h : 2; if (h * -s[5] > s[2] - 2) h = fmax(0, (s[2] - 2) / fmax(-s[5], 0.05));
          for (int k = 0; k < 3; k++) p[k] = s[1 + k] + s[4 + k] * h + w * gauss() * 0.6; p[3] = 2.2 * w + 3; p[4] = m0[i]; }
        if (p[1] < 1) p[1] = 1;
      }
      float gx = (p[0] - x0) / dx + .5f, gy = p[1] / dx + .5f, gz = (p[2] - z0) / dx + .5f; if (gy < 1) gy = 1;
      if (gx < 1 || gz < 1 || gy > ny || gx > nx || gz > nz) { p[4] *= 1 - dt / 4; p[0] += wx * dt; p[2] += wz * dt; p[1] += 1.5f * dt; continue; }   // gone from the box: fades in the wind
      float nu = tri(Nt, gx, gy, gz), k = sqrt(2 * nu / SC) * dx, hot = tri(Th, gx, gy, gz), low = fminf(1, p[1] / (0.5f * dx));
      p[0] += tri(Ux, gx, gy, gz) * dx * low + k * gauss(); p[1] += tri(Uy, gx, gy, gz) * dx * low + k * gauss(); p[2] += tri(Uz, gx, gy, gz) * dx * low + k * gauss();
      if (p[1] < 1) p[1] = 2 - p[1];
      p[3] = sqrtf(p[3] * p[3] + 32 * nu / SC * dx * dx + 0.9f * dt * p[3] * 0.25f);   // four standard deviations of the spread not resolved
      if (kind[i] == 0) p[4] *= 1 - dt * (0.035f + 0.004f * fminf(hot, 120));          // mist dries, faster where it is hot
      else p[4] *= 1 - dt * (kind[i] == 1 ? 0.06f : 0.12f);
    }
    while (done < nOut && t >= done * every - 1e-9) {
      memcpy(rec + (size_t)done * nT * 5, P, nT * 20);
      float um = 0, tm = 0; double kg = 0, tp = 0, rad = 0;
      #pragma omp parallel for reduction(max:um, tm)
      for (int z = 1; z <= nz; z++) for (int y = 1; y <= ny; y++) for (int x = 1; x <= nx; x++) { size_t n = I(x, y, z); float s2 = Ux[n] * Ux[n] + Uy[n] * Uy[n] + Uz[n] * Uz[n]; if (s2 > um) um = s2; if (Th[n] > tm) tm = Th[n]; }
      for (int i = 0; i < nT; i++) if (on[i]) { float *p = P + 5 * i; kg += p[4]; tp += p[4] * p[1]; rad += p[4] * hypot(p[0] - mx, p[2] - mz); }
      printf("%.2f,%.1f,%.0f,%.1f,%.1f,%.1f,%.4g,%.4g\n", done * every, V * sqrtf(um), tm, kg > 0 ? 2 * tp / kg : 0, kg > 0 ? 1.5 * rad / kg : 0, kg, M, H); fflush(stdout);
      if (!(um < 1)) return 2; done++;
    }
  }
  for (int i = 0; i < nT; i++) { float h[3] = {birth[i], kind[i], m0[i]}; fwrite(h, 4, 3, o); }
  fwrite(rec, 4, (size_t)nOut * nT * 5, o); fclose(o); fprintf(stderr, "%d steps of %.4f s on %d x %d x %d\n", steps, dt, nx, ny, nz); return 0;
}
