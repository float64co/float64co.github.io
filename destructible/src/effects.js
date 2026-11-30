import {
  BufferGeometry, BufferAttribute, Points, ShaderMaterial, Color, PointLight,
  LineSegments, LineBasicMaterial, Mesh, SphereGeometry, MeshBasicMaterial, AdditiveBlending, Vector3,
} from 'three';

const MAX = 1500;

export class Effects {
  constructor(scene) {
    this.scene = scene;
    const geometry = new BufferGeometry();
    const attribute = (name, size) => {
      const a = new BufferAttribute(new Float32Array(MAX * size), size);
      geometry.setAttribute(name, a);
      return a;
    };
    this.attr = {
      position: attribute('position', 3), color: attribute('tint', 3),
      size: attribute('size', 1), alpha: attribute('alpha', 1),
    };
    const material = new ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { scale: { value: 600 } },
      vertexShader: `
        attribute vec3 tint; attribute float size; attribute float alpha;
        uniform float scale; varying vec3 vTint; varying float vAlpha;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = size * scale / -mv.z;
          vTint = tint; vAlpha = alpha;
        }`,
      fragmentShader: `
        varying vec3 vTint; varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          gl_FragColor = vec4(vTint, vAlpha * smoothstep(1.0, 0.2, d));
        }`,
    });
    this.points = new Points(geometry, material);
    this.points.frustumCulled = false;
    scene.add(this.points);
    this.particles = Array.from({ length: MAX }, () => ({ life: 0, ttl: 1, p: new Vector3(), v: new Vector3(), c: new Color(), size: 1 }));
    this.next = 0;

    this.light = new PointLight(0xffaa55, 0, 25, 1.5); // one reused light keeps shaders stable
    scene.add(this.light);
    this.tracers = [];
    this.balls = [];
    this.trauma = 0;
  }

  dust(at, count, color, size, speed = 1, ttl = 1.2) {
    for (let i = 0; i < count; i++) {
      const q = this.particles[this.next];
      this.next = (this.next + 1) % MAX;
      q.p.copy(at);
      q.v.set(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).multiplyScalar(speed * 2);
      q.c.set(color);
      q.size = size * (0.6 + Math.random() * 0.8);
      q.ttl = q.life = ttl * (0.6 + Math.random() * 0.8);
    }
  }

  flash(at, color, intensity) {
    this.light.position.copy(at);
    this.light.color.set(color);
    this.light.intensity = Math.max(this.light.intensity, intensity);
  }

  explosion(at, radius) {
    this.flash(at, 0xff9944, 120);
    this.dust(at, 30, 0xffa040, 0.7, radius * 1.4, 0.35);
    this.dust(at, 50, 0x6f6a63, 1.4, radius, 2.2);
    const ball = new Mesh(new SphereGeometry(1, 16, 10),
      new MeshBasicMaterial({ color: 0xffc060, transparent: true, blending: AdditiveBlending, depthWrite: false }));
    ball.position.copy(at);
    this.scene.add(ball);
    this.balls.push({ mesh: ball, t: 0, radius });
  }

  tracer(from, to) {
    const line = new LineSegments(new BufferGeometry().setFromPoints([from, to]),
      new LineBasicMaterial({ color: 0xffe0a0, transparent: true, opacity: 0.7 }));
    this.scene.add(line);
    this.tracers.push({ line, life: 0.06 });
  }

  shake(amount) { this.trauma = Math.min(0.08, this.trauma + amount); }

  update(dt, pixelHeight) {
    this.points.material.uniforms.scale.value = pixelHeight * 0.75;
    const { position, color, size, alpha } = this.attr;
    let n = 0;
    for (const q of this.particles) {
      if (q.life <= 0) continue;
      q.life -= dt;
      q.v.multiplyScalar(Math.exp(-2 * dt));
      q.v.y -= 0.4 * dt;
      q.p.addScaledVector(q.v, dt);
      const k = Math.max(0, q.life / q.ttl);
      position.setXYZ(n, q.p.x, q.p.y, q.p.z);
      color.setXYZ(n, q.c.r, q.c.g, q.c.b);
      size.setX(n, q.size * (1.8 - k));
      alpha.setX(n, k * 0.75);
      n++;
    }
    this.points.geometry.setDrawRange(0, n);
    for (const a of Object.values(this.attr)) a.needsUpdate = true;

    this.light.intensity *= Math.exp(-12 * dt);
    this.trauma *= Math.exp(-6 * dt);
    this.tracers = this.tracers.filter((t) => {
      if ((t.life -= dt) > 0) return true;
      this.scene.remove(t.line);
      t.line.geometry.dispose();
      t.line.material.dispose();
      return false;
    });
    this.balls = this.balls.filter((b) => {
      b.t += dt / 0.22;
      b.mesh.scale.setScalar(0.3 + b.radius * 0.7 * Math.min(1, b.t));
      b.mesh.material.opacity = Math.max(0, 1 - b.t);
      if (b.t < 1) return true;
      this.scene.remove(b.mesh);
      b.mesh.geometry.dispose();
      b.mesh.material.dispose();
      return false;
    });
  }
}
