// ─────────────────────────────────────────────────────────────────────────────
// 47_space.js — what chapters 2 and 4 are played against, far above the site.
//
//   createSpace(ctx) -> { world, update(camera, altitude m, seconds) }     black sky, curved earth, thin air at the limb
//   createVacuumPlume(ctx, radius, length, color) -> { group, set(level, t) }   flame that spreads for want of air
//   createPlasma(ctx) -> { group, set(level, t) }                              the glow round the ship; child of the ship
//   createPayload(ctx) -> { group, set(seconds since the first left, or -1) }  24 satellites; child of the ship
//
// The earth is worked out per pixel from the camera's height; its clouds are noise, not a map. All of it is by eye.
// ─────────────────────────────────────────────────────────────────────────────
const SPACE_ADD = { transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false, blending: THREE.AdditiveBlending };

function createSpace(ctx) {
  const uniforms = { uAlt: { value: 70 }, uScroll: { value: 0 }, uSunDir: { value: ctx.light.sunDir } };
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), new THREE.ShaderMaterial({
    name: 'SpaceDome', uniforms, side: THREE.BackSide, depthTest: false, depthWrite: false, fog: false, toneMapped: false,
    vertexShader: `
varying vec3 vRay;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vRay = wp.xyz - cameraPosition;
  gl_Position = (projectionMatrix * (viewMatrix * wp)).xyww;
}`,
    fragmentShader: `
uniform float uAlt;       // camera height, km
uniform float uScroll;    // distance flown over the ground, km
uniform vec3 uSunDir;
varying vec3 vRay;
${ctx.glsl.noise}
float cover(vec2 p, float fw) {                        // octaves fade out before they alias
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 6; i++) {
    s += a * mix(0.5, vnoise(p), 1.0 - smoothstep(0.2, 0.7, fw));
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + vec2(13.7, 7.1); a *= 0.5; fw *= 2.0;
  }
  return s;
}
void main() {
  const float R = 6371.0;
  vec3 d = normalize(vRay);
  float b = d.y * (R + uAlt), c = uAlt * (2.0 * R + uAlt), disc = b * b - c;
  float t = c / (max(-b, 0.0) + sqrt(max(disc, 0.0)));                   // km to the ground
  vec2 p = d.xz * t + vec2(uScroll, 0.0);
  float fw = max(length(dFdx(p)), length(dFdy(p)));
  vec3 air = vec3(0.30, 0.55, 1.05);
  vec3 col = vec3(0.0);
  if (d.y < 0.0 && disc > 0.0) {
    vec3 n = (d * t + vec3(0.0, R + uAlt, 0.0)) / R;
    float facing = max(-dot(n, d), 0.0);
    float mass = cover(p / 420.0 + 3.1, fw / 420.0), cells = cover(p / 60.0, fw / 60.0);
    float cloud = smoothstep(0.50, 0.72, 0.62 * mass + 0.38 * cells + 0.03);
    vec3 sea = vec3(0.012, 0.045, 0.10) + 0.02 * cells;
    float sun = max(dot(n, uSunDir), 0.0);
    col = mix(sea * 2.4, vec3(1.25, 1.28, 1.32) * (0.75 + 0.5 * cells), cloud) * sun;
    col = mix(col, air * 0.95, 1.0 - exp(-0.10 / max(facing, 0.02)));   // more air to look through near the limb
  }
  float low = d.y < 0.0 ? (R + uAlt) * sqrt(max(1.0 - d.y * d.y, 0.0)) - R : uAlt;     // lowest point of the ray
  float limb = exp(-max(low, 0.0) / 9.0) * (disc > 0.0 && d.y < 0.0 ? 0.0 : 1.0);
  col += air * limb * 1.1 + vec3(0.8, 0.9, 1.0) * limb * limb * 0.5;
  gl_FragColor = vec4(col, 1.0);
}`,
  }));
  mesh.name = 'SpaceDome'; mesh.renderOrder = -1000; mesh.frustumCulled = false;
  return {
    world: mesh,
    update(camera, altitude, t) { mesh.position.copy(camera.position); uniforms.uAlt.value = Math.max(1, altitude / 1000); uniforms.uScroll.value = 7.6 * t; },
  };
}

function createVacuumPlume(ctx, radius, length, color) {
  const group = new THREE.Group(), mats = [];
  for (const [r1, len, gain] of [[1.5, 0.45, 1.0], [5.5, 1, 0.33]]) {              // a bright core in a wide faint bell
    const g = new THREE.CylinderGeometry(radius, radius * r1, length * len, 48, 24, true);
    g.translate(0, -length * len / 2, 0);
    const m = new THREE.ShaderMaterial({
      name: 'VacuumPlume', ...SPACE_ADD, uniforms: { uLevel: { value: 0 }, uT: { value: 0 }, uColor: { value: new THREE.Color().setRGB(...color).multiplyScalar(gain) } },
      vertexShader: `varying vec2 vUv2; varying vec3 vN, vV;
void main() { vUv2 = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalMatrix * normal; vV = -mv.xyz; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform float uLevel, uT; uniform vec3 uColor; varying vec2 vUv2; varying vec3 vN, vV;
void main() {
  float down = clamp(1.0 - vUv2.y, 0.0, 1.0);          // interpolation can overshoot: never add negative light
  float body = pow(max(abs(dot(normalize(vN), normalize(vV))), 1e-4), 1.6);
  float a = body * exp(-3.4 * down) * (1.0 - down) * (0.93 + 0.07 * sin(40.0 * uT + 25.0 * down));
  gl_FragColor = vec4(mix(uColor, vec3(1.0, 0.95, 0.9) * dot(uColor, vec3(0.5)), exp(-14.0 * down)) * a * uLevel, 1.0);
}`,
    });
    const mesh = new THREE.Mesh(g, m); mesh.renderOrder = 50; group.add(mesh); mats.push(m);
  }
  group.visible = false;
  return { group, set(level, t) { group.visible = level > 0.003; for (const m of mats) { m.uniforms.uLevel.value = level; m.uniforms.uT.value = t; } } };
}

function createPlasma(ctx) {
  // the ship's own outline, a little larger; the side away from the flow is drawn out into a wake
  const R = C.SHIP.radius + 0.7, H = C.SHIP.length / 2, prof = [];
  for (let i = 0; i <= 48; i++) {
    const y = -H - 0.8 + (2 * H + 1.8) * i / 48, nose = Math.max(0, (y - (H - 15)) / 15.8);
    prof.push(new THREE.Vector2(i === 0 || i === 48 ? 0.01 : R * Math.sqrt(Math.max(0.01, 1 - nose * nose)), y));
  }
  const m = new THREE.ShaderMaterial({
    name: 'Plasma', ...SPACE_ADD, uniforms: { uLevel: { value: 0 }, uT: { value: 0 } },
    vertexShader: `uniform float uT; varying float vWake, vFace; varying vec3 vP;
void main() {
  vec3 n = normalize(mat3(modelMatrix) * normal), flow = vec3(-1.0, 0.0, 0.0);       // the gas comes from +X
  vec4 wp = modelMatrix * vec4(position, 1.0);
  float lee = max(dot(n, flow), 0.0);
  vWake = pow(lee, 1.3); vFace = max(-dot(n, flow), 0.0);
  wp.xyz += flow * 95.0 * vWake + vec3(0.0, 1.0, 0.0) * 14.0 * vWake;
  vP = position; gl_Position = projectionMatrix * viewMatrix * wp;
}`,
    fragmentShader: `uniform float uLevel, uT; varying float vWake, vFace; varying vec3 vP;
${ctx.glsl.noise}
void main() {
  float streak = vWake < 0.001 ? 1.0 : 0.55 + 0.9 * vnoise(vec2(vP.y * 0.55 + vP.z * 0.8, vWake * 7.0 - uT * 9.0));
  vec3 hot = mix(vec3(1.6, 0.42, 0.20), vec3(1.5, 0.95, 0.85), vFace);
  vec3 col = mix(hot, vec3(0.75, 0.22, 0.55), smoothstep(0.0, 0.6, vWake));
  float a = (0.10 + 0.45 * vFace * vFace) * (1.0 - smoothstep(0.0, 0.05, vWake)) + 0.30 * smoothstep(0.0, 0.05, vWake) * exp(-3.6 * vWake);
  gl_FragColor = vec4(max(col * a * streak * uLevel, 0.0), 1.0);
}`,
  });
  const mesh = new THREE.Mesh(new THREE.LatheGeometry(prof, 64), m);
  mesh.frustumCulled = false; mesh.renderOrder = 51;
  const group = new THREE.Group(); group.add(mesh); group.visible = false;
  return { group, set(level, t) { group.visible = level > 0.003; m.uniforms.uLevel.value = level; m.uniforms.uT.value = t; } };
}

function createPayload(ctx) {
  const N = 24, EVERY = 8 / N, group = new THREE.Group(), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const pos = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), none = new THREE.Vector3(0, 0, 0);
  const slot = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.9, 7.0), new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 1 }));
  slot.position.set(-3.45, 8, 0); group.add(slot);
  const sats = new THREE.InstancedMesh(new THREE.BoxGeometry(2.9, 0.28, 6.2), new THREE.MeshStandardMaterial({ color: 0x9fa9b8, metalness: 0.7, roughness: 0.35 }), N);
  sats.frustumCulled = false; group.add(sats); group.visible = false;
  return {
    group,
    set(s) {
      group.visible = s >= 0;
      for (let i = 0; i < N; i++) {
        const a = s - i * EVERY;
        e.set(0.03 * a * Math.sin(i * 2.1), 0.02 * a * Math.cos(i * 1.7), 0.05 * a);
        m4.compose(pos.set(-2.2 - 21 * Math.max(0, a), 8 - 0.4 * a * a, 0.6 * a * Math.sin(i * 3.3)), q.setFromEuler(e), a > 0 ? one : none);
        sats.setMatrixAt(i, m4);
      }
      sats.instanceMatrix.needsUpdate = true;
    },
  };
}
