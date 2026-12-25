// Compressible Euler equations for a rocket exhaust in still air, axisymmetric: the first few tens of metres behind the nozzles,
// where the gas is supersonic and shock cells, mixing and afterburning set what the flame looks like.
//
//   d/dt [rho, rho u, rho v, rho E, rho Z, rho F] + div(flux) = [0, 0, p/r, q w, 0, -w]        z along the jet (u), r outward (v)
//
// Z is the share of exhaust gas in the mixture, F the share of fuel it still carries (carbon monoxide and hydrogen from a
// fuel-rich chamber), burnt with the oxygen of the air it mixes with at the rate w. Exhaust and air each have their own heat
// capacity and gas constant. Finite volumes, MUSCL-Hancock with the van Leer limiter, HLLC fluxes. There is no viscosity and no
// turbulence model: the mixing is that of the resolved vortex rings, set off by a 2 % tremble at the nozzle's lip, and of the grid.
//
//   gcc -O3 -march=native -ffast-math -fopenmp euler_jet.c -o euler_jet -lm
//   ./euler_jet out.bin dx nr nz tStart tEnd pAmb TAmb pExit TExit uExit n  r0 r1  [r0 r1 ...]      n annular slots of gas
//
// Written: int nr, nz; float dx; then float [nz][nr] time means over tStart..tEnd of rho, u, v, T, p, Z, heat release (W/m3), glow
// (rho Z exp(-C/T), the visible end of the thermal radiation of the hot products).
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define NV 6
#define G 2
typedef float real;
static const real RE = 370.f, CVE = 370.f / 0.2f, RA = 287.05f, CVA = 717.6f;       // exhaust (gamma 1.2) and air (gamma 1.4)
static const real QF = 17.0e6f, SO = 1.03f, YO = 0.232f, F0 = 0.13f;                // J per kg of fuel, oxygen per fuel, oxygen in air, fuel in the exhaust
static const real AR = 2.0e6f, TA = 9000.f, GLOW = 11000.f;                         // 1/s, K: one-step burning; K: visible glow
static int nr, nz;
#define ID(j, i) ((size_t)(j) * (nr + 2 * G) + (i))
static inline real cvm(real Z) { return CVA + Z * (CVE - CVA); }
static inline real rgm(real Z) { return RA + Z * (RE - RA); }
typedef struct { real q[NV]; } W;                                                    // rho u v p Z F
static inline void flux(const W *w, int d, real *U, real *Fx, real *a) {
  real r = w->q[0], u = w->q[1], v = w->q[2], p = w->q[3], Z = w->q[4], cv = cvm(Z), R = rgm(Z), un = d ? v : u;
  U[0] = r; U[1] = r * u; U[2] = r * v; U[3] = p * cv / R + 0.5f * r * (u * u + v * v); U[4] = r * Z; U[5] = r * w->q[5];
  for (int k = 0; k < NV; k++) Fx[k] = U[k] * un;
  Fx[1 + d] += p; Fx[3] += p * un; *a = sqrtf((1 + R / cv) * p / r);
}
static inline void hllc(const W *L, const W *Rr, int d, real *F) {
  real UL[NV], UR[NV], FL[NV], FR[NV], aL, aR; flux(L, d, UL, FL, &aL); flux(Rr, d, UR, FR, &aR);
  real uL = L->q[1 + d], uR = Rr->q[1 + d], pL = L->q[3], pR = Rr->q[3], rL = L->q[0], rR = Rr->q[0];
  real sL = fminf(uL - aL, uR - aR), sR = fmaxf(uL + aL, uR + aR);
  if (sL >= 0) { memcpy(F, FL, sizeof FL); return; }
  if (sR <= 0) { memcpy(F, FR, sizeof FR); return; }
  real sM = (pR - pL + rL * uL * (sL - uL) - rR * uR * (sR - uR)) / (rL * (sL - uL) - rR * (sR - uR));
  const real *U = sM >= 0 ? UL : UR, *Fk = sM >= 0 ? FL : FR; real s = sM >= 0 ? sL : sR, un = sM >= 0 ? uL : uR, p = sM >= 0 ? pL : pR, rh = sM >= 0 ? rL : rR;
  real c = (s - un) / (s - sM);
  for (int k = 0; k < NV; k++) {
    real Us = c * U[k];
    if (k == 1 + d) Us = c * rh * sM;
    if (k == 3) Us = c * (U[3] + (sM - un) * (rh * sM + p / (s - un)));
    F[k] = Fk[k] + s * (Us - U[k]);
  }
}
static inline real lim(real a, real b) { real ab = a * b; return ab > 0 ? 2 * ab / (a + b) : 0; }
int main(int c, char **v) {
  if (c < 15) { fprintf(stderr, "see the head of the source\n"); return 1; }
  real dx = atof(v[2]); nr = atoi(v[3]); nz = atoi(v[4]); double t0 = atof(v[5]), t1 = atof(v[6]);
  W amb = {{0}}, jet = {{0}};
  amb.q[3] = atof(v[7]); amb.q[0] = amb.q[3] / (RA * atof(v[8]));
  jet.q[3] = atof(v[9]); jet.q[0] = jet.q[3] / (RE * atof(v[10])); jet.q[1] = atof(v[11]); jet.q[4] = 1; jet.q[5] = F0;
  int ns = atoi(v[12]); size_t N = (size_t)(nr + 2 * G) * (nz + 2 * G);
  W *w = aligned_alloc(64, (N * sizeof(W) + 63) / 64 * 64), *sz = calloc(N, sizeof(W)), *sr = calloc(N, sizeof(W)), *h = calloc(N, sizeof(W));
  real *in = calloc(nr + 2 * G, sizeof(real));                                       // share of each inlet cell that is nozzle
  for (int i = 0; i < nr; i++) for (int k = 0; k < ns; k++) {
    real a = fmaxf(i * dx, atof(v[13 + 2 * k])), b = fminf((i + 1) * dx, atof(v[14 + 2 * k])); if (b > a) in[i + G] += (b * b - a * a) / ((2 * i + 1) * dx * dx);
  }
  real *lip = calloc(nr + 2 * G, sizeof(real)); real edge = 0;                       // the unsteadiness of the boundary layer at the nozzle's lip, as a small tremble
  for (int i = 1; i < nr; i++) if (in[i + G] > 0 && (in[i + 1 + G] < 1 || (in[i - 1 + G] < 1))) { lip[i + G] = 0.02f; edge = fmaxf(edge, i * dx); }
  double tone = 6.2831853 * 0.3 * jet.q[1] / (2 * (ns > 1 ? 0.65 : edge));            // Strouhal number 0.3, where a jet answers most
  for (size_t n = 0; n < N; n++) w[n] = amb;
  real (*Fz)[NV] = calloc(N, sizeof *Fz), (*Fr)[NV] = calloc(N, sizeof *Fr);
  double *mean = calloc((size_t)nr * nz * 8, sizeof(double)), t = 0, tm = 0; long it = 0; real smax = 1;
  #pragma omp parallel for reduction(max:smax)
  for (int k = 0; k < 1; k++) smax = jet.q[1] + 2 * sqrtf(1.2f * jet.q[3] / jet.q[0]);
  while (t < t1) {
    real dt = 0.40f * dx / smax; if (t + dt > t1) dt = t1 - t;
    real k2 = 0.5f * dt / dx;
    #pragma omp parallel
    {
      #pragma omp for schedule(static)
      for (int j = 0; j < nz + 2 * G; j++) {                                           // walls of the box
        W *a = w + ID(j, 0);
        for (int i = 0; i < G; i++) { a[i] = a[2 * G - 1 - i]; a[i].q[2] = -a[i].q[2]; a[nr + G + i] = amb; }
      }
      #pragma omp for schedule(static)
      for (int i = 0; i < nr + 2 * G; i++) for (int g = 0; g < G; g++) {
        W q = amb; for (int k = 0; k < NV; k++) q.q[k] += in[i] * (jet.q[k] - amb.q[k]);
        if (lip[i] > 0) { q.q[1] *= 1 + lip[i] * (real)(sin(tone * t) + sin(1.618 * tone * t + 1)); q.q[2] += lip[i] * jet.q[1] * (real)(sin(0.77 * tone * t + 2) + sin(2.33 * tone * t + 3)); }
        w[ID(g, i)] = q;
        W o = w[ID(nz + G - 1, i)]; if (o.q[1] <= 0) o = amb; else if (o.q[1] < sqrtf(1.3f * o.q[3] / o.q[0])) o.q[3] = amb.q[3];      // what flows back in is air
        w[ID(nz + G + g, i)] = o;
      }
      #pragma omp for schedule(static)
      for (int j = 1; j < nz + 2 * G - 1; j++) for (int i = 1; i < nr + 2 * G - 1; i++) {
        size_t n = ID(j, i); const real *q = w[n].q, *e = w[n + 1].q, *o = w[n - 1].q, *u = w[n + nr + 2 * G].q, *d = w[n - nr - 2 * G].q;
        real *a = sz[n].q, *b = sr[n].q, r = q[0], uu = q[1], vv = q[2], p = q[3], gm = 1 + rgm(q[4]) / cvm(q[4]);
        for (int k = 0; k < NV; k++) { a[k] = lim(q[k] - d[k], u[k] - q[k]); b[k] = lim(q[k] - o[k], e[k] - q[k]); }
        real div = a[1] + b[2], *m = h[n].q, rr = (i - G + 0.5f), geo = i >= G ? vv / rr : 0;      // half a step ahead, in primitive form
        m[0] = q[0] - k2 * (uu * a[0] + vv * b[0] + r * (div + geo));
        m[1] = uu - k2 * (uu * a[1] + vv * b[1] + a[3] / r);
        m[2] = vv - k2 * (uu * a[2] + vv * b[2] + b[3] / r);
        m[3] = p - k2 * (uu * a[3] + vv * b[3] + gm * p * (div + geo));
        m[4] = q[4] - k2 * (uu * a[4] + vv * b[4]); m[5] = q[5] - k2 * (uu * a[5] + vv * b[5]);
        real s = 1;                                                                    // keep both faces positive
        for (int k = 0; k < 4; k += 3) { real big = 0.5f * fmaxf(fabsf(a[k]), fabsf(b[k])); if (m[k] - big < 0.05f * q[k]) s = 0; }
        if (!s) { w[n].q[0] = q[0]; for (int k = 0; k < NV; k++) { a[k] = b[k] = 0; m[k] = q[k]; } }
      }
      #pragma omp for schedule(static)
      for (int j = G; j <= nz + G; j++) for (int i = G; i <= nr + G; i++) {
        size_t n = ID(j, i), d = n - nr - 2 * G, o = n - 1; W L, R;
        if (i < nr + G) { for (int k = 0; k < NV; k++) { L.q[k] = h[d].q[k] + 0.5f * sz[d].q[k]; R.q[k] = h[n].q[k] - 0.5f * sz[n].q[k]; } hllc(&L, &R, 0, Fz[n]); }
        if (j < nz + G) { for (int k = 0; k < NV; k++) { L.q[k] = h[o].q[k] + 0.5f * sr[o].q[k]; R.q[k] = h[n].q[k] - 0.5f * sr[n].q[k]; } hllc(&L, &R, 1, Fr[n]); }
      }
      #pragma omp single
      smax = 1;
      #pragma omp for schedule(static) reduction(max:smax)
      for (int j = G; j < nz + G; j++) for (int i = G; i < nr + G; i++) {
        size_t n = ID(j, i); real *q = w[n].q, U[NV], X[NV], a, l = dt / dx, r = i - G + 0.5f; flux(&w[n], 0, U, X, &a);
        const real *z0 = Fz[n], *z1 = Fz[n + nr + 2 * G], *r0 = Fr[n], *r1 = Fr[n + 1];
        for (int k = 0; k < NV; k++) U[k] -= l * (z1[k] - z0[k] + ((r + 0.5f) * r1[k] - (r - 0.5f) * r0[k]) / r);
        U[2] += l * h[n].q[3] / r;
        real rho = fmaxf(U[0], 1e-7f), Z = fminf(fmaxf(U[4] / rho, 0), 1), F = fminf(fmaxf(U[5] / rho, 0), F0 * Z), u = U[1] / rho, vv = U[2] / rho;
        real e = U[3] / rho - 0.5f * (u * u + vv * vv), cv = cvm(Z), T = fmaxf(e / cv, 60.f);
        real O = fmaxf(YO * (1 - Z) - SO * (F0 * Z - F), 0), w1 = 0;                   // oxygen left
        if (F > 1e-6f && O > 1e-6f && T > 700.f) {
          real can = fminf(F, O / SO) * fminf(1, fmaxf(0, (3000.f - T) / 600.f));      /* near 3000 K the products fall apart again */  w1 = can * (1 - expf(-dt * AR * expf(-TA / T) * rho)); F -= w1; T += QF * w1 / cv;
        }
        q[0] = rho; q[1] = u; q[2] = vv; q[3] = rho * rgm(Z) * T; q[4] = Z; q[5] = F;
        real s = fmaxf(fabsf(u), fabsf(vv)) + sqrtf((1 + rgm(Z) / cv) * rgm(Z) * T); if (s > smax) smax = s;
        if (t >= t0) {
          double *m = mean + 8 * ((size_t)(j - G) * nr + i - G);
          m[0] += rho * dt; m[1] += u * dt; m[2] += vv * dt; m[3] += T * dt; m[4] += q[3] * dt; m[5] += Z * dt; m[6] += rho * QF * w1; m[7] += rho * Z * expf(-GLOW / T) * dt;
        }
      }
    }
    if (t >= t0) tm += dt;
    t += dt; it++;
    if (it % 4000 == 0) { fprintf(stderr, "step %ld t %.4f s dt %.2e fastest %.0f m/s\n", it, t, dt, smax); if (!(smax < 2e4)) return 2; }
  }
  FILE *f = fopen(v[1], "wb"); fwrite(&nr, 4, 1, f); fwrite(&nz, 4, 1, f); fwrite(&dx, 4, 1, f);
  float *o = malloc((size_t)nr * nz * 4);
  for (int k = 0; k < 8; k++) { for (size_t n = 0; n < (size_t)nr * nz; n++) o[n] = mean[8 * n + k] / tm; fwrite(o, 4, (size_t)nr * nz, f); }
  fclose(f); fprintf(stderr, "done: %ld steps, mean over %.4f s\n", it, tm); return 0;
}
